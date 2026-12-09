import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import { describe, it, expect, vi } from 'vitest';

import { KernelQueue } from './KernelQueue.ts';
import { kser } from './liveslots/kernel-marshal.ts';
import { makeKernelStore } from './store/index.ts';
import type {
  CrankResult,
  KernelMessage,
  RunLoopItem,
  RunQueueItem,
  KRef,
  VatId,
} from './types.ts';
import { asKRef, asVatId, asVRef } from '../test/branded.ts';

const STOP_RUN_LOOP = 'test: stop run loop';

/**
 * What survives a crank that dies, against a real store rather than a mocked
 * one — the mocked store can report which savepoint was rolled back but not
 * what the rollback did.
 */
describe('a crank that dies after recording a vat death', () => {
  /**
   * Run one crank that delivers `crankResult`, then kills the run loop from
   * `collectGarbage`, after the vat's death is recorded.
   *
   * @param crankResult - What the delivery reports.
   * @param decider - Who decides the message's result when the vat dies.
   * @returns The store the crank ran against, and what the caller waiting on
   * the message's result was told.
   */
  async function runOneDoomedCrank(
    crankResult: CrankResult,
    decider?: VatId,
  ): Promise<{
    kernelStore: ReturnType<typeof makeKernelStore>;
    told: () => unknown;
  }> {
    const kdb = await makeSQLKernelDatabase({ dbFilename: ':memory:' });
    const real = makeKernelStore(kdb);
    // Spread rather than spied: `makeKernelStore` hardens what it returns.
    const kernelStore = {
      ...real,
      collectGarbage: () => {
        throw new Error(STOP_RUN_LOOP);
      },
    };
    // As `VatManager` retires a vat.
    const kernelQueue = new KernelQueue(kernelStore, async (vatId) => {
      for (const kpid of kernelStore.getPromisesByDecider(vatId)) {
        kernelQueue.resolvePromises(vatId, [[kpid, true, kser('dead')]]);
      }
      kernelStore.markVatAsTerminated(vatId);
    });
    const [result] = kernelStore.initKernelPromise();
    if (decider) {
      kernelStore.initEndpoint(decider);
      kernelStore.addCListEntry(decider, result, asVRef('p-1'));
      kernelStore.setPromiseDecider(result, decider);
    }
    const reject = vi.fn();
    kernelQueue.subscriptions.set(result, { resolve: vi.fn(), reject });
    const item: RunQueueItem = {
      type: 'send',
      target: 'ko1',
      message: { methargs: { body: '', slots: [] }, result },
    } as unknown as RunQueueItem;
    kernelStore.enqueueRun(item);

    await expect(
      kernelQueue.run(vi.fn().mockResolvedValue(crankResult)),
    ).rejects.toThrow(STOP_RUN_LOOP);

    return {
      kernelStore: kernelStore as unknown as ReturnType<typeof makeKernelStore>,
      told: () =>
        reject.mock.calls.map(([reason]) => reason?.message ?? reason),
    };
  }

  it.each([
    { how: 'a graceful exit', abort: false, decider: asVatId('v1') },
    { how: 'an aborted delivery', abort: true, decider: undefined },
  ])(
    'rolls the death back with the crank after $how, and tells the caller only that the run loop died',
    async ({ abort, decider }) => {
      const { kernelStore, told } = await runOneDoomedCrank(
        {
          abort,
          terminate: { vatId: 'v1', info: {} as KernelMessage['methargs'] },
        } as unknown as CrankResult,
        decider,
      );

      expect({
        terminated: kernelStore.getTerminatedVats(),
        queued: kernelStore.runQueueLength(),
        told: told(),
      }).toStrictEqual({
        terminated: [],
        queued: 1,
        told: [
          'Kernel run loop died; this message result will never be delivered',
        ],
      });
    },
  );
});

