/**
 * Split one async iterator into branches that each read every item, at their
 * own pace. Pulling on a branch whose buffer is empty pulls the source once,
 * and the item goes to every branch still reading.
 *
 * The source is returned once every branch has been returned, and a branch
 * returned early drops its buffer. A source that throws throws to every
 * branch still reading.
 *
 * @param source - The iterator to split.
 * @param count - How many branches to make.
 * @returns The branches.
 */
export const tee = <Item>(
  source: AsyncIterator<Item>,
  count = 2,
): AsyncIterableIterator<Item>[] => {
  const buffers: Item[][] = Array.from({ length: count }, () => []);
  const reading = new Set(buffers.keys());
  let ended = false;
  let failure: { error: unknown } | undefined;
  let pulling: Promise<void> | undefined;

  const pull = async (): Promise<void> => {
    pulling ??= (async () => {
      try {
        const result = await source.next();
        if (result.done) {
          ended = true;
        } else {
          for (const index of reading) {
            buffers[index]?.push(result.value);
          }
        }
      } catch (error) {
        ended = true;
        failure = { error };
      } finally {
        pulling = undefined;
      }
    })();
    return pulling;
  };

  const leave = async (index: number): Promise<void> => {
    if (!reading.delete(index)) {
      return;
    }
    buffers[index] = [];
    if (reading.size === 0 && !ended) {
      ended = true;
      await source.return?.();
    }
  };

  const done = harden({ done: true, value: undefined }) as IteratorResult<Item>;

  return buffers.map((_buffer, index) => {
    const branch: AsyncIterableIterator<Item> = {
      async next(): Promise<IteratorResult<Item>> {
        for (;;) {
          const buffer = buffers[index] ?? [];
          if (buffer.length > 0) {
            return harden({ done: false, value: buffer.shift() as Item });
          }
          if (!reading.has(index)) {
            return done;
          }
          if (ended) {
            if (failure) {
              throw failure.error;
            }
            return done;
          }
          await pull();
        }
      },
      async return(): Promise<IteratorResult<Item>> {
        await leave(index);
        return done;
      },
      [Symbol.asyncIterator]() {
        return branch;
      },
    };
    return harden(branch);
  });
};
