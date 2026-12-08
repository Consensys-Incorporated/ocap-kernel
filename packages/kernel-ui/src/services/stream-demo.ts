import { krefOf, kunser } from '@consensys/ocap-kernel';
import type { KRef, SlotValue } from '@consensys/ocap-kernel';

import type { CallKernelMethod } from './stream.ts';

/**
 * A piece the model wrote, beside what the vat lets out for it.
 */
export type StreamPiece = { raw: string; redacted: string };

/**
 * Have a vat's root stream its plan, and read each piece over the kernel's
 * RPC. Leaving the loop early returns the vat's reader.
 *
 * The kernel holds each `queueMessage` result until it is released. The
 * result that carries the reader is released once reading ends: it is what
 * keeps the reader alive.
 *
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.rootKref - The vat's root, whose `streamPlan()` hands out a
 * reader of {@link StreamPiece}s.
 * @yields Each piece.
 */
export async function* readStreamPieces({
  callKernelMethod,
  rootKref,
}: {
  callKernelMethod: CallKernelMethod;
  rootKref: KRef;
}): AsyncGenerator<StreamPiece> {
  const send = async (
    target: KRef,
    method: string,
  ): Promise<{ value: unknown; kpid: KRef | undefined }> => {
    const { body, slots, kpid } = await callKernelMethod({
      method: 'queueMessage',
      params: [target, method, []],
    });
    return { value: kunser({ body, slots }), kpid };
  };
  const release = async (kpid: KRef | undefined): Promise<void> => {
    if (kpid) {
      await callKernelMethod({ method: 'releaseResult', params: [kpid] });
    }
  };
  const call = async (
    reader: KRef,
    method: 'next' | 'return',
  ): Promise<IteratorResult<StreamPiece, undefined>> => {
    const { value, kpid } = await send(reader, method);
    await release(kpid);
    return value as IteratorResult<StreamPiece, undefined>;
  };

  const { value: readerRef, kpid: readerKpid } = await send(
    rootKref,
    'streamPlan',
  );
  const reader = krefOf(readerRef as SlotValue);
  let done = false;
  try {
    while (!done) {
      const result = await call(reader, 'next');
      done = result.done ?? false;
      if (!result.done) {
        yield result.value;
      }
    }
  } finally {
    try {
      if (!done) {
        await call(reader, 'return');
      }
    } finally {
      await release(readerKpid);
    }
  }
}
