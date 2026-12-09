import { describe, it, expect } from 'vitest';

import { makeEventChannel } from './event-channel.ts';

describe('makeEventChannel', () => {
  it('hands the reader items pushed before and after it asks', async () => {
    const channel = makeEventChannel<string>();
    channel.push('a');
    const first = await channel.reader.next();
    const second = channel.reader.next();
    channel.push('b');

    expect([first, await second]).toStrictEqual([
      { done: false, value: 'a' },
      { done: false, value: 'b' },
    ]);
  });

  it('ends the reader once it has read what was queued before the close', async () => {
    const channel = makeEventChannel<string>();
    channel.push('a');
    channel.close();
    channel.push('ignored');

    expect([
      await channel.reader.next(),
      await channel.reader.next(),
    ]).toStrictEqual([
      { done: false, value: 'a' },
      { done: true, value: undefined },
    ]);
  });

  it('ends a waiting read on close', async () => {
    const channel = makeEventChannel<string>();
    const waiting = channel.reader.next();
    channel.close();

    expect(await waiting).toStrictEqual({ done: true, value: undefined });
  });

  it('closes when the reader is returned', async () => {
    const channel = makeEventChannel<string>();
    channel.push('dropped');
    await channel.reader.return?.();

    expect({
      closed: channel.isClosed(),
      next: await channel.reader.next(),
    }).toStrictEqual({
      closed: true,
      next: { done: true, value: undefined },
    });
  });
});
