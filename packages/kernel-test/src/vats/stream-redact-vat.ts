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
   * @yields Each piece the model writes, beside what the replacer lets out
   * for it: nothing while the piece could still end in a name, and at the end
   * what it held back.
   */
  async function* writePieces(): AsyncGenerator<{
    raw: string;
    redacted: string;
  }> {
    const replacer = makeStreamingReplacer({
      Alice: 'Party A',
      Bob: 'Party B',
    });
    const plan = makeChatStreamClient(service, model).text({
      messages: [{ role: 'user', content: prompt }],
    });
    for await (const raw of plan) {
      yield { raw, redacted: replacer.push(raw) };
    }
    const tail = replacer.end();
    if (tail) {
      yield { raw: '', redacted: tail };
    }
  }

  /**
   * @yields The plan, a piece at a time, with the names replaced.
   */
  async function* writeRedacted(): AsyncGenerator<string> {
    for await (const { redacted } of writePieces()) {
      if (redacted) {
        yield redacted;
      }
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

    /**
     * Ask the model for the plan, and hand out both the text it writes and
     * the text with the names replaced, piece by piece.
     *
     * @returns A reader of `{ raw, redacted }` pieces, where `redacted` is
     * empty while the replacer holds text back.
     */
    async streamPlan() {
      return makeIteratorRef(writePieces());
    },
  });
}
