import { describe, it, expect, vi } from 'vitest';

import { makeBatchingIterator } from './batching-iterator.ts';

const done = { done: true, value: undefined };

const batch = (items: string[]) => ({ done: false, value: items });

const flush = async (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A source that yields what the test pushes: an item, an error to fail with,
 * or `null` to end.
 *
 * @returns The source and `push`.
 */
const makeSource = () => {
  const queue: (string | Error | null)[] = [];
  let notify = (): void => undefined;
  const push = (item: string | Error | null): void => {
    queue.push(item);
    notify();
  };
  const nextPush = async (): Promise<void> =>
    new Promise((resolve) => {
      notify = resolve;
    });
  const source = (async function* () {
    for (;;) {
      const item = queue.shift();
      if (item === undefined) {
        await nextPush();
      } else if (item === null) {
        return;
      } else if (item instanceof Error) {
        throw item;
      } else {
        yield item;
      }
    }
  })();
  return { source, push };
};

describe('makeBatchingIterator', () => {
  it('answers each next() with every item since the last', async () => {
    const { source, push } = makeSource();
    const iterator = makeBatchingIterator(source);

    push('a');
    push('b');
    await flush();
    expect(await iterator.next()).toStrictEqual(batch(['a', 'b']));

    const pending = iterator.next();
    push('c');
    expect(await pending).toStrictEqual(batch(['c']));
  });

  it('is done once drained, and only then calls onEnd', async () => {
    const { source, push } = makeSource();
    const onEnd = vi.fn();
    const iterator = makeBatchingIterator(source, { onEnd });

    push('last');
    push(null);
    await flush();

    expect(await iterator.next()).toStrictEqual(batch(['last']));
    expect(onEnd).not.toHaveBeenCalled();
    expect(await iterator.next()).toStrictEqual(done);
    expect(await iterator.next()).toStrictEqual(done);
    expect(onEnd).toHaveBeenCalledOnce();
  });

  it("rejects with the source's error once the items before it are taken", async () => {
    const { source, push } = makeSource();
    const onEnd = vi.fn();
    const iterator = makeBatchingIterator(source, { onEnd });

    push('partial');
    push(new Error('failed'));
    await flush();

    expect(await iterator.next()).toStrictEqual(batch(['partial']));
    await expect(iterator.next()).rejects.toThrow('failed');
    expect(onEnd).toHaveBeenCalledOnce();
  });

  it.each(['return', 'throw'] as const)(
    '%s ends it at once, calling onEnd once',
    async (method) => {
      const { source, push } = makeSource();
      const onEnd = vi.fn();
      const iterator = makeBatchingIterator(source, { onEnd });
      const pending = iterator.next();
      push('unread');
      await flush();
      push('also unread');
      await flush();

      expect(await iterator[method]?.()).toStrictEqual(done);
      expect(await iterator.return?.()).toStrictEqual(done);

      expect(await pending).toStrictEqual(batch(['unread']));
      expect(await iterator.next()).toStrictEqual(done);
      expect(onEnd).toHaveBeenCalledOnce();
    },
  );

  it('wakes a pending next() on return', async () => {
    const { source } = makeSource();
    const iterator = makeBatchingIterator(source);
    const pending = iterator.next();

    await iterator.return?.();

    expect(await pending).toStrictEqual(done);
  });

  it('wakes every pending next()', async () => {
    const { source, push } = makeSource();
    const iterator = makeBatchingIterator(source);
    const first = iterator.next();
    const second = iterator.next();

    push('only');
    push(null);

    expect(await Promise.all([first, second])).toStrictEqual([
      batch(['only']),
      done,
    ]);
  });

  it('can be consumed with for await', async () => {
    const iterator = makeBatchingIterator(
      (async function* () {
        yield 'a';
        yield 'b';
      })(),
    );

    const items: string[] = [];
    for await (const taken of iterator) {
      items.push(...taken);
    }

    expect(items).toStrictEqual(['a', 'b']);
  });
});
