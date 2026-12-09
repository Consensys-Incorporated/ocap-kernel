import { E } from '@endo/eventual-send';
import type { ERef } from '@endo/eventual-send';
import type {
  ChatParams,
  ChatResult,
  ChatService,
} from '@consensys/kernel-language-model-service';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';

/**
 * Build function for the inference vat: it holds the kernel's language model
 * service, and hands out a model that other kernels reach by ocap URL.
 *
 * @param _vatPowers - Unused.
 * @param parameters - The vat's parameters.
 * @param parameters.model - The model to ask when a request names none.
 * @returns The root object for the new vat.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject(
  _vatPowers: unknown,
  { model }: { model: string },
) {
  let service: ERef<ChatService>;

  return makeDefaultExo('model', {
    async bootstrap(
      _vats: unknown,
      services: { languageModelService: ERef<ChatService> },
    ) {
      service = services.languageModelService;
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
      return E(service).chat(
        harden({ ...request, model: request.model ?? model }),
      );
    },
  });
}
