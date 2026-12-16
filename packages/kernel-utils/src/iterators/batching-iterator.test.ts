import { describe, it, expect, vi } from 'vitest';

import { waitUntilQuiescent } from '../wait-quiescent.ts';
import { makeBatchingIterator } from './batching-iterator.ts';

const done = { done: true, value: undefined };

const batch = (items: string[]) => ({ done: false, value: items });

/**
 * A source that yields what the test pushes, when the test pushes it: an
 * item, an error to fail with, or `null` to end.
 *
 * @returns The source, `push`, and whether the source has been stopped.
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
  let stopped = false;
  const source = (async function* () {
    try {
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
    } finally {
      stopped = true;
    }
  })();
  return { source, push, stopped: () => stopped };
};

describe('makeBatchingIterator', () => {
  it('answers each next() with every item since the last', async () => {
    const { source, push } = makeSource();
    const iterator = makeBatchingIterator(source);

    push('a');
    push('b');
    await waitUntilQuiescent();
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
    await waitUntilQuiescent();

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
    await waitUntilQuiescent();

    expect(await iterator.next()).toStrictEqual(batch(['partial']));
    await expect(iterator.next()).rejects.toThrow('failed');
    expect(onEnd).toHaveBeenCalledOnce();
  });

  it.each(['return', 'throw'] as const)(
    '%s ends it, calling onEnd once however often it is called',
    async (method) => {
      const { source } = makeSource();
      const onEnd = vi.fn();
      const iterator = makeBatchingIterator(source, { onEnd });

      expect(await iterator[method]()).toStrictEqual(done);
      expect(await iterator[method]()).toStrictEqual(done);

      expect(await iterator.next()).toStrictEqual(done);
      expect(onEnd).toHaveBeenCalledOnce();
    },
  );

  it('drops untaken items on return, and stops the source when it next yields', async () => {
    const { source, push, stopped } = makeSource();
    const iterator = makeBatchingIterator(source);
    push('unread');
    await waitUntilQuiescent();

    await iterator.return();
    push('after the end');
    await waitUntilQuiescent();

    expect({ next: await iterator.next(), stopped: stopped() }).toStrictEqual({
      next: done,
      stopped: true,
    });
  });

  it('wakes a pending next() on return', async () => {
    const { source } = makeSource();
    const iterator = makeBatchingIterator(source);
    const pending = iterator.next();

    await iterator.return();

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
