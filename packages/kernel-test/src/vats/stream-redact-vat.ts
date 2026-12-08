import type { ERef } from '@endo/eventual-send';
import { makeChatStreamClient } from '@consensys/kernel-language-model-service';
import type { ChatStreamService } from '@consensys/kernel-language-model-service';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import { makeIteratorRef } from '@consensys/kernel-utils/iterators';

import { makeStreamingReplacer } from '../stream-redact/streaming-replacer.ts';

const prompt =
  'Write a short step-by-step plan for Alice and Bob to coordinate a product launch.';

/**
 * Build function for a vat that has a model write a plan for Alice and Bob,
 * and hands out the plan with their names replaced as it is written.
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

  /**
   * @yields The plan, a piece at a time, with the names replaced.
   */
  async function* writeRedacted(): AsyncGenerator<string> {
    const replacer = makeStreamingReplacer({
      Alice: 'Party A',
      Bob: 'Party B',
    });
    const plan = makeChatStreamClient(service, model).text({
      messages: [{ role: 'user', content: prompt }],
    });
    for await (const text of plan) {
      // Empty when the text could still be the start of a name.
      const redacted = replacer.push(text);
      if (redacted) {
        yield redacted;
      }
    }
    const tail = replacer.end();
    if (tail) {
      yield tail;
    }
  }

  return makeDefaultExo('root', {
    async bootstrap(
      _vats: unknown,
      services: { languageModelService: ERef<ChatStreamService> },
    ) {
      service = services.languageModelService;
    },

    /**
     * Ask the model for the plan. The request starts on the reader's first
     * `next()`, and stops when the reader is returned.
     *
     * @returns A reader of the plan with the names replaced, on the protocol
     * of `chatStream`'s reader but yielding text.
     */
    async writePlan() {
      return makeIteratorRef(writeRedacted());
    },
  });
}
