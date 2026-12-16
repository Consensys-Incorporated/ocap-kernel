import { Fail, q } from '@endo/errors';
import { makePromiseKit } from '@endo/promise-kit';
import type { KernelDatabase } from '@consensys/kernel-store';

import type { DeliveryContext } from '../../types.ts';
import type { CrankBufferItem, Savepoint, StoreContext } from '../types.ts';

/**
 * The counters a rollback leaves where the crank took them, so that no number
 * the crank handed out, which a caller or another crank may have seen, is
 * given out again.
 */
const KEPT_COUNTERS = [
  'crankNumber',
  'nextVatId',
  'nextSubclusterId',
  'nextObjectId',
  'nextPromiseId',
  'nextRemoteId',
] as const;

/**
 * Get the crank methods.
 *
 * @param ctx - The store context.
 * @param kdb - The kernel database.
 * @returns The crank methods.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function getCrankMethods(ctx: StoreContext, kdb: KernelDatabase) {
  /**
   * Start a crank.
   */
  function startCrank(): void {
    !ctx.inCrank || Fail`startCrank while already in a crank`;
    ctx.inCrank = true;
    const { promise, resolve } = makePromiseKit<void>();
    ctx.crankSettled = promise;
    ctx.resolveCrank = resolve;
  }

  /**
   * Create a savepoint in the crank.
   *
   * @param name - The savepoint name.
   */
  function createCrankSavepoint(name: string): void {
    ctx.inCrank || Fail`createCrankSavepoint outside of crank`;
    const ordinal = ctx.savepoints.length;
    // Record the name only once the database has the savepoint. Recording it
    // first would leave `endCrank` trying to release a savepoint that was never
    // created, and that error would replace whatever really went wrong.
    kdb.createSavepoint(`t${ordinal}`);
    // Copied, not referenced: `maybeFreeKrefs` is mutated in place from here
    // on, and this is the "before" a rollback restores.
    ctx.savepoints.push({ name, maybeFreeKrefs: new Set(ctx.maybeFreeKrefs) });
  }

  /**
   * Rollback a crank.
   *
   * @param savepoint - The savepoint name.
   */
  function rollbackCrank(savepoint: string): void {
    ctx.inCrank || Fail`rollbackCrank outside of crank`;
    ctx.crankBuffer.length = 0; // Discard buffered outputs
    const counters = KEPT_COUNTERS.map(
      (field) => [field, Number(ctx[field].get())] as const,
    );
    for (const ordinal of ctx.savepoints.keys()) {
      const restored = ctx.savepoints[ordinal];
      if (restored?.name === savepoint) {
        try {
          kdb.rollbackSavepoint(`t${ordinal}`);
          ctx.savepoints.length = ordinal;
        } catch (error) {
          // A failed rollback discards the whole transaction (see
          // `rollbackSavepoint`), so no savepoint survives it and RAM goes back
          // to where the outermost one was taken, not to the named one.
          // Reverting before the rethrow, because leaving the caches as they
          // are would have the dying crank still holding the GC action it
          // consumed and the freed krefs it was about to collect.
          const outermost = ctx.savepoints[0] ?? restored;
          ctx.savepoints.length = 0;
          revertStateBeneathRollback(outermost, error);
          throw error;
        }
        revertStateBeneathRollback(restored);
        for (const [field, value] of counters) {
          // Only upward: a crank that wiped the store took the counters down,
          // and the rollback has just put them back.
          if (value > Number(ctx[field].get())) {
            ctx[field].set(`${value}`);
          }
        }
        return;
      }
    }
    Fail`no such savepoint as "${q(savepoint)}"`;
  }

  /**
   * Revert what a database rollback cannot reach: the in-memory caches built
   * over the abandoned crank's writes.
   *
   * @param restored - The savepoint being rolled back to, whose snapshot of
   * `maybeFreeKrefs` is the "before" this restores.
   * @param rollbackError - The error the rollback or release threw, if it
   * threw.
   */
  function revertStateBeneathRollback(
    restored: Savepoint,
    rollbackError?: unknown,
  ): void {
    // Nothing rolls back RAM. Krefs the abandoned crank added are collection
    // candidates only because of decrements that were just undone; left in
    // place, `collectGarbage` throws on a later crank for any promise that
    // crank created, killing the run loop over work that no longer exists.
    // Restored to the snapshot rather than cleared, because the set is not
    // per-crank: only `collectGarbage` empties it, so a candidate added while
    // the run loop was idle is still owed a collection. Done first, being the
    // one step that cannot fail.
    ctx.maybeFreeKrefs.clear();
    for (const kref of restored.maybeFreeKrefs) {
      ctx.maybeFreeKrefs.add(kref);
    }
    try {
      ctx.refreshRunQueue();
      ctx.runQueueLengthCache = -1;
      ctx.refreshCachedValues();
    } catch (revertError) {
      if (rollbackError === undefined) {
        throw revertError;
      }
      throw new Error(
        `Crank's savepoints were lost and its caches could not be reverted: ${String(revertError)}`,
        { cause: rollbackError },
      );
    }
  }

  /**
   * Release all savepoints, committing the crank.
   */
  function releaseAllSavepoints(): void {
    const [outermost] = ctx.savepoints;
    if (outermost === undefined) {
      return;
    }
    try {
      kdb.releaseSavepoint('t0');
    } catch (error) {
      // The store has discarded the crank's writes and its savepoints, unless
      // `t0` is nested in a savepoint taken outside the run loop. If the abort
      // doing that failed, this reload still sees those writes, and the store
      // refuses every write until it is reopened.
      ctx.savepoints.length = 0;
      revertStateBeneathRollback(outermost, error);
      throw error;
    }
    ctx.savepoints.length = 0;
  }

  /**
   * End a crank. Settles even if releasing the savepoints fails, so that a
   * database error can't strand every `waitForCrank()` waiter forever.
   */
  function endCrank(): void {
    ctx.inCrank || Fail`endCrank outside of crank`;
    try {
      releaseAllSavepoints();
    } finally {
      ctx.inCrank = false;
      ctx.currentDelivery = undefined;
      ctx.resolveCrank?.();
      ctx.resolveCrank = undefined;
    }
  }

  /**
   * Make writes that commit together or not at all, where no crank is open:
   * before the run loop starts.
   *
   * @param write - The writes. A throw rolls them back and is rethrown.
   * @returns What `write` returns.
   */
  function writeAtomically<Result>(write: () => Result): Result {
    startCrank();
    try {
      createCrankSavepoint('atomic');
      try {
        return write();
      } catch (error) {
        try {
          rollbackCrank('atomic');
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            `Atomic write failed and could not be rolled back: ${String(rollbackError)}`,
            { cause: error },
          );
        }
        throw error;
      }
    } finally {
      endCrank();
    }
  }

  /**
   * Wait until the crank is finished.
   *
   * @returns A promise that resolves when the crank is finished.
   */
  async function waitForCrank(): Promise<void> {
    return ctx.inCrank
      ? (ctx.crankSettled ?? Promise.resolve())
      : Promise.resolve();
  }

  /**
   * Buffer a vat output for delivery upon crank completion.
   *
   * @param item - The item to buffer.
   */
  function bufferCrankOutput(item: CrankBufferItem): void {
    ctx.crankBuffer.push(item);
  }

  /**
   * Flush the crank buffer, returning all buffered items.
   *
   * @returns The buffered items.
   */
  function flushCrankBuffer(): CrankBufferItem[] {
    const items = ctx.crankBuffer;
    ctx.crankBuffer = [];
    return items;
  }

  /**
   * Give the crank in progress its number, the one after the last numbered
   * crank's. The run loop calls this once the crank has taken an item, so a
   * pass that finds nothing to do takes no number and writes nothing.
   *
   * @returns The number given.
   */
  function incrementCrankNumber(): number {
    ctx.inCrank || Fail`incrementCrankNumber outside of crank`;
    const crankNumber = getCrankNumber() + 1;
    ctx.crankNumber.set(`${crankNumber}`);
    return crankNumber;
  }

  /**
   * Get the number of the crank in progress, or of the last numbered crank if
   * none is in progress or the current one has not taken its item yet. Cranks
   * are numbered from 1 across the life of the kernel, restarts included; 0
   * means no crank has ever run.
   *
   * @returns The crank number.
   */
  function getCrankNumber(): number {
    return Number(ctx.crankNumber.get());
  }

  /**
   * Say how the crank in progress hands out references, for the record of
   * each reference an endpoint acquires during it. Cleared when the crank
   * ends.
   *
   * @param context - The context, or undefined for a crank that hands out
   * nothing.
   */
  function setCurrentDelivery(context: DeliveryContext | undefined): void {
    ctx.inCrank || Fail`setCurrentDelivery outside of crank`;
    ctx.currentDelivery = context;
  }

  /**
   * Get how the crank in progress hands out references.
   *
   * @returns The context, or undefined if there is none.
   */
  function getCurrentDelivery(): DeliveryContext | undefined {
    return ctx.currentDelivery;
  }

  /**
   * Check whether the kernel is currently inside a crank.
   *
   * @returns True if a crank is in progress.
   */
  function isInCrank(): boolean {
    return ctx.inCrank;
  }

  return {
    startCrank,
    createCrankSavepoint,
    rollbackCrank,
    endCrank,
    writeAtomically,
    waitForCrank,
    bufferCrankOutput,
    flushCrankBuffer,
    incrementCrankNumber,
    getCrankNumber,
    setCurrentDelivery,
    getCurrentDelivery,
    isInCrank,
  };
}
