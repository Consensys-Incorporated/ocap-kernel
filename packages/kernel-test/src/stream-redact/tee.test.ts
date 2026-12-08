import { describe, it, expect } from 'vitest';

import { tee } from './tee.ts';

/**
 * @param items - What the source yields.
 * @param options - Options.
 * @param options.error - Thrown after the items, if given.
 * @returns The source, and how often it was pulled and whether it was returned.
 */
const makeSource = (items: string[], { error }: { error?: Error } = {}) => {
  const log = { pulls: 0, returned: false };
  async function* generate(): AsyncGenerator<string> {
    try {
      for (const item of items) {
        log.pulls += 1;
        yield item;
      }
      if (error) {
        throw error;
      }
    } finally {
      log.returned = true;
    }
  }
  return { source: generate(), log };
};

const drain = async (branch: AsyncIterable<string>): Promise<string[]> => {
  const items: string[] = [];
  for await (const item of branch) {
    items.push(item);
  }
  return items;
};

describe('tee', () => {
  it('gives every branch every item, pulling the source once per item', async () => {
    const { source, log } = makeSource(['a', 'b', 'c']);
    const [left, right] = tee(source);

    const [leftItems, rightItems] = await Promise.all([
      drain(left as AsyncIterable<string>),
      drain(right as AsyncIterable<string>),
    ]);

    expect({ leftItems, rightItems, pulls: log.pulls }).toStrictEqual({
      leftItems: ['a', 'b', 'c'],
      rightItems: ['a', 'b', 'c'],
      pulls: 3,
    });
  });

  it('buffers for a branch that reads later', async () => {
    const { source } = makeSource(['a', 'b']);
    const [left, right] = tee(source);

    const leftItems = await drain(left as AsyncIterable<string>);
    const rightItems = await drain(right as AsyncIterable<string>);

    expect({ leftItems, rightItems }).toStrictEqual({
      leftItems: ['a', 'b'],
      rightItems: ['a', 'b'],
    });
  });

  it('returns the source only once every branch is returned', async () => {
    const { source, log } = makeSource(['a', 'b', 'c']);
    const [left, right] = tee(source) as [
      AsyncIterableIterator<string>,
      AsyncIterableIterator<string>,
    ];

    await left.next();
    await left.return?.();
    const afterLeft = log.returned;
    const rightFirst = await right.next();
    await right.return?.();

    expect({ afterLeft, rightFirst, returned: log.returned }).toStrictEqual({
      afterLeft: false,
      rightFirst: { done: false, value: 'a' },
      returned: true,
    });
  });

  it('ends a returned branch', async () => {
    const { source } = makeSource(['a', 'b']);
    const [left] = tee(source) as [AsyncIterableIterator<string>];

    await left.next();
    await left.return?.();

    expect(await left.next()).toStrictEqual({ done: true, value: undefined });
  });

  it('throws what the source throws to every branch', async () => {
    const error = new Error('model went away');
    const { source } = makeSource(['a'], { error });
    const [left, right] = tee(source);

    const results = await Promise.allSettled([
      drain(left as AsyncIterable<string>),
      drain(right as AsyncIterable<string>),
    ]);

    expect(results).toStrictEqual([
      { status: 'rejected', reason: error },
      { status: 'rejected', reason: error },
    ]);
  });
});
