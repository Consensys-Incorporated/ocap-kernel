import { generateKeyPairFromSeed } from '@libp2p/crypto/keys';
import { peerIdFromPrivateKey } from '@libp2p/peer-id';
import { NodejsPlatformServices } from '@consensys/kernel-node-runtime';
import type { KernelDatabase } from '@consensys/kernel-store';
import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import { fromHex, waitUntilQuiescent } from '@consensys/kernel-utils';
import {
  makeKernelStore,
  kser,
  kunser,
  Kernel,
  verifyKernelSignature,
} from '@consensys/ocap-kernel';
import type {
  Chain,
  ClusterConfig,
  DeliveryRecord,
  KernelStore,
  KRef,
  PlatformServices,
  RemoteCommsOptions,
  RemoteMessageHandler,
  VatId,
} from '@consensys/ocap-kernel';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';

import {
  makeTestLogger,
  getBundleSpec,
  runTestVats,
  makeKernel,
} from './utils.ts';

/**
 * Create a direct network platform services that bypasses libp2p for local testing.
 * This creates a simple in-memory message router between kernels.
 */
class DirectNetworkService {
  peerRegistry = new Map<string, RemoteMessageHandler>();

  peerAddresses = new Map<string, string>();

  /**
   * Register a peer with its handler and address.
   *
   * @param peerId - The peer ID to register.
   * @param handler - The handler to register.
   * @param address - The address to register.
   */
  registerPeer(
    peerId: string,
    handler: RemoteMessageHandler,
    address: string,
  ): void {
    this.peerRegistry.set(peerId, handler);
    this.peerAddresses.set(peerId, address);
  }

  /**
   * Create platform services that route messages directly between registered peers.
   *
   * @param tempPeerId - The temporary peer ID used during initialization.
   * @returns The platform services.
   */
  createPlatformServices(tempPeerId: string): PlatformServices {
    // oxlint-disable-next-line typescript/no-this-alias
    const self = this;
    // Store the actual peer ID once we know it
    let actualPeerId: string | undefined;
    const realServices = new NodejsPlatformServices({
      logger: makeTestLogger().logger,
    });

    return {
      async launch(vatId) {
        return realServices.launch(vatId);
      },

      async terminate(vatId) {
        return realServices.terminate(vatId);
      },

      async terminateAll() {
        return realServices.terminateAll();
      },

      async sendRemoteMessage(to: string, message: string) {
        const fromPeer = actualPeerId ?? tempPeerId;
        // Route message directly to the target peer's handler
        const targetHandler = self.peerRegistry.get(to);
        if (targetHandler) {
          // Message is already serialized by RemoteHandle
          const response = await targetHandler(fromPeer, message);
          // If there's a response, send it back
          if (response) {
            const senderHandler = self.peerRegistry.get(fromPeer);
            if (senderHandler) {
              await senderHandler(to, response);
            }
          }
        } else {
          throw new Error(`No handler registered for peer ${to}`);
        }
      },

      async initializeRemoteComms(
        keySeed: string,
        _options: RemoteCommsOptions,
        handler: RemoteMessageHandler,
      ) {
        // Generate the actual peer ID from the key seed
        const keyPair = await generateKeyPairFromSeed(
          'Ed25519',
          fromHex(keySeed),
        );
        actualPeerId = peerIdFromPrivateKey(keyPair).toString();

        // Register this peer in the direct network with its actual ID
        self.registerPeer(actualPeerId, handler, 'direct://localhost');
        console.log(`Registered peer ${actualPeerId} for direct messaging`);
        return Promise.resolve();
      },

      async stopRemoteComms() {
        // Unregister this peer from the direct network
        if (actualPeerId) {
          self.peerRegistry.delete(actualPeerId);
          self.peerAddresses.delete(actualPeerId);
          console.log(
            `Unregistered peer ${actualPeerId} from direct messaging`,
          );
        }
        return Promise.resolve();
      },

      async closeConnection(_peerId: string) {
        // Mock implementation - in direct network, connections are always available
        return Promise.resolve();
      },

      async registerLocationHints(_peerId: string, _hints: string[]) {
        return Promise.resolve();
      },

      async reconnectPeer(_peerId: string, _hints: string[] = []) {
        // Mock implementation - in direct network, connections are always available
        return Promise.resolve();
      },

      async resetAllBackoffs() {
        // The direct network has no backoff to reset
        return Promise.resolve();
      },

      getListenAddresses() {
        return [];
      },
    };
  }
}

// Type definitions for test result objects
type BootstrapResult = {
  message: string;
  ocapURL: string;
};

/**
 * Create a test subcluster configuration for remote sender vat.
 *
 * @param name - The name of the sender vat.
 * @returns Cluster configuration for the sender.
 */
