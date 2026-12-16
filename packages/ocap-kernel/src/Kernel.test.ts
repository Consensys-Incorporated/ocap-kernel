import { makePromiseKit } from '@endo/promise-kit';
import { VatNotFoundError } from '@consensys/kernel-errors';
import type { KernelDatabase } from '@consensys/kernel-store';
import type { JsonRpcMessage } from '@consensys/kernel-utils';
import { delay, waitUntilQuiescent } from '@consensys/kernel-utils';
import { Logger } from '@consensys/logger';
import type { DuplexStream } from '@consensys/streams';
import type { Mocked, MockInstance } from 'vitest';
import { assert, describe, it, expect, vi, beforeEach } from 'vitest';

import { Kernel } from './Kernel.ts';
import { kser } from './liveslots/kernel-marshal.ts';
import type {
  VatConfig,
  OnRunLoopFailure,
  PlatformServices,
  ClusterConfig,
  CrankResult,
  InboxOutcome,
  RunLoopItem,
  QueueMessageResult,
  RunQueueItem,
  SubclusterId,
} from './types.ts';
import { VatHandle } from './vats/VatHandle.ts';
import { asKRef, asSubclusterId, asVatId } from '../test/branded.ts';
import { KernelServiceManager } from './KernelServiceManager.ts';
import type { KernelObjectHost } from './kernel-object-host.ts';
import * as storeModule from './store/index.ts';
import { makeKernelStore } from './store/index.ts';
import type { KernelStore } from './store/index.ts';
import { makeMapKernelDatabase } from '../test/storage.ts';
import { makeTestParty, seedIdentity } from '../test/identity.ts';
import { verifyAccountabilityExport } from './accountability/export.ts';
import type { AccountabilityExport } from './accountability/record-struct.ts';
import { verifyKernelSignature } from './accountability/signing.ts';
import { markStoreFaults } from './store/utils/store-fault.ts';

const mocks = vi.hoisted(() => {
  class KernelQueue {
    static lastInstance: KernelQueue;

    enqueueMessage = vi
      .fn()
      .mockResolvedValue({ body: '{"result":"ok"}', slots: [] });

    releaseResultIfHeld = vi.fn().mockResolvedValue(true);

    // On the prototype, for a test to spy on before `Kernel.make` calls it.
    releaseAbandonedResults(): number {
      return 0;
    }

    #runLoopFailure: Error | undefined;

    #rejectRunLoop: ((error: Error) => void) | undefined;

    /**
     * The router's dispatch, so queued work can be carried out as a crank
     * would carry it out.
     */
    #deliver: ((item: RunLoopItem) => Promise<unknown>) | undefined;

    #endRunLoop: (() => void) | undefined;

    #running = false;

    #stopped = false;

    // Like the real run loop, this settles only when the kernel dies or
    // `endRunLoop` ends it, and `getRunLoopStatus` reports which.
    run = vi.fn(async (deliver: (item: RunLoopItem) => Promise<unknown>) => {
      this.#deliver = deliver;
      this.#running = true;
      return new Promise<void>((resolve, reject) => {
        this.#rejectRunLoop = reject;
        this.#endRunLoop = resolve;
      });
    });

    /**
     * Fail the run loop, in the order the real `KernelQueue.run` does: the
     * status flips before the rejection is observable. Does not reproduce
     * `#failRunLoop`'s rejection of in-flight subscriptions.
     *
     * @param error - The error that killed the run loop.
     */
    killRunLoop(error: Error): void {
      this.#runLoopFailure = error;
      this.#running = false;
      this.#rejectRunLoop?.(error);
      for (const reject of this.#runLoopDeathWaiters) {
        reject(error);
      }
      this.#runLoopDeathWaiters.clear();
    }

    getRunLoopStatus = vi.fn(() => {
      if (this.#runLoopFailure) {
        return {
          state: 'failed',
          error: this.#runLoopFailure.message,
          detail: `{"message":"${this.#runLoopFailure.message}"}`,
        };
      }
      if (this.#stopped) {
        return { state: 'stopped' };
      }
      return { state: this.#running ? 'running' : 'idle' };
    });

    // Run at once, standing in for the item's crank; a throw kills the run
    // loop, as it would there.
    enqueueInbox = vi.fn(
      async (
        what: string,
        work: () => InboxOutcome<unknown> | Promise<InboxOutcome<unknown>>,
      ) => {
        if (this.#runLoopFailure) {
          throw new Error(`Kernel run loop died; cannot ${what}`);
        }
        if (this.#stopped) {
          throw new Error(`Kernel run loop is stopped; cannot ${what}`);
        }
        let outcome: InboxOutcome<unknown>;
        try {
          outcome = await work();
        } catch (error) {
          this.killRunLoop(error as Error);
          throw error;
        }
        await outcome.afterCommit?.();
        if ('failure' in outcome) {
          throw outcome.failure;
        }
        return outcome.value;
      },
    );

    discardInbox = vi.fn();

    // Ends a running loop at once, standing in for the real one ending
    // between cranks.
    endRunLoop = vi.fn(async () => {
      if (this.#running) {
        this.#running = false;
        this.#stopped = true;
        this.#endRunLoop?.();
      }
    });

    discardArrivals = vi.fn();

    abandonSubscriptions = vi.fn();

    // A stand-in for the run loop: the item is delivered through the router,
    // on a later turn, exactly as a crank would deliver it.
    enqueueRestartVat = vi.fn(async (vatId: string) => {
      this.#deliverLater({ type: 'restartVat', vatId } as RunQueueItem);
    });

    enqueueTerminateVat = vi.fn(async (vatId: string, reason?: unknown) => {
      this.#deliverLater({
        type: 'terminateVat',
        vatId,
        ...(reason ? { reason } : {}),
      } as RunQueueItem);
    });

    /**
     * @param item - The queued item to hand to the router on a later turn.
     */
    #deliverLater(item: RunQueueItem): void {
      queueMicrotask(() => {
        this.#runCrank(item).catch((error: unknown) => {
          throw error;
        });
      });
    }

    /**
     * Deliver an item and run what follows its commit, as a crank does. No
     * test here aborts one.
     *
     * @param item - The item to deliver.
     */
    async #runCrank(item: RunQueueItem): Promise<void> {
      const crankResult = (await this.#deliver?.(item)) as
        | CrankResult
        | undefined;
      await crankResult?.afterCommit?.();
    }

    onRunLoopDeath = vi.fn((reject: (error: Error) => void) => {
      this.#runLoopDeathWaiters.add(reject);
      return () => {
        this.#runLoopDeathWaiters.delete(reject);
      };
    });

    readonly #runLoopDeathWaiters = new Set<(error: Error) => void>();

    assertRunLoopAlive = vi.fn((what: string) => {
      if (this.#runLoopFailure) {
        throw new Error(`Kernel run loop died; cannot ${what}`, {
          cause: this.#runLoopFailure,
        });
      }
    });

    throwIfPanicked = vi.fn();

    assertInboxOpen = vi.fn((what: string) => {
      this.assertRunLoopAlive(what);
      if (this.#stopped) {
        throw new Error(`Kernel run loop is stopped; cannot ${what}`);
      }
    });

    stop = vi.fn();

    constructor() {
      (this.constructor as typeof KernelQueue).lastInstance = this;
    }

    waitForCrank = vi.fn().mockResolvedValue(undefined);

    writeMessage = vi.fn(() => ({
      answer: Promise.resolve({ body: '{"result":"ok"}', slots: [] }),
    }));

    resolvePromises = vi.fn();
  }

  class RemoteManager {
    static lastInstance: RemoteManager;

    cleanup = vi.fn();

    isRemoteCommsInitialized = vi.fn().mockReturnValue(false);

    isIdentityInitialized = vi.fn().mockReturnValue(false);

    setMessageHandler = vi.fn();

    applyIncarnationChange = vi.fn().mockReturnValue({});

    releaseRestartHolds = vi.fn();

    initIdentity = vi.fn().mockResolvedValue(undefined);

    initRemoteComms = vi.fn().mockResolvedValue(undefined);

    reapRemotes = vi.fn();

    restoreRemotes = vi.fn();

    closeConnection = vi.fn().mockResolvedValue(undefined);

    reconnectPeer = vi.fn().mockResolvedValue(undefined);

    registerLocationHints = vi.fn().mockResolvedValue(undefined);

    getPeerId = vi.fn().mockReturnValue('mock-peer-id');

    constructor() {
      (this.constructor as typeof RemoteManager).lastInstance = this;
    }
  }

  return { KernelQueue, RemoteManager };
});

vi.mock('./KernelQueue.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./KernelQueue.ts')>()),
  KernelQueue: mocks.KernelQueue,
}));

vi.mock('./remotes/kernel/RemoteManager.ts', () => {
  return { RemoteManager: mocks.RemoteManager };
});

const makeMockVatConfig = (): VatConfig => ({
  sourceSpec: 'not-really-there.js',
});

const makeSingleVatClusterConfig = (): ClusterConfig => ({
  bootstrap: 'testVat',
  vats: {
    testVat: makeMockVatConfig(),
  },
});

const makeMockClusterConfig = (): ClusterConfig => ({
  bootstrap: 'alice',
  vats: {
    alice: {
      bundleSpec: 'http://localhost:3000/sample-vat.bundle',
      parameters: {
        name: 'Alice',
      },
    },
  },
});

