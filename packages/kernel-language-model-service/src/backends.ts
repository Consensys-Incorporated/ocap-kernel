import type { KernelLanguageModelServiceOptions } from './kernel-service.ts';
import { makeOpenV1NodejsService } from './open-v1/nodejs.ts';
import type { ChatParams } from './types.ts';

/**
 * The model a request names to ask for the backend's configured one, which
 * the asker need not know.
 */
export const DEFAULT_MODEL = 'default';

/** What the language model service asks: the functions behind it. */
export type LanguageModelBackend = KernelLanguageModelServiceOptions;

/**
 * A backend that can be changed while the kernel runs: the language model
 * service registered at the kernel's start asks it, and it asks whichever
 * backend was set last.
 */
export type LanguageModelSwitch = {
  /** The backend to register the service with. */
  backend: Required<
    Pick<LanguageModelBackend, 'chat' | 'chatStream' | 'listModels'>
  >;
  /**
   * Set the backend asked from now on; `undefined` leaves none.
   *
   * @param backend - The backend.
   */
  set: (backend: LanguageModelBackend | undefined) => void;
};

/**
 * @returns A switch, with no backend set.
 */
export const makeLanguageModelSwitch = (): LanguageModelSwitch => {
  let current: LanguageModelBackend | undefined;
  const required = (): LanguageModelBackend => {
    if (current === undefined) {
      throw new Error('No language model is configured');
    }
    return current;
  };
  return harden({
    backend: {
      chat: async (params) => required().chat(params),
      chatStream: (params, options) => {
        const { chatStream } = required();
        if (chatStream === undefined) {
          throw new Error('streaming chat not supported by this backend');
        }
        return chatStream(params, options);
      },
      listModels: async () => {
        const { listModels } = required();
        if (listModels === undefined) {
          throw new Error('listing models not supported by this backend');
        }
        return listModels();
      },
    },
    set: (backend) => {
      current = backend;
    },
  });
};

/**
 * @param params - A request.
 * @param model - The model to ask for one naming {@link DEFAULT_MODEL}.
 * @returns The request, naming `model` if it named the default.
 */
export const withModel = <Params extends ChatParams>(
  params: Params,
  model: string | undefined,
): Params =>
  model && params.model === DEFAULT_MODEL ? { ...params, model } : params;

/**
 * A backend asking an Open /v1 server: a local Ollama, or a hosted API.
 *
 * @param options - Options.
 * @param options.fetchFn - The fetch to make requests with.
 * @param options.baseUrl - The server's base URL.
 * @param options.apiKey - The API key, if the server needs one.
 * @param options.model - The model to ask for a request naming
 * {@link DEFAULT_MODEL}.
 * @returns The backend.
 */
export const makeOpenV1Backend = ({
  fetchFn,
  baseUrl,
  apiKey,
  model,
}: {
  fetchFn: typeof globalThis.fetch;
  baseUrl: string;
  apiKey?: string | undefined;
  model?: string | undefined;
}): LanguageModelBackend => {
  const service = makeOpenV1NodejsService({
    endowments: { fetch: fetchFn },
    baseUrl,
    ...(apiKey ? { apiKey } : {}),
  });
  return harden({
    chat: async (params) => service.chat(withModel(params, model)),
    chatStream: (params, options) =>
      service.chat(withModel(params, model), options),
    listModels: async () => service.listModels(),
  });
};
