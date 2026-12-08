import {
  makeKernelLanguageModelService,
  makeOpenV1NodejsService,
} from '@consensys/kernel-language-model-service';
import type { SubclusterServiceRegistration } from '@consensys/ocap-kernel';

/**
 * The worker URL parameter naming an Open /v1 server for the language model
 * service.
 */
export const LMS_BASE_URL_PARAM = 'lms-base-url';

/**
 * Makes the kernel services for the worker's URL parameters: the language
 * model service, asking the Open /v1 server at `lms-base-url`, or nothing if
 * the parameter is absent.
 *
 * @param options - Options.
 * @param options.urlParams - The worker's URL parameters.
 * @param options.fetchFn - The fetch the service makes its requests with.
 * @returns The kernel services to register.
 */
export const makeLanguageModelServices = ({
  urlParams,
  fetchFn,
}: {
  urlParams: URLSearchParams;
  fetchFn: typeof globalThis.fetch;
}): SubclusterServiceRegistration[] => {
  const baseUrl = urlParams.get(LMS_BASE_URL_PARAM);
  if (!baseUrl) {
    return [];
  }
  // Nothing in it is specific to Node.js: it makes its requests with `fetch`.
  const { chat } = makeOpenV1NodejsService({
    endowments: { fetch: fetchFn },
    baseUrl,
  });
  return [
    makeKernelLanguageModelService({
      chat: async (params) => chat(params),
      chatStream: (params, options) => chat(params, options),
    }),
  ];
};
