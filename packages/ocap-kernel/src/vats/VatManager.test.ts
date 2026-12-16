import type { CapData } from '@endo/marshal';
import { makePromiseKit } from '@endo/promise-kit';
import {
  StreamReadError,
  VatAlreadyExistsError,
  VatDeletedError,
  VatNotFoundError,
} from '@consensys/kernel-errors';
import type { JsonRpcMessage } from '@consensys/kernel-utils';
import { Logger } from '@consensys/logger';
import type { DuplexStream } from '@consensys/streams';
import { delay } from '@ocap/repo-tools/test-utils';
import type { Mocked, MockInstance } from 'vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import type { KernelQueue } from '../KernelQueue.ts';
import {
  makeFatalKernelError,
  makeKernelError,
} from '../liveslots/kernel-marshal.ts';
import type { KernelStore } from '../store/index.ts';
import type { KRef, VatId, VatConfig, PlatformServices } from '../types.ts';
import { VatHandle } from './VatHandle.ts';
import { VatManager } from './VatManager.ts';
import { asKRef, asSubclusterId, asVatId } from '../../test/branded.ts';
import { makeStoreFault } from '../../test/storage.ts';

const v1 = asVatId('v1');
const s1 = asSubclusterId('s1');

/**
 * Yield krefs as `KernelStore.getPromisesByDecider` does.
 *
 * @param krefs - The krefs to yield.
 * @yields Each kref.
 */
function* yieldKRefs(...krefs: string[]): Generator<KRef> {
  for (const kref of krefs) {
    yield asKRef(kref);
  }
}

