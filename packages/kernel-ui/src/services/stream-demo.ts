import { krefOf } from '@consensys/ocap-kernel';
import type { KRef, SlotValue } from '@consensys/ocap-kernel';

import { readReader, sendMessage } from './kernel-messages.ts';
import type { CallKernelMethod } from './stream.ts';

export { releaseResult } from './kernel-messages.ts';

/**
 * Have a vat's root stream its plan as two readers of text.
 *
 * The kernel holds the result, which is what keeps the readers alive: release
 * it with `releaseResult` once both are read.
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
  const { value, kpid } = await sendMessage({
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
 * @returns Each piece of text.
 */
export const readText = (options: {
  callKernelMethod: CallKernelMethod;
  reader: KRef;
}): AsyncGenerator<string> => readReader<string>(options);
