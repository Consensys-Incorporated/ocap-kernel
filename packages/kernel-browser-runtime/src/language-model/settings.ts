import { makeOpenV1Backend } from '@consensys/kernel-language-model-service';
import type {
  LanguageModelBackend,
  LanguageModelSwitch,
} from '@consensys/kernel-language-model-service';
import type { KVStore } from '@consensys/kernel-store';
import {
  boolean,
  exactOptional,
  literal,
  nullable,
  object,
  size,
  string,
  union,
  validate,
} from '@metamask/superstruct';
import type { Infer } from '@metamask/superstruct';

import { connectRemoteBackend } from './remote-backend.ts';
import type { RemoteBackend, RemoteBackendKernel } from './remote-backend.ts';

const NonEmptyString = size(string(), 1, Infinity);

/** An Open /v1 server: a local Ollama, or a hosted API. */
export const OpenV1ConfigStruct = object({
  kind: literal('open-v1'),
  baseUrl: NonEmptyString,
  model: exactOptional(string()),
  /** Left out to keep the key saved for the same server. */
  apiKey: exactOptional(string()),
});

/** A model in another kernel, by its ocap URL. */
export const RemoteConfigStruct = object({
  kind: literal('remote'),
  url: NonEmptyString,
  model: exactOptional(string()),
});

export const LanguageModelConfigStruct = union([
  OpenV1ConfigStruct,
  RemoteConfigStruct,
]);

/** Where the kernel's language model service sends its requests. */
export type LanguageModelConfig = Infer<typeof LanguageModelConfigStruct>;

/** A configuration as the UI sees it: whether there is an API key, not the key. */
export const PublicLanguageModelConfigStruct = union([
  object({
    kind: literal('open-v1'),
    baseUrl: string(),
    model: exactOptional(string()),
    hasApiKey: boolean(),
  }),
  object({
    kind: literal('remote'),
    url: string(),
    model: exactOptional(string()),
  }),
]);

export type PublicLanguageModelConfig = Infer<
  typeof PublicLanguageModelConfigStruct
>;

/** The configuration, and why it is not in effect, if it is not. */
export const LanguageModelStateStruct = object({
  config: nullable(PublicLanguageModelConfigStruct),
  error: nullable(string()),
});

export type LanguageModelState = Infer<typeof LanguageModelStateStruct>;

/** Where the configuration is kept, in the kernel's store. */
export const LANGUAGE_MODEL_CONFIG_KEY = 'host.languageModel';

export type LanguageModelSettings = {
  /** @returns The configuration, and why it is not in effect, if not. */
  get: () => LanguageModelState;
  /**
   * Configure the service, from its next request on, and keep the
   * configuration. `null` leaves the service without a model.
   *
   * @param config - The configuration.
   * @returns The configuration, and why it is not in effect, if not.
   */
  set: (config: LanguageModelConfig | null) => Promise<LanguageModelState>;
  /**
   * List the models of a configuration, the one in effect by default,
   * without putting it in effect.
   *
   * @param config - The configuration.
   * @returns The models.
   */
  listModels: (config?: LanguageModelConfig) => Promise<string[]>;
  /** Put the kept configuration in effect, as the kernel starts. */
  load: () => Promise<void>;
};

/**
 * @param config - A configuration.
 * @returns It, as the UI sees it.
 */
const toPublic = (config: LanguageModelConfig): PublicLanguageModelConfig => {
  if (config.kind === 'remote') {
    return config;
  }
  const { apiKey, ...rest } = config;
  return { ...rest, hasApiKey: Boolean(apiKey) };
};

/**
 * Make the settings behind the kernel's language model service: the
 * configuration, kept in the kernel's store, and the backend it gives, set on
 * the service's switch.
 *
 * @param options - Options.
 * @param options.kernel - The kernel, which asks a remote model.
 * @param options.kv - The kernel's store.
 * @param options.fetchFn - The fetch an Open /v1 backend makes requests with.
 * @param options.modelSwitch - The switch the service asks.
 * @returns The settings.
 */