function makeSenderSubclusterConfig(name: string): ClusterConfig {
  return {
    bootstrap: 'sender',
    forceReset: true,
    services: ['ocapURLIssuerService', 'ocapURLRedemptionService'],
    vats: {
      sender: {
        bundleSpec: getBundleSpec('remote-sender-vat'),
        parameters: {
          name,
        },
      },
      receiver: {
        bundleSpec: getBundleSpec('remote-receiver-vat'),
        parameters: {
          name: `${name}LocalReceiver`,
        },
      },
    },
  };
}

/**
 * Create a test subcluster configuration for remote receiver vat.
 *
 * @param name - The name of the receiver vat.
 * @returns Cluster configuration for the receiver.
 */
function makeReceiverSubclusterConfig(name: string): ClusterConfig {
  return {
    bootstrap: 'receiver',
    forceReset: true,
    services: ['ocapURLIssuerService', 'ocapURLRedemptionService'],
    vats: {
      receiver: {
        bundleSpec: getBundleSpec('remote-receiver-vat'),
        parameters: {
          name,
        },
      },
    },
  };
}

/**
 * Create a kernel instance for testing.
 *
 * @param tag - Tag string for logging and generating initial peer ID.
 * @param kernelDatabase - The kernel database instance to use.
 * @param directNetwork - Network platform services for testing.
 * @param resetStorage - If true (the default), reset kernel storage on start;
 *  if false, leave persistent state as is.
 * @param peerId - Optional peer ID to use.
 * @param keySeed - Optional seed for libp2p key generation.
 *
 * @returns a promise for the kernel that was created.
 */
async function makeTestKernel(
  tag: string,
  kernelDatabase: KernelDatabase,
  directNetwork: DirectNetworkService,
  resetStorage: boolean = true,
  peerId: string = `${tag}-peer`,
  keySeed?: string,
): Promise<Kernel> {
  const logger = makeTestLogger().logger.subLogger({ tags: [tag] });
  const platformServices = directNetwork.createPlatformServices(peerId);

  const kernel = await makeKernel(
    kernelDatabase,
    resetStorage,
    logger,
    undefined,
    platformServices,
    keySeed,
  );
  await kernel.initRemoteComms();
  return kernel;
}

