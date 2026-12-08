import { describe, it, expect, vi } from 'vitest';

import { krefOf } from '../liveslots/kernel-marshal.ts';
import type { SlotValue } from '../liveslots/kernel-marshal.ts';
import { ObjectHost } from './ObjectHost.ts';
import type { ReleaseHosted } from './ObjectHost.ts';
import type { KRef } from '../types.ts';
import { makeHeldKernelQueue } from '../../test/kernel-queue.ts';

const makeHost = () => {
  const { kernelQueue, enqueueInbox, drain } = makeHeldKernelQueue();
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

  describe('handOut', () => {
    it('hosts what make returns, and resolves with a reference to it', async () => {
      const { host, drain, registerAnonymous } = makeHost();
      const object = {};

      const handedOut = host.handOut(() => object, 'session 1');
      await drain();
      const reference = await handedOut;

      expect(registerAnonymous).toHaveBeenCalledWith(object, 'session 1');
      expect(krefOf(reference as SlotValue)).toBe('ko1');
    });

    it('releases once however often release is called', async () => {
      const { host, drain, releaseAnonymous } = makeHost();
      const make = vi.fn((_release: ReleaseHosted) => ({}));
      const handedOut = host.handOut(make, 'session 1');
      await drain();
      await handedOut;
      const release = make.mock.calls[0]?.[0] as ReleaseHosted;

      const releases = [release(), release()];
      await drain();
      await Promise.all(releases);

      expect(releaseAnonymous.mock.calls).toStrictEqual([['ko1']]);
    });

    it('does nothing when released before the hosting commits', async () => {
      const { host, drain, releaseAnonymous } = makeHost();
      const handedOut = host.handOut((release) => {
        // A release from `make` itself, before the hosting can commit.
        // oxlint-disable-next-line typescript/no-floating-promises
        release();
        return {};
      }, 'session 1');
      await drain();
      await handedOut;

      expect(releaseAnonymous).not.toHaveBeenCalled();
    });

    it('rejects if the host closes as the hosting commits', async () => {
      const { host, drain, releaseAnonymous } = makeHost();
      const handedOut = host.handOut(() => ({}), 'session 1');
      await drain();

      host.close();

      await expect(handedOut).rejects.toThrow(
        'Thing s1 is gone; "session 1" is no longer hosted',
      );
      expect(releaseAnonymous.mock.calls).toStrictEqual([['ko1']]);
    });
  });
});
