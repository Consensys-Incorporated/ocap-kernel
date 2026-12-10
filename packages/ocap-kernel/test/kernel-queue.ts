import { delay } from '@consensys/kernel-utils';
import { vi } from 'vitest';
import type { Mock } from 'vitest';

import type { KernelQueue } from '../src/KernelQueue.ts';

type EnqueueInbox = KernelQueue['enqueueInbox'];

/**
 * A queue whose inbox holds each item until `drain` runs it, as the run loop
 * holds one until its crank.
 *
 * @returns The queue, its `enqueueInbox` mock, and a function that runs what
 * the inbox holds.
 */
export const makeHeldKernelQueue = (): {
  kernelQueue: KernelQueue;
  enqueueInbox: Mock<EnqueueInbox>;
  drain: () => Promise<void>;
} => {
  const held: (() => Promise<void>)[] = [];
  const enqueueInbox = vi.fn<EnqueueInbox>(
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
      // A macrotask, so a service method reaches its inbox call first.
      await delay(0);
      for (const run of held.splice(0)) {
        await run();
      }
    },
  };
};

/**
 * A queue whose inbox runs each item at once, as before the run loop starts.
 *
 * @returns The queue.
 */
export const makeImmediateKernelQueue = (): KernelQueue =>
  ({
    enqueueInbox: vi.fn<EnqueueInbox>(async (_what, work) => {
      const outcome = await work();
      if ('failure' in outcome) {
        throw outcome.failure;
      }
      return outcome.value;
    }),
  }) as unknown as KernelQueue;
