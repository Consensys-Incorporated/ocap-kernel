import type { VatOneResolution } from '@agoric/swingset-liveslots';
import { Logger } from '@consensys/logger';
import { makeAbortSignalMock } from '@ocap/repo-tools/test-utils';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { RemoteHandle } from './RemoteHandle.ts';
import { asKRef, asRRef, asRemoteId, asVatId } from '../../../test/branded.ts';
import { createMockRemotesFactory } from '../../../test/remotes-mocks.ts';
import { makeMapKernelDatabase } from '../../../test/storage.ts';
import { seedIdentity } from '../../../test/identity.ts';
import type { Segment } from '../../accountability/segments.ts';
import { makeKernelSigner } from '../../accountability/signing.ts';
import type { KernelSigner } from '../../accountability/signing.ts';
import type { TraceContext } from '../../accountability/types.ts';
import type { KernelQueue } from '../../KernelQueue.ts';
import { makeKernelStore } from '../../store/index.ts';
import type { KernelStore } from '../../store/index.ts';
import type {
  CrankResult,
  ERef,
  EndpointMessage,
  KRef,
  RRef,
} from '../../types.ts';
import type { RemoteComms } from '../types.ts';

let mockKernelStore: KernelStore;
let mockRemoteComms: RemoteComms;
let mockKernelQueue: KernelQueue;
const mockRemoteId = asRemoteId('r0');
const mockRemotePeerId = 'remotePeerId';
const traceId = 'a'.repeat(32);

/**
 * A segment as it would go on the wire, unsigned.
 *
 * @returns The segment.
 */
const segment = (): Segment =>
  ({
    payload: {
      kind: 'segment',
      ref: 'ro-5',
      kref: 'ko1',
      owner: 'v1',
      hops: [],
    },
    signer: 'peer',
    incarnationId: 'inc',
    signature: 'sig',
  }) as unknown as Segment;
let mockFactory: ReturnType<typeof createMockRemotesFactory>;

/**
 * Fabricate a mock remote for testing purposes
 *
 * @param logger - A logger, if you care.
 *
 * @returns a new RemoteHandle suitable for use in testing.
 */
export function makeRemote(logger?: Logger): RemoteHandle {
  return RemoteHandle.make({
    remoteId: mockRemoteId,
    peerId: mockRemotePeerId,
    kernelStore: mockKernelStore,
    kernelQueue: mockKernelQueue,
    remoteComms: mockRemoteComms,
    logger,
  });
}

/**
 * Make a handle the way the kernel restores one at boot, before remote comms
 * start.
 *
 * @returns The handle.
 */
function makeRestoredRemote(): RemoteHandle {
  return RemoteHandle.make({
    remoteId: mockRemoteId,
    peerId: mockRemotePeerId,
    kernelStore: mockKernelStore,
    kernelQueue: mockKernelQueue,
  });
}

/**
 * Take a message off the wire and run the crank it queues, the way the kernel's
 * message handler and the run loop do between them. A message that queues
 * nothing — a standalone acknowledgement — is handled entirely by the first
 * step.
 *
 * @param remote - The handle receiving it.
 * @param message - The message, as it arrived.
 */
async function receiveAndRunCrank(
  remote: RemoteHandle,
  message: string,
): Promise<void> {
  const { calls } = vi.mocked(mockKernelQueue.acceptRemoteInbound).mock;
  const queuedBefore = calls.length;
  remote.receiveFromPeer(message);
  if (calls.length === queuedBefore) {
    return;
  }
  const result = await remote.deliverInbound(message);
  await result.afterCommit?.();
}

/**
 * Make a delivery and run the post-commit work with it, the way the run loop
 * does. A delivery only writes its message down; the send waits for the commit.
 *
 * @param delivery - The delivery to make.
 * @returns Its crank result.
 */
async function deliverAndCommit(
  delivery: Promise<CrankResult>,
): Promise<CrankResult> {
  const result = await delivery;
  await result.afterCommit?.();
  await drainSends();
  return result;
}

/**
 * Let the outbound chain run to a standstill. Every send waits on the one
 * before it, and the run loop does not wait for any of them, so they are still
 * in flight when the post-commit work returns.
 */
async function drainSends(): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    await Promise.resolve();
  }
}

/**
 * What went to the peer, in the order it went.
 *
 * @returns One payload per send.
 */
function sentStrings(): string[] {
  return vi
    .mocked(mockRemoteComms.sendRemoteMessage)
    .mock.calls.map(([, messageString]) => messageString);
}