describe('Kernel', () => {
  let mockPlatformServices: PlatformServices;
  let launchWorkerMock: MockInstance;
  let terminateWorkerMock: MockInstance;
  let makeVatHandleMock: MockInstance;
  let vatHandles: Mocked<VatHandle>[];
  let mockKernelDatabase: KernelDatabase;

  beforeEach(async () => {
    mockPlatformServices = {
      launch: async () =>
        ({}) as unknown as DuplexStream<JsonRpcMessage, JsonRpcMessage>,
      terminate: async () => undefined,
      terminateAll: async () => undefined,
      stopRemoteComms: vi.fn(async () => undefined),
      resetAllBackoffs: vi.fn(async () => undefined),
      getListenAddresses: vi.fn(() => []),
    } as unknown as PlatformServices;

    launchWorkerMock = vi
      .spyOn(mockPlatformServices, 'launch')
      .mockResolvedValue({ end: vi.fn() } as unknown as DuplexStream<
        JsonRpcMessage,
        JsonRpcMessage
      >);
    terminateWorkerMock = vi
      .spyOn(mockPlatformServices, 'terminate')
      .mockResolvedValue(undefined);

    vatHandles = [];
    makeVatHandleMock = vi
      .spyOn(VatHandle, 'make')
      .mockImplementation(async ({ vatId, vatConfig }) => {
        const vatHandle = {
          vatId,
          config: vatConfig,
          init: vi.fn(),
          terminate: vi.fn().mockResolvedValue(undefined),
          expectClose: vi.fn(),
          handleMessage: vi.fn(),
          deliverMessage: vi.fn(),
          deliverNotify: vi.fn(),
          sendVatCommand: vi.fn(),
          ping: vi.fn(),
        } as unknown as VatHandle;
        vatHandles.push(vatHandle as Mocked<VatHandle>);
        return vatHandle;
      });

    mockKernelDatabase = makeMapKernelDatabase();
  });

  describe('constructor()', () => {
    it('initializes the kernel without errors', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      expect(kernel).toBeDefined();
    });

    it('registers the kernel services it is given before the run loop starts', async () => {
      const register = vi.spyOn(
        KernelServiceManager.prototype,
        'registerKernelServiceObject',
      );
      const service = { chat: vi.fn() };
      const db = makeMapKernelDatabase();

      await Kernel.make(mockPlatformServices, db, {
        kernelServices: [{ name: 'languageModelService', service }],
      });

      const call = register.mock.calls.findIndex(
        ([name]) => name === 'languageModelService',
      );
      expect(call).not.toBe(-1);
      expect(register.mock.invocationCallOrder[call]).toBeLessThan(
        mocks.KernelQueue.lastInstance.run.mock.invocationCallOrder[0] ?? 0,
      );
      expect(
        db.kernelKVStore.get('kernelService.languageModelService'),
      ).toBeDefined();
    });

    it('makes a kernel service given as makeService with a host of its own', async () => {
      const register = vi.spyOn(
        KernelServiceManager.prototype,
        'registerKernelServiceObject',
      );
      const service = { chat: vi.fn() };
      const makeService = vi.fn((_host: KernelObjectHost) => service);

      await Kernel.make(mockPlatformServices, makeMapKernelDatabase(), {
        kernelServices: [{ name: 'languageModelService', makeService }],
      });

      expect({
        host: Object.keys(makeService.mock.calls[0]?.[0] ?? {}).sort(),
        registered: register.mock.calls.find(
          ([name]) => name === 'languageModelService',
        )?.[1],
      }).toStrictEqual({
        host: ['handOut'],
        registered: service,
      });
    });

    it('honors resetStorage option and clears persistent state', async () => {
      const db = makeMapKernelDatabase();
      db.kernelKVStore.set('foo', 'bar');
      // Create with resetStorage should clear existing keys
      await Kernel.make(mockPlatformServices, db, {
        resetStorage: true,
      });
      expect(db.kernelKVStore.get('foo')).toBeUndefined();
    });
  });

  describe('init()', () => {
    it('initializes the kernel store', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      expect(kernel.getVatIds()).toStrictEqual(['v1']);
    });

    it('initializes and starts the kernel queue', async () => {
      await Kernel.make(mockPlatformServices, mockKernelDatabase);
      const queueInstance = mocks.KernelQueue.lastInstance;
      expect(queueInstance.run).toHaveBeenCalledTimes(1);
    });

    it('recovers vats from persistent storage on startup', async () => {
      const db = makeMapKernelDatabase();
      // Launch initial kernel and vat
      const kernel1 = await Kernel.make(mockPlatformServices, db);
      await kernel1.launchSubcluster(makeSingleVatClusterConfig());
      expect(kernel1.getVatIds()).toStrictEqual(['v1']);
      // Clear spies
      launchWorkerMock.mockClear();
      makeVatHandleMock.mockClear();

      // New kernel should recover existing vat immediately during make()
      const kernel2 = await Kernel.make(mockPlatformServices, db);

      // The vat should be recovered immediately
      expect(launchWorkerMock).toHaveBeenCalledOnce();
      expect(makeVatHandleMock).toHaveBeenCalledOnce();
      expect(kernel2.getVatIds()).toStrictEqual(['v1']);
    });

    it.each([
      { outcome: 'succeeds', stopError: undefined },
      { outcome: 'fails', stopError: new Error('worker would not stop') },
    ])(
      'stops the workers it started and rejects when a termination at boot fails and the stop $outcome',
      async ({ stopError }) => {
        const db = makeMapKernelDatabase();
        const makeListener = () => ({
          accept: async () => null,
          close: vi.fn(async () => undefined),
        });
        const listeners: ReturnType<typeof makeListener>[] = [];
        const ioListenerFactory = async () => {
          const listener = makeListener();
          listeners.push(listener);
          return listener;
        };
        const kernel1 = await Kernel.make(mockPlatformServices, db, {
          ioListenerFactory,
        });
        await kernel1.launchSubcluster({
          bootstrap: 'broken',
          vats: { broken: makeMockVatConfig(), other: makeMockVatConfig() },
          io: { repl: { type: 'console' } },
        });
        await kernel1.stop();
        vatHandles.length = 0;
        launchWorkerMock.mockImplementation(async (vatId: string) => {
          if (vatId === 'v1') {
            throw new Error('bundle not found');
          }
          return { end: vi.fn() };
        });
        const refusal = new Error('disk full');
        const set = db.kernelKVStore.set.bind(db.kernelKVStore);
        vi.spyOn(db.kernelKVStore, 'set').mockImplementation((key, value) => {
          if (key === 'vats.terminated') {
            throw refusal;
          }
          set(key, value);
        });
        const terminateAll = vi.spyOn(mockPlatformServices, 'terminateAll');
        if (stopError) {
          terminateAll.mockRejectedValueOnce(stopError);
        }
        const logger = new Logger('test');
        const logError = vi.spyOn(logger, 'error').mockReturnValue();
        const stopFailure =
          'Failed to stop the vat workers of a kernel that did not start:';

        await expect(
          Kernel.make(mockPlatformServices, db, { logger, ioListenerFactory }),
        ).rejects.toBe(refusal);

        // Told first, or the stop would end its channel as a lost vat's and
        // queue its termination for the next boot.
        const [other] = vatHandles;
        expect({
          handles: vatHandles.length,
          toldBeforeStop:
            (other?.expectClose.mock.invocationCallOrder[0] ?? Infinity) <
            (terminateAll.mock.invocationCallOrder[0] ?? 0),
          terminateAll: terminateAll.mock.calls.length,
          listenersClosed: listeners.map(
            (listener) => listener.close.mock.calls.length,
          ),
          runLoopStarted: mocks.KernelQueue.lastInstance.run.mock.calls.length,
          stopLogged: logError.mock.calls
            .filter(([message]) => message === stopFailure)
            .map(([, error]) => error),
        }).toStrictEqual({
          handles: 1,
          toldBeforeStop: true,
          terminateAll: 1,
          // The first kernel's, at its stop, and the one this boot restored.
          listenersClosed: [1, 1],
          runLoopStarted: 0,
          stopLogged: stopError ? [stopError] : [],
        });
      },
    );
  });

  describe('queueMessage()', () => {
    it('enqueues a message and returns the result', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      const result = await kernel.queueMessage(asKRef('ko1'), 'hello', []);
      expect(result).toStrictEqual({ body: '{"result":"ok"}', slots: [] });
    });

    it.each([
      ['releases', 'with', { body: '#"$0"', slots: ['ko2'], kpid: 'kp7' }, 1],
      ['does not release', 'without', { body: '#"pong"', slots: [] }, 0],
    ])('%s a result %s a kpid', async (_verb, _with, result, calls) => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );

      await kernel.releaseResult(result as QueueMessageResult);

      expect(
        mocks.KernelQueue.lastInstance.releaseResultIfHeld.mock.calls,
      ).toStrictEqual(calls ? [['kp7']] : []);
    });

    it('resolves when the result is not held', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      mocks.KernelQueue.lastInstance.releaseResultIfHeld.mockResolvedValue(
        false,
      );

      await kernel.releaseResult({ kpid: asKRef('kp7') });

      expect(
        mocks.KernelQueue.lastInstance.releaseResultIfHeld.mock.calls,
      ).toStrictEqual([['kp7']]);
    });

    it.each([
      ['stopped', 'Kernel run loop is stopped; cannot release a result'],
      ['failed', 'Kernel run loop died; cannot release a result'],
    ])('resolves when the run loop has %s', async (state, refusal) => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const queue = mocks.KernelQueue.lastInstance;
      if (state === 'stopped') {
        await queue.endRunLoop();
      } else {
        queue.killRunLoop(new Error('run loop boom'));
      }
      queue.releaseResultIfHeld.mockRejectedValue(new Error(refusal));

      await kernel.releaseResult({ kpid: asKRef('kp7') });

      expect(queue.getRunLoopStatus().state).toBe(state);
    });

    it('rejects with a store fault after the run loop has stopped', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const queue = mocks.KernelQueue.lastInstance;
      const { kernelKVStore } = makeMapKernelDatabase();
      vi.spyOn(kernelKVStore, 'delete').mockImplementation(() => {
        throw new Error('disk full');
      });
      queue.releaseResultIfHeld.mockImplementation(async () =>
        markStoreFaults(kernelKVStore).delete('heldResult.kp7'),
      );
      await queue.endRunLoop();

      await expect(
        kernel.releaseResult({ kpid: asKRef('kp7') }),
      ).rejects.toThrow('disk full');
    });

    it('rejects when the release fails under a running loop', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      mocks.KernelQueue.lastInstance.releaseResultIfHeld.mockRejectedValue(
        new Error('disk full'),
      );

      await expect(
        kernel.releaseResult({ kpid: asKRef('kp7') }),
      ).rejects.toThrow('disk full');
    });

    it('releases the results a previous incarnation held when it starts', async () => {
      const sweep = vi.spyOn(
        mocks.KernelQueue.prototype,
        'releaseAbandonedResults',
      );

      await Kernel.make(mockPlatformServices, mockKernelDatabase);

      expect(sweep).toHaveBeenCalledOnce();
    });

    it('resolves while the kernel is stopping', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const queue = mocks.KernelQueue.lastInstance;
      const ended = makePromiseKit<void>();
      vi.spyOn(queue, 'endRunLoop').mockReturnValue(ended.promise);
      const stopped = kernel.stop();
      queue.releaseResultIfHeld.mockRejectedValue(
        new Error('Kernel run loop is stopping; cannot release a result'),
      );

      await kernel.releaseResult({ kpid: asKRef('kp7') });

      expect(queue.getRunLoopStatus().state).toBe('running');
      ended.resolve();
      await stopped;
    });

    it('deserializes CapData rejections into Errors', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      mocks.KernelQueue.lastInstance.enqueueMessage.mockRejectedValueOnce(
        kser(new Error('vat rejection message')),
      );
      await expect(
        kernel.queueMessage(asKRef('ko1'), 'hello', []),
      ).rejects.toThrow('vat rejection message');
    });

    it('propagates non-CapData rejections as-is', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const internalError = new Error('internal kernel error');
      mocks.KernelQueue.lastInstance.enqueueMessage.mockRejectedValueOnce(
        internalError,
      );
      await expect(
        kernel.queueMessage(asKRef('ko1'), 'hello', []),
      ).rejects.toThrow('internal kernel error');
    });
  });

  describe('launchSubcluster()', () => {
    it('launches a subcluster according to config', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const config = makeMockClusterConfig();
      await kernel.launchSubcluster(config);
      expect(launchWorkerMock).toHaveBeenCalled();
      expect(makeVatHandleMock).toHaveBeenCalled();
      const status = await kernel.getStatus();
      expect(status.subclusters).toHaveLength(1);
      expect(status.subclusters[0]?.config).toStrictEqual(config);
    });

    it('throws an error for invalid configs', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      // @ts-expect-error Intentionally passing invalid config
      await expect(kernel.launchSubcluster({})).rejects.toThrow(
        'invalid cluster config',
      );
    });

    it('throws an error when bootstrap vat name is invalid', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const invalidConfig = {
        bootstrap: 'nonexistent',
        vats: {
          alice: {
            sourceSpec: 'test.js',
          },
        },
      };
      await expect(kernel.launchSubcluster(invalidConfig)).rejects.toThrow(
        'invalid bootstrap vat name',
      );
    });

    it('returns the bootstrap message result when bootstrap vat is specified', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const config = makeMockClusterConfig();
      const result = await kernel.launchSubcluster(config);
      expect(result).toStrictEqual({
        subclusterId: 's1',
        bootstrapResult: { body: '{"result":"ok"}', slots: [] },
        rootKref: expect.stringMatching(/^ko\d+$/u),
        vatRootKrefs: { alice: expect.stringMatching(/^ko\d+$/u) },
      });
    });
  });

  describe('terminateSubcluster()', () => {
    it('terminates all vats in a subcluster', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const config = {
        bootstrap: 'alice',
        vats: {
          alice: { sourceSpec: 'alice.js' },
          bob: { sourceSpec: 'bob.js' },
        },
      };
      await kernel.launchSubcluster(config);
      const { subclusters } = await kernel.getStatus();
      const [firstSubcluster] = subclusters;
      expect(firstSubcluster).toBeDefined();
      const subclusterId = firstSubcluster?.id as SubclusterId;
      expect(subclusterId).toBeDefined();
      await kernel.terminateSubcluster(subclusterId);
      expect(terminateWorkerMock).toHaveBeenCalledTimes(2);
      expect(kernel.getVatIds()).toStrictEqual([]);
      expect(kernel.getSubcluster(subclusterId)).toBeUndefined();
    });

    it('throws when terminating non-existent subcluster', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await expect(
        kernel.terminateSubcluster('non-existent' as SubclusterId),
      ).rejects.toThrow('Subcluster does not exist.');
    });
  });

  describe('getSubcluster()', () => {
    it('returns subcluster by id', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const config = makeMockClusterConfig();
      await kernel.launchSubcluster(config);
      const { subclusters } = await kernel.getStatus();
      const [firstSubcluster] = subclusters;
      expect(firstSubcluster).toBeDefined();
      const subclusterId = firstSubcluster?.id as SubclusterId;
      expect(subclusterId).toBeDefined();
      const subcluster = kernel.getSubcluster(subclusterId);
      expect(subcluster).toBeDefined();
      expect(subcluster?.config).toStrictEqual(config);
    });

    it('returns undefined for non-existent subcluster', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      // Use valid subcluster ID format (s + number) that doesn't exist
      expect(kernel.getSubcluster(asSubclusterId('s999'))).toBeUndefined();
    });
  });

  describe('isVatInSubcluster()', () => {
    it('correctly identifies vat membership in subcluster', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const config = makeMockClusterConfig();
      await kernel.launchSubcluster(config);
      const { subclusters } = await kernel.getStatus();
      const [firstSubcluster] = subclusters;
      expect(firstSubcluster).toBeDefined();
      const subclusterId = firstSubcluster?.id as SubclusterId;
      expect(subclusterId).toBeDefined();
      expect(kernel.isVatInSubcluster(asVatId('v1'), subclusterId)).toBe(true);
      // Use valid subcluster ID format (s + number) that doesn't match
      expect(
        kernel.isVatInSubcluster(asVatId('v1'), asSubclusterId('s999')),
      ).toBe(false);
    });
  });

  describe('getSubclusterVats()', () => {
    it('returns all vat IDs in a subcluster', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const config = {
        bootstrap: 'alice',
        vats: {
          alice: { sourceSpec: 'alice.js' },
          bob: { sourceSpec: 'bob.js' },
        },
      };
      await kernel.launchSubcluster(config);
      const { subclusters } = await kernel.getStatus();
      const [firstSubcluster] = subclusters;
      expect(firstSubcluster).toBeDefined();
      const subclusterId = firstSubcluster?.id as SubclusterId;
      expect(subclusterId).toBeDefined();
      const vatIds = kernel.getSubclusterVats(subclusterId);
      expect(vatIds).toStrictEqual(['v1', 'v2']);
    });
  });

  describe('clearStorage()', () => {
    it('clears the kernel storage', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const clearSpy = vi.spyOn(mockKernelDatabase, 'clear');
      const before = mockKernelDatabase.kernelKVStore.get('incarnationId');
      await kernel.clearStorage();
      expect(clearSpy).toHaveBeenCalledOnce();
      // A cleared store is a new incarnation, and one that can still sign.
      const after = mockKernelDatabase.kernelKVStore.get('incarnationId');
      expect(after).toHaveLength(36);
      expect(after).not.toBe(before);
    });
  });

  describe('getVats()', () => {
    it('returns an empty array when no vats are added', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      expect(kernel.getVats()).toStrictEqual([]);
    });

    it('returns vat information after adding vats', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const config = makeSingleVatClusterConfig();
      await kernel.launchSubcluster(config);
      const vats = kernel.getVats();
      expect(vats).toHaveLength(1);
      expect(vats).toStrictEqual([
        {
          id: 'v1',
          config: config.vats.testVat,
          subclusterId: 's1',
        },
      ]);
    });

    it('includes subcluster information for vats in subclusters', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const config = makeMockClusterConfig();
      await kernel.launchSubcluster(config);
      const { subclusters } = await kernel.getStatus();
      const [firstSubcluster] = subclusters;
      const subclusterId = firstSubcluster?.id;

      const vats = kernel.getVats();
      expect(vats).toHaveLength(1);
      expect(vats[0]?.subclusterId).toBe(subclusterId);
    });
  });

  describe('getVatIds()', () => {
    it('returns an empty array when no vats are added', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      expect(kernel.getVatIds()).toStrictEqual([]);
    });

    it('returns the vat IDs after adding a vat', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      expect(kernel.getVatIds()).toStrictEqual(['v1']);
    });

    it('returns multiple vat IDs after adding multiple vats', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      expect(kernel.getVatIds()).toStrictEqual(['v1', 'v2']);
    });
  });

  describe('getStatus()', () => {
    it('returns the current kernel status', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const status = await kernel.getStatus();
      expect(status).toStrictEqual({
        vats: [],
        subclusters: [],
        runLoop: { state: 'running' },
        accountability: { records: 0, maxRecords: 1_000_000, onFull: 'warn' },
        remoteComms: {
          state: 'disconnected',
        },
      });
      // A healthy status must not race an in-flight crank.
      expect(
        mocks.KernelQueue.lastInstance.waitForCrank,
      ).toHaveBeenCalledOnce();
    });

    it('reports a run loop that dies while waiting for the crank', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const queue = mocks.KernelQueue.lastInstance;
      // An in-flight crank is exactly when the loop is most likely to die.
      queue.waitForCrank.mockImplementationOnce(async () => {
        queue.killRunLoop(new Error('died mid-crank'));
      });

      expect((await kernel.getStatus()).runLoop).toStrictEqual({
        state: 'failed',
        error: 'died mid-crank',
        detail: expect.stringContaining('died mid-crank'),
      });
    });

    it('reports the kernel as failed once the run loop dies', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      expect((await kernel.getStatus()).runLoop).toStrictEqual({
        state: 'running',
      });

      mocks.KernelQueue.lastInstance.killRunLoop(new Error('run loop boom'));
      await waitUntilQuiescent();

      const status = await kernel.getStatus();
      expect(status.runLoop).toStrictEqual({
        state: 'failed',
        error: 'run loop boom',
        detail: expect.stringContaining('run loop boom'),
      });
      // The vats are still in the store, but nothing is delivering to them.
      expect(status.vats).toHaveLength(1);
    });

    it('reports a failed run loop without waiting for the crank to finish', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const { waitForCrank } = mocks.KernelQueue.lastInstance;
      // A crank that never finishes, as when the run loop died mid-crank.
      waitForCrank.mockReturnValue(new Promise(() => undefined));
      mocks.KernelQueue.lastInstance.killRunLoop(new Error('run loop boom'));
      await waitUntilQuiescent();

      expect((await kernel.getStatus()).runLoop).toStrictEqual({
        state: 'failed',
        error: 'run loop boom',
        detail: expect.stringContaining('run loop boom'),
      });
    });

    it('includes vats and subclusters in status', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const config = makeMockClusterConfig();
      await kernel.launchSubcluster(config);
      const status = await kernel.getStatus();
      expect(status.vats).toHaveLength(1);
      expect(status.subclusters).toHaveLength(1);
      expect(status.subclusters[0]?.config).toStrictEqual(config);
      expect(status.remoteComms).toStrictEqual({
        state: 'disconnected',
      });
    });
  });

  describe('launchVat()', () => {
    it('adds a vat to the kernel without errors when no vat with the same ID exists', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      expect(makeVatHandleMock).toHaveBeenCalledOnce();
      expect(launchWorkerMock).toHaveBeenCalled();
      expect(kernel.getVatIds()).toStrictEqual(['v1']);
    });

    it('adds multiple vats to the kernel without errors when no vat with the same ID exists', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      expect(makeVatHandleMock).toHaveBeenCalledTimes(2);
      expect(launchWorkerMock).toHaveBeenCalledTimes(2);
      expect(kernel.getVatIds()).toStrictEqual(['v1', 'v2']);
    });
  });

  describe('terminateVat()', () => {
    it.each([
      { method: 'clearStorage', message: 'Kernel storage was cleared' },
      { method: 'reset', message: 'Kernel was reset' },
      { method: 'stop', message: 'Kernel was stopped' },
    ] as const)(
      'rejects a queued termination on $method',
      async ({ method, message }) => {
        const kernel = await Kernel.make(
          mockPlatformServices,
          mockKernelDatabase,
        );
        await kernel.launchSubcluster(makeSingleVatClusterConfig());
        mocks.KernelQueue.lastInstance.enqueueTerminateVat.mockResolvedValueOnce(
          undefined,
        );

        const terminating = kernel.terminateVat(asVatId('v1'));
        await kernel[method]();

        await expect(terminating).rejects.toThrow(message);
      },
    );

    it('asks the run loop to terminate the vat', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());

      await kernel.terminateVat(asVatId('v1'));

      expect(
        mocks.KernelQueue.lastInstance.enqueueTerminateVat,
      ).toHaveBeenCalledWith('v1', undefined);
    });

    it('deletes a vat from the kernel without errors when the vat exists', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      expect(kernel.getVatIds()).toStrictEqual(['v1']);
      await kernel.terminateVat(asVatId('v1'));
      expect(vatHandles[0]?.terminate).toHaveBeenCalledOnce();
      expect(terminateWorkerMock).toHaveBeenCalledOnce();
      expect(kernel.getVatIds()).toStrictEqual([]);
    });

    it('throws an error when deleting a vat that does not exist in the kernel', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const nonExistentVatId = asVatId('v9');
      await expect(async () =>
        kernel.terminateVat(nonExistentVatId),
      ).rejects.toThrow(VatNotFoundError);
      expect(vatHandles).toHaveLength(0);
    });

    it('terminates a vat whose channel will not close', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      vatHandles[0]?.terminate.mockRejectedValueOnce('Test error');

      await kernel.terminateVat(asVatId('v1'));

      expect(kernel.getVatIds()).toStrictEqual([]);
    });
  });

  describe('terminateAllVats()', () => {
    it('deletes all vats from the kernel without errors', async () => {
      const workerTerminateMock = vi
        .spyOn(mockPlatformServices, 'terminate')
        .mockResolvedValue(undefined);
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      expect(kernel.getVatIds()).toStrictEqual(['v1', 'v2']);
      expect(vatHandles).toHaveLength(2);
      await kernel.terminateAllVats();
      expect(vatHandles[0]?.terminate).toHaveBeenCalledOnce();
      expect(vatHandles[1]?.terminate).toHaveBeenCalledOnce();
      expect(workerTerminateMock).toHaveBeenCalledTimes(2);
      expect(kernel.getVatIds()).toStrictEqual([]);
    });
  });

  describe('stop()', () => {
    it('gracefully stops the kernel without terminating vats', async () => {
      const workerTerminateAllMock = vi
        .spyOn(mockPlatformServices, 'terminateAll')
        .mockResolvedValue(undefined);
      const stopRemoteCommsMock = vi
        .spyOn(mockPlatformServices, 'stopRemoteComms')
        .mockResolvedValue(undefined);

      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const queueInstance = mocks.KernelQueue.lastInstance;
      const remoteManagerInstance = mocks.RemoteManager.lastInstance;
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      expect(kernel.getVatIds()).toStrictEqual(['v1']);

      await kernel.stop();

      // Verify vats are not terminated
      expect(kernel.getVatIds()).toStrictEqual(['v1']);
      expect(vatHandles).toHaveLength(1);
      expect(vatHandles[0]?.terminate).not.toHaveBeenCalled();

      // Verify stop sequence
      expect(queueInstance.endRunLoop).toHaveBeenCalledOnce();
      expect(stopRemoteCommsMock).toHaveBeenCalledOnce();
      expect(remoteManagerInstance.cleanup).toHaveBeenCalledOnce();
      expect(workerTerminateAllMock).toHaveBeenCalledOnce();
    });

    it('closes the IO listeners of every subcluster', async () => {
      const listener = {
        accept: vi.fn(async () => null),
        close: vi.fn(async () => undefined),
      };
      const kernel = await Kernel.make(
        mockPlatformServices,
        makeMapKernelDatabase(),
        { ioListenerFactory: async () => listener },
      );
      await kernel.launchSubcluster({
        ...makeSingleVatClusterConfig(),
        io: { repl: { type: 'console' } },
      });

      await kernel.stop();

      expect(listener.close).toHaveBeenCalledOnce();
    });

    it('tells each vat its channel is closing only once the run loop has ended', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      const { endRunLoop } = mocks.KernelQueue.lastInstance;
      const end = endRunLoop.getMockImplementation();
      const loopEnds = makePromiseKit<void>();
      endRunLoop.mockImplementationOnce(async () => {
        await loopEnds.promise;
        return end?.();
      });

      const stopping = kernel.stop();
      await delay(0);
      const closingEarly = vatHandles[0]?.expectClose.mock.calls.length;
      loopEnds.resolve();
      await stopping;

      expect({
        closingEarly,
        closing: vatHandles[0]?.expectClose.mock.calls.length,
      }).toStrictEqual({ closingEarly: 0, closing: 1 });
    });

    it('tells each vat its channel is closing before stopping remote comms', async () => {
      const stopRemoteCommsMock = vi
        .spyOn(mockPlatformServices, 'stopRemoteComms')
        .mockResolvedValue(undefined);
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());

      await kernel.stop();

      const [expectClose] =
        vatHandles[0]?.expectClose.mock.invocationCallOrder ?? [];
      const [stopRemoteComms] = stopRemoteCommsMock.mock.invocationCallOrder;
      expect(expectClose).toBeLessThan(stopRemoteComms as number);
    });

    it('tears nothing down until the run loop has ended', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const { endRunLoop } = mocks.KernelQueue.lastInstance;
      const end = endRunLoop.getMockImplementation();
      const loopEnds = makePromiseKit<void>();
      endRunLoop.mockImplementationOnce(async () => {
        await loopEnds.promise;
        return end?.();
      });
      const closeSpy = vi.spyOn(mockKernelDatabase, 'close');

      const stopping = kernel.stop();
      await delay(0);
      const closedEarly = closeSpy.mock.calls.length;
      loopEnds.resolve();
      await stopping;

      expect({
        closedEarly,
        closed: closeSpy.mock.calls.length,
      }).toStrictEqual({ closedEarly: 0, closed: 1 });
    });

    it('tears down the rest even when stopping remote comms fails', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      vi.spyOn(mockPlatformServices, 'stopRemoteComms').mockRejectedValueOnce(
        new Error('transport stuck'),
      );
      const terminateAllSpy = vi.spyOn(mockPlatformServices, 'terminateAll');
      const closeSpy = vi.spyOn(mockKernelDatabase, 'close');

      await expect(kernel.stop()).rejects.toThrow('transport stuck');
      expect({
        cleanup: mocks.RemoteManager.lastInstance.cleanup.mock.calls.length,
        terminateAll: terminateAllSpy.mock.calls.length,
        close: closeSpy.mock.calls.length,
      }).toStrictEqual({ cleanup: 1, terminateAll: 1, close: 1 });
    });

    it('tears down even when the run loop dies before it ends', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      const queueInstance = mocks.KernelQueue.lastInstance;
      queueInstance.endRunLoop.mockImplementationOnce(async () => {
        queueInstance.killRunLoop(new Error('died first'));
      });
      const terminateAllSpy = vi.spyOn(mockPlatformServices, 'terminateAll');
      const closeSpy = vi.spyOn(mockKernelDatabase, 'close');

      await kernel.stop();

      expect({
        closing: vatHandles[0]?.expectClose.mock.calls.length,
        terminateAll: terminateAllSpy.mock.calls.length,
        close: closeSpy.mock.calls.length,
      }).toStrictEqual({ closing: 1, terminateAll: 1, close: 1 });
    });

    it('rejects what still waits once the run loop has ended', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const { endRunLoop, discardArrivals, abandonSubscriptions } =
        mocks.KernelQueue.lastInstance;

      await kernel.stop();

      expect(discardArrivals).toHaveBeenCalledOnce();
      expect(abandonSubscriptions).toHaveBeenCalledExactlyOnceWith(
        new Error(
          'Kernel was stopped before this message was answered; one still queued is delivered on its next start',
        ),
      );
      const endedAt = endRunLoop.mock.invocationCallOrder[0] as number;
      expect(endedAt).toBeLessThan(
        discardArrivals.mock.invocationCallOrder[0] as number,
      );
      expect(endedAt).toBeLessThan(
        abandonSubscriptions.mock.invocationCallOrder[0] as number,
      );
    });

    it('settles a second stop with the first', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const closeSpy = vi.spyOn(mockKernelDatabase, 'close');

      await Promise.all([kernel.stop(), kernel.stop()]);
      await kernel.stop();

      expect({
        ends: mocks.KernelQueue.lastInstance.endRunLoop.mock.calls.length,
        closes: closeSpy.mock.calls.length,
      }).toStrictEqual({ ends: 1, closes: 1 });
    });

    it('settles a stop after a failed one with the same failure', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const terminateAllSpy = vi
        .spyOn(mockPlatformServices, 'terminateAll')
        .mockRejectedValueOnce(new Error('worker would not die'));

      await expect(kernel.stop()).rejects.toThrow('worker would not die');
      await expect(kernel.stop()).rejects.toThrow('worker would not die');
      expect(terminateAllSpy).toHaveBeenCalledOnce();
    });

    it('runs every teardown step, and reports each one that fails', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const transport = new Error('transport stuck');
      const cleanup = new Error('cleanup failed');
      const worker = new Error('worker would not die');
      vi.spyOn(mockPlatformServices, 'stopRemoteComms').mockRejectedValueOnce(
        transport,
      );
      mocks.RemoteManager.lastInstance.cleanup.mockImplementationOnce(() => {
        throw cleanup;
      });
      vi.spyOn(mockPlatformServices, 'terminateAll').mockRejectedValueOnce(
        worker,
      );
      const closeSpy = vi.spyOn(mockKernelDatabase, 'close');

      const failure = await kernel.stop().catch((error: unknown) => error);

      expect({
        failure: failure instanceof AggregateError,
        message: (failure as AggregateError).message,
        errors: (failure as AggregateError).errors,
        closes: closeSpy.mock.calls.length,
      }).toStrictEqual({
        failure: true,
        message:
          'Kernel stop failed in stopRemoteComms, remote cleanup, terminateAll',
        errors: [transport, cleanup, worker],
        closes: 1,
      });
    });

    it('saves lastActiveTime to KV store', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );

      const before = Date.now();
      await kernel.stop();
      const after = Date.now();

      const stored = mockKernelDatabase.kernelKVStore.get('lastActiveTime');
      expect(stored).toBeDefined();
      const timestamp = Number(stored);
      expect(timestamp).toBeGreaterThanOrEqual(before);
      expect(timestamp).toBeLessThanOrEqual(after);
    });

    it('releases everything even if the timestamp cannot be written', async () => {
      const stopRemoteCommsMock = vi
        .spyOn(mockPlatformServices, 'stopRemoteComms')
        .mockResolvedValue(undefined);
      const workerTerminateAllMock = vi
        .spyOn(mockPlatformServices, 'terminateAll')
        .mockResolvedValue(undefined);
      const closeSpy = vi.spyOn(mockKernelDatabase, 'close');
      const logger = new Logger('test');
      const logErrorSpy = vi.spyOn(logger, 'error');
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
        { logger },
      );
      const refusal = new Error('refusing further writes on this connection');
      vi.spyOn(mockKernelDatabase.kernelKVStore, 'set').mockImplementation(
        () => {
          throw refusal;
        },
      );

      await kernel.stop();

      expect(stopRemoteCommsMock).toHaveBeenCalledOnce();
      expect(workerTerminateAllMock).toHaveBeenCalledOnce();
      expect(closeSpy).toHaveBeenCalledOnce();
      expect(logErrorSpy).toHaveBeenCalledWith(
        'could not record last active time',
        refusal,
      );
    });
  });

  describe('host calls that wipe or end vats', () => {
    it.each(['clearStorage', 'reset', 'terminateAllVats'] as const)(
      'hands %s to the run loop',
      async (method) => {
        const kernel = await Kernel.make(
          mockPlatformServices,
          makeMapKernelDatabase(),
        );

        await kernel[method]();

        expect(
          mocks.KernelQueue.lastInstance.enqueueInbox,
        ).toHaveBeenCalledExactlyOnceWith(method, expect.any(Function));
      },
    );

    it.each([
      {
        method: 'clearStorage',
        abandoned: 'Kernel storage was cleared; queued work was abandoned',
      },
      {
        method: 'reset',
        abandoned: 'Kernel was reset; queued work was abandoned',
      },
    ] as const)(
      'abandons the queued work and the inbox on $method, then releases the restart holds',
      async ({ method, abandoned }) => {
        const kernel = await Kernel.make(
          mockPlatformServices,
          makeMapKernelDatabase(),
        );
        const { discardArrivals, abandonSubscriptions, discardInbox } =
          mocks.KernelQueue.lastInstance;
        const { releaseRestartHolds } = mocks.RemoteManager.lastInstance;

        await kernel[method]();

        expect(discardArrivals).toHaveBeenCalledOnce();
        expect(abandonSubscriptions).toHaveBeenCalledExactlyOnceWith(
          new Error(abandoned),
        );
        expect(discardInbox).toHaveBeenCalledExactlyOnceWith(
          new Error(abandoned),
        );
        expect(
          discardArrivals.mock.invocationCallOrder[0] as number,
        ).toBeLessThan(
          releaseRestartHolds.mock.invocationCallOrder[0] as number,
        );
      },
    );

    it.each([
      {
        method: 'clearStorage',
        fail: () =>
          vi.spyOn(mockKernelDatabase, 'clear').mockImplementationOnce(() => {
            throw new Error('test error');
          }),
      },
      {
        method: 'reset',
        fail: () =>
          vi.spyOn(mockKernelDatabase, 'clear').mockImplementationOnce(() => {
            throw new Error('test error');
          }),
      },
      {
        method: 'terminateAllVats',
        fail: () =>
          vi
            .spyOn(mockKernelDatabase.kernelKVStore, 'set')
            .mockImplementation(() => {
              throw new Error('test error');
            }),
      },
    ] as const)(
      'kills the run loop when $method fails partway',
      async ({ method, fail }) => {
        const onRunLoopFailure = vi.fn();
        const kernel = await Kernel.make(
          mockPlatformServices,
          mockKernelDatabase,
          { onRunLoopFailure },
        );
        await kernel.launchSubcluster(makeSingleVatClusterConfig());
        fail();

        await expect(kernel[method]()).rejects.toThrow('test error');
        await delay(0);

        expect({
          state: mocks.KernelQueue.lastInstance.getRunLoopStatus().state,
          reported: onRunLoopFailure.mock.calls[0]?.[0]?.message,
        }).toStrictEqual({ state: 'failed', reported: 'test error' });
      },
    );

    it('refuses one once the run loop has died, leaving the store as it was', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      mocks.KernelQueue.lastInstance.killRunLoop(new Error('died earlier'));
      const clearSpy = vi.spyOn(mockKernelDatabase, 'clear');

      await expect(kernel.reset()).rejects.toThrow(
        'Kernel run loop died; cannot reset',
      );
      expect(clearSpy).not.toHaveBeenCalled();
    });

    it('refuses one once the kernel has stopped', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.stop();

      await expect(kernel.clearStorage()).rejects.toThrow(
        'Kernel run loop is stopped; cannot clearStorage',
      );
    });
  });

  describe('restartVat()', () => {
    it('restarts a vat', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());

      const returnedHandle = await kernel.restartVat(asVatId('v1'));

      expect(
        mocks.KernelQueue.lastInstance.enqueueRestartVat,
      ).toHaveBeenCalledWith('v1');
      expect(vatHandles[0]?.terminate).toHaveBeenCalledOnce();
      expect(terminateWorkerMock).toHaveBeenCalledOnce();
      expect(launchWorkerMock).toHaveBeenCalledTimes(2);
      expect(kernel.getVatIds()).toStrictEqual(['v1']);
      expect(returnedHandle).toBe(vatHandles[1]);
    });

    it('rejects its caller when the run loop dies first', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      const queue = mocks.KernelQueue.lastInstance;
      queue.enqueueRestartVat.mockResolvedValueOnce(undefined);

      const restarting = kernel.restartVat(asVatId('v1'));
      queue.killRunLoop(new Error('run loop boom'));

      await expect(restarting).rejects.toThrow('run loop boom');
    });

    it.each([
      { method: 'clearStorage', message: 'Kernel storage was cleared' },
      { method: 'reset', message: 'Kernel was reset' },
      { method: 'stop', message: 'Kernel was stopped' },
    ] as const)(
      'rejects a queued restart on $method',
      async ({ method, message }) => {
        const kernel = await Kernel.make(
          mockPlatformServices,
          mockKernelDatabase,
        );
        await kernel.launchSubcluster(makeSingleVatClusterConfig());
        mocks.KernelQueue.lastInstance.enqueueRestartVat.mockResolvedValueOnce(
          undefined,
        );

        const restarting = kernel.restartVat(asVatId('v1'));
        await kernel[method]();

        await expect(restarting).rejects.toThrow(message);
      },
    );

    it('throws error when restarting non-existent vat', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await expect(kernel.restartVat(asVatId('v999'))).rejects.toThrow(
        VatNotFoundError,
      );
      expect(vatHandles).toHaveLength(0);
      expect(launchWorkerMock).not.toHaveBeenCalled();
      expect(
        mocks.KernelQueue.lastInstance.enqueueRestartVat,
      ).not.toHaveBeenCalled();
    });
  });

  describe('pingVat()', () => {
    it('pings a vat without errors when the vat exists', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      vatHandles[0]?.ping.mockResolvedValueOnce('pong');
      const result = await kernel.pingVat(asVatId('v1'));
      expect(vatHandles[0]?.ping).toHaveBeenCalledTimes(1);
      expect(result).toBe('pong');
    });

    it('throws an error when pinging a vat that does not exist in the kernel', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const nonExistentVatId = asVatId('v9');
      await expect(async () =>
        kernel.pingVat(nonExistentVatId),
      ).rejects.toThrow(VatNotFoundError);
    });

    it('propagates errors from the vat ping method', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      const pingError = new Error('Ping failed');
      vatHandles[0]?.ping.mockRejectedValueOnce(pingError);
      await expect(async () => kernel.pingVat(asVatId('v1'))).rejects.toThrow(
        pingError,
      );
    });
  });

  describe('reset()', () => {
    it('terminates all vats and resets kernel state', async () => {
      const mockDb = makeMapKernelDatabase();
      const clearSpy = vi.spyOn(mockDb, 'clear');
      const kernel = await Kernel.make(mockPlatformServices, mockDb);
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      await kernel.reset();
      expect(clearSpy).toHaveBeenCalled();
      expect(kernel.getVatIds()).toHaveLength(0);
    });

    it('closes the IO listeners of every subcluster', async () => {
      const listener = {
        accept: vi.fn(async () => null),
        close: vi.fn(async () => undefined),
      };
      const kernel = await Kernel.make(
        mockPlatformServices,
        makeMapKernelDatabase(),
        { ioListenerFactory: async () => listener },
      );
      await kernel.launchSubcluster({
        ...makeSingleVatClusterConfig(),
        io: { repl: { type: 'console' } },
      });

      await kernel.reset();

      expect(listener.close).toHaveBeenCalledOnce();
    });

    it('clears system subcluster roots', async () => {
      const mockDb = makeMapKernelDatabase();
      const kernel = await Kernel.make(mockPlatformServices, mockDb, {
        systemSubclusters: [
          {
            name: 'testSystemSubcluster',
            config: {
              bootstrap: 'testSystemSubcluster',
              vats: {
                testSystemSubcluster: {
                  sourceSpec: 'system-vat.js',
                },
              },
            },
          },
        ],
      });
      // Verify system subcluster bootstrap root was stored
      expect(
        kernel.getSystemSubclusterRoot('testSystemSubcluster'),
      ).toBeDefined();
      expect(kernel.getSystemSubclusterRoot('testSystemSubcluster')).toMatch(
        /^ko\d+$/u,
      );

      await kernel.reset();

      // Verify system subcluster roots are cleared
      expect(() =>
        kernel.getSystemSubclusterRoot('testSystemSubcluster'),
      ).toThrow('System subcluster "testSystemSubcluster" not found');
    });

    it('kills the run loop if resetting the kernel state fails', async () => {
      const mockDb = makeMapKernelDatabase();
      const kernel = await Kernel.make(mockPlatformServices, mockDb);
      await kernel.launchSubcluster(makeSingleVatClusterConfig());

      vi.spyOn(mockDb, 'clear').mockImplementationOnce(() => {
        throw new Error('test error');
      });
      await expect(kernel.reset()).rejects.toThrow('test error');
      expect((await kernel.getStatus()).runLoop.state).toBe('failed');
    });
  });

  describe('run loop failure', () => {
    it('logs and notifies the embedder when the run loop dies', async () => {
      const logger = new Logger('test');
      const logErrorSpy = vi.spyOn(logger, 'error');
      const onRunLoopFailure = vi.fn();
      await Kernel.make(mockPlatformServices, mockKernelDatabase, {
        logger,
        onRunLoopFailure,
      });
      const failure = new Error('run loop boom');

      mocks.KernelQueue.lastInstance.killRunLoop(failure);
      await waitUntilQuiescent();

      expect(logErrorSpy).toHaveBeenCalledWith(
        'Run loop died; the kernel can no longer process messages and must be restarted:',
        failure,
      );
      expect(onRunLoopFailure).toHaveBeenCalledWith(failure);
    });

    it('does not hand the kernel to the failure handler as its receiver', async () => {
      let gotAReceiver = true;
      await Kernel.make(mockPlatformServices, mockKernelDatabase, {
        onRunLoopFailure: function onRunLoopFailure(this: unknown): void {
          gotAReceiver = this !== undefined;
        },
      });

      mocks.KernelQueue.lastInstance.killRunLoop(new Error('run loop boom'));
      await waitUntilQuiescent();

      expect(gotAReceiver).toBe(false);
    });

    // `run` rejects with the same object its status reports, so re-wrapping here
    // would leave the embedder and `getStatus` describing two different errors.
    it('hands the embedder the error the run loop died with, unwrapped', async () => {
      const onRunLoopFailure = vi.fn();
      await Kernel.make(mockPlatformServices, mockKernelDatabase, {
        onRunLoopFailure,
      });
      const failure = new Error('run loop boom');

      mocks.KernelQueue.lastInstance.killRunLoop(failure);
      await waitUntilQuiescent();

      expect(onRunLoopFailure).toHaveBeenCalledOnce();
      expect(onRunLoopFailure.mock.calls[0]?.[0]).toBe(failure);
    });

    // The handler slot returns void, but TypeScript admits anything thenable
    // there, and an escaping rejection is what the containment exists to stop.
    it.each([
      {
        kind: 'an async handler',
        makeHandler: (handlerError: Error) => async (): Promise<never> => {
          throw handlerError;
        },
      },
      {
        kind: 'a non-native thenable',
        makeHandler: (handlerError: Error) => (): PromiseLike<void> => ({
          then: (_onFulfilled, onRejected) =>
            onRejected?.(handlerError) as PromiseLike<never>,
        }),
      },
    ])(
      'logs a failure handler that rejects, given $kind',
      async ({ makeHandler }) => {
        const logger = new Logger('test');
        const logErrorSpy = vi.spyOn(logger, 'error');
        const handlerError = new Error('handler boom');
        await Kernel.make(mockPlatformServices, mockKernelDatabase, {
          logger,
          onRunLoopFailure: makeHandler(
            handlerError,
          ) as unknown as OnRunLoopFailure,
        });

        mocks.KernelQueue.lastInstance.killRunLoop(new Error('run loop boom'));
        await waitUntilQuiescent();

        expect(logErrorSpy).toHaveBeenCalledWith(
          'Run loop failure handler rejected:',
          handlerError,
        );
      },
    );

    it('logs a failure handler that throws', async () => {
      const logger = new Logger('test');
      const logErrorSpy = vi.spyOn(logger, 'error');
      const handlerError = new Error('handler boom');
      await Kernel.make(mockPlatformServices, mockKernelDatabase, {
        logger,
        onRunLoopFailure: () => {
          throw handlerError;
        },
      });

      mocks.KernelQueue.lastInstance.killRunLoop(new Error('run loop boom'));
      await waitUntilQuiescent();

      expect(logErrorSpy).toHaveBeenCalledWith(
        'Run loop failure handler threw:',
        handlerError,
      );
    });
  });

  describe('system subcluster cleanup', () => {
    it('deletes orphaned system subclusters without starting their vats', async () => {
      const db = makeMapKernelDatabase();
      const systemSubclusterConfig = {
        name: 'testSystemSubcluster',
        config: {
          bootstrap: 'testSystemSubcluster',
          vats: {
            testSystemSubcluster: {
              sourceSpec: 'system-vat.js',
            },
          },
        },
      };

      // Create kernel with system subcluster
      const kernel1 = await Kernel.make(mockPlatformServices, db, {
        systemSubclusters: [systemSubclusterConfig],
      });
      expect(kernel1.getSubclusters()).toHaveLength(1);
      expect(kernel1.getVatIds()).toStrictEqual(['v1']);
      expect(
        kernel1.getSystemSubclusterRoot('testSystemSubcluster'),
      ).toBeDefined();

      // Stop kernel
      await kernel1.stop();

      // Clear spies to track what happens on restart
      launchWorkerMock.mockClear();
      makeVatHandleMock.mockClear();

      // Restart kernel WITHOUT the system subcluster config
      const kernel2 = await Kernel.make(mockPlatformServices, db, {
        systemSubclusters: [], // No system subclusters
      });

      // The orphaned system subcluster should have been deleted without starting vats
      expect(launchWorkerMock).not.toHaveBeenCalled();
      expect(makeVatHandleMock).not.toHaveBeenCalled();
      expect(kernel2.getSubclusters()).toHaveLength(0);
      expect(kernel2.getVatIds()).toStrictEqual([]);
      expect(() =>
        kernel2.getSystemSubclusterRoot('testSystemSubcluster'),
      ).toThrow('System subcluster "testSystemSubcluster" not found');
    });

    it.each([
      {
        when: 'will not start',
        launched: ['v1', 'v2', 'v3', 'v4'],
        loseBootstrapVat: async (): Promise<void> => {
          launchWorkerMock.mockImplementation(async (vatId: string) => {
            if (vatId === 'v1') {
              throw new Error('bundle not found');
            }
            return { end: vi.fn() };
          });
        },
      },
      {
        when: 'does not start in time',
        launched: ['v1', 'v2', 'v3', 'v4'],
        loseBootstrapVat: async (): Promise<void> => {
          launchWorkerMock.mockImplementation(async (vatId: string) =>
            vatId === 'v1' ? new Promise(() => undefined) : { end: vi.fn() },
          );
        },
      },
      {
        // As a run, or a boot cut off before removing the subcluster, leaves it.
        when: 'was terminated before the boot',
        launched: ['v3', 'v4'],
        loseBootstrapVat: async (kernel: Kernel): Promise<void> => {
          await kernel.terminateVat(asVatId('v1'));
        },
      },
    ])(
      'launches a system subcluster again when its bootstrap vat $when',
      async ({ launched, loseBootstrapVat }) => {
        const db = makeMapKernelDatabase();
        const systemSubclusterConfig = {
          name: 'sys',
          config: {
            bootstrap: 'boot',
            vats: {
              boot: { sourceSpec: 'boot.js' },
              helper: { sourceSpec: 'helper.js' },
            },
          },
        };
        const kernel1 = await Kernel.make(mockPlatformServices, db, {
          systemSubclusters: [systemSubclusterConfig],
        });
        await loseBootstrapVat(kernel1);
        await kernel1.stop();
        launchWorkerMock.mockClear();
        terminateWorkerMock.mockClear();

        const kernel2 = await Kernel.make(mockPlatformServices, db, {
          systemSubclusters: [systemSubclusterConfig],
          vatRelaunchTimeoutMs: 1,
        });

        const helperStop = terminateWorkerMock.mock.calls.findIndex(
          ([vatId]) => vatId === 'v2',
        );
        expect({
          launched: launchWorkerMock.mock.calls.map(([vatId]) => vatId),
          helperStoppedBeforeRunLoop:
            (terminateWorkerMock.mock.invocationCallOrder[helperStop] ??
              Infinity) <
            (mocks.KernelQueue.lastInstance.run.mock.invocationCallOrder[0] ??
              0),
          vats: kernel2.getVatIds(),
          subclusters: kernel2.getSubclusters().map(({ id, vats }) => ({
            id,
            vats,
          })),
          root: kernel2.getSystemSubclusterRoot('sys'),
        }).toStrictEqual({
          launched,
          helperStoppedBeforeRunLoop: true,
          vats: ['v3', 'v4'],
          subclusters: [{ id: 's2', vats: { boot: 'v3', helper: 'v4' } }],
          root: 'ko7',
        });
      },
    );

    it('throws if persisted system subcluster has no root object', async () => {
      const db = makeMapKernelDatabase();
      const systemSubclusterConfig = {
        name: 'testSystemSubcluster',
        config: {
          bootstrap: 'testSystemSubcluster',
          vats: {
            testSystemSubcluster: {
              sourceSpec: 'system-vat.js',
            },
          },
        },
      };

      // Create kernel with system subcluster
      const kernel1 = await Kernel.make(mockPlatformServices, db, {
        systemSubclusters: [systemSubclusterConfig],
      });
      await kernel1.stop();

      // Corrupt database: delete the root object entry for the vat
      // Root object is stored at: ${vatId}.c.o+0
      db.kernelKVStore.delete('v1.c.o+0');

      // Restart kernel - should throw
      await expect(
        Kernel.make(mockPlatformServices, db, {
          systemSubclusters: [systemSubclusterConfig],
        }),
      ).rejects.toThrow('has no root object - database may be corrupted');
    });
  });

  describe('revoke and isRevoked', () => {
    it('reflect when an object is revoked', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.launchSubcluster(makeSingleVatClusterConfig());
      expect(kernel.isRevoked(asKRef('ko1'))).toBe(false);
      await kernel.revoke(asKRef('ko1'));
      expect(kernel.isRevoked(asKRef('ko1'))).toBe(true);
    });
  });

  describe('accountability', () => {
    it('registers the accountability service with the caller passed in', async () => {
      const register = vi.spyOn(
        KernelServiceManager.prototype,
        'registerKernelServiceObject',
      );
      await Kernel.make(mockPlatformServices, mockKernelDatabase);
      expect(register).toHaveBeenCalledWith(
        'accountability',
        expect.anything(),
        { withCaller: true },
      );
    });

    it.each([
      ['records introductions by default', {}, 1],
      [
        'records no introductions when asked not to',
        { accountability: { recordIntroductions: false } },
        0,
      ],
    ])('%s', async (_what, options, expected) => {
      let kernelStore: KernelStore | undefined;
      vi.spyOn(storeModule, 'makeKernelStore').mockImplementationOnce(
        (...args) => {
          kernelStore = makeKernelStore(...args);
          return kernelStore;
        },
      );
      await Kernel.make(mockPlatformServices, mockKernelDatabase, options);
      assert(kernelStore);
      const kref = kernelStore.initKernelObject(asVatId('v1'));
      kernelStore.initEndpoint(asVatId('v2'));
      kernelStore.translateRefKtoE(asVatId('v2'), kref, true);
      expect(
        kernelStore.getAccountabilityRecords({ kind: 'introduction' }),
      ).toHaveLength(expected);
    });

    it('provides a fresh incarnation ID in the reset itself', async () => {
      let kernelStore: KernelStore | undefined;
      vi.spyOn(storeModule, 'makeKernelStore').mockImplementationOnce(
        (...args) => {
          kernelStore = makeKernelStore(...args);
          return kernelStore;
        },
      );
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      assert(kernelStore);
      const before = kernelStore.getIncarnationId();
      await kernel.reset();
      expect(kernelStore.getIncarnationId()).not.toBe(before);
    });

    it.each([
      [
        'the retention it is given',
        { maxRecords: 1, onFull: 'prune' as const },
        { maxRecords: 1, onFull: 'prune' },
      ],
      [
        'the defaults under a partial retention',
        { onFull: 'prune' as const },
        { maxRecords: 1_000_000, onFull: 'prune' },
      ],
    ])('keeps the records within %s', async (_what, retention, expected) => {
      let kernelStore: KernelStore | undefined;
      vi.spyOn(storeModule, 'makeKernelStore').mockImplementationOnce(
        (...args) => {
          kernelStore = makeKernelStore(...args);
          return kernelStore;
        },
      );
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
        { accountability: { retention } },
      );
      assert(kernelStore);
      kernelStore.initEndpoint(asVatId('v2'));
      for (const kref of [
        kernelStore.initKernelObject(asVatId('v1')),
        kernelStore.initKernelObject(asVatId('v1')),
      ]) {
        kernelStore.translateRefKtoE(asVatId('v2'), kref, true);
      }
      expect((await kernel.getStatus()).accountability).toStrictEqual({
        records: Math.min(2, expected.maxRecords),
        ...expected,
      });
    });

    it.each([
      ['warns at start of a store already past the default cap', {}, 1],
      [
        'warns of nothing when the store is reset at start',
        { resetStorage: true },
        0,
      ],
    ])('%s', async (_what, options, warnings) => {
      const warn = vi.fn();
      const logger = {
        log: vi.fn(),
        debug: vi.fn(),
        info: vi.fn(),
        error: vi.fn(),
        warn,
        subLogger: () => logger,
      } as unknown as Logger;
      mockKernelDatabase.kernelKVStore.set(
        'accountabilityRecordCount',
        '2000000',
      );
      await Kernel.make(mockPlatformServices, mockKernelDatabase, {
        logger,
        ...options,
      });
      expect(
        warn.mock.calls.filter(([message]) =>
          String(message).includes('retention cap of 1000000'),
        ),
      ).toHaveLength(warnings);
    });

    it('refuses a retention it cannot keep before touching the store', async () => {
      const clearSpy = vi.spyOn(mockKernelDatabase, 'clear');
      await expect(
        Kernel.make(mockPlatformServices, mockKernelDatabase, {
          resetStorage: true,
          accountability: { retention: { maxRecords: 0 } },
        }),
      ).rejects.toThrow(/maxRecords/u);
      expect(clearSpy).not.toHaveBeenCalled();
    });

    it.each([
      ['a cap below one', { maxRecords: 0 }, /maxRecords/u],
      ['a fractional cap', { maxRecords: 1.5 }, /maxRecords/u],
      ['a policy it does not know', { onFull: 'drop' }, /onFull/u],
    ])('refuses %s', async (_what, retention, error) => {
      await expect(
        Kernel.make(mockPlatformServices, mockKernelDatabase, {
          accountability: {
            retention: retention as { maxRecords?: number },
          },
        }),
      ).rejects.toThrow(error);
    });

    it('exports the records and attestations signed, and prunes records', async () => {
      const peerId = await seedIdentity(mockKernelDatabase.kernelKVStore);
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      mockKernelDatabase.accountabilityRecords.append({
        kind: 'conveyance',
        witness: 'kernel',
        crank: 1,
        kref: 'ko1',
        endpoint: 'v1',
        sender: 'v2',
        trace: null,
        data: JSON.stringify({
          kind: 'conveyance',
          witness: 'kernel',
          crankNumber: 1,
          kref: 'ko1',
          sender: 'v2',
          to: 'v1',
          via: 'message',
          carrier: 'ko1',
        }),
      });
      const exported = await kernel.exportAccountabilityRecords({
        kref: 'ko1',
      });
      expect(exported).toStrictEqual({
        payload: {
          filter: { kref: 'ko1', limit: 1000 },
          records: [
            {
              seq: 1,
              kind: 'conveyance',
              witness: 'kernel',
              crankNumber: 1,
              kref: 'ko1',
              sender: 'v2',
              to: 'v1',
              via: 'message',
              carrier: 'ko1',
            },
          ],
          attestations: [],
          previous: null,
          complete: true,
        },
        signer: peerId,
        incarnationId: expect.any(String),
        signature: expect.any(String),
      });
      expect(await verifyKernelSignature(exported)).toBe(true);
      const records = await kernel.getAccountabilityRecords({
        kind: 'conveyance',
      });
      expect(records).toStrictEqual(exported.payload.records);
      expect(Object.isFrozen(records[0])).toBe(true);
      expect(
        mocks.KernelQueue.lastInstance.enqueueInbox,
      ).toHaveBeenLastCalledWith(
        'read accountability records',
        expect.any(Function),
      );
      expect(
        await kernel.getAccountabilityRecords({ kref: 'ko2' }),
      ).toStrictEqual([]);
      expect(await kernel.pruneAccountabilityRecords({ kref: 'ko2' })).toBe(0);
      expect(await kernel.pruneAccountabilityRecords()).toBe(1);
      expect(
        (await kernel.exportAccountabilityRecords()).payload.records,
      ).toStrictEqual([]);
    });

    it('exports in pages, the attestations on the first, each naming the one before, that verify as one', async () => {
      await seedIdentity(mockKernelDatabase.kernelKVStore);
      let kernelStore: KernelStore | undefined;
      vi.spyOn(storeModule, 'makeKernelStore').mockImplementationOnce(
        (...args) => {
          kernelStore = makeKernelStore(...args);
          return kernelStore;
        },
      );
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      assert(kernelStore);
      const attestation = {
        kind: 'implementer' as const,
        subject: 'sha256:00',
        party: 'ed25519:00',
        payload: null,
        signature: 'a',
      };
      kernelStore.addAttestation(attestation);
      for (let crank = 1; crank <= 3; crank++) {
        mockKernelDatabase.accountabilityRecords.append({
          kind: 'exercise',
          witness: 'vat',
          crank,
          kref: 'ko1',
          endpoint: 'v1',
          sender: null,
          trace: null,
          data: JSON.stringify({
            kind: 'exercise',
            witness: 'vat',
            crankNumber: crank,
            kref: 'ko1',
            endpoint: 'v1',
            method: 'use',
            cause: crank,
          }),
        });
      }
      const first = await kernel.exportAccountabilityRecords({ limit: 2 });
      const second = await kernel.exportAccountabilityRecords(
        { limit: 2, afterSeq: 2 },
        { previous: first.signature },
      );
      const summary = ({ payload }: AccountabilityExport) => ({
        filter: payload.filter,
        seqs: payload.records.map((record) => record.seq),
        attestations: payload.attestations,
        previous: payload.previous,
        complete: payload.complete,
      });
      expect([summary(first), summary(second)]).toStrictEqual([
        {
          filter: { limit: 2 },
          seqs: [1, 2],
          attestations: [attestation],
          previous: null,
          complete: false,
        },
        {
          filter: { limit: 2, afterSeq: 2 },
          seqs: [3],
          attestations: [],
          previous: first.signature,
          complete: true,
        },
      ]);
      expect(await verifyAccountabilityExport([first, second])).toBe(true);
      expect(await verifyAccountabilityExport([first])).toBe(false);
      const exact = await kernel.exportAccountabilityRecords({ limit: 3 });
      expect([
        exact.payload.records.map((record) => record.seq),
        exact.payload.complete,
      ]).toStrictEqual([[1, 2, 3], true]);
    });

    it('holds a page as large as the safe integers allow', async () => {
      await seedIdentity(mockKernelDatabase.kernelKVStore);
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      mockKernelDatabase.accountabilityRecords.append({
        kind: 'introduction',
        witness: 'kernel',
        crank: 1,
        kref: 'ko1',
        endpoint: 'v1',
        sender: null,
        trace: null,
        data: '{}',
      });
      const { payload } = await kernel.exportAccountabilityRecords({
        limit: Number.MAX_SAFE_INTEGER,
      });
      expect([payload.records.length, payload.complete]).toStrictEqual([
        1,
        true,
      ]);
    });

    it('refuses a page that would hold no records', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await expect(
        kernel.exportAccountabilityRecords({ limit: 0 }),
      ).rejects.toThrow(/at least one record/u);
    });

    it.each([
      [
        'what the host says about an act',
        { onBehalfOf: 'ed25519:00' },
        { attribution: { onBehalfOf: 'ed25519:00' }, trace: undefined },
      ],
      [
        'nothing when the host says nothing',
        {},
        { attribution: undefined, trace: undefined },
      ],
      [
        'the trace the host asks for',
        { trace: { hopLimit: 2 } },
        { attribution: undefined, trace: { hopLimit: 2 } },
      ],
    ])('passes %s to the queue', async (_what, options, passed) => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await kernel.queueMessage(asKRef('ko1'), 'hello', [], options);
      expect(
        mocks.KernelQueue.lastInstance.enqueueMessage,
      ).toHaveBeenCalledWith(asKRef('ko1'), 'hello', [], passed);
    });

    it('refuses a trace request of no hops before queueing anything', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      await expect(
        kernel.queueMessage(asKRef('ko1'), 'hello', [], {
          trace: { hopLimit: 0 },
        }),
      ).rejects.toThrow('hopLimit');
      expect(
        mocks.KernelQueue.lastInstance.enqueueMessage,
      ).not.toHaveBeenCalled();
    });

    it('makes the kernel an identity the first time it signs', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      mocks.RemoteManager.lastInstance.initIdentity.mockImplementationOnce(
        async () => {
          await seedIdentity(mockKernelDatabase.kernelKVStore);
        },
      );
      const exported = await kernel.exportAccountabilityRecords();
      expect(
        mocks.RemoteManager.lastInstance.initIdentity,
      ).toHaveBeenCalledOnce();
      expect(exported.signer).toBe(
        mockKernelDatabase.kernelKVStore.get('peerId'),
      );
      expect(await verifyKernelSignature(exported)).toBe(true);
    });

    it('installs the operator attestation at start, countersigned', async () => {
      const peerId = await seedIdentity(mockKernelDatabase.kernelKVStore);
      const party = await makeTestParty();
      const operator = await party.attest({
        kind: 'operator',
        subject: peerId,
        payload: { name: 'Operator' },
      });
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
        { accountability: { operator } },
      );
      expect(await kernel.getAttestations({ kind: 'operator' })).toStrictEqual([
        {
          ...operator,
          countersignature: expect.objectContaining({ signer: peerId }),
        },
      ]);
    });

    it('refuses to start with an operator attestation that does not check, before launching anything, and ends its run loop', async () => {
      const peerId = await seedIdentity(mockKernelDatabase.kernelKVStore);
      const party = await makeTestParty();
      const operator = await party.attest({
        kind: 'operator',
        subject: peerId,
        payload: { name: 'Operator' },
      });
      const terminateAll = vi.spyOn(mockPlatformServices, 'terminateAll');
      await expect(
        Kernel.make(mockPlatformServices, mockKernelDatabase, {
          accountability: { operator: { ...operator, payload: 'changed' } },
          systemSubclusters: [
            {
              name: 'sys',
              config: { bootstrap: 'sys', vats: { sys: makeMockVatConfig() } },
            },
          ],
        }),
      ).rejects.toThrow('does not check');
      const queue = mocks.KernelQueue.lastInstance;
      expect({
        runLoop: queue.getRunLoopStatus(),
        ended: queue.endRunLoop.mock.calls.length,
        terminateAll: terminateAll.mock.calls.length,
        launched: launchWorkerMock.mock.calls.length,
      }).toStrictEqual({
        runLoop: { state: 'stopped' },
        ended: 1,
        terminateAll: 1,
        launched: 0,
      });
    });

    it('records the attribution as checked, not as the host changes it after', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      // Read once, at the copy: a getter that answers differently later
      // cannot change what was checked.
      let reads = 0;
      const attribution = {
        get onBehalfOf(): string {
          reads += 1;
          return reads === 1 ? 'ed25519:00' : 'ed25519:ff';
        },
      };
      await kernel.queueMessage(asKRef('ko1'), 'hello', [], attribution);
      const [[, , , passed]] = mocks.KernelQueue.lastInstance.enqueueMessage
        .mock.calls as [[string, string, unknown[], { attribution: unknown }]];
      expect([
        passed.attribution,
        Object.isFrozen(passed.attribution),
      ]).toStrictEqual([{ onBehalfOf: 'ed25519:00' }, true]);
    });

    it("checks a party of the host's scheme with the host's verifier", async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
        {
          accountability: {
            partySignatureVerifiers: {
              test: ({ signature }) => signature === 'ok',
            },
          },
        },
      );
      const implementer = {
        kind: 'implementer' as const,
        subject: 'sha256:00',
        party: 'test:alice',
        payload: null,
        signature: 'ok',
      };
      await kernel.attest(implementer);
      expect(
        await kernel.getAttestations({ kind: 'implementer' }),
      ).toStrictEqual([implementer]);
      await expect(
        kernel.attest({ ...implementer, signature: 'bad' }),
      ).rejects.toThrow('does not check');
      const intent = {
        kind: 'intent' as const,
        subject: 'ko1',
        party: 'test:alice',
        payload: null,
        signature: 'ok',
      };
      await kernel.queueMessage(asKRef('ko1'), 'hello', [], { intent });
      expect(
        mocks.KernelQueue.lastInstance.enqueueMessage,
      ).toHaveBeenCalledWith(asKRef('ko1'), 'hello', [], {
        attribution: { intent },
        trace: undefined,
      });
    });

    it('keeps an attestation and reads it back', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const party = await makeTestParty();
      const implementer = await party.attest({
        kind: 'implementer',
        subject: 'sha256:00',
        payload: null,
      });
      await kernel.attest(implementer);
      expect(
        await kernel.getAttestations({
          kind: 'implementer',
          subject: 'sha256:00',
        }),
      ).toStrictEqual([implementer]);
    });

    it("reports a vat's bundle hash", async () => {
      let kernelStore: KernelStore | undefined;
      vi.spyOn(storeModule, 'makeKernelStore').mockImplementationOnce(
        (...args) => {
          kernelStore = makeKernelStore(...args);
          return kernelStore;
        },
      );
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      assert(kernelStore);
      expect(kernel.getVatBundleHash(asVatId('v1'))).toBeUndefined();
      kernelStore.setVatBundleHash(asVatId('v1'), 'sha256:00');
      expect(kernel.getVatBundleHash(asVatId('v1'))).toBe('sha256:00');
    });

    it.each([
      ['a field left undefined', { kref: undefined }, /kref/u],
      ['a field it does not know', { krefs: 'ko1' }, /kref/u],
      ['a negative limit', { limit: -1 }, /limit/u],
      ['a fractional crank', { crank: 1.5 }, /crank/u],
      ['a record number below zero', { afterSeq: -1 }, /afterSeq/u],
      ['a limit past the safe integers', { limit: 2 ** 63 }, /limit/u],
      [
        'a record number past the safe integers',
        { afterSeq: 2 ** 63 },
        /afterSeq/u,
      ],
      ['nothing, as null', null, /object/u],
      ['an array', [], /plain object/u],
    ])(
      'refuses a filter with %s, deleting nothing',
      async (_what, filter, error) => {
        await seedIdentity(mockKernelDatabase.kernelKVStore);
        const kernel = await Kernel.make(
          mockPlatformServices,
          mockKernelDatabase,
        );
        mockKernelDatabase.accountabilityRecords.append({
          kind: 'introduction',
          witness: 'kernel',
          crank: 1,
          kref: 'ko1',
          endpoint: 'v1',
          sender: null,
          trace: null,
          data: '{}',
        });
        await expect(
          kernel.getAccountabilityRecords(filter as never),
        ).rejects.toThrow(error);
        await expect(
          kernel.pruneAccountabilityRecords(filter as never),
        ).rejects.toThrow(error);
        await expect(
          kernel.exportAccountabilityRecords(filter as never),
        ).rejects.toThrow(error);
        expect(
          (await kernel.exportAccountabilityRecords()).payload.records,
        ).toHaveLength(1);
      },
    );

    it('reads a filter once, so a change after the check is not what the store reads', async () => {
      await seedIdentity(mockKernelDatabase.kernelKVStore);
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      mockKernelDatabase.accountabilityRecords.append({
        kind: 'introduction',
        witness: 'kernel',
        crank: 1,
        kref: 'ko1',
        endpoint: 'v1',
        sender: null,
        trace: null,
        data: '{}',
      });
      const changing = (): { limit: number } => {
        let reads = 0;
        return {
          get limit(): number {
            reads += 1;
            return reads === 1 ? 1 : -1;
          },
        };
      };
      expect(
        (await kernel.exportAccountabilityRecords(changing())).payload.records,
      ).toHaveLength(1);
      expect(await kernel.pruneAccountabilityRecords(changing())).toBe(1);
      expect((await kernel.getStatus()).runLoop).toStrictEqual({
        state: 'running',
      });
    });
  });

  describe('pinVatRoot and unpinVatRoot', () => {
    it('pins and unpins a vat root correctly', async () => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );
      const config = makeSingleVatClusterConfig();
      await kernel.launchSubcluster(config);
      expect(await kernel.pinVatRoot(asVatId('v1'))).toBe('ko5');
      expect(await kernel.unpinVatRoot(asVatId('v1'))).toBeUndefined();
    });
  });

  describe('a host call that writes the store', () => {
    it.each([
      {
        call: 'registerKernelServiceObject',
        what: 'register a kernel service',
        make: async (kernel: Kernel): Promise<unknown> =>
          kernel.registerKernelServiceObject('service', {}),
      },
      {
        call: 'reapVats',
        what: 'reap vats',
        make: async (kernel: Kernel): Promise<unknown> => kernel.reapVats(),
      },
      {
        call: 'reapRemotes',
        what: 'reap remotes',
        make: async (kernel: Kernel): Promise<unknown> => kernel.reapRemotes(),
      },
      {
        call: 'collectGarbage',
        what: 'collect garbage',
        make: async (kernel: Kernel): Promise<unknown> =>
          kernel.collectGarbage(),
      },
    ])('hands $call to the run loop', async ({ what, make }) => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        makeMapKernelDatabase(),
      );

      await make(kernel);

      expect(
        mocks.KernelQueue.lastInstance.enqueueInbox,
      ).toHaveBeenCalledExactlyOnceWith(what, expect.any(Function));
    });
  });

  describe('a host call that fails for the caller', () => {
    const badFilter = (): boolean => {
      throw new Error('bad filter');
    };

    it.each([
      {
        call: 'revoke',
        make: async (kernel: Kernel): Promise<unknown> =>
          kernel.revoke(asKRef('kp1')),
      },
      {
        call: 'pinVatRoot',
        make: async (kernel: Kernel): Promise<unknown> =>
          kernel.pinVatRoot(asVatId('v9')),
      },
      {
        call: 'unpinVatRoot',
        make: async (kernel: Kernel): Promise<unknown> =>
          kernel.unpinVatRoot(asVatId('v9')),
      },
      {
        call: 'registerKernelServiceObject',
        make: async (kernel: Kernel): Promise<unknown> =>
          kernel.registerKernelServiceObject('ocapURLIssuerService', {}),
      },
      {
        call: 'reapVats',
        make: async (kernel: Kernel): Promise<unknown> => {
          await kernel.launchSubcluster(makeSingleVatClusterConfig());
          return kernel.reapVats(badFilter);
        },
      },
      {
        call: 'reapRemotes',
        make: async (kernel: Kernel): Promise<unknown> => {
          mocks.RemoteManager.lastInstance.reapRemotes.mockImplementationOnce(
            (filter: (remoteId: string) => boolean) => filter('r1'),
          );
          return kernel.reapRemotes(badFilter);
        },
      },
    ])('rejects $call, leaving the run loop running', async ({ make }) => {
      const kernel = await Kernel.make(
        mockPlatformServices,
        mockKernelDatabase,
      );

      await expect(make(kernel)).rejects.toThrow(Error);
      expect((await kernel.getStatus()).runLoop.state).toBe('running');
    });
  });

  describe('remote communications', () => {
    it('hands a peer incarnation change to the remote manager', async () => {
      await Kernel.make(mockPlatformServices, mockKernelDatabase);
      const deliver = mocks.KernelQueue.lastInstance.run.mock.calls[0]?.[0];
      const change = {
        type: 'peerIncarnation',
        peerId: 'peer-1',
        incarnation: 'incarnation-B',
        restart: true,
      } as const;

      expect(await deliver?.(change)).toStrictEqual({});
      expect(
        mocks.RemoteManager.lastInstance.applyIncarnationChange,
      ).toHaveBeenCalledWith(change);
    });

    it('restores the remotes before any vat starts or the run loop runs', async () => {
      const db = makeMapKernelDatabase();
      const kernel1 = await Kernel.make(mockPlatformServices, db);
      await kernel1.launchSubcluster({
        bootstrap: 'testVat',
        vats: { testVat: makeMockVatConfig() },
      });
      await kernel1.stop();
      launchWorkerMock.mockClear();

      await Kernel.make(mockPlatformServices, db);

      const [restored] =
        mocks.RemoteManager.lastInstance.restoreRemotes.mock
          .invocationCallOrder;
      const [launched] = launchWorkerMock.mock.invocationCallOrder;
      const [ran] = mocks.KernelQueue.lastInstance.run.mock.invocationCallOrder;
      expect({
        beforeVats: (restored ?? Infinity) < (launched ?? 0),
        beforeRunLoop: (restored ?? Infinity) < (ran ?? 0),
      }).toStrictEqual({ beforeVats: true, beforeRunLoop: true });
    });

    describe('closeConnection()', () => {
      it('closes connection via RemoteManager', async () => {
        const kernel = await Kernel.make(
          mockPlatformServices,
          mockKernelDatabase,
        );
        const remoteManagerInstance = mocks.RemoteManager.lastInstance;
        await kernel.closeConnection('peer-123');
        expect(remoteManagerInstance.closeConnection).toHaveBeenCalledWith(
          'peer-123',
        );
      });
    });

    describe('reconnectPeer()', () => {
      it('reconnects peer via RemoteManager with hints', async () => {
        const kernel = await Kernel.make(
          mockPlatformServices,
          mockKernelDatabase,
        );
        const remoteManagerInstance = mocks.RemoteManager.lastInstance;
        await kernel.reconnectPeer('peer-456', [
          '/dns4/relay.example/tcp/443/wss/p2p/relayPeer',
        ]);
        expect(remoteManagerInstance.reconnectPeer).toHaveBeenCalledWith(
          'peer-456',
          ['/dns4/relay.example/tcp/443/wss/p2p/relayPeer'],
        );
      });

      it('reconnects peer with empty hints when hints not provided', async () => {
        const kernel = await Kernel.make(
          mockPlatformServices,
          mockKernelDatabase,
        );
        const remoteManagerInstance = mocks.RemoteManager.lastInstance;
        await kernel.reconnectPeer('peer-789');
        expect(remoteManagerInstance.reconnectPeer).toHaveBeenCalledWith(
          'peer-789',
          [],
        );
      });
    });

    describe('registerLocationHints()', () => {
      it('registers location hints via RemoteManager', async () => {
        const kernel = await Kernel.make(
          mockPlatformServices,
          mockKernelDatabase,
        );
        const remoteManagerInstance = mocks.RemoteManager.lastInstance;
        await kernel.registerLocationHints('peer-123', [
          '/ip4/192.168.1.1/udp/4001/quic-v1/p2p/peer-123',
        ]);
        expect(
          remoteManagerInstance.registerLocationHints,
        ).toHaveBeenCalledWith('peer-123', [
          '/ip4/192.168.1.1/udp/4001/quic-v1/p2p/peer-123',
        ]);
      });
    });
  });
});