describe('VatManager', () => {
  let mockPlatformServices: Mocked<PlatformServices>;
  let mockKernelStore: Mocked<KernelStore>;
  let mockKernelQueue: Mocked<KernelQueue>;
  let mockLogger: Logger;
  let vatManager: VatManager;
  let makeVatHandleMock: MockInstance;
  let vatHandles: Mocked<VatHandle>[];

  const createMockVatConfig = (name = 'test'): VatConfig => ({
    sourceSpec: `${name}.js`,
  });

  const createMockVatHandle = (
    vatId: VatId,
    config: VatConfig,
  ): Mocked<VatHandle> => {
    const handle = {
      vatId,
      config,
      terminate: vi.fn().mockResolvedValue(undefined),
      expectClose: vi.fn(),
      ping: vi.fn().mockResolvedValue({ pong: true }),
    } as unknown as Mocked<VatHandle>;
    vatHandles.push(handle);
    return handle;
  };

  /**
   * Carry out a queued restart as the run loop would: retire the vat if the
   * crank says to, then run what follows its commit.
   *
   * @param vatId - The vat to restart.
   */
  const runRestartCrank = async (vatId: VatId): Promise<void> => {
    const crankResult = await vatManager.performVatRestart(vatId);
    if (crankResult?.terminate) {
      await vatManager.stopVat(vatId, true, crankResult.terminate.info);
    }
    await crankResult?.afterCommit?.();
  };

  /**
   * Leave the next restart request on the queue, for the test to carry out by
   * hand.
   */
  const leaveRequestQueued = (): void => {
    mockKernelQueue.enqueueRestartVat.mockResolvedValueOnce(undefined);
  };

  /**
   * Carry out a queued termination and commit its crank, as the run loop
   * does.
   *
   * @param vatId - The vat.
   */
  const runTerminationCrank = async (vatId: VatId): Promise<void> => {
    const { afterCommit } = await vatManager.performVatTermination(vatId);
    await afterCommit?.();
  };

  /**
   * Record every `onRunLoopDeath` registration, as the queue does.
   *
   * @returns A function that kills the run loop, telling them all.
   */
  const captureRunLoopDeath = (): ((error: Error) => void) => {
    const deathHandlers: ((error: Error) => void)[] = [];
    mockKernelQueue.onRunLoopDeath.mockImplementation((reject) => {
      deathHandlers.push(reject);
      return () => undefined;
    });
    return (error) => {
      for (const reject of deathHandlers) {
        reject(error);
      }
    };
  };

  beforeEach(() => {
    vatHandles = [];

    mockPlatformServices = {
      launch: vi.fn().mockResolvedValue({
        end: vi.fn().mockResolvedValue(undefined),
      } as unknown as DuplexStream<JsonRpcMessage, JsonRpcMessage>),
      terminate: vi.fn().mockResolvedValue(undefined),
      terminateAll: vi.fn().mockResolvedValue(undefined),
    } as unknown as Mocked<PlatformServices>;

    mockKernelStore = {
      getNextVatId: vi
        .fn()
        .mockReturnValueOnce('v1')
        .mockReturnValueOnce('v2')
        .mockReturnValueOnce('v3'),
      initEndpoint: vi.fn(),
      exportFromEndpoint: vi.fn().mockReturnValue('ko1'),
      setVatConfig: vi.fn(),
      addSubclusterVat: vi.fn(),
      getAllVatRecords: vi.fn().mockReturnValue(
        (function* () {
          // Empty generator
        })(),
      ),
      getVatIDs: vi.fn().mockReturnValue([]),
      getVatSubcluster: vi.fn().mockReturnValue('s1'),
      getSubclusters: vi.fn().mockReturnValue([]),
      getVatConfig: vi.fn(() => ({ sourceSpec: 'test.js' })),
      isVatActive: vi.fn().mockReturnValue(true),
      isVatTerminated: vi.fn().mockReturnValue(false),
      markVatAsTerminated: vi.fn(),
      deleteVat: vi.fn(),
      getPromisesByDecider: vi.fn().mockReturnValue([]),
      getRootObject: vi.fn().mockReturnValue('ko1'),
      pinObject: vi.fn(),
      unpinObject: vi.fn(),
      scheduleReap: vi.fn(),
      nextTerminatedVatCleanup: vi.fn().mockReturnValue(false),
      collectGarbage: vi.fn(),
      isInCrank: vi.fn().mockReturnValue(true),
      writeAtomically: vi.fn((write: () => unknown) => write()),
    } as unknown as Mocked<KernelStore>;

    mockKernelQueue = {
      resolvePromises: vi.fn(),
      // Stands in for the run loop taking the item in a crank of its own.
      enqueueRestartVat: vi.fn(async (vatId: VatId) => {
        queueMicrotask(() => {
          runRestartCrank(vatId).catch((error: unknown) => {
            // Rethrown, as the run loop rethrows what kills it.
            throw error;
          });
        });
      }),
      enqueueTerminateVat: vi.fn(
        async (vatId: VatId, reason?: CapData<KRef>) => {
          queueMicrotask(() => {
            vatManager
              .performVatTermination(vatId, reason)
              .then(async ({ afterCommit }) => afterCommit?.())
              .catch((error: unknown) => {
                throw error;
              });
          });
        },
      ),
      onRunLoopDeath: vi.fn(() => () => undefined),
      assertRunLoopAlive: vi.fn(),
      assertInboxOpen: vi.fn(),
      panic: vi.fn(),
      throwIfPanicked: vi.fn(),
    } as unknown as Mocked<KernelQueue>;

    mockLogger = new Logger('test');

    makeVatHandleMock = vi
      .spyOn(VatHandle, 'make')
      .mockImplementation(async ({ vatId, vatConfig }) => {
        return createMockVatHandle(vatId, vatConfig);
      });

    vatManager = new VatManager({
      platformServices: mockPlatformServices,
      kernelStore: mockKernelStore,
      kernelQueue: mockKernelQueue,
      logger: mockLogger,
    });
  });

  describe('constructor', () => {
    it('initializes with provided options', () => {
      expect(vatManager).toBeDefined();
      expect(vatManager.getVatIds()).toStrictEqual([]);
    });

    it('uses default logger if not provided', () => {
      const manager = new VatManager({
        platformServices: mockPlatformServices,
        kernelStore: mockKernelStore,
        kernelQueue: mockKernelQueue,
      });
      expect(manager).toBeDefined();
    });
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])(
    'refuses a relaunch timeout of %s ms',
    (vatRelaunchTimeoutMs) => {
      expect(
        () =>
          new VatManager({
            platformServices: mockPlatformServices,
            kernelStore: mockKernelStore,
            kernelQueue: mockKernelQueue,
            vatRelaunchTimeoutMs,
          }),
      ).toThrow(RangeError);
    },
  );

  describe('initializeAllVats', () => {
    beforeEach(() => {
      mockKernelStore.isInCrank.mockReturnValue(false);
      mockKernelStore.getAllVatRecords.mockReturnValue(
        (function* () {
          yield { vatID: 'v1', vatConfig: createMockVatConfig('moved') };
          yield { vatID: 'v2', vatConfig: createMockVatConfig() };
        })() as ReturnType<KernelStore['getAllVatRecords']>,
      );
      mockKernelStore.getSubclusters.mockReturnValue([
        {
          id: s1,
          config: {
            bootstrap: 'moved',
            vats: {
              moved: createMockVatConfig('moved'),
              other: createMockVatConfig(),
            },
          },
          vats: { moved: v1, other: asVatId('v2') },
        },
      ]);
    });

    it('terminates a vat whose worker will not start, and starts the others', async () => {
      const logError = vi.spyOn(mockLogger, 'error').mockReturnValue();
      mockKernelStore.getPromisesByDecider.mockReturnValueOnce(
        yieldKRefs('kp1'),
      );
      const failure = new Error('bundle not found');
      mockPlatformServices.launch.mockRejectedValueOnce(failure);
      const message =
        'Vat v1 of subcluster s1 was terminated after its worker would not start: bundle not found';

      await vatManager.initializeAllVats();

      expect({
        running: vatManager.getVatIds(),
        rejected: mockKernelQueue.resolvePromises.mock.calls,
        terminated: mockKernelStore.markVatAsTerminated.mock.calls,
        deleted: mockKernelStore.deleteVat.mock.calls,
      }).toStrictEqual({
        running: ['v2'],
        rejected: [
          [
            'v1',
            [
              [
                'kp1',
                true,
                makeKernelError('VAT_TERMINATED', 'Vat v1 was terminated'),
              ],
            ],
            { trace: null },
          ],
        ],
        terminated: [['v1']],
        deleted: [['v1']],
      });
      expect(logError).toHaveBeenCalledWith(message, failure);
    });

    it.each([
      {
        stage: 'launch',
        hang: (): void => {
          mockPlatformServices.launch.mockReturnValueOnce(
            new Promise(() => undefined),
          );
        },
      },
      {
        stage: 'handshake',
        hang: (): void => {
          makeVatHandleMock.mockReturnValueOnce(new Promise(() => undefined));
        },
      },
    ])(
      'terminates a vat whose $stage does not finish in time',
      async ({ hang }) => {
        vatManager = new VatManager({
          platformServices: mockPlatformServices,
          kernelStore: mockKernelStore,
          kernelQueue: mockKernelQueue,
          logger: mockLogger,
          vatRelaunchTimeoutMs: 1,
        });
        const logError = vi.spyOn(mockLogger, 'error').mockReturnValue();
        hang();

        await vatManager.initializeAllVats();

        expect(vatManager.getVatIds()).toStrictEqual(['v2']);
        expect(mockKernelStore.deleteVat).toHaveBeenCalledExactlyOnceWith('v1');
        expect(logError).toHaveBeenCalledWith(
          'Vat v1 of subcluster s1 was terminated after its worker would not start: Vat v1 did not start within 1 ms',
          expect.any(Error),
        );
      },
    );

    it('names a start failure that is not an error', async () => {
      const logError = vi.spyOn(mockLogger, 'error').mockReturnValue();
      mockPlatformServices.launch.mockRejectedValueOnce('bundle not found');

      await vatManager.initializeAllVats();

      expect(logError).toHaveBeenCalledWith(
        'Vat v1 of subcluster s1 was terminated after its worker would not start: bundle not found',
        'bundle not found',
      );
    });

    it('does not wait for the platform to stop a worker that timed out', async () => {
      vatManager = new VatManager({
        platformServices: mockPlatformServices,
        kernelStore: mockKernelStore,
        kernelQueue: mockKernelQueue,
        logger: mockLogger,
        vatRelaunchTimeoutMs: 1,
      });
      vi.spyOn(mockLogger, 'error').mockReturnValue();
      mockPlatformServices.launch.mockReturnValueOnce(
        new Promise(() => undefined),
      );
      mockPlatformServices.terminate.mockReturnValue(
        new Promise(() => undefined),
      );

      await vatManager.initializeAllVats();

      expect(mockKernelStore.deleteVat).toHaveBeenCalledExactlyOnceWith('v1');
    });

    it('names no subcluster for a vat in none', async () => {
      mockKernelStore.getSubclusters.mockReturnValue([]);
      const logError = vi.spyOn(mockLogger, 'error').mockReturnValue();
      const failure = new Error('bundle not found');
      mockPlatformServices.launch.mockRejectedValueOnce(failure);

      await vatManager.initializeAllVats();

      expect(logError).toHaveBeenCalledWith(
        'Vat v1 was terminated after its worker would not start: bundle not found',
        failure,
      );
    });

    it('rejects, once every start has settled, when a vat whose worker will not start cannot be terminated', async () => {
      vi.spyOn(mockLogger, 'error').mockReturnValue();
      mockPlatformServices.launch.mockRejectedValueOnce(
        new Error('bundle not found'),
      );
      const { promise: launched, resolve: finishLaunch } =
        makePromiseKit<DuplexStream<JsonRpcMessage, JsonRpcMessage>>();
      mockPlatformServices.launch.mockReturnValueOnce(launched);
      const storeFault = new Error('disk I/O error');
      mockKernelStore.deleteVat.mockImplementationOnce(() => {
        throw storeFault;
      });
      const settled = vi.fn();

      const initializing = vatManager.initializeAllVats();
      initializing.catch(settled);
      await delay();
      const settledBeforeTheLastStart = settled.mock.calls.length > 0;
      finishLaunch({
        end: vi.fn().mockResolvedValue(undefined),
      } as unknown as DuplexStream<JsonRpcMessage, JsonRpcMessage>);

      await expect(initializing).rejects.toBe(storeFault);
      expect({
        settledBeforeTheLastStart,
        running: vatManager.getVatIds(),
      }).toStrictEqual({ settledBeforeTheLastStart: false, running: ['v2'] });
    });

    it('panics on a store fault in a start, even one that times out while its worker stops', async () => {
      vatManager = new VatManager({
        platformServices: mockPlatformServices,
        kernelStore: mockKernelStore,
        kernelQueue: mockKernelQueue,
        logger: mockLogger,
        vatRelaunchTimeoutMs: 1,
      });
      const storeFault = makeStoreFault();
      const panic = new Error('Kernel panic: start of vat v1 failed');
      mockKernelQueue.panic.mockImplementation(() => {
        mockKernelQueue.throwIfPanicked.mockImplementation(() => {
          throw panic;
        });
        return panic;
      });
      makeVatHandleMock.mockRejectedValueOnce(storeFault);
      mockPlatformServices.terminate.mockReturnValueOnce(
        new Promise(() => undefined),
      );

      await expect(vatManager.initializeAllVats()).rejects.toBe(panic);
      expect({
        panics: mockKernelQueue.panic.mock.calls,
        running: vatManager.getVatIds(),
        terminated: mockKernelStore.markVatAsTerminated.mock.calls,
        deleted: mockKernelStore.deleteVat.mock.calls,
      }).toStrictEqual({
        panics: [['start of vat v1 failed', storeFault]],
        running: ['v2'],
        terminated: [],
        deleted: [],
      });
    });

    it.each([
      { what: 'failed', failStart: true, running: ['v2'] },
      { what: 'succeeded', failStart: false, running: ['v1', 'v2'] },
    ])(
      'rejects with a panic recorded during a start that $what, without terminating the vat',
      async ({ failStart, running }) => {
        const panic = new Error(
          'Kernel panic: syscall send from vat v1 failed',
        );
        mockKernelQueue.throwIfPanicked.mockImplementation(() => {
          throw panic;
        });
        if (failStart) {
          makeVatHandleMock.mockRejectedValueOnce(
            new Error('Failed to initialize vat v1'),
          );
        }

        await expect(vatManager.initializeAllVats()).rejects.toBe(panic);
        expect({
          running: vatManager.getVatIds(),
          deleted: mockKernelStore.deleteVat.mock.calls,
        }).toStrictEqual({ running, deleted: [] });
      },
    );

    it('rejects with every failed termination', async () => {
      vi.spyOn(mockLogger, 'error').mockReturnValue();
      mockPlatformServices.launch.mockRejectedValue(
        new Error('bundle not found'),
      );
      const faults = [new Error('disk I/O error'), new Error('disk full')];
      for (const fault of faults) {
        mockKernelStore.deleteVat.mockImplementationOnce(() => {
          throw fault;
        });
      }

      const error = await vatManager
        .initializeAllVats()
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(AggregateError);
      expect((error as AggregateError).errors).toStrictEqual(faults);
    });

    it('initializes all vats from storage', async () => {
      await vatManager.initializeAllVats();

      expect(mockPlatformServices.launch).toHaveBeenCalledTimes(2);
      expect(makeVatHandleMock).toHaveBeenCalledTimes(2);
      expect(vatManager.getVatIds()).toStrictEqual(['v1', 'v2']);
    });

    it('handles empty vat records', async () => {
      mockKernelStore.getAllVatRecords.mockReturnValue(
        (function* () {
          // Empty generator
        })(),
      );
      await vatManager.initializeAllVats();

      expect(mockPlatformServices.launch).not.toHaveBeenCalled();
      expect(vatManager.getVatIds()).toStrictEqual([]);
    });
  });

  describe('launchVat', () => {
    it('launches a new vat without subcluster', async () => {
      const config = createMockVatConfig();
      const kref = await vatManager.launchVat(config, 'test');

      expect(mockKernelStore.getNextVatId).toHaveBeenCalledOnce();
      expect(mockPlatformServices.launch).toHaveBeenCalledWith('v1', config);
      expect(mockKernelStore.initEndpoint).toHaveBeenCalledWith('v1');
      expect(mockKernelStore.exportFromEndpoint).toHaveBeenCalled();
      expect(mockKernelStore.setVatConfig).toHaveBeenCalledWith('v1', config);
      expect(mockKernelStore.addSubclusterVat).not.toHaveBeenCalled();
      expect(kref).toBe('ko1');
    });

    it('pins the root for the vat lifetime', async () => {
      // A root is addressable while its vat lives whether or not anyone
      // imports it, so without this GC retires it as the last importer lets go.
      await vatManager.launchVat(createMockVatConfig(), 'test');

      expect(mockKernelStore.pinObject).toHaveBeenCalledWith('ko1');
    });

    it('launches a new vat with subcluster', async () => {
      const config = createMockVatConfig();
      const kref = await vatManager.launchVat(config, 'test', s1);

      expect(mockKernelStore.addSubclusterVat).toHaveBeenCalledWith(
        's1',
        'test',
        'v1',
      );
      expect(kref).toBe('ko1');
    });

    it('stops the worker when the handle never comes back', async () => {
      makeVatHandleMock.mockRejectedValueOnce(new Error('handshake timed out'));

      await expect(
        vatManager.launchVat(createMockVatConfig(), 'bob', s1),
      ).rejects.toThrow('Failed to launch vat v1 (bob)');

      expect(mockPlatformServices.terminate).toHaveBeenCalledWith('v1');
    });

    it('fails a vat whose worker does not start in time, stopping it', async () => {
      vatManager = new VatManager({
        platformServices: mockPlatformServices,
        kernelStore: mockKernelStore,
        kernelQueue: mockKernelQueue,
        logger: mockLogger,
        vatRelaunchTimeoutMs: 1,
      });
      makeVatHandleMock.mockReturnValueOnce(new Promise(() => undefined));

      const launching = vatManager.launchVat(createMockVatConfig(), 'bob', s1);

      await expect(launching).rejects.toThrow('Failed to launch vat v1 (bob)');
      const { cause } = (await launching.catch((error: unknown) => error)) as {
        cause: Error;
      };
      expect({
        cause: cause.message,
        stopped: mockPlatformServices.terminate.mock.calls,
        vats: vatManager.getVatIds(),
      }).toStrictEqual({
        cause: 'Vat v1 did not start within 1 ms',
        stopped: [['v1']],
        vats: [],
      });
    });

    it('stops no worker when there was never one to stop', async () => {
      mockPlatformServices.launch.mockRejectedValueOnce(
        new Error('worker file not found'),
      );

      await expect(
        vatManager.launchVat(createMockVatConfig(), 'bob', s1),
      ).rejects.toThrow('Failed to launch vat v1 (bob)');

      // The browser runtime throws for an unknown worker, burying the launch
      // failure.
      expect(mockPlatformServices.terminate).not.toHaveBeenCalled();
    });

    it('attributes a launch failure to the vat by id and config name', async () => {
      const config = createMockVatConfig();
      const cause = new Error(
        'Failed to initialize vat v1: buildRootObject threw',
      );
      makeVatHandleMock.mockRejectedValueOnce(cause);

      await expect(vatManager.launchVat(config, 'bob', s1)).rejects.toThrow(
        'Failed to launch vat v1 (bob)',
      );

      // Downstream setup is skipped once the launch fails.
      expect(mockKernelStore.initEndpoint).not.toHaveBeenCalled();
      expect(mockKernelStore.setVatConfig).not.toHaveBeenCalled();
    });

    it('preserves the original error as the cause of a launch failure', async () => {
      const config = createMockVatConfig();
      const cause = new Error('buildRootObject threw');
      makeVatHandleMock.mockRejectedValueOnce(cause);

      const error = await vatManager
        .launchVat(config, 'bob', s1)
        .catch((reason: unknown) => reason);

      expect((error as Error).cause).toBe(cause);
    });

    it('leaves a failed record to the crank, with the worker running', async () => {
      const config = createMockVatConfig();
      const cause = new Error('initEndpoint threw');
      mockKernelStore.initEndpoint.mockImplementationOnce(() => {
        throw cause;
      });

      await expect(vatManager.launchVat(config, 'bob', s1)).rejects.toBe(cause);

      expect(mockKernelStore.markVatAsTerminated).not.toHaveBeenCalled();
      expect(vatManager.hasVat(v1)).toBe(true);
    });
  });

  describe('runVat', () => {
    it('runs a new vat successfully', async () => {
      const config = createMockVatConfig();
      await vatManager.runVat(v1, config);

      expect(mockPlatformServices.launch).toHaveBeenCalledWith('v1', config);
      expect(makeVatHandleMock).toHaveBeenCalledOnce();
      expect(vatManager.hasVat(v1)).toBe(true);
    });

    it('throws if vat already exists', async () => {
      const config = createMockVatConfig();
      await vatManager.runVat(v1, config);

      await expect(vatManager.runVat(v1, config)).rejects.toThrow(
        VatAlreadyExistsError,
      );
    });

    describe('a vat whose channel fails', () => {
      const reportStreamFailure = (error: Error, launch = 0): void => {
        const { onStreamFailure } = makeVatHandleMock.mock.calls[
          launch
        ]![0] as {
          onStreamFailure: (error: Error) => void;
        };
        onStreamFailure(error);
      };

      it('is retired', async () => {
        await vatManager.runVat(v1, createMockVatConfig());
        mockKernelStore.getPromisesByDecider.mockReturnValueOnce(
          yieldKRefs('kp1'),
        );
        const cause = new StreamReadError(
          { vatId: 'v1' },
          { cause: new Error('channel failed') },
        );

        reportStreamFailure(cause);
        await delay(10);

        expect(mockKernelQueue.resolvePromises).toHaveBeenCalledWith(
          'v1',
          [
            [
              'kp1',
              true,
              makeKernelError('VAT_TERMINATED', 'Vat v1 was terminated'),
            ],
          ],
          { trace: null },
        );
        expect(mockKernelStore.deleteVat).toHaveBeenCalledWith('v1');
        expect(mockKernelStore.markVatAsTerminated).toHaveBeenCalledWith('v1');
        expect(mockPlatformServices.terminate).toHaveBeenCalledWith(
          'v1',
          expect.objectContaining({
            message: expect.stringContaining('channel failed'),
          }),
        );
        expect(vatHandles[0]?.terminate).toHaveBeenCalledWith(true, cause);
        expect(vatManager.hasVat(v1)).toBe(false);
      });

      it('comes off the books at once and is retired by the run loop', async () => {
        await vatManager.runVat(v1, createMockVatConfig());
        mockKernelQueue.enqueueTerminateVat.mockResolvedValueOnce(undefined);

        reportStreamFailure(new Error('channel failed'));

        expect(vatManager.hasVat(v1)).toBe(false);
        await delay(10);
        expect(mockKernelQueue.enqueueTerminateVat).toHaveBeenCalledWith(
          'v1',
          expect.objectContaining({
            body: expect.stringContaining('channel failed'),
          }),
        );
        expect(mockKernelStore.deleteVat).not.toHaveBeenCalled();
      });

      it('stays persisted when the run loop is dead', async () => {
        await vatManager.runVat(v1, createMockVatConfig());
        vi.spyOn(mockLogger, 'error').mockReturnValue();
        const logWarn = vi.spyOn(mockLogger, 'warn').mockReturnValue();
        const refusal = new Error(
          'Kernel run loop died; cannot terminate a vat',
        );
        mockKernelQueue.enqueueTerminateVat.mockImplementationOnce(() => {
          throw refusal;
        });

        reportStreamFailure(new Error('channel failed'));
        await delay(10);

        expect(mockKernelStore.markVatAsTerminated).not.toHaveBeenCalled();
        expect(mockKernelStore.deleteVat).not.toHaveBeenCalled();
        expect(logWarn).toHaveBeenCalledWith(
          'Vat v1 lost its channel, and its retirement was not confirmed:',
          refusal,
        );
      });

      it('is left alone when the kernel has already stopped it', async () => {
        await vatManager.runVat(v1, createMockVatConfig());
        await vatManager.stopVat(v1, true);
        const storeWrites = (): object => ({
          deleteVat: mockKernelStore.deleteVat.mock.calls.length,
          markVatAsTerminated:
            mockKernelStore.markVatAsTerminated.mock.calls.length,
          unpinObject: mockKernelStore.unpinObject.mock.calls.length,
        });
        const before = storeWrites();

        reportStreamFailure(new Error('channel failed'));
        await delay(10);

        expect(storeWrites()).toStrictEqual(before);
      });

      it('is left alone for a vat launched once the kernel is stopping every worker', async () => {
        vatManager.expectWorkersToStop();
        await vatManager.runVat(v1, createMockVatConfig());

        reportStreamFailure(new Error('vat channel closed'));
        await delay(10);

        expect(vatManager.hasVat(v1)).toBe(true);
        expect(mockKernelQueue.enqueueTerminateVat).not.toHaveBeenCalled();
        expect(vatHandles[0]?.expectClose).toHaveBeenCalledOnce();
      });

      it('is left alone once the kernel is stopping every worker', async () => {
        await vatManager.runVat(v1, createMockVatConfig());
        vatManager.expectWorkersToStop();

        // The stub's `expectClose` does nothing, so the report reaches the
        // manager's own check.
        reportStreamFailure(new Error('vat channel closed'));
        await delay(10);

        expect(vatManager.hasVat(v1)).toBe(true);
        expect(mockKernelQueue.enqueueTerminateVat).not.toHaveBeenCalled();
        expect(vatHandles[0]?.expectClose).toHaveBeenCalledOnce();
      });

      it('is left alone when a restart has replaced its handle', async () => {
        await vatManager.runVat(v1, createMockVatConfig());
        await vatManager.restartVat(v1);
        const deletesBefore = mockKernelStore.deleteVat.mock.calls.length;

        // The first launch's handle, reporting after the restart replaced it.
        reportStreamFailure(new Error('channel failed'));
        await delay(10);

        expect(mockKernelStore.deleteVat).toHaveBeenCalledTimes(deletesBefore);
        expect(vatManager.hasVat(v1)).toBe(true);
      });
    });
  });

  describe('stopVat', () => {
    it('stops a vat for restart', async () => {
      const config = createMockVatConfig();
      await vatManager.runVat(v1, config);

      await vatManager.stopVat(v1, false);

      expect(mockPlatformServices.terminate).toHaveBeenCalledWith(
        'v1',
        undefined,
      );
      expect(vatHandles[0]?.terminate).toHaveBeenCalledWith(false, undefined);
      expect(vatManager.hasVat(v1)).toBe(false);
    });

    it('keeps the root pin across a restart', async () => {
      await vatManager.runVat(v1, createMockVatConfig());

      await vatManager.stopVat(v1, false);

      // The same root comes back, so releasing the pin would let GC retire it
      // in the window where the vat has no handle.
      expect(mockKernelStore.unpinObject).not.toHaveBeenCalled();
    });

    it('releases the root pin on termination', async () => {
      await vatManager.runVat(v1, createMockVatConfig());

      await vatManager.stopVat(v1, true);

      expect(mockKernelStore.unpinObject).toHaveBeenCalledWith('ko1');
    });

    it('records the whole death before touching the worker', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockKernelStore.getPromisesByDecider.mockReturnValueOnce(
        yieldKRefs('kp1'),
      );
      const order: string[] = [];
      for (const [name, mock] of [
        ['resolvePromises', mockKernelQueue.resolvePromises],
        ['unpinObject', mockKernelStore.unpinObject],
        ['deleteVat', mockKernelStore.deleteVat],
        ['markVatAsTerminated', mockKernelStore.markVatAsTerminated],
      ] as const) {
        mock.mockImplementation((() => {
          order.push(name);
        }) as never);
      }
      mockPlatformServices.terminate.mockImplementation(async () => {
        order.push('terminateWorker');
      });

      await vatManager.stopVat(v1, true);

      expect(order).toStrictEqual([
        'resolvePromises',
        'unpinObject',
        'markVatAsTerminated',
        'deleteVat',
        'terminateWorker',
      ]);
    });

    it('records the death with no yield point in it', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockKernelStore.getPromisesByDecider.mockReturnValueOnce(
        yieldKRefs('kp1'),
      );

      const stopping = vatManager.stopVat(v1, true);
      // Read before awaiting, to pin that no write follows a yield point.
      const writesBeforeTheFirstAwait = {
        resolvePromises: mockKernelQueue.resolvePromises.mock.calls.length,
        unpinObject: mockKernelStore.unpinObject.mock.calls.length,
        deleteVat: mockKernelStore.deleteVat.mock.calls.length,
        markVatAsTerminated:
          mockKernelStore.markVatAsTerminated.mock.calls.length,
      };
      await stopping;

      expect(writesBeforeTheFirstAwait).toStrictEqual({
        resolvePromises: 1,
        unpinObject: 1,
        deleteVat: 1,
        markVatAsTerminated: 1,
      });
    });

    it.each([
      { where: 'in the open crank', inCrank: true, atomicWrites: 0 },
      {
        where: 'atomically when no crank is open',
        inCrank: false,
        atomicWrites: 1,
      },
    ])("records a vat's death $where", async ({ inCrank, atomicWrites }) => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockKernelStore.isInCrank.mockReturnValue(inCrank);
      let deathsRecordedAtomically = 0;
      mockKernelStore.writeAtomically.mockImplementation((write) => {
        const before = mockKernelStore.deleteVat.mock.calls.length;
        const result = write();
        deathsRecordedAtomically +=
          mockKernelStore.deleteVat.mock.calls.length - before;
        return result;
      });

      await vatManager.stopVat(v1, true);

      expect({
        deathsRecorded: mockKernelStore.deleteVat.mock.calls.length,
        deathsRecordedAtomically,
      }).toStrictEqual({
        deathsRecorded: 1,
        deathsRecordedAtomically: atomicWrites,
      });
    });

    it('leaves the vat unmarked when an earlier write throws', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockKernelStore.unpinObject.mockImplementationOnce(() => {
        throw new Error('unpin failed');
      });

      await expect(vatManager.stopVat(v1, true)).rejects.toThrow(
        'unpin failed',
      );

      expect(mockKernelStore.markVatAsTerminated).not.toHaveBeenCalled();
      expect(mockPlatformServices.terminate).toHaveBeenCalled();
      expect(vatManager.hasVat(v1)).toBe(false);
    });

    it('marks the vat before the write that makes it unfindable', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockKernelStore.deleteVat.mockImplementationOnce(() => {
        throw new Error('deleteVat failed');
      });

      await expect(vatManager.stopVat(v1, true)).rejects.toThrow(
        'deleteVat failed',
      );

      expect(mockKernelStore.markVatAsTerminated).toHaveBeenCalledWith('v1');
    });

    it('finishes a retirement its first attempt stopped part-way', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockKernelStore.getPromisesByDecider.mockImplementation(() =>
        yieldKRefs('kp1'),
      );
      mockKernelStore.deleteVat.mockImplementationOnce(() => {
        throw new Error('deleteVat failed');
      });
      await expect(vatManager.stopVat(v1, true)).rejects.toThrow(
        'deleteVat failed',
      );
      mockKernelStore.isVatTerminated.mockReturnValue(true);

      await vatManager.stopVat(v1, true);

      expect(mockKernelStore.deleteVat).toHaveBeenCalledTimes(2);
      expect(mockKernelStore.unpinObject).toHaveBeenCalledTimes(1);
      expect(mockKernelQueue.resolvePromises).toHaveBeenCalledTimes(1);
    });

    it('reports the store failure rather than the channel failure', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockKernelStore.deleteVat.mockImplementationOnce(() => {
        throw new Error('deleteVat failed');
      });
      vatHandles[0]?.terminate.mockRejectedValueOnce(
        new Error('stream will not end'),
      );

      await expect(vatManager.stopVat(v1, true)).rejects.toThrow(
        'deleteVat failed',
      );
    });

    it('keeps the records across a restart', async () => {
      await vatManager.runVat(v1, createMockVatConfig());

      await vatManager.stopVat(v1, false);

      expect(mockKernelStore.deleteVat).not.toHaveBeenCalled();
      expect(mockKernelStore.markVatAsTerminated).not.toHaveBeenCalled();
    });

    it('does not wait for the channel to close', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      vatHandles[0]?.terminate.mockReturnValueOnce(
        new Promise(() => undefined),
      );

      await vatManager.stopVat(v1, true);

      expect(mockKernelStore.deleteVat).toHaveBeenCalledWith('v1');
    });

    it('logs a channel that will not close', async () => {
      const logError = vi.spyOn(mockLogger, 'error');
      await vatManager.runVat(v1, createMockVatConfig());
      const failure = new Error('stream will not end');
      vatHandles[0]?.terminate.mockRejectedValueOnce(failure);

      await vatManager.stopVat(v1, true);
      await delay();

      expect(logError).toHaveBeenCalledWith(
        'Channel to vat v1 would not close:',
        failure,
      );
    });

    it('forgets the vat when unpinning the root throws', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockKernelStore.unpinObject.mockImplementationOnce(() => {
        throw new Error('unpin failed');
      });

      await expect(vatManager.stopVat(v1, true)).rejects.toThrow(
        'unpin failed',
      );

      expect(vatManager.hasVat(v1)).toBe(false);
      expect(vatManager.getVatIds()).toStrictEqual([]);
    });

    it('stops a vat for termination with reason', async () => {
      const config = createMockVatConfig();
      await vatManager.runVat(v1, config);
      const reason = { body: 'Test termination', slots: [] };

      await vatManager.stopVat(v1, true, reason);

      expect(mockPlatformServices.terminate).toHaveBeenCalledWith(
        'v1',
        expect.objectContaining({
          message: 'Vat termination: Test termination',
        }),
      );
      expect(vatHandles[0]?.terminate).toHaveBeenCalledWith(
        true,
        expect.objectContaining({
          message: 'Vat termination: Test termination',
        }),
      );
    });

    it('stops a vat for termination without reason', async () => {
      const config = createMockVatConfig();
      await vatManager.runVat(v1, config);

      await vatManager.stopVat(v1, true);

      expect(mockPlatformServices.terminate).toHaveBeenCalledWith(
        'v1',
        expect.any(VatDeletedError),
      );
      expect(vatHandles[0]?.terminate).toHaveBeenCalledWith(
        true,
        expect.any(VatDeletedError),
      );
    });

    it('throws if vat not found', async () => {
      await expect(vatManager.stopVat(v1, false)).rejects.toThrow(
        VatNotFoundError,
      );
    });

    it('terminates a vat whose worker will not stop', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockPlatformServices.terminate.mockRejectedValueOnce(
        new Error('Platform error'),
      );

      await vatManager.stopVat(v1, true);

      expect(vatHandles[0]?.terminate).toHaveBeenCalled();
      expect(mockKernelStore.markVatAsTerminated).toHaveBeenCalledWith('v1');
    });

    it('stops a restarting vat whose worker will not stop', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockPlatformServices.terminate.mockRejectedValueOnce(
        new Error('Platform error'),
      );

      await vatManager.stopVat(v1, false);

      expect(vatHandles[0]?.terminate).toHaveBeenCalled();
      expect(vatManager.hasVat(v1)).toBe(false);
    });
  });

  describe('terminateVat', () => {
    it('terminates a vat successfully', async () => {
      const config = createMockVatConfig();
      await vatManager.runVat(v1, config);

      await vatManager.terminateVat(v1);

      expect(mockKernelQueue.enqueueTerminateVat).toHaveBeenCalledWith(
        'v1',
        undefined,
      );
      expect(mockPlatformServices.terminate).toHaveBeenCalled();
      expect(vatHandles[0]?.terminate).toHaveBeenCalled();
      expect(mockKernelStore.markVatAsTerminated).toHaveBeenCalledWith('v1');
      expect(vatManager.hasVat(v1)).toBe(false);
    });

    it('terminates a vat with reason', async () => {
      const config = createMockVatConfig();
      await vatManager.runVat(v1, config);
      const reason = { body: 'Custom reason', slots: [] };

      await vatManager.terminateVat(v1, reason);

      expect(mockPlatformServices.terminate).toHaveBeenCalledWith(
        'v1',
        expect.objectContaining({ message: 'Vat termination: Custom reason' }),
      );
    });

    it('supersedes a restart still queued for the same vat', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockKernelQueue.enqueueRestartVat.mockResolvedValueOnce(undefined);
      const restarting = vatManager.restartVat(v1);

      await vatManager.terminateVat(v1);

      await expect(restarting).rejects.toThrow(VatDeletedError);
    });

    it('rejects a superseded restart with the run loop death that drops its termination', async () => {
      const deathHandlers: ((error: Error) => void)[] = [];
      mockKernelQueue.onRunLoopDeath.mockImplementation((reject) => {
        deathHandlers.push(reject);
        return () => undefined;
      });
      await vatManager.runVat(v1, createMockVatConfig());
      mockKernelQueue.enqueueRestartVat.mockResolvedValueOnce(undefined);
      const restarting = vatManager.restartVat(v1);
      // Written, but the run loop dies before carrying it out.
      mockKernelQueue.enqueueTerminateVat.mockResolvedValueOnce(undefined);
      const terminating = vatManager.terminateVat(v1);
      await delay();

      const death = new Error('Kernel run loop died');
      for (const reject of deathHandlers) {
        reject(death);
      }

      await expect(restarting).rejects.toBe(death);
      await expect(terminating).rejects.toBe(death);
    });

    it.each([
      {
        refusal: 'Kernel run loop is stopping',
        reason: undefined,
        refuse: (): void => {
          mockKernelQueue.assertInboxOpen.mockImplementationOnce(() => {
            throw new Error('Kernel run loop is stopping');
          });
        },
      },
      {
        refusal: 'a termination reason cannot carry slots',
        reason: { body: '#"bye"', slots: [asKRef('ko1')] },
        refuse: (): void => undefined,
      },
    ])(
      'leaves a queued restart in place when the termination is refused: $refusal',
      async ({ refusal, reason, refuse }) => {
        await vatManager.runVat(v1, createMockVatConfig());
        mockKernelQueue.enqueueRestartVat.mockResolvedValueOnce(undefined);
        const restarting = vatManager.restartVat(v1);
        refuse();

        await expect(vatManager.terminateVat(v1, reason)).rejects.toThrow(
          refusal,
        );

        const crankResult = await vatManager.performVatRestart(v1);
        await crankResult?.afterCommit?.();
        expect(await restarting).toBe(vatHandles[1]);
      },
    );

    it('counts no termination as pending once the request is never written', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockKernelQueue.enqueueTerminateVat.mockRejectedValueOnce(
        new Error('Kernel was reset; queued work was abandoned'),
      );

      await expect(vatManager.terminateVat(v1)).rejects.toThrow(
        'Kernel was reset',
      );

      expect(await vatManager.restartVat(v1)).toBe(vatHandles[1]);
      expect(mockKernelQueue.enqueueRestartVat).toHaveBeenCalledOnce();
    });

    it('answers a restart asked for while the termination is pending with its death', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      leaveRequestQueued();
      const overtaken = vatManager.restartVat(v1);
      mockKernelQueue.enqueueTerminateVat.mockResolvedValueOnce(undefined);
      const terminating = vatManager.terminateVat(v1);
      const later = vatManager.restartVat(v1);

      expect(await vatManager.performVatRestart(v1)).toBeUndefined();
      await runTerminationCrank(v1);

      await expect(overtaken).rejects.toThrow(VatDeletedError);
      await expect(later).rejects.toThrow(VatDeletedError);
      expect(await terminating).toBeUndefined();
      expect(mockKernelQueue.enqueueRestartVat).toHaveBeenCalledOnce();
      expect(mockPlatformServices.launch).toHaveBeenCalledOnce();
    });

    it('queues restarts again once its termination is abandoned', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockKernelQueue.enqueueTerminateVat.mockResolvedValueOnce(undefined);
      const terminating = vatManager.terminateVat(v1);
      vatManager.abandonQueuedWork(new Error('Kernel was reset'));
      await expect(terminating).rejects.toThrow('Kernel was reset');

      expect(await vatManager.restartVat(v1)).toBe(vatHandles[1]);
    });

    it('throws for a vat that is neither running nor persisted', async () => {
      mockKernelStore.isVatActive.mockReturnValue(false);

      await expect(vatManager.terminateVat(asVatId('v9'))).rejects.toThrow(
        VatNotFoundError,
      );
      expect(mockKernelQueue.enqueueTerminateVat).not.toHaveBeenCalled();
    });

    describe('performVatTermination', () => {
      it('carries out a request nobody is waiting for', async () => {
        await vatManager.runVat(v1, createMockVatConfig());

        await vatManager.performVatTermination(v1);

        expect(mockKernelStore.markVatAsTerminated).toHaveBeenCalledWith('v1');
      });

      it('tells an overtaken restart its vat is gone when something else killed it first', async () => {
        await vatManager.runVat(v1, createMockVatConfig());
        leaveRequestQueued();
        const restarting = vatManager.restartVat(v1);
        mockKernelQueue.enqueueTerminateVat.mockResolvedValueOnce(undefined);
        const terminating = vatManager.terminateVat(v1);
        await vatManager.stopVat(v1, true);
        mockKernelStore.isVatActive.mockReturnValue(false);

        await runTerminationCrank(v1);

        await expect(restarting).rejects.toThrow(VatDeletedError);
        expect(await terminating).toBeUndefined();
      });

      it('leaves its caller to the run loop that dies in its crank', async () => {
        await vatManager.runVat(v1, createMockVatConfig());
        mockKernelQueue.enqueueTerminateVat.mockResolvedValueOnce(undefined);
        const killRunLoop = captureRunLoopDeath();
        const terminating = vatManager.terminateVat(v1);

        await vatManager.performVatTermination(v1);
        const death = new Error('run loop died');
        killRunLoop(death);

        await expect(terminating).rejects.toBe(death);
      });

      it('throws when the teardown fails, leaving its caller and the restarts it overtook to the run loop it kills', async () => {
        await vatManager.runVat(v1, createMockVatConfig());
        const killRunLoop = captureRunLoopDeath();
        leaveRequestQueued();
        const queuedBefore = vatManager.restartVat(v1);
        mockKernelQueue.enqueueTerminateVat.mockResolvedValueOnce(undefined);
        const terminating = vatManager.terminateVat(v1);
        let askedDuring: Promise<VatHandle> | undefined;
        mockPlatformServices.terminate.mockImplementationOnce(async () => {
          askedDuring = vatManager.restartVat(v1);
        });
        mockKernelStore.deleteVat.mockImplementationOnce(() => {
          throw new Error('deleteVat failed');
        });

        await expect(vatManager.performVatTermination(v1)).rejects.toThrow(
          'Termination of vat v1 failed',
        );
        const death = new Error('Kernel run loop died');
        killRunLoop(death);

        await expect(queuedBefore).rejects.toBe(death);
        await expect(askedDuring).rejects.toBe(death);
        await expect(terminating).rejects.toBe(death);
        expect(mockKernelQueue.enqueueRestartVat).toHaveBeenCalledOnce();
      });
    });

    describe('a vat that is persisted but not running', () => {
      /**
       * Leave the vat persisted but not running, as a restart that has stopped
       * the old worker does.
       */
      async function givenAVatBetweenWorkers(): Promise<void> {
        await vatManager.runVat(v1, createMockVatConfig());
        await vatManager.stopVat(v1, false);
        expect(vatManager.hasVat(v1)).toBe(false);
      }

      it('can be terminated', async () => {
        await givenAVatBetweenWorkers();

        await vatManager.terminateVat(v1);

        expect(mockKernelStore.markVatAsTerminated).toHaveBeenCalledWith('v1');
      });

      it('discards its persisted record', async () => {
        await givenAVatBetweenWorkers();

        await vatManager.terminateVat(v1);

        expect(mockKernelStore.deleteVat).toHaveBeenCalledWith('v1');
      });

      it('rejects the promises it was deciding with a fixed reason, and logs its own', async () => {
        const log = vi.spyOn(mockLogger, 'log').mockReturnValue();
        mockKernelStore.getPromisesByDecider.mockImplementation(() =>
          yieldKRefs('kp1'),
        );
        await givenAVatBetweenWorkers();

        await vatManager.terminateVat(v1, {
          body: 'Custom reason',
          slots: [],
        });

        expect(mockKernelQueue.resolvePromises).toHaveBeenCalledWith(
          'v1',
          [
            [
              'kp1',
              true,
              makeKernelError('VAT_TERMINATED', 'Vat v1 was terminated'),
            ],
          ],
          { trace: null },
        );
        expect(log).toHaveBeenCalledWith('Terminating vat v1: Custom reason');
      });

      it('releases the pin its root was launched with', async () => {
        await givenAVatBetweenWorkers();

        await vatManager.terminateVat(v1);

        expect(mockKernelStore.unpinObject).toHaveBeenCalledWith('ko1');
      });
    });
  });

  describe('restartVat', () => {
    it('restarts a vat successfully', async () => {
      const config = createMockVatConfig();
      await vatManager.runVat(v1, config);
      const originalHandle = vatHandles[0];

      const result = await vatManager.restartVat(v1);

      expect(mockKernelQueue.enqueueRestartVat).toHaveBeenCalledWith('v1');
      expect(originalHandle?.terminate).toHaveBeenCalledWith(false, undefined);
      expect(mockPlatformServices.launch).toHaveBeenCalledTimes(2);
      expect(makeVatHandleMock).toHaveBeenCalledTimes(2);
      expect(result).not.toBe(originalHandle);
      expect(result).toBe(vatHandles[1]);
      expect(vatManager.hasVat(v1)).toBe(true);
    });

    it('throws if vat not found', async () => {
      mockKernelStore.isVatActive.mockReturnValue(false);

      await expect(vatManager.restartVat(v1)).rejects.toThrow(VatNotFoundError);
      expect(mockKernelQueue.enqueueRestartVat).not.toHaveBeenCalled();
    });

    it('relaunches a vat between workers from its stored config', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      await vatManager.stopVat(v1, false);
      const storedConfig = createMockVatConfig('stored');
      mockKernelStore.getVatConfig.mockReturnValue(storedConfig);

      await vatManager.restartVat(v1);

      expect(mockPlatformServices.launch).toHaveBeenLastCalledWith(
        'v1',
        storedConfig,
      );
      expect(vatManager.hasVat(v1)).toBe(true);
    });

    it('relaunches a running vat with its own config', async () => {
      const config = createMockVatConfig('running');
      await vatManager.runVat(v1, config);

      await vatManager.restartVat(v1);

      expect(mockPlatformServices.launch).toHaveBeenLastCalledWith(
        'v1',
        config,
      );
      expect(mockKernelStore.getVatConfig).not.toHaveBeenCalled();
    });

    it('gives two callers waiting on one vat the same restart', async () => {
      await vatManager.runVat(v1, createMockVatConfig());

      const [first, second] = await Promise.all([
        vatManager.restartVat(v1),
        vatManager.restartVat(v1),
      ]);

      expect(mockKernelQueue.enqueueRestartVat).toHaveBeenCalledTimes(2);
      expect(mockPlatformServices.launch).toHaveBeenCalledTimes(2);
      expect(first).toBe(second);
    });

    it('restarts the same vat twice in a row', async () => {
      await vatManager.runVat(v1, createMockVatConfig());

      const first = await vatManager.restartVat(v1);
      const second = await vatManager.restartVat(v1);

      expect(first).not.toBe(second);
      expect(mockPlatformServices.launch).toHaveBeenCalledTimes(3);
    });

    it('is refused before a waiter is registered when the kernel is stopping', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockKernelQueue.assertInboxOpen.mockImplementationOnce(() => {
        throw new Error('Kernel run loop is stopping; cannot restart a vat');
      });

      await expect(vatManager.restartVat(v1)).rejects.toThrow(
        'Kernel run loop is stopping',
      );

      expect(mockKernelQueue.enqueueRestartVat).toHaveBeenCalledTimes(0);
    });

    it('keeps an earlier caller waiting when a later request is refused', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      leaveRequestQueued();
      const first = vatManager.restartVat(v1);
      mockKernelQueue.enqueueRestartVat.mockRejectedValueOnce(
        new Error('Kernel run loop is stopping; cannot restart a vat'),
      );

      await expect(vatManager.restartVat(v1)).rejects.toThrow(
        'cannot restart a vat',
      );
      await runRestartCrank(v1);

      expect(await first).toBe(vatHandles[1]);
    });

    it('rejects its caller rather than the waiter when the queue refuses', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      const unhandled = vi.fn();
      mockKernelQueue.onRunLoopDeath.mockImplementationOnce(
        (reject: (error: Error) => void) => {
          reject(new Error('run loop died'));
          return () => undefined;
        },
      );
      mockKernelQueue.enqueueRestartVat.mockImplementationOnce(() => {
        throw new Error('Kernel run loop died; cannot restart a vat');
      });

      process.on('unhandledRejection', unhandled);
      try {
        await expect(vatManager.restartVat(v1)).rejects.toThrow(
          'run loop died',
        );
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        process.off('unhandledRejection', unhandled);
      }
      expect(unhandled).not.toHaveBeenCalled();
    });

    it('rejects its caller when the run loop dies', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      const death = new Error('run loop died');
      leaveRequestQueued();
      mockKernelQueue.onRunLoopDeath.mockImplementationOnce(
        (reject: (error: Error) => void) => {
          queueMicrotask(() => reject(death));
          return () => undefined;
        },
      );

      await expect(vatManager.restartVat(v1)).rejects.toThrow('run loop died');
    });
  });

  describe('performVatRestart', () => {
    it('drops a request nobody is waiting for', async () => {
      await vatManager.runVat(v1, createMockVatConfig());

      await vatManager.performVatRestart(v1);

      expect(mockPlatformServices.launch).toHaveBeenCalledTimes(1);
    });

    it('drops an item left over from a restart that is already done', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      await vatManager.restartVat(v1);
      const launches = mockPlatformServices.launch.mock.calls.length;

      await vatManager.performVatRestart(v1);

      expect(mockPlatformServices.launch).toHaveBeenCalledTimes(launches);
    });

    it('drops a request for a vat gone before its crank, rather than throwing', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      leaveRequestQueued();
      const restarting = vatManager.restartVat(v1);
      await vatManager.stopVat(v1, true);
      mockKernelStore.isVatActive.mockReturnValue(false);

      const crankResult = await vatManager.performVatRestart(v1);
      expect(crankResult).toStrictEqual({ afterCommit: expect.any(Function) });
      await crankResult?.afterCommit?.();

      await expect(restarting).rejects.toThrow(VatDeletedError);
      expect(mockPlatformServices.launch).toHaveBeenCalledTimes(1);
    });

    it('relaunches even when the old channel will not close', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      vatHandles[0]?.terminate.mockRejectedValueOnce(
        new Error('stream will not end'),
      );

      await vatManager.restartVat(v1);

      expect(mockPlatformServices.launch).toHaveBeenCalledTimes(2);
      expect(mockKernelStore.markVatAsTerminated).not.toHaveBeenCalled();
    });

    it('relaunches even when the old worker will not stop', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockPlatformServices.terminate.mockRejectedValueOnce(
        new Error('worker.terminate failed'),
      );

      await vatManager.restartVat(v1);

      expect(mockPlatformServices.launch).toHaveBeenCalledTimes(2);
      expect(mockKernelStore.markVatAsTerminated).not.toHaveBeenCalled();
    });

    it('answers its caller only once the crank commits', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      leaveRequestQueued();
      const answered = vi.fn();
      const restarting = vatManager.restartVat(v1).then(answered);

      const crankResult = await vatManager.performVatRestart(v1);
      await new Promise((resolve) => setImmediate(resolve));
      // A crank that fails after the relaunch never runs this, and the run
      // loop's death rejects the caller instead.
      expect(answered).not.toHaveBeenCalled();
      await crankResult?.afterCommit?.();
      await restarting;

      expect(answered).toHaveBeenCalledWith(vatHandles[1]);
    });

    it('answers its caller with the vat it restarted', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      leaveRequestQueued();
      const restarting = vatManager.restartVat(v1);

      const crankResult = await vatManager.performVatRestart(v1);
      // The next crank, a second restart, takes the handle away before this
      // caller wakes.
      await vatManager.stopVat(v1, false);
      await crankResult?.afterCommit?.();

      expect(await restarting).toBe(vatHandles[1]);
    });

    it('aborts the crank and terminates the vat when the relaunch fails', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      leaveRequestQueued();
      const restarting = vatManager.restartVat(v1);
      const launchError = new Error('ENOENT: no such file or directory');
      mockPlatformServices.launch.mockRejectedValueOnce(launchError);
      const message =
        'Vat v1 was terminated after its restart failed: ENOENT: no such file or directory';

      // Not a rejection: the run loop's catch would roll the crank back and
      // die.
      const crankResult = await vatManager.performVatRestart(v1);
      expect(crankResult).toStrictEqual({
        abort: true,
        terminate: {
          vatId: 'v1',
          reject: true,
          info: makeFatalKernelError('INTERNAL_ERROR', message),
        },
        afterCommit: expect.any(Function),
      });
      await crankResult?.afterCommit?.();
      await expect(restarting).rejects.toThrow(
        expect.objectContaining({ message, cause: launchError }),
      );
    });

    it.each([
      {
        what: 'a store fault in the relaunch',
        failure: makeStoreFault(),
        panic: undefined,
      },
      {
        what: 'the panic recorded in a relaunch that failed',
        failure: new Error('Vat v1 did not start within 1 ms'),
        panic: new Error('Kernel panic: start of vat v1 failed'),
      },
    ])('throws $what', async ({ failure, panic }) => {
      await vatManager.runVat(v1, createMockVatConfig());
      leaveRequestQueued();
      vatManager.restartVat(v1).catch(() => undefined);
      if (panic) {
        mockKernelQueue.throwIfPanicked.mockImplementation(() => {
          throw panic;
        });
      }
      mockPlatformServices.launch.mockRejectedValueOnce(failure);

      await expect(vatManager.performVatRestart(v1)).rejects.toBe(
        panic ?? failure,
      );
    });

    it('relaunches even when the old channel never finishes closing', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      vatHandles[0]?.terminate.mockReturnValueOnce(
        new Promise<void>(() => undefined),
      );

      await vatManager.restartVat(v1);

      expect(mockPlatformServices.launch).toHaveBeenCalledTimes(2);
    });

    describe('with a new worker that is not ready in time', () => {
      const timeoutMessage =
        'Vat v1 was terminated after its restart failed: Vat v1 did not start within 1 ms';

      beforeEach(() => {
        vatManager = new VatManager({
          platformServices: mockPlatformServices,
          kernelStore: mockKernelStore,
          kernelQueue: mockKernelQueue,
          logger: mockLogger,
          vatRelaunchTimeoutMs: 1,
        });
      });

      /**
       * Restart `v1` by hand, let the relaunch time out, and commit the crank.
       *
       * @returns The caller's promise and the crank's result.
       */
      const restartPastTheTimeout = async (): Promise<{
        restarting: Promise<VatHandle>;
        crankResult: Awaited<ReturnType<VatManager['performVatRestart']>>;
      }> => {
        leaveRequestQueued();
        const restarting = vatManager.restartVat(v1);
        restarting.catch(() => undefined);
        const crankResult = await vatManager.performVatRestart(v1);
        await crankResult?.afterCommit?.();
        return { restarting, crankResult };
      };

      it.each([
        {
          stage: 'launch',
          hang: (): void => {
            mockPlatformServices.launch.mockReturnValueOnce(
              new Promise(() => undefined),
            );
          },
        },
        {
          stage: 'handshake',
          hang: (): void => {
            makeVatHandleMock.mockReturnValueOnce(new Promise(() => undefined));
          },
        },
      ])('terminates the vat when the $stage hangs', async ({ hang }) => {
        await vatManager.runVat(v1, createMockVatConfig());
        hang();

        const { restarting, crankResult } = await restartPastTheTimeout();

        expect(crankResult).toStrictEqual({
          abort: true,
          terminate: {
            vatId: 'v1',
            reject: true,
            info: makeFatalKernelError('INTERNAL_ERROR', timeoutMessage),
          },
          afterCommit: expect.any(Function),
        });
        expect(mockPlatformServices.terminate).toHaveBeenLastCalledWith('v1');
        await expect(restarting).rejects.toThrow(timeoutMessage);
      });

      it('does not wait for the platform to stop the worker', async () => {
        await vatManager.runVat(v1, createMockVatConfig());
        makeVatHandleMock.mockReturnValueOnce(new Promise(() => undefined));
        mockPlatformServices.terminate
          .mockResolvedValueOnce(undefined)
          .mockReturnValueOnce(new Promise(() => undefined));

        const { restarting, crankResult } = await restartPastTheTimeout();

        expect(crankResult).toMatchObject({ abort: true });
        await expect(restarting).rejects.toThrow(timeoutMessage);
      });

      it('does not register a handle whose handshake finishes late', async () => {
        await vatManager.runVat(v1, createMockVatConfig());
        const { promise: handshake, resolve: finishHandshake } =
          makePromiseKit<VatHandle>();
        makeVatHandleMock.mockReturnValueOnce(handshake);

        await restartPastTheTimeout();
        const lateHandle = createMockVatHandle(v1, createMockVatConfig());
        finishHandshake(lateHandle);
        await delay();

        expect(vatManager.hasVat(v1)).toBe(false);
        expect(lateHandle.terminate).toHaveBeenCalledWith(true);
      });

      it('closes the channel of a handshake still under way', async () => {
        await vatManager.runVat(v1, createMockVatConfig());
        const channel = {
          end: vi.fn().mockResolvedValue(undefined),
        } as unknown as DuplexStream<JsonRpcMessage, JsonRpcMessage>;
        mockPlatformServices.launch.mockResolvedValueOnce(channel);
        makeVatHandleMock.mockReturnValueOnce(new Promise(() => undefined));

        await restartPastTheTimeout();

        expect(channel.end).toHaveBeenCalledWith(
          expect.objectContaining({
            message: 'Vat v1 did not start within 1 ms',
          }),
        );
      });

      it('stops a worker whose launch finishes late', async () => {
        await vatManager.runVat(v1, createMockVatConfig());
        const { promise: launched, resolve: finishLaunch } =
          makePromiseKit<DuplexStream<JsonRpcMessage, JsonRpcMessage>>();
        mockPlatformServices.launch.mockReturnValueOnce(launched);

        await restartPastTheTimeout();
        mockPlatformServices.terminate.mockClear();
        finishLaunch({
          end: vi.fn().mockResolvedValue(undefined),
        } as unknown as DuplexStream<JsonRpcMessage, JsonRpcMessage>);
        await delay();

        expect(mockPlatformServices.terminate).toHaveBeenCalledExactlyOnceWith(
          'v1',
        );
        expect(makeVatHandleMock).toHaveBeenCalledOnce();
        expect(vatManager.hasVat(v1)).toBe(false);
      });
    });

    it('answers a failed restart only once the crank commits', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      leaveRequestQueued();
      const rejected = vi.fn();
      const restarting = vatManager.restartVat(v1).catch(rejected);
      mockPlatformServices.launch.mockRejectedValueOnce(new Error('ENOENT'));

      const crankResult = await vatManager.performVatRestart(v1);
      await new Promise((resolve) => setImmediate(resolve));
      expect(rejected).not.toHaveBeenCalled();
      await crankResult?.afterCommit?.();
      await restarting;

      expect(rejected).toHaveBeenCalledOnce();
    });

    it('stops the worker a failed handshake left behind', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      leaveRequestQueued();
      const restarting = vatManager.restartVat(v1);
      makeVatHandleMock.mockRejectedValueOnce(new Error('handshake timed out'));

      const crankResult = await vatManager.performVatRestart(v1);
      await crankResult?.afterCommit?.();

      // The old worker's stop, then the new one's.
      expect(mockPlatformServices.terminate.mock.calls).toStrictEqual([
        ['v1', undefined],
        ['v1'],
      ]);
      await expect(restarting).rejects.toThrow('handshake timed out');
    });
  });

  describe('abandonQueuedWork', () => {
    it('rejects every caller waiting on queued work', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      await vatManager.runVat(asVatId('v2'), createMockVatConfig());
      await vatManager.runVat(asVatId('v3'), createMockVatConfig());
      leaveRequestQueued();
      leaveRequestQueued();
      leaveRequestQueued();
      mockKernelQueue.enqueueTerminateVat.mockResolvedValueOnce(undefined);
      const waiting = [
        vatManager.restartVat(v1),
        vatManager.restartVat(asVatId('v2')),
        // Overtaken by the termination after it.
        vatManager.restartVat(asVatId('v3')),
        vatManager.terminateVat(asVatId('v3')),
      ];
      const reset = new Error('Kernel was reset');

      vatManager.abandonQueuedWork(reset);

      for (const caller of waiting) {
        await expect(caller).rejects.toBe(reset);
      }
      // Their items find nobody to answer.
      expect(await vatManager.performVatRestart(v1)).toBeUndefined();
      expect(mockPlatformServices.launch).toHaveBeenCalledTimes(3);
    });
  });

  describe('pingVat', () => {
    it('pings a vat successfully', async () => {
      const config = createMockVatConfig();
      await vatManager.runVat(v1, config);

      const result = await vatManager.pingVat(v1);

      expect(vatHandles[0]?.ping).toHaveBeenCalled();
      expect(result).toStrictEqual({ pong: true });
    });

    it('throws if vat not found', async () => {
      await expect(vatManager.pingVat(v1)).rejects.toThrow(VatNotFoundError);
    });
  });

  describe('getVat', () => {
    it('returns vat handle if exists', async () => {
      const config = createMockVatConfig();
      await vatManager.runVat(v1, config);

      const vat = vatManager.getVat(v1);

      expect(vat).toBe(vatHandles[0]);
    });

    it('throws if vat not found', () => {
      expect(() => vatManager.getVat(v1)).toThrow(VatNotFoundError);
    });
  });

  describe('hasVat', () => {
    it('returns true if vat exists', async () => {
      const config = createMockVatConfig();
      await vatManager.runVat(v1, config);

      expect(vatManager.hasVat(v1)).toBe(true);
    });

    it('returns false if vat does not exist', () => {
      expect(vatManager.hasVat(v1)).toBe(false);
    });
  });

  describe('getVatIds', () => {
    it('returns empty array initially', () => {
      expect(vatManager.getVatIds()).toStrictEqual([]);
    });

    it('returns array of vat IDs', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      await vatManager.runVat(asVatId('v2'), createMockVatConfig());

      expect(vatManager.getVatIds()).toStrictEqual(['v1', 'v2']);
    });
  });

  describe('getVats', () => {
    it('returns empty array initially', () => {
      expect(vatManager.getVats()).toStrictEqual([]);
    });

    it('returns array of vat information', async () => {
      const config1 = createMockVatConfig('vat1');
      const config2 = createMockVatConfig('vat2');
      await vatManager.runVat(v1, config1);
      await vatManager.runVat(asVatId('v2'), config2);

      const vats = vatManager.getVats();

      expect(vats).toHaveLength(2);
      expect(vats[0]).toStrictEqual({
        id: 'v1',
        config: config1,
        subclusterId: 's1',
      });
      expect(vats[1]).toStrictEqual({
        id: 'v2',
        config: config2,
        subclusterId: 's1',
      });
    });

    it('leaves out a running vat whose records a dying crank rolled back', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      mockKernelStore.isVatActive.mockReturnValue(false);
      mockKernelStore.getVatSubcluster.mockImplementation(() => {
        throw new Error('Vat v1 has no subcluster');
      });

      expect(vatManager.getVats()).toStrictEqual([]);
    });
  });

  describe('releaseVatRootPin', () => {
    it('releases the pin on a vat root', async () => {
      await vatManager.runVat(v1, createMockVatConfig());

      vatManager.releaseVatRootPin(v1);

      expect(mockKernelStore.unpinObject).toHaveBeenCalledWith('ko1');
    });

    it('does nothing for a vat with no root', () => {
      // Teardown can outlive the kernel's knowledge of the vat, and there is
      // no pin to release in that case.
      mockKernelStore.getRootObject.mockReturnValue(undefined);

      expect(() => vatManager.releaseVatRootPin(v1)).not.toThrow();
      expect(mockKernelStore.unpinObject).not.toHaveBeenCalled();
    });
  });

  describe('pinVatRoot', () => {
    it('pins vat root successfully', async () => {
      const config = createMockVatConfig();
      await vatManager.runVat(v1, config);

      const kref = vatManager.pinVatRoot(v1);

      expect(mockKernelStore.getRootObject).toHaveBeenCalledWith('v1');
      expect(mockKernelStore.pinObject).toHaveBeenCalledWith('ko1');
      expect(kref).toBe('ko1');
    });

    it('throws if vat not found', () => {
      mockKernelStore.getRootObject.mockReturnValue(undefined);
      expect(() => vatManager.pinVatRoot(v1)).toThrow(VatNotFoundError);
    });
  });

  describe('unpinVatRoot', () => {
    it('unpins vat root successfully', async () => {
      const config = createMockVatConfig();
      await vatManager.runVat(v1, config);

      vatManager.unpinVatRoot(v1);

      expect(mockKernelStore.getRootObject).toHaveBeenCalledWith('v1');
      expect(mockKernelStore.unpinObject).toHaveBeenCalledWith('ko1');
    });

    it('throws if vat not found', () => {
      mockKernelStore.getRootObject.mockReturnValue(undefined);
      expect(() => vatManager.unpinVatRoot(v1)).toThrow(VatNotFoundError);
    });
  });

  describe('reapVats', () => {
    it('reaps all vats with default filter', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      await vatManager.runVat(asVatId('v2'), createMockVatConfig());

      vatManager.reapVats();

      expect(mockKernelStore.scheduleReap).toHaveBeenCalledWith('v1');
      expect(mockKernelStore.scheduleReap).toHaveBeenCalledWith('v2');
    });

    it('reaps vats matching filter', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      await vatManager.runVat(asVatId('v2'), createMockVatConfig());

      vatManager.reapVats((vatId) => vatId === 'v1');

      expect(mockKernelStore.scheduleReap).toHaveBeenCalledWith('v1');
      expect(mockKernelStore.scheduleReap).not.toHaveBeenCalledWith('v2');
    });

    it('does nothing with no vats', () => {
      vatManager.reapVats();

      expect(mockKernelStore.scheduleReap).not.toHaveBeenCalled();
    });
  });

  describe('terminateAllVats', () => {
    it('writes directly rather than queuing', async () => {
      await vatManager.runVat(v1, createMockVatConfig());

      await vatManager.terminateAllVats();

      expect(mockKernelQueue.enqueueTerminateVat).not.toHaveBeenCalled();
      expect(mockKernelStore.markVatAsTerminated).toHaveBeenCalledWith('v1');
    });

    it('terminates all vats in reverse order', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      await vatManager.runVat(asVatId('v2'), createMockVatConfig());

      await vatManager.terminateAllVats();

      expect(vatHandles[1]?.terminate).toHaveBeenCalled();
      expect(vatHandles[0]?.terminate).toHaveBeenCalled();
      expect(mockKernelStore.markVatAsTerminated).toHaveBeenCalledWith('v2');
      expect(mockKernelStore.markVatAsTerminated).toHaveBeenCalledWith('v1');
      expect(mockKernelStore.collectGarbage).toHaveBeenCalledTimes(2);
      expect(vatManager.getVatIds()).toStrictEqual([]);
    });

    it('skips a vat something else retired while an earlier one stopped', async () => {
      await vatManager.runVat(v1, createMockVatConfig());
      await vatManager.runVat(asVatId('v2'), createMockVatConfig());
      mockPlatformServices.terminate.mockImplementationOnce(async () => {
        // A launch failing alongside retires its own vat, v1, while v2's
        // worker stops.
        await vatManager.stopVat(v1, true);
        mockKernelStore.isVatActive.mockReturnValue(false);
      });

      await vatManager.terminateAllVats();

      expect(mockKernelStore.markVatAsTerminated.mock.calls).toStrictEqual([
        ['v2'],
        ['v1'],
      ]);
      expect(vatManager.getVatIds()).toStrictEqual([]);
    });

    it('terminates a persisted vat that has no handle', async () => {
      mockKernelStore.getVatIDs.mockReturnValue([v1]);

      await vatManager.terminateAllVats();

      expect(mockKernelStore.markVatAsTerminated).toHaveBeenCalledWith('v1');
      expect(mockPlatformServices.terminate).toHaveBeenCalledWith(
        'v1',
        expect.any(VatDeletedError),
      );
    });

    it('handles empty vat list', async () => {
      await vatManager.terminateAllVats();

      expect(mockKernelStore.markVatAsTerminated).not.toHaveBeenCalled();
    });
  });

  describe('collectGarbage', () => {
    it('collects garbage until cleanup is done', () => {
      mockKernelStore.nextTerminatedVatCleanup
        .mockReturnValueOnce(true)
        .mockReturnValueOnce(true)
        .mockReturnValueOnce(false);

      vatManager.collectGarbage();

      expect(mockKernelStore.nextTerminatedVatCleanup).toHaveBeenCalledTimes(3);
      expect(mockKernelStore.collectGarbage).toHaveBeenCalledOnce();
    });

    it('collects garbage when no cleanup needed', () => {
      mockKernelStore.nextTerminatedVatCleanup.mockReturnValue(false);

      vatManager.collectGarbage();

      expect(mockKernelStore.nextTerminatedVatCleanup).toHaveBeenCalledOnce();
      expect(mockKernelStore.collectGarbage).toHaveBeenCalledOnce();
    });
  });
});
