import { assert } from '@metamask/superstruct';

import type { ChatParams, ChatResult, ChatStreamChunk } from '../types.ts';
import { normalizeStreamChunk } from './normalize-stream-chunk.ts';
import type { ChatStreamChunkWire } from './normalize-stream-chunk.ts';
import { checkResponseOk, readAndCheckResponse } from './response-json.ts';
import {
  stripChatResultJson,
  stripChatStreamChunkJson,
  stripListModelsResponseJson,
} from './strip-open-v1-json.ts';
import {
  ChatParamsStruct,
  ChatResultStruct,
  ChatStreamChunkStruct,
  ListModelsResponseStruct,
} from './types.ts';

/**
 * Base service for any Open /v1-compatible HTTP endpoint.
 *
 * Accepts an injected `fetch` endowment so it runs safely under lockdown.
 * Pass `stream: true` in params for SSE streaming; omit for a single JSON response.
 */
export class OpenV1BaseService {
  readonly #fetch: typeof globalThis.fetch;

  readonly #baseUrl: string;

  readonly #apiKey: string | undefined;

  /**
   * @param fetchFn - The fetch implementation to use for HTTP requests.
   * @param baseUrl - Base URL of the API (e.g. `'https://api.openai.com'`).
   * @param apiKey - Optional API key sent as a Bearer token.
   */
  constructor(
    fetchFn: typeof globalThis.fetch,
    baseUrl: string,
    apiKey?: string,
  ) {
    this.#fetch = fetchFn;
    this.#baseUrl = baseUrl;
    this.#apiKey = apiKey;
    harden(this);
  }

  /**
   * Performs a chat completion request against `/v1/chat/completions`.
   *
   * When `params.stream` is `true`, returns an async iterable of
   * {@link ChatStreamChunk}s, one per SSE event.
   * When `params.stream` is `false` or omitted, awaits and returns the full
   * {@link ChatResult}.
   *
   * @param params - The chat parameters.
   * @param options - Options for a streaming request.
   * @param options.signal - Aborts the request, ending the stream with its
   * error.
   * @returns An async iterable of stream chunks when `stream: true`.
   */
  chat(
    params: ChatParams & { stream: true },
    options?: { signal?: AbortSignal },
  ): AsyncIterable<ChatStreamChunk>;

  /**
   * @param params - The chat parameters.
   * @returns A promise resolving to the full chat result.
   */
  chat(params: ChatParams & { stream?: false }): Promise<ChatResult>;

  /**
   * @param params - The chat parameters.
   * @param options - Options for a streaming request.
   * @param options.signal - Aborts a streaming request.
   * @returns An async iterable or promise depending on `params.stream`.
   */
  chat(
    params: ChatParams,
    options: { signal?: AbortSignal } = {},
  ): AsyncIterable<ChatStreamChunk> | Promise<ChatResult> {
    assert(params, ChatParamsStruct);
    if (params.stream === true) {
      return this.#streamingChat(params, options.signal);
    }
    return this.#nonStreamingChat(params);
  }

  /**
   * @param params - The chat parameters.
   * @returns A promise resolving to the full chat result.
   */
  async #nonStreamingChat(params: ChatParams): Promise<ChatResult> {
    const response = await this.#fetch(`${this.#baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: this.#makeHeaders(),
      body: JSON.stringify({ ...params, stream: false }),
    });
    const body = await readAndCheckResponse(response);
    const json: unknown = JSON.parse(body);
    const stripped = stripChatResultJson(json);
    assert(stripped, ChatResultStruct);
    return harden(stripped as ChatResult);
  }

  /**
   * @param params - The chat parameters.
   * @param signal - Aborts the request.
   * @yields One {@link ChatStreamChunk} per SSE event until `[DONE]`.
   */
  async *#streamingChat(
    params: ChatParams,
    signal: AbortSignal | undefined,
  ): AsyncGenerator<ChatStreamChunk> {
    const response = await this.#fetch(`${this.#baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: this.#makeHeaders(),
      body: JSON.stringify({ ...params, stream: true }),
      ...(signal && { signal }),
    });
    await checkResponseOk(response);
    if (!response.body) {
      throw new Error('No response body for streaming');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (value) {
          buffer += decoder.decode(value, { stream: !done });
        }
        let newlineIdx: number;
        while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newlineIdx).trimEnd();
          buffer = buffer.slice(newlineIdx + 1);
          if (line.startsWith('data: ')) {
            const data = line.slice(6);
            if (data === '[DONE]') {
              return;
            }
            if (!data) {
              continue;
            }
            try {
              const json: unknown = JSON.parse(data);
              const stripped = stripChatStreamChunkJson(json);
              assert(stripped, ChatStreamChunkStruct);
              yield harden(
                normalizeStreamChunk(stripped as ChatStreamChunkWire),
              );
            } catch (cause: unknown) {
              throw new Error(`Error parsing JSON: ${data}`, { cause });
            }
          }
        }
        if (done) {
          break;
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  /**
   * Lists models available at the `/v1/models` endpoint.
   *
   * @returns A promise resolving to an array of model ID strings.
   */
  async listModels(): Promise<string[]> {
    const response = await this.#fetch(`${this.#baseUrl}/v1/models`, {
      headers: this.#makeHeaders(),
    });
    const body = await readAndCheckResponse(response);
    const json: unknown = JSON.parse(body);
    const stripped = stripListModelsResponseJson(json);
    assert(stripped, ListModelsResponseStruct);
    const { data } = stripped as { data: { id: string }[] };
    return harden(data.map((model) => model.id));
  }

  /**
   * @returns Headers for the request, including Authorization if an API key is set.
   */
  #makeHeaders(): Record<string, string> {
    return harden({
      'Content-Type': 'application/json',
      ...(this.#apiKey ? { Authorization: `Bearer ${this.#apiKey}` } : {}),
    });
  }
}
