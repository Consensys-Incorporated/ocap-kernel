import { kser, kslot } from '@consensys/ocap-kernel';
import type { KRef } from '@consensys/ocap-kernel';
import { describe, it, expect } from 'vitest';

import { readText, releaseResult, streamPlan } from './stream-demo.ts';
import type { CallKernelMethod } from './stream.ts';

/**
 * A kernel whose root `ko1` hands out readers `ko2` (raw) and `ko3`
 * (redacted), where `ko2` yields `pieces`, each result under a fresh kpid.
 *
 * @param pieces - What `ko2` yields.
 * @returns The RPC caller, and the calls it took.
 */
const makeKernel = (pieces: string[]) => {
  const calls: string[] = [];
  let kpids = 0;
  let index = 0;
  const callKernelMethod = (async ({
    method,
    params,
  }: {
    method: string;
    params: unknown;
  }) => {
    if (method === 'releaseResult') {
      calls.push(`release ${(params as [string])[0]}`);
      return null;
    }
    const [target, targetMethod] = params as [string, string];
    calls.push(`${target}.${targetMethod}`);
    kpids += 1;
    const kpid = `kp${kpids}`;
    if (targetMethod === 'streamPlan') {
      return {
        ...kser({
          raw: kslot('ko2' as KRef),
          redacted: kslot('ko3' as KRef),
        }),
        kpid,
      };
    }
    if (targetMethod === 'return') {
      return { ...kser({ done: true, value: undefined }), kpid };
    }
    const piece = pieces[index];
    index += 1;
    return {
      ...kser(
        piece === undefined ? { done: true } : { done: false, value: piece },
      ),
      kpid,
    };
  }) as CallKernelMethod;
  return { callKernelMethod, calls };
};

describe('streamPlan', () => {
  it('hands out both readers, and keeps the hold on them', async () => {
    const { callKernelMethod, calls } = makeKernel([]);

    const readers = await streamPlan({
      callKernelMethod,
      rootKref: 'ko1' as KRef,
    });

    expect({ readers, calls }).toStrictEqual({
      readers: { raw: 'ko2', redacted: 'ko3', kpid: 'kp1' },
      calls: ['ko1.streamPlan'],
    });
  });
});

describe('readText', () => {
  it('reads every piece, releasing each result', async () => {
    const { callKernelMethod, calls } = makeKernel(['Al', 'ice']);

    const read: string[] = [];
    for await (const piece of readText({
      callKernelMethod,
      reader: 'ko2' as KRef,
    })) {
      read.push(piece);
    }

    expect({ read, calls }).toStrictEqual({
      read: ['Al', 'ice'],
      calls: [
        'ko2.next',
        'release kp1',
        'ko2.next',
        'release kp2',
        'ko2.next',
        'release kp3',
      ],
    });
  });

  it('returns the reader when the loop stops early', async () => {
    const { callKernelMethod, calls } = makeKernel(['Al', 'ice']);

    for await (const piece of readText({
      callKernelMethod,
      reader: 'ko2' as KRef,
    })) {
      expect(piece).toBe('Al');
      break;
    }

    expect(calls).toStrictEqual([
      'ko2.next',
      'release kp1',
      'ko2.return',
      'release kp2',
    ]);
  });
});

describe('releaseResult', () => {
  it.each([
    ['kp1' as KRef, ['release kp1']],
    [undefined, []],
  ])('releases %s', async (kpid, expected) => {
    const { callKernelMethod, calls } = makeKernel([]);

    await releaseResult({ callKernelMethod, kpid });

    expect(calls).toStrictEqual(expected);
  });
});