describe('Remote Communications (Integration Tests)', () => {
  let kernel1: Kernel;
  let kernel2: Kernel;
  let kernelDatabase1: KernelDatabase;
  let kernelDatabase2: KernelDatabase;
  let kernelStore1: KernelStore;
  let directNetwork: DirectNetworkService;

  beforeEach(async () => {
    // Create direct network service for deterministic testing
    directNetwork = new DirectNetworkService();

    // Create two independent kernels with separate in-memory databases
    kernelDatabase1 = await makeSQLKernelDatabase({
      dbFilename: ':memory:',
    });
    kernelStore1 = makeKernelStore(kernelDatabase1);
    kernelDatabase2 = await makeSQLKernelDatabase({
      dbFilename: ':memory:',
    });

    kernel1 = await makeTestKernel(
      'kernel1',
      kernelDatabase1,
      directNetwork,
      true,
      'kernel1-peer',
      '01',
    );
    kernel2 = await makeTestKernel(
      'kernel2',
      kernelDatabase2,
      directNetwork,
      true,
      'kernel2-peer',
      '02',
    );
  });

  it('should initialize remote communications without errors', async () => {
    const status1 = await kernel1.getStatus();
    const status2 = await kernel2.getStatus();
    expect(status1).toBeDefined();
    expect(status2).toBeDefined();
    expect(status1.vats).toStrictEqual([]);
    expect(status2.vats).toStrictEqual([]);
    expect(status1.remoteComms).toBeDefined();
    expect(status2.remoteComms).toBeDefined();
    expect(status1.remoteComms).toStrictEqual({
      state: 'connected',
      peerId: expect.any(String),
      listenAddresses: [],
    });
    expect(status2.remoteComms).toStrictEqual({
      state: 'connected',
      peerId: expect.any(String),
      listenAddresses: [],
    });
    // Each kernel should have a unique peer ID
    const peerId1 =
      status1.remoteComms?.state === 'connected'
        ? status1.remoteComms.peerId
        : undefined;
    const peerId2 =
      status2.remoteComms?.state === 'connected'
        ? status2.remoteComms.peerId
        : undefined;
    expect(peerId1).not.toBe(peerId2);
  });

  it('should create vats with ocap URL services', async () => {
    // Launch sender vat on kernel1
    const senderConfig = makeSenderSubclusterConfig('Sender1');
    const senderResult = await runTestVats(kernel1, senderConfig);

    expect(senderResult).toBeDefined();
    expect(senderResult).toHaveProperty('message');
    expect(senderResult).toHaveProperty('ocapURL');

    // Launch receiver vat on kernel2
    const receiverConfig = makeReceiverSubclusterConfig('Receiver2');
    const receiverResult = await runTestVats(kernel2, receiverConfig);

    expect(receiverResult).toBeDefined();
    expect(receiverResult).toHaveProperty('message');
    expect(receiverResult).toHaveProperty('ocapURL');

    // Verify both have issued ocap URLs
    const senderBootstrap = senderResult as BootstrapResult;
    const receiverBootstrap = receiverResult as BootstrapResult;
    expect(typeof senderBootstrap.ocapURL).toBe('string');
    expect(typeof receiverBootstrap.ocapURL).toBe('string');
    expect(senderBootstrap.ocapURL).toMatch(/^ocap:/u);
    expect(receiverBootstrap.ocapURL).toMatch(/^ocap:/u);
  });

  it('should send remote message between kernels via ocap URLs', async () => {
    // Launch sender vat on kernel1
    const senderConfig = makeSenderSubclusterConfig('Sender1');
    await runTestVats(kernel1, senderConfig);
    const senderRootRef = kernelStore1.getRootObject('v1' as VatId) as KRef;

    // Launch receiver vat on kernel2
    const receiverConfig = makeReceiverSubclusterConfig('Receiver2');
    const receiverResult = await runTestVats(kernel2, receiverConfig);

    // Get the receiver's ocap URL from bootstrap result
    const receiverBootstrap = receiverResult as BootstrapResult;
    const receiverURL = receiverBootstrap.ocapURL;

    expect(typeof receiverURL).toBe('string');
    expect(receiverURL).toMatch(/^ocap:/u);

    // Send a remote message from kernel1 to kernel2 using the ocap URL
    const remoteCallResult = await kernel1.queueMessage(
      senderRootRef,
      'sendMessage',
      [receiverURL, 'hello', ['RemoteSender from Kernel1']],
    );

    const response = kunser(remoteCallResult);
    expect(response).toBeDefined();
    expect(response).toContain('says hello back to');
  });

  it('carries a trace across kernels', async () => {
    await runTestVats(kernel1, makeSenderSubclusterConfig('Sender1'));
    const senderRootRef = kernelStore1.getRootObject('v1' as VatId) as KRef;
    const { ocapURL } = (await runTestVats(
      kernel2,
      makeReceiverSubclusterConfig('Receiver2'),
    )) as BootstrapResult;

    await kernel1.queueMessage(
      senderRootRef,
      'sendMessage',
      [ocapURL, 'hello', ['RemoteSender from Kernel1']],
      { trace: {} },
    );

    const sent = (
      await kernel1.exportAccountabilityRecords({ kind: 'delivery' })
    ).payload.records as DeliveryRecord[];
    const toPeer = sent.find((record) => record.targetEndpoint.startsWith('r'));
    expect(toPeer).toStrictEqual(
      expect.objectContaining({ method: 'hello', traceId: sent[0]?.traceId }),
    );
    const received = (
      await kernel2.exportAccountabilityRecords({
        trace: toPeer?.traceId as string,
      })
    ).payload.records as DeliveryRecord[];
    expect(received).toStrictEqual([
      expect.objectContaining({
        kind: 'delivery',
        method: 'hello',
        hop: toPeer?.hop,
        sender: expect.stringMatching(/^r/u),
      }),
      expect.objectContaining({
        kind: 'resolution',
        hop: (toPeer?.hop ?? 0) + 1,
      }),
    ]);
  });

  it('sends a chain of custody with a tracked object, kernel to kernel', async () => {
    const kernelDatabase3 = await makeSQLKernelDatabase({
      dbFilename: ':memory:',
    });
    const kernel3 = await makeTestKernel(
      'kernel3',
      kernelDatabase3,
      directNetwork,
      true,
      'kernel3-peer',
      '03',
    );
    const peerIdOf = (kernelDatabase: KernelDatabase): string =>
      makeKernelStore(kernelDatabase).getRemoteIdentityValueRequired('peerId');
    const launch = async (
      kernel: Kernel,
      services: string[],
    ): Promise<{ root: KRef; vatId: VatId }> => {
      const { subclusterId, vatRootKrefs } = await kernel.launchSubcluster({
        bootstrap: 'root',
        forceReset: true,
        services: ['accountability', ...services],
        vats: {
          root: {
            bundleSpec: getBundleSpec('accountability-vat'),
            parameters: {},
          },
        },
      });
      return {
        root: vatRootKrefs.root as KRef,
        vatId: kernel.getSubclusterVats(subclusterId)[0] as VatId,
      };
    };
    const call = async (
      kernel: Kernel,
      target: KRef,
      method: string,
      args: unknown[] = [],
    ): Promise<unknown> =>
      kunser(await kernel.queueMessage(target, method, args));

    const first = await launch(kernel1, ['ocapURLRedemptionService']);
    const second = await launch(kernel2, [
      'ocapURLIssuerService',
      'ocapURLRedemptionService',
    ]);
    const third = await launch(kernel3, ['ocapURLIssuerService']);
    const secondURL = await call(kernel2, second.root, 'issue');
    const thirdURL = await call(kernel3, third.root, 'issue');

    await call(kernel1, first.root, 'track');
    await call(kernel1, first.root, 'handOverTo', [secondURL, 'thing']);
    const chain2 = (await call(kernel2, second.root, 'chain')) as Chain;
    expect(chain2).toStrictEqual({
      kref: expect.stringMatching(/^ko\d+$/u),
      owner: expect.stringMatching(/^r\d+$/u),
      hops: [
        {
          endpoint: second.vatId,
          parties: [],
          acquisitions: [
            expect.objectContaining({
              kind: 'introduction',
              sender: chain2.owner,
              via: 'message',
            }),
          ],
        },
        { endpoint: chain2.owner, parties: [], acquisitions: [] },
      ],
      segments: [
        {
          payload: {
            kind: 'segment',
            ref: expect.stringMatching(/^ro\+\d+$/u),
            kref: expect.stringMatching(/^ko\d+$/u),
            owner: first.vatId,
            hops: [{ endpoint: first.vatId, parties: [], acquisitions: [] }],
          },
          signer: peerIdOf(kernelDatabase1),
          incarnationId: expect.any(String),
          signature: expect.any(String),
        },
      ],
    });

    await call(kernel2, second.root, 'trackHeld');
    await call(kernel2, second.root, 'handOverTo', [thirdURL, 'held']);
    const chain3 = (await call(kernel3, third.root, 'chain')) as Chain;
    expect(chain3.segments).toStrictEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          owner: chain2.owner,
          from: peerIdOf(kernelDatabase1),
          hops: [
            expect.objectContaining({ endpoint: second.vatId }),
            { endpoint: chain2.owner, parties: [], acquisitions: [] },
          ],
        }),
        signer: peerIdOf(kernelDatabase2),
      }),
      chain2.segments[0],
    ]);
    expect(
      await Promise.all(chain3.segments.map(verifyKernelSignature)),
    ).toStrictEqual([true, true]);
    await kernel3.stop();
  });

  it('revokes a cross-kernel object held by a remote peer', async () => {
    // step 1: kernel A exports a revocable target and an unrelated bystander
    const { targetURL, bystanderURL } = (await runTestVats(kernel1, {
      bootstrap: 'target',
      forceReset: true,
      services: ['ocapURLIssuerService'],
      vats: {
        target: {
          bundleSpec: getBundleSpec('revocation-target-vat'),
          parameters: { name: 'Target' },
        },
      },
    })) as { targetURL: string; bystanderURL: string };

    // Obtain the kernel-level KRef so we can later revoke it via the public API
    const targetRootRef = kernelStore1.getRootObject('v1' as VatId) as KRef;
    const targetCapdata = await kernel1.queueMessage(
      targetRootRef,
      'getTarget',
      [],
    );
    const targetKRef = targetCapdata.slots[0] as KRef;

    // kernel B: set up a vat that can invoke objects via ocap URL redemption
    const kernelStore2 = makeKernelStore(kernelDatabase2);
    await runTestVats(kernel2, {
      bootstrap: 'sender',
      forceReset: true,
      services: ['ocapURLRedemptionService'],
      vats: {
        sender: {
          bundleSpec: getBundleSpec('remote-sender-vat'),
          parameters: { name: 'Sender' },
        },
      },
    });
    const senderRootRef = kernelStore2.getRootObject('v1' as VatId) as KRef;

    // step 2: B can invoke the target before revocation
    const beforeResult = await kernel2.queueMessage(
      senderRootRef,
      'sendMessage',
      [targetURL, 'ping', []],
    );
    expect(kunser(beforeResult)).toContain('pong from Target target');

    // step 3: revoke the target on A through the public API
    await kernel1.revoke(targetKRef);

    // step 4: B's next invocation fails
    await expect(
      kernel2.queueMessage(senderRootRef, 'sendMessage', [
        targetURL,
        'ping',
        [],
      ]),
    ).rejects.toThrow('OBJECT_REVOKED');

    // step 5: the bystander object, and B's other references, are unaffected
    const bystanderResult = await kernel2.queueMessage(
      senderRootRef,
      'sendMessage',
      [bystanderURL, 'ping', []],
    );
    expect(kunser(bystanderResult)).toContain('pong from Target bystander');
  });

  it('remote relationships should survive kernel restart', async () => {
    // This test needs file-based databases for persistence across stop/restart.
    // Stop the beforeEach kernels and replace them with file-backed ones.
    const tempDir = await mkdtemp(join(tmpdir(), 'kernel-test-rc-'));
    const dbFile1 = join(tempDir, 'k1.db');
    const dbFile2 = join(tempDir, 'k2.db');
    try {
      await Promise.all([kernel1.stop(), kernel2.stop()]);

      const initDb1 = await makeSQLKernelDatabase({ dbFilename: dbFile1 });
      const localKernelStore1 = makeKernelStore(initDb1);
      let clientKernel = await makeTestKernel(
        'kernel1',
        initDb1,
        directNetwork,
        true,
        'kernel1-peer',
        '01',
      );

      const initDb2 = await makeSQLKernelDatabase({ dbFilename: dbFile2 });
      let serverKernel = await makeTestKernel(
        'kernel2',
        initDb2,
        directNetwork,
        true,
        'kernel2-peer',
        '02',
      );

      // Launch client vat on kernel1
      const clientConfig = makeMaasClientConfig('client1', true);
      await runTestVats(clientKernel, clientConfig);
      const clientRootRef = localKernelStore1.getRootObject(
        'v1' as VatId,
      ) as KRef;

      // Launch server vat on kernel2
      const serverConfig = makeMaasServerConfig('server2', true);
      const serverResult = await runTestVats(serverKernel, serverConfig);

      // The server's ocap URL is its bootstrap result
      const serverURL = serverResult as string;

      expect(typeof serverURL).toBe('string');
      expect(serverURL).toMatch(/^ocap:/u);

      // Configure the client with the server's URL
      const setupResult = await clientKernel.queueMessage(
        clientRootRef,
        'setMaas',
        [serverURL],
      );
      let response = kunser(setupResult);
      expect(response).toBeDefined();
      expect(response).toContain('MaaS service URL set');

      // Tell the client to talk to the server
      let expectedCount = 1;
      const stepResult = await clientKernel.queueMessage(
        clientRootRef,
        'step',
        [],
      );
      response = kunser(stepResult);
      expect(response).toBeDefined();
      expect(response).toContain(`next step: ${expectedCount} `);

      // Kill the server and restart it with a fresh db connection
      await serverKernel.stop();
      serverKernel = await makeTestKernel(
        'kernel2b',
        await makeSQLKernelDatabase({ dbFilename: dbFile2 }),
        directNetwork,
        false,
        'kernel2-peer',
        '02',
      );

      // Tell the client to talk to the server a second time
      expectedCount += 1;
      const stepResult2 = await clientKernel.queueMessage(
        clientRootRef,
        'step',
        [],
      );
      response = kunser(stepResult2);
      expect(response).toBeDefined();
      expect(response).toContain(`next step: ${expectedCount} `);

      // Kill the client and restart it with a fresh db connection
      await clientKernel.stop();
      clientKernel = await makeTestKernel(
        'kernel1b',
        await makeSQLKernelDatabase({ dbFilename: dbFile1 }),
        directNetwork,
        false,
        'kernel1-peer',
        '01',
      );

      // Tell the client to talk to the server a third time
      expectedCount += 1;
      const stepResult3 = await clientKernel.queueMessage(
        clientRootRef,
        'step',
        [],
      );
      response = kunser(stepResult3);
      expect(response).toBeDefined();
      expect(response).toContain(`next step: ${expectedCount} `);

      // Stop the local kernels before the temp dir is cleaned up
      await Promise.all([clientKernel.stop(), serverKernel.stop()]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it.each([
    [
      'notify',
      ({ store, database, remoteId }: QueueOptions) => {
        const kpid = listPromiseCList(database, remoteId).find(
          (kref) => store.getKernelPromise(kref).state !== 'unresolved',
        );
        expect(kpid).toBeDefined();
        store.incrementRefCount(kpid as KRef, 'notify');
        store.enqueueRun({
          type: 'notify',
          endpointId: remoteId,
          kpid: kpid as KRef,
        });
      },
      'notify',
    ],
    [
      'message',
      ({ store, database, remoteId }: QueueOptions) => {
        const target = Object.keys(listObjectCList(database, remoteId)).find(
          (kref) => store.getOwner(kref as KRef) === remoteId,
        );
        expect(target).toBeDefined();
        store.incrementRefCount(target as KRef, 'queue|target');
        store.enqueueRun({
          type: 'send',
          target: target as KRef,
          message: { methargs: kser(['hello', ['again']]), result: null },
          sender: 'kernel',
          cause: 'async',
        });
      },
      'message',
    ],
    [
      'reap',
      ({ store, remoteId }: QueueOptions) => {
        store.scheduleReap(remoteId);
      },
      'bringOutYourDead',
    ],
  ])(
    'takes a %s left queued for a remote at boot, and sends it once remote comms start',
    async (_what, enqueue, delivery) => {
      // A vat can send to a peer, or resolve a promise it subscribed to, and
      // the kernel stop before the crank that delivers it. A reap can wait
      // longer: scheduling one does not wake a parked run loop.
      const tempDir = await mkdtemp(join(tmpdir(), 'kernel-test-rc-boot-'));
      const dbFile = join(tempDir, 'victim.db');
      const { logger } = makeTestLogger();
      try {
        await kernel1.stop();
        const victimDatabase = await makeSQLKernelDatabase({
          dbFilename: dbFile,
        });
        const victimStore = makeKernelStore(victimDatabase);
        const victim = await makeTestKernel(
          'victim',
          victimDatabase,
          directNetwork,
          true,
          'kernel1-peer',
          '01',
        );
        // One exchange, so the victim holds a remote whose c-list has the
        // receiver and a resolved promise: the answer to `hello`.
        await runTestVats(victim, makeSenderSubclusterConfig('Sender'));
        const receiver = (await runTestVats(
          kernel2,
          makeReceiverSubclusterConfig('Receiver'),
        )) as BootstrapResult;
        await victim.queueMessage(
          victimStore.getRootObject('v1' as VatId) as KRef,
          'sendMessage',
          [receiver.ocapURL, 'hello', ['once']],
        );
        await victim.stop();

        const armed = await makeSQLKernelDatabase({ dbFilename: dbFile });
        const armedStore = makeKernelStore(armed);
        const remoteId = getOnlyRemoteId(armedStore);
        const { peerId: receiverPeerId } = armedStore.getRemoteInfo(remoteId);
        const queuedAt =
          (armedStore.getRemoteSeqState(remoteId)?.nextSendSeq ?? 0) + 1;
        // Nothing else waits, so the first boot's first crank takes the item.
        expect({
          runQueue: armedStore.runQueueLength(),
          gcActions: armedStore.getGCActions().size,
          reaps: JSON.parse(armed.kernelKVStore.get('reapQueue') ?? '[]'),
        }).toStrictEqual({ runQueue: 0, gcActions: 0, reaps: [] });
        enqueue({ store: armedStore, database: armed, remoteId });
        armed.close();

        // No `initRemoteComms`, so what the first boot delivers stays in the
        // remote's queue, and the second boot finds it there.
        const boots = [];
        for (const boot of [1, 2]) {
          const rebooted = await makeKernel(
            await makeSQLKernelDatabase({ dbFilename: dbFile }),
            false,
            logger.subLogger({ tags: [`victim-boot${boot}`] }),
            undefined,
            directNetwork.createPlatformServices('kernel1-peer'),
            '01',
          );
          // So a throw in the crank's `afterCommit` has killed the loop by now.
          await waitUntilQuiescent();
          const { runLoop } = await rebooted.getStatus();
          await rebooted.stop();
          const booted = await makeSQLKernelDatabase({ dbFilename: dbFile });
          const bootedStore = makeKernelStore(booted);
          const lastSeq = bootedStore.getRemoteSeqState(remoteId)?.nextSendSeq;
          const queuedMessage = bootedStore.getPendingMessage(
            remoteId,
            queuedAt,
          );
          booted.close();
          boots.push({
            runLoop,
            lastSeq,
            queued:
              queuedMessage === undefined
                ? undefined
                : JSON.parse(queuedMessage).params[0],
          });
        }
        // A third boot that starts remote comms, recording what reaches the
        // receiver's kernel.
        const receiverHandler = directNetwork.peerRegistry.get(receiverPeerId);
        expect(receiverHandler).toBeDefined();
        const received: { seq?: number; params?: unknown[] }[] = [];
        directNetwork.peerRegistry.set(
          receiverPeerId,
          async (from: string, message: string) => {
            received.push(JSON.parse(message));
            return (receiverHandler as RemoteMessageHandler)(from, message);
          },
        );
        const withComms = await makeTestKernel(
          'victim-boot3',
          await makeSQLKernelDatabase({ dbFilename: dbFile }),
          directNetwork,
          false,
          'kernel1-peer',
          '01',
        );
        await waitUntilQuiescent();
        await withComms.stop();

        const written = {
          runLoop: { state: 'running' },
          lastSeq: queuedAt,
          queued: delivery,
        };
        expect({
          boots,
          sent: received.find(({ seq }) => seq === queuedAt)?.params?.[0],
        }).toStrictEqual({ boots: [written, written], sent: delivery });
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    },
  );

  it('collects an object on both kernels once the importing kernel lets go', async () => {
    const kernelStore2 = makeKernelStore(kernelDatabase2);
    const { ocapURL } = (await runTestVats(
      kernel1,
      makeGiftImporterConfig(),
    )) as BootstrapResult;
    await runTestVats(kernel2, makeGiftGiverConfig());
    const importerVatId = findVatId(kernel1, 'Importer');
    const importerRoot = kernelStore1.getRootObject(importerVatId) as KRef;
    const giverVatId = findVatId(kernel2, 'Giver');
    const giverRoot = kernelStore2.getRootObject(giverVatId) as KRef;

    const given = await kernel2.queueMessage(giverRoot, 'giveGift', [
      ocapURL,
      'gift',
    ]);
    expect(kunser(given)).toBe('stored');

    const giverOnImporter = getOnlyRemoteId(kernelStore1);
    const importerOnGiver = getOnlyRemoteId(kernelStore2);
    const importerSide = (): Record<string, string> =>
      listObjectCList(kernelDatabase1, giverOnImporter);
    const giverSide = (): Record<string, string> =>
      listObjectCList(kernelDatabase2, importerOnGiver);
    const krefsIn = (entries: Record<string, string>): KRef[] =>
      Object.keys(entries).filter((key) => key.startsWith('ko')) as KRef[];
    const giftOnImporter = krefsIn(importerSide()).find(
      (kref) => kref !== importerRoot,
    ) as KRef;
    const giftOnGiver = krefsIn(giverSide()).find(
      (kref) => kernelStore2.getOwner(kref) === giverVatId,
    ) as KRef;
    const importerRootOnGiver = krefsIn(giverSide()).find(
      (kref) => kref !== giftOnGiver,
    ) as KRef;

    // Each side numbers both objects 1, with opposite signs, so a ref sent
    // unflipped names the other object.
    expect({ importer: importerSide(), giver: giverSide() }).toStrictEqual({
      importer: {
        [importerRoot]: 'R ro-1',
        'ro-1': importerRoot,
        [giftOnImporter]: 'R ro+1',
        'ro+1': giftOnImporter,
      },
      giver: {
        [importerRootOnGiver]: 'R ro+1',
        'ro+1': importerRootOnGiver,
        [giftOnGiver]: 'R ro-1',
        'ro-1': giftOnGiver,
      },
    });

    // Held weakly, the gift is dropped but still recognized, so its retirement
    // has to start at the giver and reach kernel1 as a remote importer.
    await kernel1.queueMessage(importerRoot, 'makeWeak', ['gift']);
    await pokeUntil({
      isDone: () =>
        !kernelStore2.getReachableFlag(importerOnGiver, giftOnGiver),
      poke: async () => {
        await kernel1.reapVats((vatId) => vatId === importerVatId);
        await kernel1.queueMessage(importerRoot, 'noop', []);
      },
    });

    expect({ importer: importerSide(), giver: giverSide() }).toStrictEqual({
      importer: {
        [importerRoot]: 'R ro-1',
        'ro-1': importerRoot,
        [giftOnImporter]: '_ ro+1',
        'ro+1': giftOnImporter,
      },
      giver: {
        [importerRootOnGiver]: 'R ro+1',
        'ro+1': importerRootOnGiver,
        [giftOnGiver]: '_ ro-1',
        'ro-1': giftOnGiver,
      },
    });

    await pokeUntil({
      isDone: () => !kernelStore1.kernelRefExists(giftOnImporter),
      poke: async () => {
        await kernel2.reapVats((vatId) => vatId === giverVatId);
        await kernel2.queueMessage(giverRoot, 'noop', []);
        await kernel1.queueMessage(importerRoot, 'noop', []);
      },
    });

    expect({
      importer: importerSide(),
      giver: giverSide(),
      giftOnImporter: kernelStore1.kernelRefExists(giftOnImporter),
      giftInImporterVat: kernelStore1.hasCListEntry(
        importerVatId,
        giftOnImporter,
      ),
      giftOnGiver: kernelStore2.kernelRefExists(giftOnGiver),
    }).toStrictEqual({
      importer: { [importerRoot]: 'R ro-1', 'ro-1': importerRoot },
      giver: { [importerRootOnGiver]: 'R ro+1', 'ro+1': importerRootOnGiver },
      giftOnImporter: false,
      giftInImporterVat: false,
      giftOnGiver: false,
    });
  }, 60_000);
});

/**
 * Poke until a condition holds, at most 20 times. How many rounds GC takes is
 * not fixed: a vat reports a drop only once its engine has collected the
 * object, and a GC message leaves a kernel only once the crank deciding it
 * commits.
 *
 * @param options - Options bag.
 * @param options.isDone - The condition.
 * @param options.poke - Starts one more round of work.
 */
async function pokeUntil({
  isDone,
  poke,
}: {
  isDone: () => boolean;
  poke: () => Promise<void>;
}): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (isDone()) {
      return;
    }
    await poke();
    await waitUntilQuiescent(100);
  }
  if (!isDone()) {
    throw new Error('Condition still false after 20 pokes');
  }
}

/**
 * List a remote's c-list entries for objects, both ways, as stored: each kref
 * maps to its reachable flag (`R` or `_`) and the remote's ref for it, and each
 * ref maps back to its kref. Promises are left out, since a settled one stays
 * in the c-list.
 *
 * @param kernelDatabase - The kernel's database.
 * @param remoteId - The remote.
 * @returns The entries, by key.
 */
function listObjectCList(
  kernelDatabase: KernelDatabase,
  remoteId: string,
): Record<string, string> {
  const { kernelKVStore } = kernelDatabase;
  const cListPrefix = `${remoteId}.c.`;
  const entries: Record<string, string> = {};
  for (const refPrefix of ['ko', 'ro']) {
    const prefix = `${cListPrefix}${refPrefix}`;
    let key = kernelKVStore.getNextKey(prefix);
    // oxlint-disable-next-line no-unmodified-loop-condition -- the condition reads key, which the loop advances
    while (key?.startsWith(prefix)) {
      entries[key.slice(cListPrefix.length)] = kernelKVStore.getRequired(key);
      key = kernelKVStore.getNextKey(key);
    }
  }
  return entries;
}

type QueueOptions = {
  store: KernelStore;
  database: KernelDatabase;
  remoteId: ReturnType<typeof getOnlyRemoteId>;
};

/**
 * List the promises in a remote's c-list.
 *
 * @param kernelDatabase - The kernel's database.
 * @param remoteId - The remote.
 * @returns The krefs of the promises.
 */
function listPromiseCList(
  kernelDatabase: KernelDatabase,
  remoteId: string,
): KRef[] {
  const { kernelKVStore } = kernelDatabase;
  const prefix = `${remoteId}.c.kp`;
  const krefs: KRef[] = [];
  let key = kernelKVStore.getNextKey(prefix);
  // oxlint-disable-next-line no-unmodified-loop-condition -- the condition reads key, which the loop advances
  while (key?.startsWith(prefix)) {
    krefs.push(key.slice(`${remoteId}.c.`.length) as KRef);
    key = kernelKVStore.getNextKey(key);
  }
  return krefs;
}

/**
 * Get the ID of the one remote a kernel knows about.
 *
 * @param kernelStore - The kernel's store.
 * @returns The remote's ID.
 */
function getOnlyRemoteId(kernelStore: KernelStore) {
  const remoteIds = kernelStore.getRemoteIDs();
  const [remoteId] = remoteIds;
  if (remoteIds.length !== 1 || remoteId === undefined) {
    throw Error(`expected one remote, found ${remoteIds.length}`);
  }
  return remoteId;
}

/**
 * Find a vat by the name in its config.
 *
 * @param kernel - The kernel running it.
 * @param name - The vat's name.
 * @returns The vat's ID.
 */
function findVatId(kernel: Kernel, name: string): VatId {
  const vatId = kernel
    .getVats()
    .find((row) => row.config.parameters?.name === name)?.id;
  if (vatId === undefined) {
    throw Error(`no vat named ${name}`);
  }
  return vatId;
}

/**
 * Create a subcluster configuration whose bootstrap vat issues an ocap URL for
 * an importer vat.
 *
 * @returns Cluster configuration for the importing kernel.
 */
function makeGiftImporterConfig(): ClusterConfig {
  return {
    bootstrap: 'issuer',
    forceReset: true,
    services: ['ocapURLIssuerService'],
    vats: {
      issuer: {
        bundleSpec: getBundleSpec('remote-sender-vat'),
        parameters: { name: 'Issuer' },
      },
      receiver: {
        bundleSpec: getBundleSpec('importer-vat'),
        parameters: { name: 'Importer' },
      },
    },
  };
}

/**
 * Create a subcluster configuration for a vat that gives objects to vats on
 * other kernels.
 *
 * @returns Cluster configuration for the giving kernel.
 */
function makeGiftGiverConfig(): ClusterConfig {
  return {
    bootstrap: 'giver',
    forceReset: true,
    services: ['ocapURLRedemptionService'],
    vats: {
      giver: {
        bundleSpec: getBundleSpec('remote-gift-vat'),
        parameters: { name: 'Giver' },
      },
    },
  };
}

/**
 * Create a test subcluster configuration for a MaaS server vat.
 *
 * @param name - The name of the vat.
 * @param forceReset - True if cluster should reset on start
 * @returns Cluster configuration to run a MaaS server.
 */
function makeMaasServerConfig(
  name: string,
  forceReset: boolean,
): ClusterConfig {
  return {
    bootstrap: 'maasServer',
    forceReset,
    services: ['ocapURLIssuerService'],
    vats: {
      maasServer: {
        bundleSpec: getBundleSpec('monotonous-vat'),
        parameters: {
          name,
        },
      },
    },
  };
}

/**
 * Create a test subcluster configuration for a MaaS client vat.
 *
 * @param name - The name of the vat.
 * @param forceReset - True if cluster should reset on start
 * @returns Cluster configuration to run a MaaS client.
 */
function makeMaasClientConfig(
  name: string,
  forceReset: boolean,
): ClusterConfig {
  return {
    bootstrap: 'maasClient',
    forceReset,
    services: ['ocapURLRedemptionService'],
    vats: {
      maasClient: {
        bundleSpec: getBundleSpec('stepper-upper-vat'),
        parameters: {
          name,
        },
      },
    },
  };
}
