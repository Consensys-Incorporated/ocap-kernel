import { makePromiseKit } from '@endo/promise-kit';

export type BatchingIterator<Item> = AsyncIterator<Item[], undefined> &
  AsyncIterable<Item[], undefined>;

const done = harden({ done: true as const, value: undefined });

/**
 * Drain `source` in the background, answering each `next()` with every item
 * that has arrived since the previous one, so that a consumer across a vat
 * boundary pays one round trip per batch rather than per item.
 *
 * `next()` waits for at least one item. Once the source has ended and every
 * item has been taken, it is done; if the source failed, it rejects with the
 * source's error instead. `return()` and `throw()` end it at once.
 *
 * `onEnd` runs once, when the consumer is finished with the iterator: it has
 * taken the end or the error, or returned. It does not run when the source
 * ends with items still untaken. Stopping the source, if it is still running,
 * is `onEnd`'s job.
 *
 * @param source - The items.
 * @param options - Options.
 * @param options.onEnd - Called once the consumer is finished.
 * @returns The iterator of batches.
 */
export const makeBatchingIterator = <Item>(
  source: AsyncIterable<Item>,
  { onEnd }: { onEnd?: () => void | Promise<void> } = {},
): BatchingIterator<Item> => {
  const buffered: Item[] = [];
  let outcome: { error: unknown } | { done: true } | undefined;
  let changed = makePromiseKit<void>();
  const wake = (): void => {
    changed.resolve();
    changed = makePromiseKit<void>();
  };

  (async () => {
    try {
      for await (const item of source) {
        buffered.push(item);
        wake();
      }
      outcome = { done: true };
    } catch (error) {
      outcome = { error };
    }
    wake();
    // The source's error is kept for `next()`: this never rejects, and the
    // `catch` is for the linter.
  })().catch(() => undefined);

  let ended: Promise<void> | undefined;
  const end = async (): Promise<void> => {
    ended ??= (async () => onEnd?.())();
    wake();
    return ended;
  };

  const iterator: BatchingIterator<Item> = harden({
    async next() {
      for (;;) {
        if (ended) {
          return done;
        }
        if (buffered.length > 0) {
          return harden({ done: false as const, value: buffered.splice(0) });
        }
        if (outcome) {
          const settled = outcome;
          await end();
          if ('error' in settled) {
            throw settled.error;
          }
          return done;
        }
        await changed.promise;
      }
    },
    async return() {
      await end();
      return done;
    },
    async throw() {
      await end();
      return done;
    },
    [Symbol.asyncIterator]: () => iterator,
  });
  return iterator;
};
