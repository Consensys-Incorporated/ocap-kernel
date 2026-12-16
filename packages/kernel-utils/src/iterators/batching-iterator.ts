import { makePromiseKit } from '@endo/promise-kit';

type Done = IteratorReturnResult<undefined>;

export type BatchingIterator<Item> = {
  next: () => Promise<IteratorResult<Item[], undefined>>;
  return: () => Promise<Done>;
  throw: () => Promise<Done>;
  [Symbol.asyncIterator]: () => BatchingIterator<Item>;
};

const done: Done = harden({ done: true, value: undefined });

/**
 * Drain `source` in the background, answering each `next()` with every item
 * that has arrived since the previous one, so that a consumer across a vat
 * boundary pays one round trip per batch rather than per item.
 *
 * `next()` waits for at least one item. Once the source has ended and every
 * item has been taken, it is done; if the source failed, it rejects with the
 * source's error instead. `return()` and `throw()` end it at once, and stop
 * the source when it next yields.
 *
 * `onEnd` runs once, when the consumer is finished with the iterator: it has
 * taken the end or the error, or returned. It does not run when the source
 * ends with items still untaken. A source that may never yield again, such as
 * a stalled request, is `onEnd`'s to stop. If `onEnd` fails, the call that
 * ran it rejects with its error.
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
  let ended: Promise<void> | undefined;
  let changed = makePromiseKit<void>();
  const wake = (): void => {
    changed.resolve();
    changed = makePromiseKit<void>();
  };

  // This never rejects: the source's error is kept in `outcome`, for `next()`.
  (async () => {
    try {
      for await (const item of source) {
        if (ended) {
          break;
        }
        buffered.push(item);
        wake();
      }
      outcome = { done: true };
    } catch (error) {
      outcome = { error };
    }
    wake();
  })().catch(() => undefined);

  const end = async (): Promise<void> => {
    ended ??= (async () => onEnd?.())();
    buffered.length = 0;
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