export const makeLanguageModelSettings = ({
  kernel,
  kv,
  fetchFn,
  modelSwitch,
}: {
  kernel: RemoteBackendKernel;
  kv: Pick<KVStore, 'get' | 'set' | 'delete'>;
  fetchFn: typeof globalThis.fetch;
  modelSwitch: Pick<LanguageModelSwitch, 'set'>;
}): LanguageModelSettings => {
  let config: LanguageModelConfig | null = null;
  let error: string | null = null;
  let remote: RemoteBackend | undefined;

  const state = (): LanguageModelState =>
    harden({ config: config && toPublic(config), error });

  /**
   * Fill in the API key kept for the same server, which the UI does not have.
   *
   * @param next - The configuration given.
   * @returns It, with the key kept, if it left one out for the same server.
   */
  const withKeptKey = (next: LanguageModelConfig): LanguageModelConfig =>
    next.kind === 'open-v1' &&
    next.apiKey === undefined &&
    config?.kind === 'open-v1' &&
    config.baseUrl === next.baseUrl &&
    config.apiKey !== undefined
      ? { ...next, apiKey: config.apiKey }
      : next;

  /**
   * @param next - A configuration.
   * @returns The backend it gives, and, for a remote one, its connection.
   */
  const open = async (
    next: LanguageModelConfig,
  ): Promise<{ backend: LanguageModelBackend; connection?: RemoteBackend }> => {
    if (next.kind === 'open-v1') {
      return {
        backend: makeOpenV1Backend({
          fetchFn,
          baseUrl: next.baseUrl,
          apiKey: next.apiKey,
          model: next.model,
        }),
      };
    }
    const connection = await connectRemoteBackend({
      kernel,
      url: next.url,
      model: next.model,
    });
    return { backend: connection.backend, connection };
  };

  const apply = async (next: LanguageModelConfig | null): Promise<void> => {
    const previous = remote;
    remote = undefined;
    modelSwitch.set(undefined);
    config = next;
    error = null;
    await previous?.disconnect().catch(() => undefined);
    if (next === null) {
      return;
    }
    try {
      const { backend, connection } = await open(next);
      remote = connection;
      modelSwitch.set(backend);
    } catch (problem) {
      error = problem instanceof Error ? problem.message : String(problem);
    }
  };

  return harden({
    get: state,

    set: async (given) => {
      const next = given && withKeptKey(given);
      if (next) {
        const [invalid] = validate(next, LanguageModelConfigStruct);
        if (invalid) {
          throw new Error(`Invalid configuration: ${invalid.message}`);
        }
      }
      await apply(next);
      if (next === null) {
        kv.delete(LANGUAGE_MODEL_CONFIG_KEY);
      } else {
        kv.set(LANGUAGE_MODEL_CONFIG_KEY, JSON.stringify(next));
      }
      return state();
    },

    listModels: async (given) => {
      if (given === undefined) {
        if (config === null) {
          throw new Error('No language model is configured');
        }
        if (error !== null) {
          throw new Error(error);
        }
      }
      const candidate = given ? withKeptKey(given) : config;
      if (candidate === null) {
        throw new Error('No language model is configured');
      }
      const { backend, connection } = await open(candidate);
      try {
        if (backend.listModels === undefined) {
          throw new Error('listing models not supported by this backend');
        }
        return harden([...(await backend.listModels())]);
      } finally {
        await connection?.disconnect();
      }
    },

    load: async () => {
      const kept = kv.get(LANGUAGE_MODEL_CONFIG_KEY);
      if (kept === undefined) {
        return;
      }
      const parsed: unknown = JSON.parse(kept);
      const [invalid, valid] = validate(parsed, LanguageModelConfigStruct);
      if (invalid) {
        error = `The kept configuration is invalid: ${invalid.message}`;
        return;
      }
      await apply(valid);
    },
  });
};
