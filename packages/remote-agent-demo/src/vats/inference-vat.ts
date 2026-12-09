import { E } from '@endo/eventual-send';
import type { ERef } from '@endo/eventual-send';
import type {
  ChatParams,
  ChatResult,
  ChatService,
  ChatStreamService,
} from '@consensys/kernel-language-model-service';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import {
  makeIteratorRef,
  makeRefIterator,
} from '@consensys/kernel-utils/iterators';
import type { Baggage } from '@consensys/ocap-kernel';

import { makeMemory } from './memory.ts';

/**
 * Build function for the inference vat: it holds the kernel's language model
 * service, and hands out a model that other kernels reach by ocap URL.
 *
 * @param _vatPowers - Unused.
 * @param parameters - The vat's parameters.
 * @param parameters.model - The model to ask when a request names none.
 * @param baggage - The vat's persistent state.
 * @returns The root object for the new vat.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject(
  _vatPowers: unknown,
  { model }: { model: string },
  baggage: Baggage,
) {
  const memory = makeMemory(baggage);

  const service = (): ERef<ChatService & ChatStreamService> => {
    const kept = memory.recall<ERef<ChatService & ChatStreamService>>(
      'languageModelService',
    );
    if (kept === undefined) {
      throw new Error('The inference vat has no language model service');
    }
    return kept;
  };

  return makeDefaultExo('model', {
    async bootstrap(
      _vats: unknown,
      services: { languageModelService: ERef<ChatService & ChatStreamService> },
    ) {
      memory.remember('languageModelService', services.languageModelService);
    },

    /**
     * @returns The model this vat asks by default.
     */
    async describe() {
      return harden({ model });
    },

    /**
     * Ask the model for a chat completion.
     *
     * @param params - The request; `model` defaults to this vat's.
     * @returns The completion.
     */
    async chat(params: ChatParams): Promise<ChatResult> {
      // `chat` answers whole; a stream goes through `chatStream`.
      const { stream: _stream, ...request } = params;
      return E(service()).chat(
        harden({ ...request, model: request.model ?? model }),
      );
    },

    /**
     * Ask the model for a chat completion, streamed.
     *
     * @param params - The request; `model` defaults to this vat's.
     * @returns A reader of the completion's chunks, a batch at a time, with
     * the model's thinking as `reasoning` where the model sends it. Returning
     * it stops the request.
     */
    async chatStream(params: ChatParams) {
      const { stream: _stream, ...request } = params;
      const reader = await E(service()).chatStream(
        harden({ ...request, model: request.model ?? model }),
      );
      // Handed on from this vat, which holds the service's reader for as long
      // as the caller reads.
      return makeIteratorRef(makeRefIterator(reader));
    },
  });
}
