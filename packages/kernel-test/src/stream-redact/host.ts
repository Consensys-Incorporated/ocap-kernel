import { LANGUAGE_MODEL_SERVICE_NAME } from '@consensys/kernel-language-model-service';
import { krefOf, kunser } from '@consensys/ocap-kernel';
import type {
  ClusterConfig,
  Kernel,
  KRef,
  SlotValue,
} from '@consensys/ocap-kernel';

/**
 * The subcluster of the stream-redact demo: one vat, given the language model
 * service.
 *
 * @param model - The model the vat asks.
 * @returns The subcluster's config.
 */
export const makeStreamRedactConfig = (model: string): ClusterConfig => ({
  bootstrap: 'main',
  services: [LANGUAGE_MODEL_SERVICE_NAME],
  vats: {
    main: {
      bundleSpec: new URL(
        '../vats/stream-redact-vat.bundle',
        import.meta.url,
      ).toString(),
      parameters: { model },
    },
  },
});

/**
 * Have the demo vat write its plan, and read the plan from the host as the
 * vat hands it out. Leaving the loop early returns the vat's reader.
 *
 * @param kernel - The kernel running the demo subcluster.
 * @param rootKref - The demo vat's root.
 * @yields Each piece of the plan, with the names replaced.
 */
export async function* readPlan(
  kernel: Kernel,
  rootKref: KRef,
): AsyncGenerator<string> {
  const reader = kunser(await kernel.queueMessage(rootKref, 'writePlan', []));
  const kref = krefOf(reader as SlotValue);
  const call = async (
    method: 'next' | 'return',
  ): Promise<IteratorResult<string, undefined>> =>
    kunser(await kernel.queueMessage(kref, method, [])) as IteratorResult<
      string,
      undefined
    >;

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
    // After a failed `next()` too, when the vat's reader is already finished
    // and ignores it.
    if (!done) {
      await call('return');
    }
  }
}
