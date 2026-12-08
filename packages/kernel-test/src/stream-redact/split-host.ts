import { LANGUAGE_MODEL_SERVICE_NAME } from '@consensys/kernel-language-model-service';
import { krefOf, kunser } from '@consensys/ocap-kernel';
import type {
  ClusterConfig,
  Kernel,
  KRef,
  SlotValue,
} from '@consensys/ocap-kernel';

/**
 * The subcluster of the split stream demo: the writer vat, which bootstraps
 * it and alone is given the language model service, and the redactor vat.
 *
 * @param model - The model the writer asks.
 * @returns The subcluster's config.
 */
export const makeSplitStreamConfig = (model: string): ClusterConfig => ({
  bootstrap: 'writer',
  services: [LANGUAGE_MODEL_SERVICE_NAME],
  vats: {
    writer: {
      bundleSpec: new URL(
        '../vats/plan-writer-vat.bundle',
        import.meta.url,
      ).toString(),
      parameters: { model },
    },
    redactor: {
      bundleSpec: new URL(
        '../vats/redactor-vat.bundle',
        import.meta.url,
      ).toString(),
    },
  },
});

/**
 * Read a reader of strings that a vat handed out. Leaving the loop early
 * returns it.
 *
 * @param kernel - The kernel running the vat.
 * @param reader - The reader.
 * @yields Each string.
 */
async function* readText(kernel: Kernel, reader: KRef): AsyncGenerator<string> {
  const call = async (
    method: 'next' | 'return',
  ): Promise<IteratorResult<string, undefined>> =>
    kunser(await kernel.queueMessage(reader, method, [])) as IteratorResult<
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
    if (!done) {
      await call('return');
    }
  }
}

/**
 * Have the writer vat stream its plan, and read it from the host twice:
 * from the writer as the model writes it, and from the redactor with the
 * names replaced.
 *
 * @param kernel - The kernel running the demo subcluster.
 * @param rootKref - The writer vat's root.
 * @returns The two readings.
 */
export const readSplitPlan = async (
  kernel: Kernel,
  rootKref: KRef,
): Promise<{
  raw: AsyncGenerator<string>;
  redacted: AsyncGenerator<string>;
}> => {
  const readers = kunser(
    await kernel.queueMessage(rootKref, 'streamPlan', []),
  ) as { raw: SlotValue; redacted: SlotValue };
  return {
    raw: readText(kernel, krefOf(readers.raw)),
    redacted: readText(kernel, krefOf(readers.redacted)),
  };
};
