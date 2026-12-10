import type { ERef } from '@endo/eventual-send';
import { makeChatStreamClient } from '@consensys/kernel-language-model-service';
import type { ChatStreamService } from '@consensys/kernel-language-model-service';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import { makeIteratorRef } from '@consensys/kernel-utils/iterators';
import type { Baggage } from '@consensys/ocap-kernel';

import { makeStreamingReplacer } from '../stream-redact/streaming-replacer.ts';

const prompt =
  'Write a short step-by-step plan for Alice and Bob to coordinate a product launch.';

const names = { Alice: 'Party A', Bob: 'Party B' };

/**
 * @param texts - Text, a piece at a time.
 * @yields The text, a piece at a time, with the names replaced.
 */
async function* redact(texts: AsyncIterable<string>): AsyncGenerator<string> {
  const replacer = makeStreamingReplacer(names);
  for await (const text of texts) {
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

/**
 * Build function for a vat that has a model write a plan for Alice and Bob,
 * and hands out the plan with their names replaced as it is written.
 *
 * @param _vatPowers - Unused.
 * @param parameters - The vat's parameters.
 * @param parameters.model - The model to ask.
 * @param baggage - Keeps the language model service across restarts, which
 * do not bootstrap the vat again.
 * @returns The root object for the new vat.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject(
  _vatPowers: unknown,
  { model = 'test' }: { model?: string } = {},
  baggage?: Baggage,
) {
  let service: ERef<ChatStreamService> | undefined = baggage?.has('service')
    ? baggage.get('service')
    : undefined;

  const ask = (): AsyncGenerator<string> => {
    if (service === undefined) {
      throw new Error(
        'No language model service: the vat was not bootstrapped',
      );
    }
    return makeChatStreamClient(service, model).text({
      messages: [{ role: 'user', content: prompt }],
    });
  };

  return makeDefaultExo('root', {
    async bootstrap(
      _vats: unknown,
      services: { languageModelService: ERef<ChatStreamService> },
    ) {
      service = services.languageModelService;
      baggage?.init('service', service);
    },

    /**
     * Ask the model for the plan. The request starts on the reader's first
     * `next()`, and stops when the reader is returned.
     *
     * @returns A reader of the plan with the names replaced, on the protocol
     * of `chatStream`'s reader but yielding text.
     */
    async writePlan() {
      return makeIteratorRef(redact(ask()));
    },

    /**
     * Ask the model for the plan, and wait for all of it.
     *
     * @returns The plan as written, and with the names replaced.
     */
    async plan() {
      let written = '';
      const recorded = async function* (): AsyncGenerator<string> {
        for await (const text of ask()) {
          written += text;
          yield text;
        }
      };
      let redacted = '';
      for await (const text of redact(recorded())) {
        redacted += text;
      }
      return harden({ written, redacted });
    },
  });
}
