import { E } from '@endo/eventual-send';
import type { ERef } from '@endo/eventual-send';
import { withModel } from '@consensys/kernel-language-model-service';
import type {
  ChatParams,
  ChatService,
  ChatStreamService,
  ModelListService,
} from '@consensys/kernel-language-model-service';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import type { Baggage } from '@consensys/ocap-kernel';

type Service = ChatService & ChatStreamService & ModelListService;

/**
 * Build function for a vat that serves its kernel's language model to
 * whoever holds its root, as for another kernel holding an ocap URL for it.
 *
 * @param _vatPowers - Unused.
 * @param parameters - The vat's parameters.
 * @param parameters.model - The model to ask for a request naming the model
 * `default`; the request goes as named if omitted.
 * @param baggage - Keeps the language model service across restarts, which
 * do not bootstrap the vat again.
 * @returns The root object for the new vat.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject(
  _vatPowers: unknown,
  { model }: { model?: string } = {},
  baggage?: Baggage,
) {
  let service: ERef<Service> | undefined = baggage?.has('service')
    ? baggage.get('service')
    : undefined;

  const getService = (): ERef<Service> => {
    if (service === undefined) {
      throw new Error(
        'No language model service: the vat was not bootstrapped',
      );
    }
    return service;
  };

  return makeDefaultExo('root', {
    async bootstrap(
      _vats: unknown,
      services: { languageModelService: ERef<Service> },
    ) {
      // The root is handed out, and its holders must not swap the service.
      if (service !== undefined) {
        throw new Error('Already bootstrapped');
      }
      service = services.languageModelService;
      baggage?.init('service', service);
    },

    async chat(params: ChatParams & { stream?: false }) {
      return E(getService()).chat(withModel(params, model));
    },

    /**
     * @param params - The request.
     * @returns The service's reader of chunk batches, as `chatStream` hands
     * it out.
     */
    async chatStream(params: ChatParams) {
      return E(getService()).chatStream(withModel(params, model));
    },

    async listModels() {
      return E(getService()).listModels();
    },
  });
}
