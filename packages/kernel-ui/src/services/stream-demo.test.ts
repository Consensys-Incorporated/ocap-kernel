import { kser, kslot } from '@consensys/ocap-kernel';
import type { KRef } from '@consensys/ocap-kernel';
import { describe, it, expect } from 'vitest';

import { readStreamPieces } from './stream-demo.ts';
import type { StreamPiece } from './stream-demo.ts';
import type { CallKernelMethod } from './stream.ts';

/**
 * A kernel whose root `ko1` hands out a reader `ko2` of `pieces`, each
 * result under a fresh kpid.
 *
 * @param pieces - What the reader yields.
 * @returns The RPC caller, and the calls it took.
 */
const makeKernel = (pieces: StreamPiece[]) => {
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
      return { ...kser(kslot('ko2' as KRef)), kpid };
    }
    if (targetMethod === 'return') {
      return { ...kser({ done: true, value: undefined }), kpid };
    }
    const piece = pieces[index];
    index += 1;
    return {
      ...kser(piece ? { done: false, value: piece } : { done: true }),
      kpid,
    };
  }) as CallKernelMethod;
  return { callKernelMethod, calls };
};

const pieces = [
  { raw: 'Al', redacted: '' },
  { raw: 'ice and Bob', redacted: 'Party A and Party B' },
];

describe('readStreamPieces', () => {
  it('reads every piece, then releases each result', async () => {
    const { callKernelMethod, calls } = makeKernel(pieces);

    const read: StreamPiece[] = [];
    for await (const piece of readStreamPieces({
      callKernelMethod,
      rootKref: 'ko1' as KRef,
    })) {
      read.push(piece);
    }

    expect({ read, calls }).toStrictEqual({
      read: pieces,
      calls: [
        'ko1.streamPlan',
        'ko2.next',
        'release kp2',
        'ko2.next',
        'release kp3',
        'ko2.next',
        'release kp4',
        'release kp1',
      ],
    });
  });

  it('returns the reader when the loop stops early', async () => {
    const { callKernelMethod, calls } = makeKernel(pieces);

    for await (const piece of readStreamPieces({
      callKernelMethod,
      rootKref: 'ko1' as KRef,
    })) {
      expect(piece).toStrictEqual(pieces[0]);
      break;
    }

    expect(calls).toStrictEqual([
      'ko1.streamPlan',
      'ko2.next',
      'release kp2',
      'ko2.return',
      'release kp3',
      'release kp1',
    ]);
  });
});
