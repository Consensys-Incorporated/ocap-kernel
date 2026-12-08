import { E } from '@endo/eventual-send';
import type { ERef } from '@endo/eventual-send';
import { ifDefined } from '@consensys/kernel-utils';
import { makeRefIterator } from '@consensys/kernel-utils/iterators';

import type {
  ChatParams,
  ChatResult,
  ChatService,
  ChatStreamChunk,
  ChatStreamService,
  LanguageModel,
  SampleParams,
  SampleResult,
  SampleService,
} from './types.ts';
import { makeAbortable } from './utils/make-abortable.ts';

/**
 * Parameters accepted by `makeChatClient`'s `create` and by
 * `makeChatStreamClient`'s `stream` and `text`. `create` does not stream.
 */
export type ChatClientParams = Omit<ChatParams, 'model' | 'stream'> & {
  model?: string;
};

/**
 * Wraps a remote service reference with Open /v1-style chat completion ergonomics.
 *
 * Usage:
 * ```ts
 * const client = makeChatClient(lmsRef, 'gpt-4o');
 * const result = await client.chat.completions.create({ messages });
 * ```
 *
 * @param lmsRef - Reference to a service with a `chat` method.
 * @param defaultModel - Default model name used when params do not specify one.
 * @returns A client object with `chat.completions.create`.
 */
export const makeChatClient = (
  lmsRef: ERef<ChatService>,
  defaultModel?: string,
): {
  chat: {
    completions: {
      create(params: ChatClientParams): Promise<ChatResult>;
    };
  };
} => {
  /**
   * @param params - Chat completion parameters.
   * @returns A promise resolving to the full chat result.
   */
  async function create(params: ChatClientParams): Promise<ChatResult> {
    const model = params.model ?? defaultModel;
    if (!model) {
      throw new Error('model is required');
    }
    return E(lmsRef).chat(harden({ ...params, model }));
  }

  return harden({ chat: { completions: { create } } });
};

/**
 * A vat's client of `languageModelService.chatStream`.
 */
export type ChatStreamClient = {
  stream: (params: ChatClientParams) => AsyncGenerator<ChatStreamChunk>;
  text: (params: ChatClientParams) => AsyncGenerator<string>;
};

/**
 * Wraps a remote service reference with streaming chat ergonomics. Leaving a
 * `for await` loop early stops the request.
 *
 * Usage:
 * ```ts
 * const client = makeChatStreamClient(lmsRef, 'gpt-4o');
 * for await (const text of client.text({ messages })) {
 *   console.log(text);
 * }
 * ```
 *
 * @param lmsRef - Reference to a service with a `chatStream` method.
 * @param defaultModel - Default model name used when params do not specify one.
 * @returns A client object with `stream`, which yields each chunk, and
 * `text`, which yields each chunk's content.
 */
export const makeChatStreamClient = (
  lmsRef: ERef<ChatStreamService>,
  defaultModel?: string,
): ChatStreamClient => {
  /**
   * @param params - Chat completion parameters.
   * @yields Each chunk, as the model writes it.
   */
  async function* stream(
    params: ChatClientParams,
  ): AsyncGenerator<ChatStreamChunk> {
    const model = params.model ?? defaultModel;
    if (!model) {
      throw new Error('model is required');
    }
    const reader = await E(lmsRef).chatStream(harden({ ...params, model }));
    for await (const batch of makeRefIterator(reader)) {
      yield* batch;
    }
  }

  /**
   * @param params - Chat completion parameters.
   * @yields Each chunk's content, skipping chunks with none.
   */
  async function* text(params: ChatClientParams): AsyncGenerator<string> {
    for await (const chunk of stream(params)) {
      const content = chunk.choices[0]?.delta.content;
      if (content) {
        yield content;
      }
    }
  }

  return harden({ stream, text });
};

/**
 * Wraps a remote service reference with raw token-prediction ergonomics.
 *
 * Usage:
 * ```ts
 * const client = makeSampleClient(lmsRef, 'llama3');
 * const result = await client.sample({ prompt: 'Once upon' });
 * ```
 *
 * @param lmsRef - Reference to a service with a `sample` method.
 * @param defaultModel - Default model name used when params do not specify one.
 * @returns A client object with `sample`.
 */
export const makeSampleClient = (
  lmsRef: ERef<SampleService>,
  defaultModel?: string,
): {
  sample: (
    params: Omit<SampleParams, 'model'> & { model?: string },
  ) => Promise<SampleResult>;
} =>
  harden({
    async sample(
      params: Omit<SampleParams, 'model'> & { model?: string },
    ): Promise<SampleResult> {
      const model = params.model ?? defaultModel;
      if (!model) {
        throw new Error('model is required');
      }
      return E(lmsRef).sample(harden({ ...params, model }));
    },
  });

/**
 * Wrap a sample service reference as a {@link LanguageModel}. A stream cannot
 * cross the kernel marshal boundary, so the whole answer is the stream's only
 * chunk. Aborting rejects the stream without the answer, but the service still
 * finishes generating it; `maxTokens` bounds how long that runs. Per-call
 * `options` are ignored.
 *
 * @param args - The arguments.
 * @param args.lmsRef - The sample service.
 * @param args.model - The model to sample from.
 * @param args.maxTokens - A cap on tokens per sample.
 * @returns The language model.
 */
export const makeSampleLanguageModel = ({
  lmsRef,
  model,
  maxTokens,
}: {
  lmsRef: ERef<SampleService>;
  model: string;
  maxTokens?: number;
}): LanguageModel<unknown, { response: string }> => {
  const client = makeSampleClient(lmsRef, model);
  return harden({
    getInfo: async () => ({ model, options: {} }),
    load: async () => undefined,
    unload: async () => undefined,
    sample: async (prompt: string) => {
      const { read, abort } = makeAbortable(
        client.sample({ prompt, ...ifDefined({ max_tokens: maxTokens }) }),
      );
      return harden({
        stream: (async function* () {
          const { text } = await read();
          yield { response: text };
        })(),
        abort,
      });
    },
  });
};
