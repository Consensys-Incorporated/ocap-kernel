import type { ChatStreamChunk } from '@consensys/kernel-language-model-service';
import { kser, kslot } from '@consensys/ocap-kernel';
import type { KRef } from '@consensys/ocap-kernel';
import { vi } from 'vitest';

/**
 * A kernel whose ocap URLs redeem to `ko1`, a model that lists
 * `remote-model`, and whose `chatStream` hands out the reader `ko2` of
 * `batches`. Each result has a kpid of its own.
 *
 * @param batches - What the reader yields.
 * @returns The kernel, and a record of what was done with it.
 */
export const makeRemoteKernel = (batches: ChatStreamChunk[][] = []) => {
  const calls: string[] = [];
  let kpids = 0;
  const result = (value: unknown) => {
    kpids += 1;
    return { ...kser(value as never), kpid: `kp${kpids}` as KRef };
  };
  const kernel = {
    redeemOcapURL: vi.fn(async () => 'ko1' as KRef),
    pinObject: vi.fn(async (kref: KRef) => {
      calls.push(`pin ${kref}`);
    }),
    unpinObject: vi.fn(async (kref: KRef) => {
      calls.push(`unpin ${kref}`);
    }),
    releaseResult: vi.fn(async ({ kpid }: { kpid?: KRef | undefined }) => {
      calls.push(`release ${kpid}`);
    }),
    queueMessage: vi.fn(async (target: KRef, method: string) => {
      calls.push(`${target}.${method}`);
      switch (method) {
        case 'listModels':
          return result(['remote-model']);
        case 'chat':
          return result({ id: 'r' });
        case 'chatStream':
          return result(kslot('ko2' as KRef));
        case 'return':
          return result({ done: true, value: undefined });
        default: {
          const batch = batches.shift();
          return result(batch ? { done: false, value: batch } : { done: true });
        }
      }
    }),
  };
  return { kernel, calls };
};
