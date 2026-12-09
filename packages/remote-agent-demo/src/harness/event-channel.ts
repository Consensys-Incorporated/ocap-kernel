export type EventChannel<Item> = {
  /** Queue an item for the reader. Ignored once the channel is closed. */
  push: (item: Item) => void;
  /** End the reader once it has read what is queued. */
  close: () => void;
  /** Whether the channel is closed. */
  isClosed: () => boolean;
  /** The channel's one reader. Returning it closes the channel. */
  reader: AsyncIterableIterator<Item>;
};

/**
 * Make a channel that queues items for one reader, which reads them at its
 * own pace.
 *
 * @returns The channel.
 */
export const makeEventChannel = <Item>(): EventChannel<Item> => {
  const queued: Item[] = [];
  const waiting: ((result: IteratorResult<Item, undefined>) => void)[] = [];
  let closed = false;

  const done = (): IteratorResult<Item, undefined> =>
    harden({ done: true, value: undefined });

  const push = (item: Item): void => {
    if (closed) {
      return;
    }
    const resolve = waiting.shift();
    if (resolve) {
      resolve(harden({ done: false, value: item }));
    } else {
      queued.push(item);
    }
  };

  const close = (): void => {
    closed = true;
    for (const resolve of waiting.splice(0)) {
      resolve(done());
    }
  };

  const reader: AsyncIterableIterator<Item> = {
    async next(): Promise<IteratorResult<Item, undefined>> {
      if (queued.length > 0) {
        return harden({ done: false, value: queued.shift() as Item });
      }
      if (closed) {
        return done();
      }
      return new Promise((resolve) => {
        waiting.push(resolve);
      });
    },
    async return(): Promise<IteratorResult<Item, undefined>> {
      queued.length = 0;
      close();
      return done();
    },
    [Symbol.asyncIterator]() {
      return reader;
    },
  };

  return harden({
    push,
    close,
    isClosed: () => closed,
    reader: harden(reader),
  });
};