describe('RemoteHandle', () => {
  beforeEach(() => {
    mockFactory = createMockRemotesFactory({
      remoteId: mockRemoteId,
      remotePeerId: mockRemotePeerId,
    });

    const mocks = mockFactory.makeRemoteHandleMocks();
    mockKernelStore = mocks.kernelStore;
    mockKernelQueue = mocks.kernelQueue;
    mockRemoteComms = mocks.remoteComms;

    // Override specific mock behaviors for this test
    const mockRedeemLocalOcapURL = vi.fn();
    mockRedeemLocalOcapURL.mockReturnValue('ko100');
    mockRemoteComms.redeemLocalOcapURL = mockRedeemLocalOcapURL;
    mockRemoteComms.getPeerId = () => 'myPeerId';
  });

  it('deliverMessage calls sendRemoteMessage with correct delivery message', async () => {
    const remote = makeRemote();
    const target = asRRef('ro+1');
    const message: EndpointMessage = {
      methargs: { body: '["method",["arg1","arg2"]]', slots: [] },
      result: asRRef('rp-2'),
    };
    const crankResult = await deliverAndCommit(
      remote.deliverMessage(target, message),
    );
    expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledWith(
      mockRemotePeerId,
      expect.any(String),
    );
    // Verify the string contains the expected message content
    const sentString = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
      .calls[0]![1];
    const parsed = JSON.parse(sentString);
    expect(parsed.seq).toBe(1);
    expect(parsed.method).toBe('deliver');
    expect(parsed.params).toStrictEqual(['message', target, message]);
    expect(crankResult).toStrictEqual({
      didDelivery: remote.remoteId,
      afterCommit: expect.any(Function),
    });
  });

  it.each([
    [
      'message',
      async (remote: RemoteHandle, trace: TraceContext) =>
        remote.deliverMessage(
          asRRef('ro+1'),
          { methargs: { body: '', slots: [] } },
          { trace },
        ),
    ],
    [
      'notify',
      async (remote: RemoteHandle, trace: TraceContext) =>
        remote.deliverNotify([['rp-1', false, { body: '1', slots: [] }]], {
          traces: { [asRRef('rp-1')]: trace },
        }),
    ],
  ])(
    'puts the trace a %s delivery is on in the envelope',
    async (_what, deliver) => {
      const remote = makeRemote();
      const trace = { id: traceId, hop: 2, hopLimit: 8 };
      await deliverAndCommit(deliver(remote, trace));
      const sentString = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
        .calls[0]![1];
      expect(JSON.parse(sentString).trace).toStrictEqual(trace);
    },
  );

  it('sends a notify as one command per run of resolutions on a trace and hop', async () => {
    const remote = makeRemote();
    const trace = { id: traceId, hop: 2, hopLimit: 8 };
    const nextHop = { ...trace, hop: 3 };
    const value = { body: '1', slots: [] };
    const resolutions: VatOneResolution[] = [
      ['rp-1', false, value],
      ['rp-2', false, value],
      ['rp-3', false, value],
      ['rp-4', false, value],
    ];
    await deliverAndCommit(
      remote.deliverNotify(resolutions, {
        traces: {
          [asRRef('rp-1')]: trace,
          [asRRef('rp-2')]: trace,
          [asRRef('rp-3')]: nextHop,
        },
      }),
    );
    const sent = vi
      .mocked(mockRemoteComms.sendRemoteMessage)
      .mock.calls.map(([, message]) => JSON.parse(message));
    expect(sent).toStrictEqual([
      {
        seq: 1,
        method: 'deliver',
        params: ['notify', resolutions.slice(0, 2)],
        trace,
      },
      {
        seq: 2,
        method: 'deliver',
        params: ['notify', resolutions.slice(2, 3)],
        trace: nextHop,
      },
      { seq: 3, method: 'deliver', params: ['notify', resolutions.slice(3)] },
    ]);
  });

  it('puts the segments a delivery carries in the command', async () => {
    const remote = makeRemote();
    const segments = { [asRRef('ro-5')]: [segment()] };
    await deliverAndCommit(
      remote.deliverMessage(
        asRRef('ro+1'),
        { methargs: { body: '["method",[]]', slots: [asRRef('ro-5')] } },
        { segments },
      ),
    );
    expect(JSON.parse(sentStrings()[0] as string).segments).toStrictEqual(
      segments,
    );
  });

  it("sends each object's segments with the first run of resolutions that carries it", async () => {
    const remote = makeRemote();
    const trace = { id: traceId, hop: 2, hopLimit: 8 };
    const segments = {
      [asRRef('ro-5')]: [segment()],
      [asRRef('ro-6')]: [segment()],
    };
    await deliverAndCommit(
      remote.deliverNotify(
        [
          [asRRef('rp-1'), false, { body: '#"$0"', slots: [asRRef('ro-5')] }],
          [
            asRRef('rp-2'),
            false,
            { body: '#["$0","$1"]', slots: [asRRef('ro-5'), asRRef('ro-6')] },
          ],
        ],
        { traces: { [asRRef('rp-2')]: trace }, segments },
      ),
    );
    expect(
      sentStrings().map((sent) => JSON.parse(sent).segments),
    ).toStrictEqual([
      { [asRRef('ro-5')]: segments[asRRef('ro-5')] },
      { [asRRef('ro-6')]: segments[asRRef('ro-6')] },
    ]);
  });

  it('writes the delivery down before the crank commits, and sends it after', async () => {
    const remote = makeRemote();

    const { afterCommit } = await remote.deliverMessage(asRRef('ro+1'), {
      methargs: { body: '["m",[]]', slots: [] },
    } as EndpointMessage);

    // Persisted inside the crank, so a rollback takes it back with everything
    // else the crank did.
    expect(mockKernelStore.getPendingMessage(mockRemoteId, 1)).toBeDefined();
    expect(mockRemoteComms.sendRemoteMessage).not.toHaveBeenCalled();

    await afterCommit?.();

    expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledOnce();
  });

  // `afterCommit` runs after the crank's transaction has been released, so a
  // write from it would autocommit on its own. Enforced rather than asserted
  // in prose. The send is made to fail, because the transport's failure
  // handling is the one part of transmitting that writes — the guard is armed
  // only for `afterCommit`'s own execution, which is the extent the contract
  // covers, and that handling runs detached from it.
  it('writes nothing to the store from afterCommit', async () => {
    const database = makeMapKernelDatabase();
    const underlying = database.kernelKVStore;
    let refuseWrites = false;
    const refuse = (what: string, key: string): void => {
      if (refuseWrites) {
        throw Error(`afterCommit wrote the kernel store: ${what} ${key}`);
      }
    };
    const kernelStore = makeKernelStore({
      ...database,
      kernelKVStore: {
        ...underlying,
        set: (key: string, value: string) => {
          refuse('set', key);
          underlying.set(key, value);
        },
        delete: (key: string) => {
          refuse('delete', key);
          underlying.delete(key);
        },
      },
    });
    const remote = RemoteHandle.make({
      remoteId: mockRemoteId,
      peerId: mockRemotePeerId,
      kernelStore,
      kernelQueue: mockKernelQueue,
      remoteComms: mockRemoteComms,
    });
    kernelStore.initEndpoint(remote.remoteId);
    vi.spyOn(mockRemoteComms, 'sendRemoteMessage').mockRejectedValue(
      new Error('network is down'),
    );

    const { afterCommit } = await remote.deliverBringOutYourDead();
    refuseWrites = true;

    await afterCommit?.();
    refuseWrites = false;

    expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledOnce();
  });

  it('deliverNotify calls sendRemoteMessage with correct delivery message', async () => {
    const remote = makeRemote();
    const resolutions: VatOneResolution[] = [
      ['rp-3', false, { body: '"resolved value"', slots: [] }],
    ];

    const crankResult = await deliverAndCommit(
      remote.deliverNotify(resolutions),
    );
    expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledWith(
      mockRemotePeerId,
      expect.any(String),
    );
    const sentString = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
      .calls[0]![1];
    const parsed = JSON.parse(sentString);
    expect(parsed.seq).toBe(1);
    expect(parsed.method).toBe('deliver');
    expect(parsed.params).toStrictEqual(['notify', resolutions]);
    expect(crankResult).toStrictEqual({
      didDelivery: remote.remoteId,
      afterCommit: expect.any(Function),
    });
  });

  it('deliverDropExports calls sendRemoteMessage with correct delivery message', async () => {
    const remote = makeRemote();
    const rrefs: RRef[] = [asRRef('ro+4'), asRRef('ro+5')];

    const crankResult = await deliverAndCommit(
      remote.deliverDropExports(rrefs),
    );
    expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledWith(
      mockRemotePeerId,
      expect.any(String),
    );
    const sentString = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
      .calls[0]![1];
    const parsed = JSON.parse(sentString);
    expect(parsed.seq).toBe(1);
    expect(parsed.method).toBe('deliver');
    expect(parsed.params).toStrictEqual(['dropExports', rrefs]);
    expect(crankResult).toStrictEqual({
      didDelivery: remote.remoteId,
      afterCommit: expect.any(Function),
    });
  });

  it('deliverRetireExports calls sendRemoteMessage with correct delivery message', async () => {
    const remote = makeRemote();
    const rrefs: RRef[] = [asRRef('ro+4'), asRRef('ro+5')];

    const crankResult = await deliverAndCommit(
      remote.deliverRetireExports(rrefs),
    );
    expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledWith(
      mockRemotePeerId,
      expect.any(String),
    );
    const sentString = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
      .calls[0]![1];
    const parsed = JSON.parse(sentString);
    expect(parsed.seq).toBe(1);
    expect(parsed.method).toBe('deliver');
    expect(parsed.params).toStrictEqual(['retireExports', rrefs]);
    expect(crankResult).toStrictEqual({
      didDelivery: remote.remoteId,
      afterCommit: expect.any(Function),
    });
  });

  it('deliverRetireImports calls sendRemoteMessage with correct delivery message', async () => {
    const remote = makeRemote();
    const rrefs: RRef[] = [asRRef('ro+4'), asRRef('ro+5')];

    const crankResult = await deliverAndCommit(
      remote.deliverRetireImports(rrefs),
    );
    expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledWith(
      mockRemotePeerId,
      expect.any(String),
    );
    const sentString = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
      .calls[0]![1];
    const parsed = JSON.parse(sentString);
    expect(parsed.seq).toBe(1);
    expect(parsed.method).toBe('deliver');
    expect(parsed.params).toStrictEqual(['retireImports', rrefs]);
    expect(crankResult).toStrictEqual({
      didDelivery: remote.remoteId,
      afterCommit: expect.any(Function),
    });
  });

  it.each([
    'deliverNotify',
    'deliverDropExports',
    'deliverRetireExports',
    'deliverRetireImports',
  ] as const)('%s goes past the pending queue capacity', async (method) => {
    const remote = makeRemote();
    for (let i = 0; i < 200; i += 1) {
      await remote.deliverNotify([]);
    }
    await expect(
      remote.deliverMessage(asRRef('ro+1'), {
        methargs: { body: '["m",[]]', slots: [] },
      } as EndpointMessage),
    ).rejects.toThrow('pending queue at capacity');

    expect(await remote[method]([])).toStrictEqual({
      didDelivery: remote.remoteId,
      afterCommit: expect.any(Function),
    });
  });

  describe('bringOutYourDead', () => {
    it('sends BOYD delivery to remote when locally triggered', async () => {
      const remote = makeRemote();

      const crankResult = await deliverAndCommit(
        remote.deliverBringOutYourDead(),
      );
      expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledWith(
        mockRemotePeerId,
        expect.any(String),
      );
      const sentString = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
        .calls[0]![1];
      const parsed = JSON.parse(sentString);
      expect(parsed).toStrictEqual({
        seq: 1,
        method: 'deliver',
        params: ['bringOutYourDead'],
      });
      expect(crankResult).toStrictEqual({
        didDelivery: remote.remoteId,
        afterCommit: expect.any(Function),
      });
    });

    // No transport, so a full queue arms no real ACK timer.
    it.each([
      [
        'an inherited queue',
        async () => {
          mockKernelStore.setRemoteStartSeq(mockRemoteId, 1);
          mockKernelStore.setRemoteNextSendSeq(mockRemoteId, 200);
          for (let seq = 1; seq <= 200; seq += 1) {
            mockKernelStore.setPendingMessage(
              mockRemoteId,
              seq,
              `message ${seq}`,
            );
          }
          return makeRestoredRemote();
        },
      ],
      [
        'deliveries made before a transport',
        async () => {
          const remote = makeRestoredRemote();
          for (let i = 0; i < 200; i += 1) {
            await deliverAndCommit(remote.deliverNotify([]));
          }
          return remote;
        },
      ],
    ])('skips a BOYD when %s fills the pending queue', async (_fill, fill) => {
      const remote = await fill();

      const crankResult = await deliverAndCommit(
        remote.deliverBringOutYourDead(),
      );

      expect({
        crankResult,
        written: mockKernelStore.getPendingMessage(mockRemoteId, 201),
      }).toStrictEqual({
        crankResult: { didDelivery: remote.remoteId },
        written: undefined,
      });
    });

    it('handles incoming BOYD by scheduling reap', async () => {
      const remote = makeRemote();

      const delivery = JSON.stringify({
        seq: 1,
        method: 'deliver',
        params: ['bringOutYourDead'],
      });
      await receiveAndRunCrank(remote, delivery);

      // Verify reap was scheduled by checking the reap queue
      expect(mockKernelStore.nextReapAction()).toStrictEqual({
        type: 'bringOutYourDead',
        endpointId: remote.remoteId,
      });
    });

    it('lets the queue refuse an arrival for a dead run loop', () => {
      const remote = makeRemote();
      const failure = new Error('Kernel run loop died; cannot accept it');
      vi.mocked(mockKernelQueue.acceptRemoteInbound).mockImplementation(() => {
        throw failure;
      });

      expect(() =>
        remote.receiveFromPeer(
          JSON.stringify({
            seq: 1,
            method: 'deliver',
            params: ['bringOutYourDead'],
          }),
        ),
      ).toThrow(failure);
    });

    it('hands the queue the sender and the highest seq committed', async () => {
      const remote = makeRemote();
      const notify = (seq: number): string =>
        JSON.stringify({ seq, method: 'deliver', params: ['notify', []] });
      await receiveAndRunCrank(remote, notify(1));

      remote.receiveFromPeer(notify(2));

      expect(mockKernelQueue.acceptRemoteInbound).toHaveBeenLastCalledWith({
        remoteId: mockRemoteId,
        peerId: mockRemotePeerId,
        seq: 2,
        message: notify(2),
        highestReceivedSeq: 1,
      });
    });

    it('warns of an arrival the queue refuses', () => {
      const logger = new Logger('test');
      const warn = vi.spyOn(logger, 'warn');
      const remote = makeRemote(logger);
      vi.mocked(mockKernelQueue.acceptRemoteInbound).mockReturnValueOnce(false);

      remote.receiveFromPeer(
        JSON.stringify({ seq: 7, method: 'deliver', params: ['notify', []] }),
      );

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('refused message seq=7'),
      );
    });

    it('does not send BOYD back when remotely triggered (ping-pong prevention)', async () => {
      const remote = makeRemote();

      // Receive BOYD from remote
      await receiveAndRunCrank(
        remote,
        JSON.stringify({
          seq: 1,
          method: 'deliver',
          params: ['bringOutYourDead'],
        }),
      );

      // Now local kernel calls deliverBringOutYourDead - should NOT send back
      const crankResult = await deliverAndCommit(
        remote.deliverBringOutYourDead(),
      );
      expect(mockRemoteComms.sendRemoteMessage).not.toHaveBeenCalled();
      expect(crankResult).toStrictEqual({ didDelivery: remote.remoteId });
    });

    it('clears flag after skipping echo (next local BOYD sends normally)', async () => {
      const remote = makeRemote();

      // Receive BOYD from remote
      await receiveAndRunCrank(
        remote,
        JSON.stringify({
          seq: 1,
          method: 'deliver',
          params: ['bringOutYourDead'],
        }),
      );

      // First local BOYD - suppressed
      await deliverAndCommit(remote.deliverBringOutYourDead());
      expect(mockRemoteComms.sendRemoteMessage).not.toHaveBeenCalled();

      // Second local BOYD - should send normally (flag was cleared)
      await deliverAndCommit(remote.deliverBringOutYourDead());
      expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledWith(
        mockRemotePeerId,
        expect.any(String),
      );
      const sentString = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
        .calls[0]![1];
      const parsed = JSON.parse(sentString);
      expect(parsed).toStrictEqual({
        seq: 1,
        ack: 1,
        method: 'deliver',
        params: ['bringOutYourDead'],
      });
    });

    it('tracks correct seq/ack on BOYD messages', async () => {
      const remote = makeRemote();

      // Receive a non-BOYD message to set up ack tracking
      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];
      await receiveAndRunCrank(
        remote,
        JSON.stringify({
          seq: 3,
          method: 'deliver',
          params: ['notify', resolutions],
        }),
      );

      // Send a non-BOYD message first to consume seq 1
      await deliverAndCommit(
        remote.deliverNotify([['rp+1', false, { body: '"value"', slots: [] }]]),
      );

      // Now send BOYD - should get seq 2 with ack 3
      await deliverAndCommit(remote.deliverBringOutYourDead());

      const { calls } = vi.mocked(mockRemoteComms.sendRemoteMessage).mock;
      // Second call is the BOYD (first was the notify)
      const parsed = JSON.parse(calls[1]![1]);
      expect(parsed).toStrictEqual({
        seq: 2,
        ack: 3,
        method: 'deliver',
        params: ['bringOutYourDead'],
      });
    });

    it('persists BOYD message for retransmission', async () => {
      const remote = makeRemote();

      await deliverAndCommit(remote.deliverBringOutYourDead());

      // Verify message was persisted
      const pendingMsgString = mockKernelStore.getPendingMessage(
        mockRemoteId,
        1,
      );
      expect(pendingMsgString).toBeDefined();
      expect(pendingMsgString).toContain('"bringOutYourDead"');
      expect(pendingMsgString).toContain('"seq":1');
    });
  });

  it('redeemOcapURL calls sendRemoteMessage correctly and handles expected reply (success)', async () => {
    const remote = makeRemote();
    const mockOcapURL = 'as if it was a URL';
    const mockURLResolutionRRef = asRRef('ro+6');
    const mockURLResolutionKRef = 'ko1';
    const expectedReplyKey = '1';

    const urlPromise = remote.redeemOcapURL(mockOcapURL);
    // Reply includes seq since all incoming messages have seq
    const redeemURLReply = {
      seq: 1,
      method: 'redeemURLReply',
      params: [true, expectedReplyKey, mockURLResolutionRRef],
    };
    await receiveAndRunCrank(remote, JSON.stringify(redeemURLReply));
    const kref = await urlPromise;
    expect(mockRemoteComms.registerLocationHints).toHaveBeenCalledWith(
      mockRemotePeerId,
      [],
    );
    expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledWith(
      mockRemotePeerId,
      expect.any(String),
    );
    const sentString = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
      .calls[0]![1];
    const parsed = JSON.parse(sentString);
    expect(parsed.seq).toBe(1);
    expect(parsed.method).toBe('redeemURL');
    expect(parsed.params).toStrictEqual([mockOcapURL, expectedReplyKey]);
    expect(kref).toBe(mockURLResolutionKRef);
    expect(
      mockKernelStore.translateRefEtoK(remote.remoteId, mockURLResolutionRRef),
    ).toBe(mockURLResolutionKRef);
  });

  it('redeemOcapURL calls sendRemoteMessage correctly and handles expected reply (failure)', async () => {
    const remote = makeRemote();
    const mockOcapURL = 'as if it was a URL';
    const expectedReplyKey = '1';

    const urlPromise = remote.redeemOcapURL(mockOcapURL);
    // Reply includes seq since all incoming messages have seq
    const redeemURLReply = {
      seq: 1,
      method: 'redeemURLReply',
      params: [false, expectedReplyKey],
    };
    await receiveAndRunCrank(remote, JSON.stringify(redeemURLReply));
    expect(mockRemoteComms.registerLocationHints).toHaveBeenCalledWith(
      mockRemotePeerId,
      [],
    );
    expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledWith(
      mockRemotePeerId,
      expect.any(String),
    );
    const sentString = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
      .calls[0]![1];
    const parsed = JSON.parse(sentString);
    expect(parsed.seq).toBe(1);
    expect(parsed.method).toBe('redeemURL');
    expect(parsed.params).toStrictEqual([mockOcapURL, expectedReplyKey]);
    await expect(urlPromise).rejects.toThrow(
      `vitest ignores this string but lint complains if it's not here`,
    );
  });

  it('deliverInbound throws for unknown URL redemption reply key', async () => {
    const remote = makeRemote();
    const unknownReplyKey = 'unknown-key';

    // Include seq since all incoming messages have seq
    const redeemURLReply = {
      seq: 1,
      method: 'redeemURLReply',
      params: [true, unknownReplyKey, 'ro+1'],
    };

    await expect(
      remote.deliverInbound(JSON.stringify(redeemURLReply)),
    ).rejects.toThrow(`unknown URL redemption reply key ${unknownReplyKey}`);
  });

  it('takes delivery of deliver message', async () => {
    const remote = makeRemote();
    const targetRRef = asRRef('ro+1');
    const targetKRef = 'ko1';
    const resultRRef = asRRef('rp+2');
    const resultKRef = 'kp1';
    const message: EndpointMessage = {
      methargs: { body: '["method",["arg1","arg2"]]', slots: [] },
      result: resultRRef,
    };
    // Include seq since all incoming messages have seq
    const delivery = JSON.stringify({
      seq: 1,
      method: 'deliver',
      params: ['message', targetRRef, message],
    });
    await receiveAndRunCrank(remote, delivery);
    expect(mockKernelQueue.enqueueSend).toHaveBeenCalledWith(
      targetKRef,
      { methargs: message.methargs, result: resultKRef },
      { sender: remote.remoteId, trace: null },
    );
    expect(mockKernelStore.translateRefEtoK(remote.remoteId, targetRRef)).toBe(
      targetKRef,
    );
    expect(mockKernelStore.translateRefEtoK(remote.remoteId, resultRRef)).toBe(
      resultKRef,
    );
  });

  it.each([
    [
      'as it is',
      { id: traceId, hop: 2, hopLimit: 8 },
      { id: traceId, hop: 2, hopLimit: 8 },
    ],
    ['not at all when it is malformed', { id: traceId }, null],
    [
      'not at all when its hop has reached its limit',
      { id: traceId, hop: 8, hopLimit: 8 },
      null,
    ],
    [
      'not at all when its limit is longer than allowed',
      { id: traceId, hop: 0, hopLimit: 65 },
      null,
    ],
  ])('takes the trace a delivery carries %s', async (_what, trace, carried) => {
    const remote = makeRemote();
    const message: EndpointMessage = {
      methargs: { body: '["method",[]]', slots: [] },
      result: asRRef('rp+2'),
    };
    await receiveAndRunCrank(
      remote,
      JSON.stringify({
        seq: 1,
        method: 'deliver',
        params: ['message', asRRef('ro+1'), message],
        trace,
      }),
    );
    expect(mockKernelQueue.enqueueSend).toHaveBeenCalledWith(
      'ko1',
      expect.objectContaining({ methargs: message.methargs }),
      { sender: remote.remoteId, trace: carried },
    );
    await receiveAndRunCrank(
      remote,
      JSON.stringify({
        seq: 2,
        method: 'deliver',
        params: ['notify', [['rp+3', false, { body: '1', slots: [] }]]],
        trace,
      }),
    );
    expect(mockKernelQueue.resolvePromises).toHaveBeenCalledWith(
      remote.remoteId,
      expect.any(Array),
      { immediate: false, trace: carried },
    );
  });

  it.each([
    ['new to this kernel', undefined, true],
    ['that reached the peer from here', mockRemoteId, true],
    ['that the peer learned some other way', asVatId('v1'), false],
  ])(
    'lets the peer carry on a trace %s',
    async (_what, recordedTo, continued) => {
      const remote = makeRemote();
      const trace = { id: traceId, hop: 3, hopLimit: 8 };
      if (recordedTo !== undefined) {
        mockKernelStore.recordDelivery({
          target: asKRef('ko1'),
          targetEndpoint: recordedTo,
          sender: asVatId('v2'),
          cause: 1,
          method: 'poke',
          recordArgs: false,
          message: { methargs: { body: '', slots: [] } },
          trace: { ...trace, hop: 2 },
        });
      }
      await receiveAndRunCrank(
        remote,
        JSON.stringify({
          seq: 1,
          method: 'deliver',
          params: [
            'message',
            asRRef('ro+1'),
            {
              methargs: { body: '["method",[]]', slots: [] },
              result: asRRef('rp+2'),
            },
          ],
          trace,
        }),
      );
      expect(mockKernelQueue.enqueueSend).toHaveBeenCalledWith(
        'ko1',
        expect.any(Object),
        { sender: remote.remoteId, trace: continued ? trace : null },
      );
    },
  );

  it('takes delivery of deliver notify', async () => {
    const remote = makeRemote();
    const promiseRRef = 'rp+3';
    const promiseKRef = 'kp1';
    const resolutions: VatOneResolution[] = [
      [promiseRRef, false, { body: '"resolved value"', slots: [] }],
    ];
    // Include seq since all incoming messages have seq
    const notify = JSON.stringify({
      seq: 1,
      method: 'deliver',
      params: ['notify', resolutions],
    });
    await receiveAndRunCrank(remote, notify);
    expect(mockKernelQueue.resolvePromises).toHaveBeenCalledWith(
      remote.remoteId,
      [[promiseKRef, false, { body: '"resolved value"', slots: [] }]],
      { immediate: false, trace: null },
    );
  });

  describe('segments from the peer', () => {
    /**
     * A handle for a peer whose segments can be signed.
     *
     * @param seedByte - The byte the peer's key seed is filled with.
     * @returns The handle and the peer's signer.
     */
    const makeSigningPeer = async (
      seedByte: number,
    ): Promise<{ remote: RemoteHandle; signer: KernelSigner }> => {
      const kdb = makeMapKernelDatabase();
      const peerId = await seedIdentity(kdb.kernelKVStore, seedByte);
      const signer = makeKernelSigner({
        kernelStore: makeKernelStore(kdb),
        ensureIdentity: async () => undefined,
      });
      const remote = RemoteHandle.make({
        remoteId: mockRemoteId,
        peerId,
        kernelStore: mockKernelStore,
        kernelQueue: mockKernelQueue,
        remoteComms: mockRemoteComms,
      });
      return { remote, signer };
    };

    /**
     * A segment for a ref, signed by a peer.
     *
     * @param signer - The peer's signer.
     * @param ref - The ref.
     * @returns The segment.
     */
    const signedFor = async (
      signer: KernelSigner,
      ref: RRef,
    ): Promise<Segment> =>
      signer.sign({
        kind: 'segment',
        ref,
        kref: asKRef('ko9'),
        owner: asVatId('v9'),
        hops: [],
      });

    it.each([
      ['keeps', "the peer's own object", 1, true],
      ['ignores', "an object of this kernel's own", 1, false],
      ['ignores', 'one signed by another kernel', 2, false],
    ])(
      '%s the segments a message carries for %s',
      async (_does, what, signerSeed, kept) => {
        const { remote, signer: peer } = await makeSigningPeer(1);
        const { signer } =
          signerSeed === 1 ? { signer: peer } : await makeSigningPeer(2);
        mockKernelStore.initEndpoint(mockRemoteId);
        const ours = mockKernelStore.initKernelObject(asVatId('v1'));
        mockKernelStore.translateRefKtoE(mockRemoteId, ours, true);
        // The peer names what it sends in this kernel's frame.
        const ref =
          what === "an object of this kernel's own"
            ? (mockKernelStore.krefToEref(mockRemoteId, ours) as RRef)
            : asRRef('ro+7');
        const segments = { [ref]: [await signedFor(signer, ref)] };
        const message: EndpointMessage = {
          methargs: { body: '["method",["$0"]]', slots: [ref] },
          result: asRRef('rp+2'),
        };
        await receiveAndRunCrank(
          remote,
          JSON.stringify({
            seq: 1,
            method: 'deliver',
            params: ['message', asRRef('ro+1'), message],
            segments,
          }),
        );
        const kref = mockKernelStore.erefToKref(mockRemoteId, ref) as KRef;
        expect(mockKernelStore.getSegments(kref)).toStrictEqual(
          kept ? segments[ref] : [],
        );
      },
    );

    it('keeps the segments a notify carries', async () => {
      const { remote, signer } = await makeSigningPeer(1);
      const ref = asRRef('ro+7');
      const segments = { [ref]: [await signedFor(signer, ref)] };
      await receiveAndRunCrank(
        remote,
        JSON.stringify({
          seq: 1,
          method: 'deliver',
          params: [
            'notify',
            [['rp+3', false, { body: '#"$0"', slots: [ref] }]],
          ],
          segments,
        }),
      );
      const kref = mockKernelStore.erefToKref(mockRemoteId, ref) as KRef;
      expect(mockKernelStore.getSegments(kref)).toStrictEqual(segments[ref]);
    });
  });

  it('takes delivery of deliver dropExports', async () => {
    const remote = makeRemote();

    // Note that vat v1 does not exist; we're just pretending the test object
    // came from there (because it had to come from *somewhere*).
    const koref = mockKernelStore.initKernelObject(asVatId('v1'));
    mockKernelStore.initEndpoint(remote.remoteId);

    // Pretend this ref had earlier been imported into the test remote from our
    // kernel (as if it had, say, appeared in message slots) and thence was
    // exported at the remote end.  This way it'll be here to be dropped when a
    // request to do so is "received".
    const roref = mockKernelStore.translateRefKtoE(
      remote.remoteId,
      koref,
      true,
    );
    expect(mockKernelStore.getObjectRefCount(koref)).toStrictEqual({
      reachable: 1,
      recognizable: 1,
    });

    // Now have the "other end" drop it (include seq for incoming message)
    const dropExports = JSON.stringify({
      seq: 1,
      method: 'deliver',
      params: ['dropExports', [mockKernelStore.invertRRef(asRRef(roref))]],
    });
    await receiveAndRunCrank(remote, dropExports);

    expect(mockKernelStore.getObjectRefCount(koref)).toStrictEqual({
      reachable: 0,
      recognizable: 1,
    });
  });

  it('takes delivery of deliver retireExports', async () => {
    const remote = makeRemote();

    // Note that vat v1 does not exist; we're just pretending the test object
    // came from there (because it had to come from *somewhere*).
    const koref = mockKernelStore.initKernelObject(asVatId('v1'));
    mockKernelStore.initEndpoint(remote.remoteId);

    // Pretend this ref had earlier been imported into the test remote from our
    // kernel (as if it had, say, appeared in message slots) and thence wwas
    // exported at the remote end.  This way it'll be here to be retired when a
    // request to do so is "received".
    const roref = mockKernelStore.translateRefKtoE(
      remote.remoteId,
      koref,
      true,
    );

    const toRetireRRef = mockKernelStore.invertRRef(roref as RRef);

    const kref = mockKernelStore.translateRefEtoK(
      remote.remoteId,
      toRetireRRef,
    );
    expect(mockKernelStore.getObjectRefCount(kref)).toStrictEqual({
      reachable: 1,
      recognizable: 1,
    });

    // Before we can retire, we have to drop, so pretend that happened too
    mockKernelStore.clearReachableFlag(remote.remoteId, kref);

    // Now have the "other end" retire them (include seq for incoming message)
    const retireExports = JSON.stringify({
      seq: 1,
      method: 'deliver',
      params: ['retireExports', [toRetireRRef]],
    });
    await receiveAndRunCrank(remote, retireExports);

    expect(mockKernelStore.getObjectRefCount(kref)).toStrictEqual({
      reachable: 0,
      recognizable: 0,
    });
  });

  it('takes delivery of deliver retireImports', async () => {
    const remote = makeRemote();

    // An object, as if it had been imported from the other end (and thus exported here)
    const roref = asRRef('ro+1');
    const koref = mockKernelStore.translateRefEtoK(remote.remoteId, roref);

    // As if we're no longer using it (which, in fact, we weren't), which is a
    // prequisite for a valid 'retireImports' delivery
    mockKernelStore.clearReachableFlag(remote.remoteId, koref);

    // Now have the "other end" retire the import (include seq for incoming message)
    const retireImports = JSON.stringify({
      seq: 1,
      method: 'deliver',
      params: ['retireImports', [roref]],
    });
    await receiveAndRunCrank(remote, retireImports);

    // Object should have disappeared from the clists
    expect(() =>
      mockKernelStore.translateRefKtoE(remote.remoteId, koref, false),
    ).toThrow(`unmapped kref "${koref}" endpoint="${remote.remoteId}"`);
    expect(mockKernelStore.erefToKref(remote.remoteId, roref)).toBeUndefined();
  });

  it.each([
    { method: 'retireImports', rref: asRRef('ro+1') },
    { method: 'retireExports', rref: asRRef('ro-1') },
    { method: 'dropExports', rref: asRRef('ro-1') },
  ])(
    'ignores a $method naming an rref it no longer has',
    async ({ method, rref }) => {
      const logger = new Logger();
      vi.spyOn(logger, 'warn');
      const remote = makeRemote(logger);
      mockKernelStore.initEndpoint(remote.remoteId);

      const delivery = JSON.stringify({
        seq: 1,
        method: 'deliver',
        params: [method, [rref]],
      });

      await receiveAndRunCrank(remote, delivery);
      expect(mockKernelStore.erefToKref(remote.remoteId, rref)).toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith(
        `${mockRemotePeerId.slice(0, 8)}:: ${method} names ${rref}, which is not in the c-list; skipped`,
      );
    },
  );

  it.each([
    { method: 'retireImports', rref: 'ro-1' },
    { method: 'retireExports', rref: 'ro+1' },
    { method: 'dropExports', rref: 'rp-1' },
    { method: 'dropExports', rref: 'ko1' },
  ])('refuses a $method naming $rref', async ({ method, rref }) => {
    const remote = makeRemote();
    mockKernelStore.initEndpoint(remote.remoteId);

    const delivery = JSON.stringify({
      seq: 1,
      method: 'deliver',
      params: [method, [rref]],
    });

    await expect(remote.deliverInbound(delivery)).rejects.toThrow(
      `${method} names ${rref}, which is not`,
    );
    expect(
      mockKernelStore.erefToKref(remote.remoteId, rref as ERef),
    ).toBeUndefined();
  });

  it('takes delivery of bogus deliver', async () => {
    const remote = makeRemote();
    // Include seq for incoming message
    const delivery = JSON.stringify({
      seq: 1,
      method: 'deliver',
      params: ['bogus'],
    });
    await expect(remote.deliverInbound(delivery)).rejects.toThrow(
      'unknown remote delivery method bogus',
    );
  });

  it('takes delivery of redeemURL request', async () => {
    const remote = makeRemote();
    const mockOcapURL = 'as if it was a URL';
    const mockReplyKey = 'replyKey';
    // A URL only ever names an object the kernel still has, so redeem one that
    // exists: importing a deleted kref is refused outright.
    const replyKRef = mockKernelStore.initKernelObject('kernel');
    vi.spyOn(mockRemoteComms, 'redeemLocalOcapURL').mockResolvedValue(
      replyKRef,
    );
    const replyRRef = 'ro+1';
    // Include seq for incoming message
    const request = JSON.stringify({
      seq: 1,
      method: 'redeemURL',
      params: [mockOcapURL, mockReplyKey],
    });
    mockKernelStore.initEndpoint(remote.remoteId); // mock effects of stuff that was never called
    await receiveAndRunCrank(remote, request);
    expect(mockRemoteComms.redeemLocalOcapURL).toHaveBeenCalledWith(
      mockOcapURL,
    );
    // Verify reply was sent with seq/ack via sendRemoteMessage
    expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalled();
    const sentMessage = JSON.parse(
      vi.mocked(mockRemoteComms.sendRemoteMessage).mock.calls[0]?.[1] ?? '{}',
    );
    expect(sentMessage.method).toBe('redeemURLReply');
    expect(sentMessage.params).toStrictEqual([true, mockReplyKey, replyRRef]);
    expect(sentMessage.seq).toBe(1); // First outgoing message gets seq 1
    expect(sentMessage.ack).toBe(1);
    expect(
      mockKernelStore.translateRefKtoE(remote.remoteId, replyKRef, false),
    ).toBe(replyRRef);
  });

  it('records the conveyance of a tracked object a redeemURL request redeems', async () => {
    const remote = makeRemote();
    const kref = mockKernelStore.initKernelObject(asVatId('v1'));
    mockKernelStore.trackObject(kref, asVatId('v1'));
    vi.spyOn(mockRemoteComms, 'redeemLocalOcapURL').mockResolvedValue(kref);
    mockKernelStore.initEndpoint(remote.remoteId);

    await receiveAndRunCrank(
      remote,
      JSON.stringify({ seq: 1, method: 'redeemURL', params: ['url', 'key'] }),
    );

    expect(
      mockKernelStore.getAccountabilityRecords({ kind: 'conveyance' }),
    ).toStrictEqual([
      expect.objectContaining({
        kref,
        sender: null,
        to: remote.remoteId,
        via: 'ocap-url',
        carrier: null,
      }),
    ]);
  });

  it('takes delivery of redeemURL request with error', async () => {
    const remote = makeRemote();
    const mockOcapURL = 'invalid-url';
    const mockReplyKey = 'replyKey';
    const errorMessage = 'Invalid URL format';

    // Mock redeemLocalOcapURL to throw an error
    vi.spyOn(mockRemoteComms, 'redeemLocalOcapURL').mockRejectedValue(
      new Error(errorMessage),
    );

    // Include seq for incoming message
    const request = JSON.stringify({
      seq: 1,
      method: 'redeemURL',
      params: [mockOcapURL, mockReplyKey],
    });

    await receiveAndRunCrank(remote, request);

    expect(mockRemoteComms.redeemLocalOcapURL).toHaveBeenCalledWith(
      mockOcapURL,
    );
    // Verify error reply was sent with seq/ack via sendRemoteMessage
    expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalled();
    const sentMessage = JSON.parse(
      vi.mocked(mockRemoteComms.sendRemoteMessage).mock.calls[0]?.[1] ?? '{}',
    );
    expect(sentMessage.method).toBe('redeemURLReply');
    expect(sentMessage.params).toStrictEqual([
      false,
      mockReplyKey,
      errorMessage,
    ]);
    expect(sentMessage.seq).toBe(1); // First outgoing message gets seq 1
    expect(sentMessage.ack).toBe(1);
  });

  it('rejects a bogus message type', async () => {
    const remote = makeRemote();
    // Include seq for incoming message
    const request = JSON.stringify({
      seq: 1,
      method: 'bogus',
      params: [],
    });
    await expect(remote.deliverInbound(request)).rejects.toThrow(
      'unknown remote message type bogus',
    );
  });

  it('rejectPendingRedemptions rejects all pending redemptions', async () => {
    const remote = makeRemote();
    const errorMessage = 'Connection lost';

    // Start multiple URL redemptions
    const promise1 = remote.redeemOcapURL('url1');
    const promise2 = remote.redeemOcapURL('url2');
    const promise3 = remote.redeemOcapURL('url3');

    // Reject all pending redemptions
    remote.rejectPendingRedemptions(errorMessage);

    // All promises should be rejected with the error
    await expect(promise1).rejects.toThrow(errorMessage);
    await expect(promise2).rejects.toThrow(errorMessage);
    await expect(promise3).rejects.toThrow(errorMessage);
  });

  it('rejectPendingRedemptions clears pending redemptions map', async () => {
    const remote = makeRemote();
    const errorMessage = 'Connection lost';

    // Start a URL redemption
    const promise = remote.redeemOcapURL('url1');

    // Reject all pending redemptions
    remote.rejectPendingRedemptions(errorMessage);

    // Try to handle a reply for the rejected redemption - should fail (include seq)
    const redeemURLReply = {
      seq: 1,
      method: 'redeemURLReply',
      params: [true, '1', 'ro+1'],
    };
    await expect(
      remote.deliverInbound(JSON.stringify(redeemURLReply)),
    ).rejects.toThrow('unknown URL redemption reply key 1');

    await expect(promise).rejects.toThrow(errorMessage);
  });

  it('rejectPendingRedemptions handles empty pending redemptions', () => {
    const remote = makeRemote();
    const errorMessage = 'Connection lost';

    // Should not throw when there are no pending redemptions
    expect(() => remote.rejectPendingRedemptions(errorMessage)).not.toThrow();
  });

  it('giveUp rejects pending messages and redemptions', async () => {
    const remote = makeRemote();
    const reason = 'transport gave up';

    // Send a message to create pending state
    const resolutions: VatOneResolution[] = [
      ['rp+3', false, { body: '"value"', slots: [] }],
    ];
    await deliverAndCommit(remote.deliverNotify(resolutions));

    // Start a URL redemption
    const redeemPromise = remote.redeemOcapURL('ocap:test@peer');

    remote.giveUp(reason);

    // Pending redemption was rejected
    await expect(redeemPromise).rejects.toThrow(reason);

    // Pending messages were discarded (startSeq advanced past all pending).
    // deliverNotify used seq 1, redeemOcapURL used seq 2, so nextSendSeq = 2
    // and startSeq is set to nextSendSeq + 1 = 3.
    const seqState = mockKernelStore.getRemoteSeqState(mockRemoteId);
    expect(seqState?.startSeq).toBe(3);
  });

  it('redeemOcapURL increments redemption counter for multiple redemptions', async () => {
    const remote = makeRemote();
    const mockOcapURL1 = 'url1';
    const mockOcapURL2 = 'url2';
    const mockOcapURL3 = 'url3';

    // Start multiple redemptions
    const promise1 = remote.redeemOcapURL(mockOcapURL1);
    const promise2 = remote.redeemOcapURL(mockOcapURL2);
    const promise3 = remote.redeemOcapURL(mockOcapURL3);

    // Resolve all redemptions (include seq for incoming messages)
    await receiveAndRunCrank(
      remote,
      JSON.stringify({
        seq: 1,
        method: 'redeemURLReply',
        params: [true, '1', 'ro+1'],
      }),
    );
    await receiveAndRunCrank(
      remote,
      JSON.stringify({
        seq: 2,
        method: 'redeemURLReply',
        params: [true, '2', 'ro+2'],
      }),
    );
    await receiveAndRunCrank(
      remote,
      JSON.stringify({
        seq: 3,
        method: 'redeemURLReply',
        params: [true, '3', 'ro+3'],
      }),
    );

    await promise1;
    await promise2;
    await promise3;
    // A reply can arrive before the request behind it has left, since each
    // send waits on the one before it.
    await drainSends();

    // Verify each redemption uses a different reply key (messages are strings with seq)
    const { calls } = vi.mocked(mockRemoteComms.sendRemoteMessage).mock;
    const parsedMessages = calls.map((call) => JSON.parse(call[1]));

    expect(parsedMessages[0].method).toBe('redeemURL');
    expect(parsedMessages[0].params).toStrictEqual([mockOcapURL1, '1']);
    expect(parsedMessages[1].method).toBe('redeemURL');
    expect(parsedMessages[1].params).toStrictEqual([mockOcapURL2, '2']);
    expect(parsedMessages[2].method).toBe('redeemURL');
    expect(parsedMessages[2].params).toStrictEqual([mockOcapURL3, '3']);
  });

  it('handles multiple concurrent URL redemptions independently', async () => {
    const remote = makeRemote();
    const mockOcapURL1 = 'url1';
    const mockOcapURL2 = 'url2';
    const mockURLResolutionRRef1 = asRRef('ro+1');
    const mockURLResolutionRRef2 = asRRef('ro+2');

    // Start two concurrent redemptions
    const promise1 = remote.redeemOcapURL(mockOcapURL1);
    const promise2 = remote.redeemOcapURL(mockOcapURL2);

    // Resolve them in reverse order to verify they're handled independently (include seq)
    await receiveAndRunCrank(
      remote,
      JSON.stringify({
        seq: 1,
        method: 'redeemURLReply',
        params: [true, '2', mockURLResolutionRRef2],
      }),
    );
    await receiveAndRunCrank(
      remote,
      JSON.stringify({
        seq: 2,
        method: 'redeemURLReply',
        params: [true, '1', mockURLResolutionRRef1],
      }),
    );

    const kref1 = await promise1;
    const kref2 = await promise2;

    // Verify each promise resolved with the correct value based on its reply key
    expect(kref1).toBe(
      mockKernelStore.translateRefEtoK(remote.remoteId, mockURLResolutionRRef1),
    );
    expect(kref2).toBe(
      mockKernelStore.translateRefEtoK(remote.remoteId, mockURLResolutionRRef2),
    );
    // Verify they resolved independently (different values)
    expect(kref1).not.toBe(kref2);
  });

  describe('redeemOcapURL timeout', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('sets up redemption timeout derived from ACK timeout and max retries', async () => {
      const remote = makeRemote();
      const mockOcapURL = 'ocap:test@peer';

      let mockSignal: ReturnType<typeof makeAbortSignalMock> | undefined;
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
        mockSignal = makeAbortSignalMock(ms);
        return mockSignal;
      });

      const urlPromise = remote.redeemOcapURL(mockOcapURL);

      // Default: ACK_TIMEOUT_MS (10_000) * (MAX_RETRIES (3) + 1) = 40_000
      expect(AbortSignal.timeout).toHaveBeenCalledWith(40_000);
      expect(mockSignal?.timeoutMs).toBe(40_000);

      // Wait for sendRemoteMessage to be called
      await new Promise<void>((resolve) => queueMicrotask(() => resolve()));

      // Resolve the redemption to avoid hanging (parse string to get reply key)
      const sendCall = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
        .calls[0];
      const sentMessage = JSON.parse(sendCall![1]);
      const replyKey = sentMessage.params[1] as string;

      await receiveAndRunCrank(
        remote,
        JSON.stringify({
          seq: 1,
          method: 'redeemURLReply',
          params: [true, replyKey, 'ro+1'],
        }),
      );

      await urlPromise;
    });

    it('cleans up pending redemption when redemption succeeds before timeout', async () => {
      const remote = makeRemote();
      const mockOcapURL = 'ocap:test@peer';
      const mockURLResolutionRRef = 'ro+6';
      const mockURLResolutionKRef = 'ko1';
      const expectedReplyKey = '1';

      let mockSignal: ReturnType<typeof makeAbortSignalMock> | undefined;
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
        mockSignal = makeAbortSignalMock(ms);
        return mockSignal;
      });

      const urlPromise = remote.redeemOcapURL(mockOcapURL);

      // Send reply immediately (before timeout) - include seq
      const redeemURLReply = {
        seq: 1,
        method: 'redeemURLReply',
        params: [true, expectedReplyKey, mockURLResolutionRRef],
      };
      await receiveAndRunCrank(remote, JSON.stringify(redeemURLReply));

      const kref = await urlPromise;
      expect(kref).toBe(mockURLResolutionKRef);

      // Verify timeout signal was not aborted
      expect(mockSignal?.aborted).toBe(false);

      // Verify cleanup happened - trying to handle another reply with the same key should fail
      // Use different seq for the duplicate attempt
      const duplicateReply = { ...redeemURLReply, seq: 2 };
      await expect(
        remote.deliverInbound(JSON.stringify(duplicateReply)),
      ).rejects.toThrow(`unknown URL redemption reply key ${expectedReplyKey}`);
    });

    it('cleans up pending redemption map entry on timeout', async () => {
      const remote = makeRemote();
      const mockOcapURL = 'ocap:test@peer';

      let mockSignal: ReturnType<typeof makeAbortSignalMock> | undefined;
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
        mockSignal = makeAbortSignalMock(ms);
        return mockSignal;
      });

      // Start a redemption
      const urlPromise = remote.redeemOcapURL(mockOcapURL);

      // Wait for sendRemoteMessage to be called
      await new Promise<void>((resolve) => queueMicrotask(() => resolve()));

      // Get the reply key that was used (parse string)
      const sendCall = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
        .calls[0];
      const sentMessage = JSON.parse(sendCall![1]);
      const replyKey = sentMessage.params[1] as string;

      // Wait for the promise to be set up and event listener registered
      await new Promise<void>((resolve) => queueMicrotask(() => resolve()));

      // Manually trigger the abort to simulate timeout
      mockSignal?.abort();

      // Wait for the abort handler to execute
      await new Promise<void>((resolve) => queueMicrotask(() => resolve()));

      // Verify the promise rejects with dynamic timeout message
      await expect(urlPromise).rejects.toThrow(
        'URL redemption timed out after 40000ms',
      );

      // Verify cleanup happened - trying to handle a reply with the same key should fail
      // Include seq for incoming message
      const redeemURLReply = {
        seq: 1,
        method: 'redeemURLReply',
        params: [true, replyKey, 'ro+1'],
      };
      await expect(
        remote.deliverInbound(JSON.stringify(redeemURLReply)),
      ).rejects.toThrow(`unknown URL redemption reply key ${replyKey}`);
    });
  });

  describe('message acknowledgment protocol', () => {
    it('tracks highest received sequence number', async () => {
      const remote = makeRemote();

      // Test data - use notify which is simpler than message delivery
      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];

      // Receive a message with seq=5
      await receiveAndRunCrank(
        remote,
        JSON.stringify({
          seq: 5,
          method: 'deliver',
          params: ['notify', resolutions],
        }),
      );

      // Now send a message - it should include ack=5 (piggyback ACK)
      await deliverAndCommit(remote.deliverNotify(resolutions));

      const sentString = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
        .calls[0]![1];
      const parsed = JSON.parse(sentString);
      expect(parsed.ack).toBe(5);
    });

    it('includes ack field on outgoing messages when we have received messages', async () => {
      const remote = makeRemote();

      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];

      // First message sent should not have ack (nothing received yet)
      await deliverAndCommit(remote.deliverNotify(resolutions));

      let sentString = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
        .calls[0]![1];
      let parsed = JSON.parse(sentString);
      expect(parsed.ack).toBeUndefined();
      expect(parsed.seq).toBe(1);

      // Receive a message
      await receiveAndRunCrank(
        remote,
        JSON.stringify({
          seq: 1,
          method: 'deliver',
          params: ['notify', resolutions],
        }),
      );

      // Now send another message - it should include piggyback ack
      await deliverAndCommit(remote.deliverNotify(resolutions));

      sentString = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
        .calls[1]![1];
      parsed = JSON.parse(sentString);
      expect(parsed.ack).toBe(1);
      expect(parsed.seq).toBe(2);
    });

    it('processes message after handling seq/ack', async () => {
      const remote = makeRemote();

      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];

      // Incoming delivery message with seq/ack
      const deliveryMessage = {
        seq: 10,
        ack: 8,
        method: 'deliver',
        params: ['notify', resolutions],
      };

      await receiveAndRunCrank(remote, JSON.stringify(deliveryMessage));

      // Verify kernel queue was called
      expect(mockKernelQueue.resolvePromises).toHaveBeenCalled();
    });

    it('handles standalone ACK messages (ack only, no seq)', async () => {
      const remote = makeRemote();

      // Receive a standalone ACK - this happens when the remote has nothing to send
      // but wants to acknowledge our messages
      const standaloneAck = JSON.stringify({ ack: 5 });

      await receiveAndRunCrank(remote, standaloneAck);

      expect(mockKernelQueue.acceptRemoteInbound).not.toHaveBeenCalled();
    });

    it('assigns sequential sequence numbers to outgoing messages', async () => {
      const remote = makeRemote();

      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];

      // Send three messages
      await deliverAndCommit(remote.deliverNotify(resolutions));
      await deliverAndCommit(remote.deliverNotify(resolutions));
      await deliverAndCommit(remote.deliverNotify(resolutions));

      const { calls } = vi.mocked(mockRemoteComms.sendRemoteMessage).mock;
      expect(JSON.parse(calls[0]![1]).seq).toBe(1);
      expect(JSON.parse(calls[1]![1]).seq).toBe(2);
      expect(JSON.parse(calls[2]![1]).seq).toBe(3);
    });
  });

  describe('the front half, at receive time', () => {
    it.each([
      { what: 'no seq', message: { method: 'deliver', params: [] } },
      { what: 'a non-numeric seq', message: { seq: 'bogus', method: 'x' } },
      { what: 'a fractional seq', message: { seq: 1.5, method: 'x' } },
      { what: 'a seq below one', message: { seq: 0, method: 'x' } },
    ])('refuses $what without queueing anything', ({ message }) => {
      const remote = makeRemote();

      expect(() => remote.receiveFromPeer(JSON.stringify(message))).toThrow(
        'invalid message seq',
      );

      expect(mockKernelQueue.acceptRemoteInbound).not.toHaveBeenCalled();
    });

    it('acknowledges a retransmission the crank will discard as a duplicate', async () => {
      const noAck = (): void => undefined;
      let sendAck = noAck;
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
        callback: () => void,
      ) => {
        sendAck = callback;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout);
      const remote = makeRemote();
      const message = JSON.stringify({
        seq: 1,
        method: 'deliver',
        params: ['notify', []],
      });
      await receiveAndRunCrank(remote, message);
      vi.mocked(mockRemoteComms.sendRemoteMessage).mockClear();
      sendAck = noAck;

      await receiveAndRunCrank(remote, message);
      sendAck();

      expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledOnce();
    });

    it('takes the acknowledgement off a message it queues', async () => {
      const remote = makeRemote();
      await deliverAndCommit(remote.deliverNotify([]));
      expect(mockKernelStore.getPendingMessage(mockRemoteId, 1)).toBeDefined();

      await receiveAndRunCrank(
        remote,
        JSON.stringify({
          seq: 1,
          ack: 1,
          method: 'deliver',
          params: ['notify', []],
        }),
      );

      expect(
        mockKernelStore.getPendingMessage(mockRemoteId, 1),
      ).toBeUndefined();
    });
  });

  describe('message persistence', () => {
    it('persists pending messages to storage on send', async () => {
      const remote = makeRemote();
      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];

      await deliverAndCommit(remote.deliverNotify(resolutions));

      // Verify message was persisted (as a plain string)
      const pendingMsgString = mockKernelStore.getPendingMessage(
        mockRemoteId,
        1,
      );
      expect(pendingMsgString).toBeDefined();
      expect(pendingMsgString).toContain('"seq":1');

      // Verify seq state was persisted
      const seqState = mockKernelStore.getRemoteSeqState(mockRemoteId);
      expect(seqState).toStrictEqual({
        nextSendSeq: 1,
        highestReceivedSeq: 0,
        startSeq: 1,
      });
    });

    it('persists highestReceivedSeq when receiving messages', async () => {
      const remote = makeRemote();
      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];

      // Receive a message with seq=5
      await receiveAndRunCrank(
        remote,
        JSON.stringify({
          seq: 5,
          method: 'deliver',
          params: ['notify', resolutions],
        }),
      );

      const seqState = mockKernelStore.getRemoteSeqState(mockRemoteId);
      expect(seqState?.highestReceivedSeq).toBe(5);
    });

    it('deletes persisted messages when ACKed', async () => {
      const remote = makeRemote();
      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];

      // Send two messages
      await deliverAndCommit(remote.deliverNotify(resolutions));
      await deliverAndCommit(remote.deliverNotify(resolutions));

      // Verify both are persisted
      expect(mockKernelStore.getPendingMessage(mockRemoteId, 1)).toBeDefined();
      expect(mockKernelStore.getPendingMessage(mockRemoteId, 2)).toBeDefined();

      // ACK the first message
      await receiveAndRunCrank(remote, JSON.stringify({ ack: 1 }));

      // First message should be deleted, second should remain
      expect(
        mockKernelStore.getPendingMessage(mockRemoteId, 1),
      ).toBeUndefined();
      expect(mockKernelStore.getPendingMessage(mockRemoteId, 2)).toBeDefined();

      // startSeq should be updated
      const seqState = mockKernelStore.getRemoteSeqState(mockRemoteId);
      expect(seqState?.startSeq).toBe(2);
    });

    it('keeps its queue, and sends again, when the kernel refuses a give-up', async () => {
      const remote = makeRemote();
      const resolutions: VatOneResolution[] = [
        ['rp+3', false, { body: '"resolved value"', slots: [] }],
      ];
      await deliverAndCommit(remote.deliverNotify(resolutions));
      vi.mocked(mockKernelQueue.enqueueInbox).mockRejectedValueOnce(
        new Error('Kernel run loop is stopping'),
      );

      remote.giveUp('network stopped');
      await Promise.resolve();
      await deliverAndCommit(remote.deliverNotify(resolutions));
      await vi.waitFor(() =>
        expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledTimes(2),
      );

      expect(mockKernelStore.getRemoteSeqState(mockRemoteId)?.startSeq).toBe(1);
    });

    it('queues one crank for give-ups asked for before it runs', () => {
      const remote = makeRemote();
      vi.mocked(mockKernelQueue.enqueueInbox).mockReturnValueOnce(
        new Promise(() => undefined),
      );

      remote.giveUp('network stopped');
      remote.giveUp('not acknowledged after 3 retries');

      expect(mockKernelQueue.enqueueInbox).toHaveBeenCalledTimes(1);
    });

    it('rejects a redemption asked for while the give-up waited', async () => {
      const remote = makeRemote();
      let giveUpWork: (() => unknown) | undefined;
      vi.mocked(mockKernelQueue.enqueueInbox).mockImplementationOnce(
        async (_what, work) => {
          giveUpWork = work;
          return undefined as never;
        },
      );

      remote.giveUp('network stopped');
      const redeem = remote.redeemOcapURL('ocap:something@peer,relay');
      giveUpWork!();

      await expect(redeem).rejects.toThrow('network stopped');
    });

    it('restores pending messages on startup', async () => {
      // Pre-populate storage with persisted state (messages stored as plain strings)
      mockKernelStore.setRemoteNextSendSeq(mockRemoteId, 3);
      mockKernelStore.setRemoteHighestReceivedSeq(mockRemoteId, 2);
      mockKernelStore.setRemoteStartSeq(mockRemoteId, 2);
      mockKernelStore.setPendingMessage(mockRemoteId, 2, 'message 2');
      mockKernelStore.setPendingMessage(mockRemoteId, 3, 'message 3');

      // Create a new RemoteHandle - should restore state
      const remote = makeRemote();

      // Send another message - should get seq 4
      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];

      // Verify restore happened by checking the next seq number assigned
      await deliverAndCommit(remote.deliverNotify(resolutions));

      const sent = sentStrings();
      // The restored queue goes out ahead of the message numbered after it.
      expect(sent.slice(0, -1)).toStrictEqual(['message 2', 'message 3']);
      const parsed = JSON.parse(sent.at(-1) as string);
      expect(parsed.seq).toBe(4);
      expect(parsed.ack).toBe(2); // Should have restored highestReceivedSeq
    });

    it('repairs nextSendSeq from scanned messages on crash recovery', async () => {
      // Simulate crash during enqueue: message written but nextSendSeq not updated
      mockKernelStore.setRemoteNextSendSeq(mockRemoteId, 2);
      mockKernelStore.setRemoteStartSeq(mockRemoteId, 1);
      // But messages 1, 2, and 3 exist (3 was written but seq not incremented)
      mockKernelStore.setPendingMessage(mockRemoteId, 1, 'message 1');
      mockKernelStore.setPendingMessage(mockRemoteId, 2, 'message 2');
      mockKernelStore.setPendingMessage(mockRemoteId, 3, 'message 3');

      // Create RemoteHandle - should detect and repair
      const remote = makeRemote();

      // Next message should get seq 4 (repaired from scanning)
      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];
      await deliverAndCommit(remote.deliverNotify(resolutions));

      const sent = sentStrings();
      expect(sent.slice(0, -1)).toStrictEqual([
        'message 1',
        'message 2',
        'message 3',
      ]);
      const parsed = JSON.parse(sent.at(-1) as string);
      expect(parsed.seq).toBe(4);

      // Verify nextSendSeq was repaired in storage
      const seqState = mockKernelStore.getRemoteSeqState(mockRemoteId);
      expect(seqState?.nextSendSeq).toBe(4); // Updated after the new send
    });

    it('repairs missing startSeq on crash recovery for first message', async () => {
      // Simulate crash during first enqueue: message and startSeq written, but
      // nextSendSeq not updated. This tests the crash-safe write ordering where
      // startSeq is persisted before nextSendSeq.
      mockKernelStore.setRemoteStartSeq(mockRemoteId, 1);
      // nextSendSeq not written (defaults to 0)
      mockKernelStore.setPendingMessage(mockRemoteId, 1, 'message 1');

      // Create RemoteHandle - should detect message at nextSendSeq+1 and repair
      const remote = makeRemote();

      // Next message should get seq 2 (repaired nextSendSeq from 0 to 1, then +1)
      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];
      await deliverAndCommit(remote.deliverNotify(resolutions));

      const sent = sentStrings();
      expect(sent.slice(0, -1)).toStrictEqual(['message 1']);
      const parsed = JSON.parse(sent.at(-1) as string);
      expect(parsed.seq).toBe(2);

      // Verify state is correct: 2 pending messages (seq 1 and 2)
      const seqState = mockKernelStore.getRemoteSeqState(mockRemoteId);
      expect(seqState?.startSeq).toBe(1);
      expect(seqState?.nextSendSeq).toBe(2);
    });

    it('recovers orphan message when no seq state exists', async () => {
      // Simulate crash during first enqueue: message written but NO seq state
      // persisted at all. This can happen if crash occurs after setPendingMessage
      // but before setRemoteStartSeq.
      mockKernelStore.setPendingMessage(mockRemoteId, 1, 'message 1');
      // No seq state set - getRemoteSeqState will return undefined

      // Create RemoteHandle - should scan and find orphan message at seq 1
      const remote = makeRemote();

      // Next message should get seq 2 (recovered seq 1, then +1)
      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];
      await deliverAndCommit(remote.deliverNotify(resolutions));

      const sent = sentStrings();
      expect(sent.slice(0, -1)).toStrictEqual(['message 1']);
      const parsed = JSON.parse(sent.at(-1) as string);
      expect(parsed.seq).toBe(2);

      // Verify state is correct: seq state recovered and 2 pending messages
      const seqState = mockKernelStore.getRemoteSeqState(mockRemoteId);
      expect(seqState?.startSeq).toBe(1);
      expect(seqState?.nextSendSeq).toBe(2);
      // Original orphan message still exists
      expect(mockKernelStore.getPendingMessage(mockRemoteId, 1)).toBe(
        'message 1',
      );
    });

    it('cleans up orphan messages (seq < startSeq) on recovery', () => {
      // Simulate crash during ACK: startSeq updated but message not deleted
      mockKernelStore.setRemoteNextSendSeq(mockRemoteId, 3);
      mockKernelStore.setRemoteStartSeq(mockRemoteId, 2);
      // Orphan message at seq 1 (already acked per startSeq=2)
      mockKernelStore.setPendingMessage(mockRemoteId, 1, 'message 1');
      // Valid pending at seq 2 and 3
      mockKernelStore.setPendingMessage(mockRemoteId, 2, 'message 2');
      mockKernelStore.setPendingMessage(mockRemoteId, 3, 'message 3');

      // Create RemoteHandle - should clean up orphan during recovery
      makeRemote();

      // Orphan should be deleted
      expect(
        mockKernelStore.getPendingMessage(mockRemoteId, 1),
      ).toBeUndefined();
      // Valid pending messages should remain
      expect(mockKernelStore.getPendingMessage(mockRemoteId, 2)).toBeDefined();
      expect(mockKernelStore.getPendingMessage(mockRemoteId, 3)).toBeDefined();
    });

    it('handles fresh remote with no persisted state', async () => {
      // No pre-populated storage - should start fresh
      const remote = makeRemote();

      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];
      await deliverAndCommit(remote.deliverNotify(resolutions));

      const sentString = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
        .calls[0]?.[1];
      expect(sentString).toBeDefined();
      const parsed = JSON.parse(sentString as string);
      expect(parsed.seq).toBe(1); // Fresh start
      expect(parsed.ack).toBeUndefined(); // No highestReceivedSeq
    });

    it('ignores duplicate messages (seq <= highestReceivedSeq)', async () => {
      const remote = makeRemote();
      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];

      // First message with seq=1 - should process
      const message1 = JSON.stringify({
        seq: 1,
        method: 'deliver',
        params: ['notify', resolutions],
      });
      await receiveAndRunCrank(remote, message1);
      expect(mockKernelQueue.resolvePromises).toHaveBeenCalledTimes(1);

      // Duplicate message with seq=1 - should ignore
      const message2 = JSON.stringify({
        seq: 1,
        method: 'deliver',
        params: ['notify', resolutions],
      });
      await receiveAndRunCrank(remote, message2);
      // Should still be 1 call, not 2
      expect(mockKernelQueue.resolvePromises).toHaveBeenCalledTimes(1);

      // Message with seq=2 - should process
      const message3 = JSON.stringify({
        seq: 2,
        method: 'deliver',
        params: ['notify', resolutions],
      });
      await receiveAndRunCrank(remote, message3);
      expect(mockKernelQueue.resolvePromises).toHaveBeenCalledTimes(2);
    });

    it('persists highestReceivedSeq atomically with message processing', async () => {
      const remote = makeRemote();
      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];

      const message = JSON.stringify({
        seq: 1,
        method: 'deliver',
        params: ['notify', resolutions],
      });

      await receiveAndRunCrank(remote, message);

      // Verify highestReceivedSeq was persisted
      expect(
        mockKernelStore.getRemoteSeqState(mockRemoteId)?.highestReceivedSeq,
      ).toBe(1);
    });

    it('leaves highestReceivedSeq alone on processing error', async () => {
      const remote = makeRemote();

      // First, process a valid message to set highestReceivedSeq to 1
      const validMessage = JSON.stringify({
        seq: 1,
        method: 'deliver',
        params: ['notify', [['rp+3', false, { body: '"value"', slots: [] }]]],
      });
      await receiveAndRunCrank(remote, validMessage);
      expect(
        mockKernelStore.getRemoteSeqState(mockRemoteId)?.highestReceivedSeq,
      ).toBe(1);

      // Now send a message that will cause an error
      const badMessage = JSON.stringify({
        seq: 2,
        method: 'deliver',
        params: ['bogus'], // Unknown delivery method
      });

      await expect(remote.deliverInbound(badMessage)).rejects.toThrow(
        'unknown remote delivery method bogus',
      );

      // highestReceivedSeq should still be 1: the throw comes before it is
      // written. The map-backed store cannot roll back, so this tests the write
      // order, not the rollback.
      // Send another message with seq=2 to verify it's not considered a duplicate
      vi.mocked(mockKernelQueue.resolvePromises).mockClear();
      const retryMessage = JSON.stringify({
        seq: 2,
        method: 'deliver',
        params: ['notify', [['rp+4', false, { body: '"value2"', slots: [] }]]],
      });
      await receiveAndRunCrank(remote, retryMessage);
      expect(mockKernelQueue.resolvePromises).toHaveBeenCalledTimes(1);
    });
  });

  describe('handlePeerRestart', () => {
    it('resets sequence numbers for fresh start', async () => {
      const remote = makeRemote();

      // Build up some state by sending and receiving messages
      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];
      await deliverAndCommit(remote.deliverNotify(resolutions));
      await receiveAndRunCrank(
        remote,
        JSON.stringify({
          seq: 5,
          method: 'deliver',
          params: ['notify', resolutions],
        }),
      );

      // Call handlePeerRestart
      remote.handlePeerRestart();

      // Send a new message - should start from seq=1
      vi.mocked(mockRemoteComms.sendRemoteMessage).mockClear();
      await deliverAndCommit(remote.deliverNotify(resolutions));

      const sentString = vi.mocked(mockRemoteComms.sendRemoteMessage).mock
        .calls[0]![1];
      const parsed = JSON.parse(sentString);
      expect(parsed.seq).toBe(1);
      // ack should not be included since highestReceivedSeq was reset to 0
      expect(parsed.ack).toBeUndefined();
    });

    it('clears persisted sequence state', async () => {
      const remote = makeRemote();

      // Build up state
      const promiseRRef = 'rp+3';
      const resolutions: VatOneResolution[] = [
        [promiseRRef, false, { body: '"resolved value"', slots: [] }],
      ];
      await deliverAndCommit(remote.deliverNotify(resolutions));

      // Verify state exists before restart
      expect(mockKernelStore.getRemoteSeqState(mockRemoteId)).toBeDefined();

      // Call handlePeerRestart
      remote.handlePeerRestart();

      // Verify state was cleared
      expect(mockKernelStore.getRemoteSeqState(mockRemoteId)).toBeUndefined();
    });

    it('rejects pending URL redemptions', async () => {
      const remote = makeRemote();

      // Start a redemption but don't resolve it
      const redeemPromise = remote.redeemOcapURL('ocap:test@peer,relay');

      // Call handlePeerRestart
      remote.handlePeerRestart();

      // The pending redemption should be rejected
      await expect(redeemPromise).rejects.toThrow('Remote peer restarted');
    });

    it('resets remoteGcRequested flag so BOYD is sent to new incarnation', async () => {
      const remote = makeRemote();

      // Receive BOYD from remote — sets the ping-pong prevention flag
      await receiveAndRunCrank(
        remote,
        JSON.stringify({
          seq: 1,
          method: 'deliver',
          params: ['bringOutYourDead'],
        }),
      );

      // Peer restarts — flag should be cleared
      remote.handlePeerRestart();

      // Next deliverBringOutYourDead should send BOYD (not suppress it)
      await deliverAndCommit(remote.deliverBringOutYourDead());
      expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledWith(
        mockRemotePeerId,
        expect.any(String),
      );
    });
  });

  describe('ack timeout retransmit', () => {
    // SES lockdown freezes Date, preventing vi.useFakeTimers(); spy on
    // setTimeout instead and invoke captured callbacks directly.
    type PendingTimer = {
      callback: () => void;
      delay: number;
    };
    let pendingTimers: PendingTimer[];
    let setTimeoutSpy: ReturnType<typeof vi.spyOn>;
    let clearTimeoutSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      pendingTimers = [];
      setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
        callback: () => void,
        delay: number,
      ) => {
        pendingTimers.push({ callback, delay });
        return pendingTimers.length as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout);
      clearTimeoutSpy = vi
        .spyOn(globalThis, 'clearTimeout')
        .mockImplementation((handle: unknown) => {
          if (typeof handle === 'number') {
            pendingTimers[handle - 1] = {
              callback: () => undefined,
              delay: 0,
            };
          }
        });
    });

    afterEach(() => {
      setTimeoutSpy.mockRestore();
      clearTimeoutSpy.mockRestore();
    });

    /**
     * Trigger the most recent timer still armed, once: one that has fired or
     * been cleared is skipped, so a handle that arms no new one stops here.
     */
    function fireLastAckTimer(): void {
      for (let i = pendingTimers.length - 1; i >= 0; i -= 1) {
        const timer = pendingTimers[i];
        if (timer && timer.delay > 0) {
          pendingTimers[i] = { callback: () => undefined, delay: 0 };
          timer.callback();
          return;
        }
      }
    }

    it('sends pending messages sequentially, awaiting each before the next', async () => {
      const remote = RemoteHandle.make({
        remoteId: mockRemoteId,
        peerId: mockRemotePeerId,
        kernelStore: mockKernelStore,
        kernelQueue: mockKernelQueue,
        remoteComms: mockRemoteComms,
        ackTimeoutMs: 100,
      });

      await deliverAndCommit(
        remote.deliverNotify([['rp+1', false, { body: '"first"', slots: [] }]]),
      );
      await deliverAndCommit(
        remote.deliverNotify([
          ['rp+2', false, { body: '"second"', slots: [] }],
        ]),
      );

      // send 1 stays pending until we resolve it.
      const sendCalls: string[] = [];
      let resolveFirst!: () => void;
      const firstPromise = new Promise<void>((resolve) => {
        resolveFirst = resolve;
      });
      vi.mocked(mockRemoteComms.sendRemoteMessage).mockReset();
      vi.mocked(mockRemoteComms.sendRemoteMessage).mockImplementation(
        async (_peer, payload) => {
          sendCalls.push(payload);
          if (sendCalls.length === 1) {
            await firstPromise;
          }
          return undefined;
        },
      );

      fireLastAckTimer();
      // Yield to microtasks so the first iteration's await sees the pending
      // promise but hasn't yet moved on.
      await Promise.resolve();
      await Promise.resolve();
      expect(sendCalls).toHaveLength(1);

      resolveFirst();
      await drainSends();
      expect(sendCalls).toHaveLength(2);
    });

    it('stops retransmitting at a peer restart and gives up only when the retries run out', async () => {
      const onGiveUp = vi.fn();
      const remote = RemoteHandle.make({
        remoteId: mockRemoteId,
        peerId: mockRemotePeerId,
        kernelStore: mockKernelStore,
        kernelQueue: mockKernelQueue,
        remoteComms: mockRemoteComms,
        ackTimeoutMs: 100,
        onGiveUp,
      });

      await deliverAndCommit(
        remote.deliverNotify([['rp+1', false, { body: '"a"', slots: [] }]]),
      );
      await deliverAndCommit(
        remote.deliverNotify([['rp+2', false, { body: '"b"', slots: [] }]]),
      );

      // Synthesize a PeerRestartedError-shaped rejection (the real class is
      // transport-internal; isTerminalSendError matches by `error.name`).
      const peerRestarted = Object.assign(
        new Error('Remote peer restarted: message not sent'),
        { name: 'PeerRestartedError' },
      );
      vi.mocked(mockRemoteComms.sendRemoteMessage).mockReset();
      vi.mocked(mockRemoteComms.sendRemoteMessage).mockRejectedValue(
        peerRestarted,
      );

      fireLastAckTimer();
      await drainSends();

      expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledTimes(1);
      expect(onGiveUp).not.toHaveBeenCalled();

      // The first expiry was retry 1 of MAX_RETRIES (3); the fourth gives up.
      for (let expiry = 2; expiry <= 4; expiry += 1) {
        fireLastAckTimer();
        await drainSends();
      }
      expect(mockKernelQueue.enqueueInbox).toHaveBeenCalledWith(
        'give up on a remote',
        expect.any(Function),
      );
      expect(onGiveUp).toHaveBeenCalledWith(mockRemotePeerId);
    });

    it('does not give up on a remote a restart holds', async () => {
      const onGiveUp = vi.fn();
      const remote = RemoteHandle.make({
        remoteId: mockRemoteId,
        peerId: mockRemotePeerId,
        kernelStore: mockKernelStore,
        kernelQueue: mockKernelQueue,
        remoteComms: mockRemoteComms,
        ackTimeoutMs: 100,
        onGiveUp,
      });
      await deliverAndCommit(
        remote.deliverNotify([['rp+1', false, { body: '"a"', slots: [] }]]),
      );
      // Unanswered while the peer was down.
      for (let expiry = 1; expiry <= 3; expiry += 1) {
        fireLastAckTimer();
        await drainSends();
      }

      remote.holdForRestart();
      // Sent while held, which arms the timer again.
      await deliverAndCommit(
        remote.deliverNotify([['rp+2', false, { body: '"b"', slots: [] }]]),
      );
      for (let expiry = 1; expiry <= 4; expiry += 1) {
        fireLastAckTimer();
        await drainSends();
      }

      expect(onGiveUp).not.toHaveBeenCalled();
    });

    it('sends no standalone ACK while held for a restart', async () => {
      const remote = makeRemote();
      await receiveAndRunCrank(
        remote,
        JSON.stringify({
          seq: 1,
          method: 'deliver',
          params: ['bringOutYourDead'],
        }),
      );
      remote.holdForRestart();

      // The delayed-ACK timer, the only one armed.
      fireLastAckTimer();
      await drainSends();
      expect(mockRemoteComms.sendRemoteMessage).not.toHaveBeenCalled();
    });

    it('logs and continues on transient send errors', async () => {
      const onGiveUp = vi.fn();
      const remote = RemoteHandle.make({
        remoteId: mockRemoteId,
        peerId: mockRemotePeerId,
        kernelStore: mockKernelStore,
        kernelQueue: mockKernelQueue,
        remoteComms: mockRemoteComms,
        ackTimeoutMs: 100,
        onGiveUp,
      });

      await deliverAndCommit(
        remote.deliverNotify([['rp+1', false, { body: '"a"', slots: [] }]]),
      );
      await deliverAndCommit(
        remote.deliverNotify([['rp+2', false, { body: '"b"', slots: [] }]]),
      );

      vi.mocked(mockRemoteComms.sendRemoteMessage).mockReset();
      vi.mocked(mockRemoteComms.sendRemoteMessage)
        .mockRejectedValueOnce(new Error('temporary network glitch'))
        .mockResolvedValueOnce(undefined);

      fireLastAckTimer();
      await drainSends();

      // Both iterations ran — the transient failure didn't abort.
      expect(mockRemoteComms.sendRemoteMessage).toHaveBeenCalledTimes(2);
      expect(onGiveUp).not.toHaveBeenCalled();
    });
  });

  describe('first-send terminal errors', () => {
    it.each([
      [
        'IntentionalCloseError',
        Object.assign(new Error('intentional close'), {
          name: 'IntentionalCloseError',
        }),
      ],
      [
        'NetworkStoppedError',
        Object.assign(new Error('Network stopped'), {
          name: 'NetworkStoppedError',
        }),
      ],
    ])(
      'rejects pending and fires onGiveUp when initial send rejects with %s',
      async (_name, terminalError) => {
        const onGiveUp = vi.fn();
        const remote = RemoteHandle.make({
          remoteId: mockRemoteId,
          peerId: mockRemotePeerId,
          kernelStore: mockKernelStore,
          kernelQueue: mockKernelQueue,
          remoteComms: mockRemoteComms,
          ackTimeoutMs: 100,
          onGiveUp,
        });

        vi.mocked(mockRemoteComms.sendRemoteMessage).mockRejectedValueOnce(
          terminalError,
        );

        const redeem = remote.redeemOcapURL('ocap:something@peer,relay');
        // Drain microtasks so the catch handler runs.
        for (let i = 0; i < 5; i += 1) {
          await Promise.resolve();
        }

        // The redemption rejects with the giveUp/rejectAllPending reason,
        // which is the terminal error's message string.
        await expect(redeem).rejects.toThrow(terminalError.message);
        expect(mockKernelQueue.enqueueInbox).toHaveBeenCalledWith(
          'give up on a remote',
          expect.any(Function),
        );
        expect(onGiveUp).toHaveBeenCalledWith(mockRemotePeerId);
      },
    );

    it('leaves a peer restart to the incarnation crank', async () => {
      const onGiveUp = vi.fn();
      const remote = RemoteHandle.make({
        remoteId: mockRemoteId,
        peerId: mockRemotePeerId,
        kernelStore: mockKernelStore,
        kernelQueue: mockKernelQueue,
        remoteComms: mockRemoteComms,
        ackTimeoutMs: 100,
        onGiveUp,
      });

      vi.mocked(mockRemoteComms.sendRemoteMessage).mockRejectedValueOnce(
        Object.assign(new Error('peer restarted'), {
          name: 'PeerRestartedError',
        }),
      );

      const redeem = remote.redeemOcapURL('ocap:something@peer,relay');
      await drainSends();
      expect(onGiveUp).not.toHaveBeenCalled();

      remote.finalizePeerRestart();
      await expect(redeem).rejects.toThrow('Remote peer restarted');
    });
  });

  describe('before a transport is attached', () => {
    /**
     * Leave messages 2 and 3 in the store, as a kernel that stopped before
     * the peer acknowledged them would.
     */
    function inheritQueue(): void {
      mockKernelStore.setRemoteNextSendSeq(mockRemoteId, 3);
      mockKernelStore.setRemoteStartSeq(mockRemoteId, 2);
      mockKernelStore.setPendingMessage(mockRemoteId, 2, 'message 2');
      mockKernelStore.setPendingMessage(mockRemoteId, 3, 'message 3');
    }

    it('writes a delivery down and sends it, after the inherited queue, once attached', async () => {
      inheritQueue();
      const remote = makeRestoredRemote();

      await deliverAndCommit(remote.deliverBringOutYourDead());
      const sentBefore = sentStrings();
      const written = mockKernelStore.getPendingMessage(mockRemoteId, 4);
      remote.attachTransport({ remoteComms: mockRemoteComms });
      await drainSends();

      expect({
        sentBefore,
        written: JSON.parse(written as string).params,
        sent: sentStrings(),
      }).toStrictEqual({
        sentBefore: [],
        written: ['bringOutYourDead'],
        sent: ['message 2', 'message 3', written],
      });
    });

    it.each([
      ['its messages', inheritQueue],
      [
        'nothing stored at its numbers',
        () => {
          mockKernelStore.setRemoteNextSendSeq(mockRemoteId, 3);
          mockKernelStore.setRemoteStartSeq(mockRemoteId, 2);
        },
      ],
    ])(
      'arms the ACK timer for an inherited queue holding %s only once attached',
      (_queue, inherit) => {
        inherit();
        const setTimeoutSpy = vi
          .spyOn(globalThis, 'setTimeout')
          .mockReturnValue(1 as unknown as ReturnType<typeof setTimeout>);
        const remote = makeRestoredRemote();
        const delaysBefore = setTimeoutSpy.mock.calls.map(([, delay]) => delay);
        remote.attachTransport({
          remoteComms: mockRemoteComms,
          ackTimeoutMs: 100,
        });

        expect({
          delaysBefore,
          delays: setTimeoutSpy.mock.calls.map(([, delay]) => delay),
        }).toStrictEqual({ delaysBefore: [], delays: [100] });
      },
    );

    it('sends nothing the ended incarnation was owed when attached while held for a restart', async () => {
      inheritQueue();
      const remote = makeRestoredRemote();
      await deliverAndCommit(remote.deliverBringOutYourDead());
      remote.holdForRestart();

      remote.attachTransport({ remoteComms: mockRemoteComms });
      await drainSends();
      const sentWhileHeld = sentStrings();
      remote.handlePeerRestart();
      await deliverAndCommit(remote.deliverBringOutYourDead());

      expect({
        sentWhileHeld,
        sent: sentStrings().map((sent) => JSON.parse(sent).seq),
      }).toStrictEqual({ sentWhileHeld: [], sent: [1] });
    });
  });

  describe('restart hold', () => {
    it('sends nothing while held, and sends again once the restart is handled', async () => {
      const remote = makeRemote();
      remote.holdForRestart();

      await deliverAndCommit(remote.deliverBringOutYourDead());
      expect(mockRemoteComms.sendRemoteMessage).not.toHaveBeenCalled();

      remote.handlePeerRestart();
      await deliverAndCommit(remote.deliverBringOutYourDead());
      expect(sentStrings().map((sent) => JSON.parse(sent).seq)).toStrictEqual([
        1,
      ]);
    });

    it('refuses a redemption while held, writing nothing down', async () => {
      const remote = makeRemote();
      remote.holdForRestart();

      await expect(remote.redeemOcapURL('ocap:x@peer')).rejects.toThrow(
        'Remote peer restarted',
      );
      expect(
        mockKernelStore.getPendingMessage(mockRemoteId, 1),
      ).toBeUndefined();
    });

    it('retires the sends waiting their turn, which a release does not revive', async () => {
      const remote = makeRemote();
      let finishFirst!: () => void;
      vi.mocked(mockRemoteComms.sendRemoteMessage).mockImplementationOnce(
        async () =>
          new Promise<undefined>((resolve) => {
            finishFirst = () => resolve(undefined);
          }),
      );
      await deliverAndCommit(remote.deliverBringOutYourDead());
      await deliverAndCommit(remote.deliverBringOutYourDead());
      expect(sentStrings()).toHaveLength(1);

      remote.holdForRestart();
      // The wipe that discards the waiting restart.
      mockKernelStore.clearRemoteSeqState(mockRemoteId);
      remote.releaseRestartHold();
      finishFirst();
      await drainSends();
      expect(sentStrings()).toHaveLength(1);

      await deliverAndCommit(remote.deliverBringOutYourDead());
      expect(sentStrings().map((sent) => JSON.parse(sent).seq)).toStrictEqual([
        1, 1,
      ]);
    });

    /**
     * A notify from the peer.
     *
     * @param seq - Its sequence number.
     * @returns The message, as it arrives.
     */
    const notifyFromPeer = (seq: number): string =>
      JSON.stringify({
        seq,
        method: 'deliver',
        params: ['notify', [['rp+3', false, { body: '"v"', slots: [] }]]],
      });

    it('takes the replacing incarnation’s first message once a wipe releases it', async () => {
      const remote = makeRemote();
      await receiveAndRunCrank(remote, notifyFromPeer(1));
      remote.holdForRestart();
      mockKernelStore.clearRemoteSeqState(mockRemoteId);
      remote.releaseRestartHold();

      await receiveAndRunCrank(remote, notifyFromPeer(1));
      expect(mockKernelQueue.resolvePromises).toHaveBeenCalledTimes(2);
    });

    it('leaves a pending redemption to its timeout when a wipe releases the hold', async () => {
      const remote = makeRemote();
      const settled = vi.fn();
      remote.redeemOcapURL('ocap:x@peer').then(settled).catch(settled);
      await drainSends();
      remote.holdForRestart();
      mockKernelStore.clearRemoteSeqState(mockRemoteId);
      remote.releaseRestartHold();
      await drainSends();

      expect(settled).not.toHaveBeenCalled();
      remote.cleanup();
    });

    it('leaves a remote that no restart holds as it is when released', async () => {
      const remote = makeRemote();
      await receiveAndRunCrank(remote, notifyFromPeer(1));
      remote.releaseRestartHold();

      await receiveAndRunCrank(remote, notifyFromPeer(1));
      expect(mockKernelQueue.resolvePromises).toHaveBeenCalledOnce();
    });
  });

  describe('handlePeerRestart c-list teardown', () => {
    it('clears the peer’s "+"-direction c-list entries via forgetEndpointImports', async () => {
      const remote = makeRemote();

      // Seed an object export from the peer (peer-allocated eref ro+5
      // mapped to a fresh kernel object).
      const eref = asRRef('ro+5');
      const kref = mockKernelStore.exportFromEndpoint(mockRemoteId, eref);

      // Sanity: c-list is populated in both directions before restart.
      // Use the raw `krefToEref`/`erefToKref` lookups (not the translating
      // wrappers, which flip RRef polarity for receiver-frame interpretation).
      expect(mockKernelStore.erefToKref(mockRemoteId, eref)).toBe(kref);
      expect(mockKernelStore.krefToEref(mockRemoteId, kref)).toBe(eref);

      remote.handlePeerRestart();

      // Both halves of the c-list pair are gone after restart.
      expect(mockKernelStore.erefToKref(mockRemoteId, eref)).toBeUndefined();
      expect(mockKernelStore.krefToEref(mockRemoteId, kref)).toBeUndefined();
    });
  });
});