describe('a crank whose transaction SQLite rolls back mid-delivery', () => {
  const causes = (error: unknown): string[] =>
    error instanceof Error ? [error.message, ...causes(error.cause)] : [];

  it.each([
    { outcome: 'reports success', crankResult: undefined },
    {
      outcome: 'aborts',
      crankResult: {
        abort: true,
        terminate: { vatId: 'v1', info: {} as KernelMessage['methargs'] },
      } as unknown as CrankResult,
    },
  ])(
    'keeps none of the writes it makes afterwards when it $outcome',
    async ({ crankResult }) => {
      const kdb = await makeSQLKernelDatabase({ dbFilename: ':memory:' });
      const kernelStore = makeKernelStore(kdb);
      const kernelQueue = new KernelQueue(kernelStore, async () => undefined);
      kernelStore.enqueueRun({
        type: 'send',
        target: 'ko1',
        message: { methargs: { body: '', slots: [] }, result: null },
      } as unknown as RunQueueItem);

      const swallowFailure = (write: () => void): void => {
        try {
          write();
        } catch {
          // Swallowed.
        }
      };
      const deliver = async (): Promise<CrankResult | undefined> => {
        kdb.executeQuery('PRAGMA max_page_count = 1');
        swallowFailure(() =>
          kernelStore.setKernelServiceKref('big', 'x'.repeat(100_000) as KRef),
        );
        kdb.executeQuery('PRAGMA max_page_count = 1073741823');
        swallowFailure(() =>
          kernelStore.setKernelServiceKref('after', asKRef('ko2')),
        );
        swallowFailure(() =>
          kernelStore.makeVatStore('v1').updateKVData([['after', 'value']], []),
        );
        return crankResult;
      };

      const failure = await kernelQueue.run(deliver).catch((error) => error);

      const { get } = kdb.kernelKVStore;
      expect({
        runQueue: Number(get('queue.run.head')) - Number(get('queue.run.tail')),
        after: get('kernelService.after'),
        vatstore: kdb.makeVatStore('v1').getKVData(),
      }).toStrictEqual({ runQueue: 1, after: undefined, vatstore: [] });
      expect(causes(failure)).toContainEqual(
        expect.stringContaining(
          'SQLite already ended the transaction holding savepoint',
        ),
      );
      expect(causes(failure)).toContainEqual(
        expect.stringContaining('database or disk is full'),
      );
      expect(() =>
        kernelStore.setKernelServiceKref('later', asKRef('ko3')),
      ).not.toThrow();
    },
  );

  it('keeps the write SQLite rolled back on when the crank then fails for another reason', async () => {
    const kdb = await makeSQLKernelDatabase({ dbFilename: ':memory:' });
    const kernelStore = makeKernelStore(kdb);
    const kernelQueue = new KernelQueue(kernelStore, async () => undefined);
    kernelStore.enqueueRun({
      type: 'send',
      target: 'ko1',
      message: { methargs: { body: '', slots: [] }, result: null },
    } as unknown as RunQueueItem);
    const deliver = async (): Promise<CrankResult | undefined> => {
      kdb.executeQuery('PRAGMA max_page_count = 1');
      try {
        kernelStore.setKernelServiceKref('big', 'x'.repeat(100_000) as KRef);
      } catch {
        // Swallowed.
      }
      kdb.executeQuery('PRAGMA max_page_count = 1073741823');
      // A read that finds the write SQLite undid.
      throw new Error('no record matching key');
    };

    const failure = await kernelQueue.run(deliver).catch((error) => error);

    expect(failure).toMatchObject({
      cause: { message: 'no record matching key' },
      errors: [
        { message: 'no record matching key' },
        {
          message: 'SQLite already ended the transaction holding savepoint t0',
          cause: { message: 'database or disk is full' },
        },
      ],
    });
    expect(kernelQueue.getRunLoopStatus()).toHaveProperty(
      'detail',
      expect.stringContaining('database or disk is full'),
    );
  });
});

/**
 * The audit runs before the flush moves buffered items onto the run queue, so
 * it has to count what the crank buffer holds.
 */
describe('the reference count audit inside a crank', () => {
  it('accepts a delivery that buffered a send', async () => {
    const kdb = await makeSQLKernelDatabase({ dbFilename: ':memory:' });
    const kernelStore = makeKernelStore(kdb);
    kernelStore.setRefCountAuditing(true);
    const kernelQueue = new KernelQueue(kernelStore, async () => undefined);
    kernelStore.setVatConfig(asVatId('v1'), { bundleName: 'vat1' });
    kernelStore.initEndpoint(asVatId('v1'));
    const target = kernelStore.exportFromEndpoint(asVatId('v1'), asVRef('o+1'));
    kernelQueue.enqueueSend(
      target,
      {
        methargs: kser(['ping', []]),
        result: null,
      },
      { sender: 'kernel' },
    );

    let delivered = 0;
    const deliver = async (item: RunLoopItem): Promise<undefined> => {
      // What `KernelRouter.#deliverSend` does with the queue entry's charge.
      kernelStore.decrementRefCount(
        (item as { target: KRef }).target,
        'deliver|send|target',
      );
      delivered += 1;
      if (delivered === 1) {
        // What a vat's `syscall.send` does mid-crank.
        kernelQueue.enqueueSend(
          target,
          { methargs: kser(['pong', []]), result: null },
          { sender: 'kernel', immediate: false },
        );
        return undefined;
      }
      throw new Error(STOP_RUN_LOOP);
    };

    // An uncredited crank buffer makes the first crank's audit report the
    // buffered send as a leak, so the second delivery is never reached.
    await expect(kernelQueue.run(deliver)).rejects.toThrow(STOP_RUN_LOOP);

    expect(delivered).toBe(2);
  });
});
