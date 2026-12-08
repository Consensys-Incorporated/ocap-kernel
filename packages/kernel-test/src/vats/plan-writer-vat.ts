import { E } from '@endo/eventual-send';
import type { ERef } from '@endo/eventual-send';
import { makeChatStreamClient } from '@consensys/kernel-language-model-service';
import type { ChatStreamService } from '@consensys/kernel-language-model-service';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import { makeIteratorRef } from '@consensys/kernel-utils/iterators';

import { tee } from '../stream-redact/tee.ts';

const prompt =
  'Write a short step-by-step plan for Alice and Bob to coordinate a product launch.';

type TextReader = ReturnType<typeof makeIteratorRef<string>>;

type Redactor = {
  redact: (reader: TextReader) => Promise<TextReader>;
};

/**
 * Build function for the bootstrap vat of the split stream demo. It alone
 * holds the language model service: it has the model write a plan for Alice
 * and Bob, and splits the text between its own reader and the redactor vat's.
 *
 * @param _vatPowers - Unused.
 * @param parameters - The vat's parameters.
 * @param parameters.model - The model to ask.
 * @returns The root object for the new vat.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject(
  _vatPowers: unknown,
  { model = 'test' }: { model?: string } = {},
) {
  let service: ERef<ChatStreamService>;
  let redactor: ERef<Redactor>;

  return makeDefaultExo('root', {
    async bootstrap(
      vats: { redactor: ERef<Redactor> },
      services: { languageModelService: ERef<ChatStreamService> },
    ) {
      service = services.languageModelService;
      redactor = vats.redactor;
    },

    /**
     * Ask the model for the plan, once, for two readers: this vat's, of the
     * text as the model writes it, and the redactor vat's, of the text with
     * the names replaced. The request starts on either reader's first
     * `next()`, and stops once both are returned.
     *
     * @returns The two readers.
     */
    async streamPlan() {
      const plan = makeChatStreamClient(service, model).text({
        messages: [{ role: 'user', content: prompt }],
      });
      const [raw, forRedactor] = tee(plan) as [
        AsyncIterableIterator<string>,
        AsyncIterableIterator<string>,
      ];
      const redacted = await E(redactor).redact(makeIteratorRef(forRedactor));
      return harden({ raw: makeIteratorRef(raw), redacted });
    },
  });
}
