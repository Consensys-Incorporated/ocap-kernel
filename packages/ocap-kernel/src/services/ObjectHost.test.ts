import { describe, it, expect, vi } from 'vitest';

import { ObjectHost } from './ObjectHost.ts';
import type { KernelQueue } from '../KernelQueue.ts';
import type { KRef } from '../types.ts';

type InboxWork = Parameters<KernelQueue['enqueueInbox']>[1];

/**
 * A queue whose inbox holds each item until `drain` runs it, as the run loop
 * holds one until its crank.
 *
 * @returns The queue, its inbox spy, and a function that runs what it holds.
 */
const makeKernelQueue = () => {
  const held: (() => Promise<void>)[] = [];
  const enqueueInbox = vi.fn(
    async (_what: string, work: InboxWork) =>
      new Promise((resolve, reject) => {
        held.push(async () => {
          const outcome = await work();
          if ('failure' in outcome) {
            reject(outcome.failure as Error);
          } else {
            resolve(outcome.value);
          }
        });
      }),
  );
  return {
    kernelQueue: { enqueueInbox } as unknown as KernelQueue,
    enqueueInbox,
    drain: async () => {
      for (const run of held.splice(0)) {
        await run();
      }
    },
  };
};

const makeHost = () => {
  const { kernelQueue, enqueueInbox, drain } = makeKernelQueue();
  let nextKref = 0;
  const registerAnonymous = vi.fn(() => {
    nextKref += 1;
    return `ko${nextKref}` as KRef;
  });
  const releaseAnonymous = vi.fn();
  const host = new ObjectHost({
    owner: 'Thing s1',
    kind: 'a session',
    kernelQueue,
    registerAnonymous,
    releaseAnonymous,
  });
  return { host, enqueueInbox, drain, registerAnonymous, releaseAnonymous };
};

describe('ObjectHost', () => {
  it('hosts and releases each object in an inbox crank of its own', async () => {
    const { host, enqueueInbox, drain, registerAnonymous, releaseAnonymous } =
      makeHost();
    const hosted = host.host({}, 'session 1');
    expect(registerAnonymous).not.toHaveBeenCalled();
    await drain();
    const kref = await hosted;

    const released = host.release(kref);
    expect(releaseAnonymous).not.toHaveBeenCalled();
    await drain();
    await released;

    expect({
      kref,
      labels: enqueueInbox.mock.calls.map(([what]) => what),
      released: releaseAnonymous.mock.calls,
    }).toStrictEqual({
      kref: 'ko1',
      labels: ['host a session', 'release a session'],
      released: [['ko1']],
    });
  });

  it('releases on close what is still hosted', async () => {
    const { host, drain, releaseAnonymous } = makeHost();
    const first = host.host({}, 'session 1');
    const second = host.host({}, 'session 2');
    await drain();
    const released = host.release(await first);
    await drain();
    await released;
    releaseAnonymous.mockClear();

    host.close();

    expect(releaseAnonymous.mock.calls).toStrictEqual([[await second]]);
  });

  it('refuses hosting and release once abandoned, writing nothing', async () => {
    const { host, drain, registerAnonymous, releaseAnonymous } = makeHost();
    const hosted = host.host({}, 'first');
    await drain();
    const kref = await hosted;

    host.abandon();
    const released = host.release(kref);
    const late = host.host({}, 'second').catch((error: Error) => error.message);
    await drain();
    await released;

    expect({
      late: await late,
      registered: registerAnonymous.mock.calls.length,
      released: releaseAnonymous.mock.calls,
    }).toStrictEqual({
      late: 'Thing s1 is gone; "second" was not hosted',
      registered: 1,
      released: [],
    });
  });

  it('refuses a hosting that waits behind the crank that closes it', async () => {
    const { host, drain, registerAnonymous } = makeHost();
    const hosted = host.host({}, 'session 1');
    host.close();
    await drain();

    await expect(hosted).rejects.toThrow(
      'Thing s1 is gone; "session 1" was not hosted',
    );
    expect(registerAnonymous).not.toHaveBeenCalled();
  });

  it('gives a facet that hosts and releases through it', async () => {
    const { host, drain, releaseAnonymous } = makeHost();
    const facet = host.facet();
    const hosted = facet.host({}, 'session 1');
    await drain();
    const released = facet.release(await hosted);
    await drain();
    await released;

    expect(releaseAnonymous.mock.calls).toStrictEqual([['ko1']]);
  });

  it('releases only what it hosted', async () => {
    const { host, drain, releaseAnonymous } = makeHost();
    const released = host.release('ko99' as KRef);
    await drain();
    await released;

    expect(releaseAnonymous).not.toHaveBeenCalled();
  });

  it('rejects hosting and releasing while its owner is in a crank', async () => {
    const { host, enqueueInbox } = makeHost();

    const attempts = await host.whileInCrank(async () =>
      Promise.allSettled([
        host.host({}, 'session 1'),
        host.release('ko1' as KRef),
      ]),
    );

    expect(
      attempts.map((attempt) =>
        attempt.status === 'rejected' ? (attempt.reason as Error).message : '',
      ),
    ).toStrictEqual([
      'Thing s1 cannot host "session 1" while it is being made or destroyed',
      'Thing s1 cannot release ko1 while it is being made or destroyed',
    ]);
    expect(enqueueInbox).not.toHaveBeenCalled();
  });
});
