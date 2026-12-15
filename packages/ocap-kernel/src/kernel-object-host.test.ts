import { delay } from '@consensys/kernel-utils';
import { describe, it, expect, vi } from 'vitest';

import { makeKernelObjectHost } from './kernel-object-host.ts';
import type { ReleaseHosted } from './kernel-object-host.ts';
import type { KernelQueue } from './KernelQueue.ts';
import { krefOf } from './liveslots/kernel-marshal.ts';
import type { SlotValue } from './liveslots/kernel-marshal.ts';
import { asKRef } from '../test/branded.ts';

/**
 * A queue whose inbox holds each item until `drain` runs it, as the run loop
 * holds one until its crank.
 *
 * @returns The queue, its `enqueueInbox` mock, and a function that runs what
 * the inbox holds.
 */
const makeHeldKernelQueue = () => {
  const held: (() => Promise<void>)[] = [];
  const enqueueInbox = vi.fn<KernelQueue['enqueueInbox']>(
    async (_what, work) =>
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
      // A macrotask, so a caller reaches its inbox call first.
      await delay(0);
      for (const run of held.splice(0)) {
        await run();
      }
    },
  };
};

const makeHost = () => {
  const { kernelQueue, enqueueInbox, drain } = makeHeldKernelQueue();
  let nextKref = 0;
  const registerAnonymous = vi.fn((_object: object, _label: string) => {
    nextKref += 1;
    return asKRef(`ko${nextKref}`);
  });
  const releaseAnonymous = vi.fn();
  const { host, releaseAll } = makeKernelObjectHost({
    owner: 'svc',
    kernelQueue,
    registerAnonymous,
    releaseAnonymous,
  });
  return {
    host,
    releaseAll,
    enqueueInbox,
    drain,
    registerAnonymous,
    releaseAnonymous,
  };
};

describe('makeKernelObjectHost', () => {
  it('hosts and releases an object in an inbox crank of each', async () => {
    const { host, enqueueInbox, drain, registerAnonymous, releaseAnonymous } =
      makeHost();
    let release: ReleaseHosted | undefined;
    const made = harden({});
    const handedOut = host.handOut((given) => {
      release = given;
      return made;
    }, 'session 1');
    expect(registerAnonymous).not.toHaveBeenCalled();
    await drain();
    const reference = await handedOut;

    const released = release?.();
    expect(releaseAnonymous).not.toHaveBeenCalled();
    await drain();
    await released;

    expect({
      kref: krefOf(reference as SlotValue),
      labels: enqueueInbox.mock.calls.map(([what]) => what),
      hosted: registerAnonymous.mock.calls,
      released: releaseAnonymous.mock.calls,
    }).toStrictEqual({
      kref: 'ko1',
      labels: ['host an object of svc', 'release an object of svc'],
      hosted: [[made, 'session 1']],
      released: [['ko1']],
    });
  });

  it('releases an object once', async () => {
    const { host, drain, releaseAnonymous } = makeHost();
    let release: ReleaseHosted | undefined;
    const handedOut = host.handOut((given) => {
      release = given;
      return harden({});
    }, 'session 1');
    await drain();
    await handedOut;

    const first = release?.();
    const second = release?.();
    await drain();
    await Promise.all([first, second]);

    expect(releaseAnonymous.mock.calls).toStrictEqual([['ko1']]);
  });

  it('rejects a hosting the kernel refuses', async () => {
    const { host, drain, registerAnonymous } = makeHost();
    registerAnonymous.mockImplementationOnce(() => {
      throw new Error('refused');
    });
    const handedOut = host.handOut(() => harden({}), 'session 1');
    await drain();
    await expect(handedOut).rejects.toThrow('refused');
  });

  it('releases the object and rejects for a release called before the hosting commits', async () => {
    const { host, drain, releaseAnonymous } = makeHost();
    const handedOut = host.handOut((release) => {
      // Within `make`: there is no kref yet.
      // oxlint-disable-next-line typescript/no-floating-promises
      release();
      return harden({});
    }, 'session 1');
    await drain();
    await drain();
    await expect(handedOut).rejects.toThrow(
      'session 1 of svc was released before it was hosted',
    );
    expect(releaseAnonymous.mock.calls).toStrictEqual([['ko1']]);
  });

  it('releases all it hosts at once, after which a release leaves a later object with its kref alone', async () => {
    const { host, releaseAll, drain, registerAnonymous, releaseAnonymous } =
      makeHost();
    let release: ReleaseHosted | undefined;
    const first = host.handOut((given) => {
      release = given;
      return harden({});
    }, 'a');
    const second = host.handOut(() => harden({}), 'b');
    await drain();
    await Promise.all([first, second]);

    releaseAll();
    // As after a wipe: the store issues `ko1` again.
    registerAnonymous.mockReturnValueOnce(asKRef('ko1'));
    const reissued = host.handOut(() => harden({}), 'c');
    await drain();
    await reissued;
    const released = release?.();
    await drain();
    await released;

    expect(releaseAnonymous.mock.calls).toStrictEqual([['ko1'], ['ko2']]);
  });
});
