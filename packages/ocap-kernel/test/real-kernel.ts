import type { VatSyscallObject } from '@agoric/swingset-liveslots';
import type { KernelDatabase } from '@consensys/kernel-store';
import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import type { JsonRpcMessage } from '@consensys/kernel-utils';
import { Logger } from '@consensys/logger';
import { TestDuplexStream } from '@ocap/repo-tools/test-utils/streams';
import { expect, vi } from 'vitest';

import { asVatId } from './branded.ts';
import { Kernel } from '../src/Kernel.ts';
import { kser, makeFatalKernelError } from '../src/liveslots/kernel-marshal.ts';
import type {
  CrankResult,
  EndpointMessage,
  KRef,
  PlatformServices,
  VatId,
} from '../src/types.ts';
import { VatHandle } from '../src/vats/VatHandle.ts';
import { VatSyscall } from '../src/vats/VatSyscall.ts';

/**
 * A crank result asking for the termination of a vat that does not exist,
 * which throws out of the crank and kills the run loop.
 *
 * @param vatId - The vat whose delivery this is.
 * @returns The crank result.
 */
export function explosion(vatId: VatId): CrankResult {
  return {
    didDelivery: vatId,
    terminate: {
      vatId: asVatId('v404'),
      reject: true,
      info: makeFatalKernelError('INTERNAL_ERROR', 'exploded'),
    },
  };
}

/**
 * Follow how a promise settles.
 *
 * @param promise - The promise.
 * @returns A function reporting `pending`, `fulfilled`, or the message it was
 * rejected with.
 */
export function watch(promise: Promise<unknown>): () => string {
  let settlement = 'pending';
  promise
    .then(() => {
      settlement = 'fulfilled';
      return undefined;
    })
    .catch((error: Error) => {
      settlement = error.message;
    });
  return () => settlement;
}

/**
 * Fail a crank's commit as the driver does when the disk is full: the
 * transaction is discarded and the release throws.
 *
 * @param kernelDatabase - The kernel's database.
 * @param when - Picks the commit to fail, asked at each one; every commit by
 * default.
 */
export function failCommit(
  kernelDatabase: KernelDatabase,
  when: () => boolean = () => true,
): void {
  const release = kernelDatabase.releaseSavepoint.bind(kernelDatabase);
  vi.spyOn(kernelDatabase, 'releaseSavepoint').mockImplementation((name) => {
    if (when()) {
      kernelDatabase.rollbackSavepoint(name);
      throw new Error('SQLITE_FULL');
    }
    release(name);
  });
}

/**
 * Fail the kernel's writes that `matches` picks, as a full disk does.
 *
 * @param kernelDatabase - The kernel's database.
 * @param matches - Which writes fail.
 */
export function failWrites(
  kernelDatabase: KernelDatabase,
  matches: (key: string, value: string) => boolean,
): void {
  const { kernelKVStore } = kernelDatabase;
  const set = kernelKVStore.set.bind(kernelKVStore);
  vi.spyOn(kernelKVStore, 'set').mockImplementation((key, value) => {
    if (matches(key, value)) {
      throw new Error('database or disk is full');
    }
    set(key, value);
  });
}

/**
 * A kernel over a real store, running two vats whose handles are faked:
 * `waiter` (v1), the bootstrap vat, and `doomed` (v2). A vat answers
 * `bootstrap` and `answer`, sends `answer` to its argument for `relay`, makes
 * the syscalls in its JSON argument for `syscall`, is terminated for an
 * illegal syscall, writes its state for `remember`, returns {@link explosion}
 * for `explode`, and holds its crank open on `stall` until the test calls
 * `release`.
 *
 * @param options - Options bag.
 * @param options.dbFilename - Where the store lives.
 * @param options.kernelServices - Kernel services to register before the run
 * loop starts.
 * @returns The kernel and what a test drives or watches it through.
 */
