import { kunser } from '@consensys/ocap-kernel';
import type { KRef } from '@consensys/ocap-kernel';
import type { Json } from '@metamask/utils';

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
 * @param options.args - Its arguments.
 * @param options.keep - Keep the hold, for a result that carries objects the
 * caller goes on to use: the hold is what keeps them alive.
 * @returns The result, and its kpid if kept.
 */
export const sendMessage = async ({
  callKernelMethod,
  target,
  method,
  args = [],
  keep = false,
}: {
  callKernelMethod: CallKernelMethod;
  target: KRef;
  method: string;
  args?: Json[];
  keep?: boolean;
}): Promise<{ value: unknown; kpid: KRef | undefined }> => {
  const { body, slots, kpid } = await callKernelMethod({
    method: 'queueMessage',
    params: [target, method, args],
  });
  if (kpid && !keep) {
    await releaseResult({ callKernelMethod, kpid });
  }
  return { value: kunser({ body, slots }), kpid: keep ? kpid : undefined };
};

/**
 * Read a reader a vat handed out, over the kernel's RPC. Leaving the loop
 * early returns the reader.
 *
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.reader - The reader.
 * @yields Each value it yields.
 */
export async function* readReader<Value>({
  callKernelMethod,
  reader,
}: {
  callKernelMethod: CallKernelMethod;
  reader: KRef;
}): AsyncGenerator<Value> {
  const call = async (
    method: 'next' | 'return',
  ): Promise<IteratorResult<Value, undefined>> =>
    (await sendMessage({ callKernelMethod, target: reader, method }))
      .value as IteratorResult<Value, undefined>;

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
