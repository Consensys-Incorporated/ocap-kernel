import { krefOf, kunser } from '@consensys/ocap-kernel';
import type { KRef, SlotValue } from '@consensys/ocap-kernel';

import type { CallKernelMethod } from './stream.ts';

/**
 * Release the kernel's hold on a `queueMessage` result.
 *
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.kpid - The result's kpid, if it has one.
 */
export const releaseResult = async ({
  callKernelMethod,
  kpid,
}: {
  callKernelMethod: CallKernelMethod;
  kpid: KRef | undefined;
}): Promise<void> => {
  if (kpid) {
    await callKernelMethod({ method: 'releaseResult', params: [kpid] });
  }
};

/**
 * Send a message over the kernel's RPC, and release the kernel's hold on the
 * result unless `keep` is set.
 *
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.target - The object to send to.
 * @param options.method - The method to call.
 * @param options.keep - Keep the hold, for a result that carries objects the
 * caller goes on to use.
 * @returns The result, and its kpid if kept.
 */
const send = async ({
  callKernelMethod,
  target,
  method,
  keep = false,
}: {
  callKernelMethod: CallKernelMethod;
  target: KRef;
  method: string;
  keep?: boolean;
}): Promise<{ value: unknown; kpid: KRef | undefined }> => {
  const { body, slots, kpid } = await callKernelMethod({
    method: 'queueMessage',
    params: [target, method, []],
  });
  if (kpid && !keep) {
    await releaseResult({ callKernelMethod, kpid });
  }
  return { value: kunser({ body, slots }), kpid: keep ? kpid : undefined };
};

/**
 * Have a vat's root stream its plan as two readers of text.
 *
 * The kernel holds the result, which is what keeps the readers alive: release
 * it with {@link releaseResult} once both are read.
 *
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.rootKref - The vat's root, whose `streamPlan()` hands out
 * `{ raw, redacted }` readers.
 * @returns The two readers, and the result's kpid.
 */
export const streamPlan = async ({
  callKernelMethod,
  rootKref,
}: {
  callKernelMethod: CallKernelMethod;
  rootKref: KRef;
}): Promise<{ raw: KRef; redacted: KRef; kpid: KRef | undefined }> => {
  const { value, kpid } = await send({
    callKernelMethod,
    target: rootKref,
    method: 'streamPlan',
    keep: true,
  });
  const readers = value as { raw: SlotValue; redacted: SlotValue };
  return {
    raw: krefOf(readers.raw),
    redacted: krefOf(readers.redacted),
    kpid,
  };
};

/**
 * Read a reader of text over the kernel's RPC. Leaving the loop early returns
 * the reader.
 *
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.reader - The reader.
 * @yields Each piece of text.
 */
export async function* readText({
  callKernelMethod,
  reader,
}: {
  callKernelMethod: CallKernelMethod;
  reader: KRef;
}): AsyncGenerator<string> {
  const call = async (
    method: 'next' | 'return',
  ): Promise<IteratorResult<string, undefined>> =>
    (await send({ callKernelMethod, target: reader, method }))
      .value as IteratorResult<string, undefined>;

  let done = false;
  try {
    while (!done) {
      const result = await call('next');
      done = result.done ?? false;
      if (!result.done) {
        yield result.value;
      }
    }
  } finally {
    if (!done) {
      await call('return');
    }
  }
}