export async function setUpRealKernel({
  dbFilename = ':memory:',
  kernelServices = [],
}: {
  dbFilename?: string;
  kernelServices?: { name: string; service: object }[];
} = {}) {
  const received: string[] = [];
  const terminated: string[] = [];
  let onTerminate: ((vatId: VatId) => void) | undefined;
  let releaseStall: ((result: CrankResult) => void) | undefined;
  const logger = new Logger('test');
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
  vi.spyOn(logger, 'subLogger').mockReturnValue(logger);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);

  const platformServices = {
    launch: vi.fn(async () =>
      TestDuplexStream.make<JsonRpcMessage, JsonRpcMessage>(() => undefined),
    ),
    terminate: vi.fn().mockResolvedValue(undefined),
    terminateAll: vi.fn().mockResolvedValue(undefined),
    stopRemoteComms: vi.fn().mockResolvedValue(undefined),
  } as unknown as PlatformServices;

  vi.spyOn(VatHandle, 'make').mockImplementation(
    async ({ vatId, vatConfig, kernelQueue, kernelStore }) => {
      const vatSyscall = new VatSyscall({ vatId, kernelQueue, kernelStore });
      return {
        vatId,
        config: vatConfig,
        deliverMessage: async (
          _target: string,
          message: EndpointMessage,
        ): Promise<CrankResult> => {
          const [method, args] = JSON.parse(message.methargs.body.slice(1));
          received.push(`${vatId}:${method}`);
          if (
            (method === 'bootstrap' || method === 'answer') &&
            message.result
          ) {
            vatSyscall.handleSyscall([
              'resolve',
              [[message.result, false, kser(method)]],
            ]);
          }
          if (method === 'relay') {
            vatSyscall.handleSyscall([
              'send',
              message.methargs.slots[0] as string,
              { methargs: kser(['answer', []]), result: 'p+1' },
            ]);
          }
          if (method === 'syscall') {
            for (const vso of JSON.parse(args[0]) as VatSyscallObject[]) {
              vatSyscall.handleSyscall(vso);
            }
          }
          if (vatSyscall.illegalSyscall) {
            return {
              abort: true,
              terminate: { ...vatSyscall.illegalSyscall, reject: true },
            };
          }
          if (method === 'remember') {
            kernelStore
              .makeVatStore(vatId)
              .updateKVData([['remembered', 'yes']], []);
          }
          if (method === 'explode') {
            return explosion(vatId);
          }
          if (method === 'stall') {
            return new Promise<CrankResult>((resolve) => {
              releaseStall = resolve;
            });
          }
          return { didDelivery: vatId };
        },
        terminate: async (): Promise<void> => {
          terminated.push(vatId);
          onTerminate?.(vatId);
        },
        expectClose: (): void => undefined,
      } as unknown as VatHandle;
    },
  );

  const kernelDatabase = await makeSQLKernelDatabase({ dbFilename });
  const close = vi.spyOn(kernelDatabase, 'close');
  const onRunLoopFailure = vi.fn();
  const kernel = await Kernel.make(platformServices, kernelDatabase, {
    logger,
    onRunLoopFailure,
    kernelServices,
  });
  const launch = async (): Promise<Record<string, KRef>> => {
    const { vatRootKrefs } = await kernel.launchSubcluster({
      bootstrap: 'waiter',
      vats: {
        waiter: { sourceSpec: 'waiter.js' },
        doomed: { sourceSpec: 'doomed.js' },
      },
    });
    return vatRootKrefs as Record<string, KRef>;
  };
  const { waiter, doomed } = await launch();
  /**
   * Hold a crank open on a vat, and wait until it is.
   *
   * @param root - The root of the vat, the waiter's by default.
   */
  const stall = async (root: KRef = waiter as KRef): Promise<void> => {
    const vatId = root === waiter ? 'v1' : 'v2';
    kernel.queueMessage(root, 'stall', []).catch(() => undefined);
    await vi.waitFor(() => expect(received).toContain(`${vatId}:stall`));
  };
  /** Kill the run loop in the crank `stall` holds open on the waiter. */
  const explode = async (): Promise<void> => {
    releaseStall?.(explosion(asVatId('v1')));
    await vi.waitFor(async () =>
      expect((await kernel.getStatus()).runLoop.state).toBe('failed'),
    );
  };
  return {
    kernel,
    kernelDatabase,
    logger,
    close,
    onRunLoopFailure,
    platformServices,
    launch,
    waiterRoot: waiter as KRef,
    doomedRoot: doomed as KRef,
    waiterId: asVatId('v1'),
    doomedId: asVatId('v2'),
    received,
    terminated,
    stall,
    explode,
    release: (result: CrankResult): void => releaseStall?.(result),
    onTerminate: (hook: (vatId: VatId) => void): void => {
      onTerminate = hook;
    },
  };
}

export type RealKernel = Awaited<ReturnType<typeof setUpRealKernel>>;
