import {
  makeBatchingIterator,
  makeIteratorRef,
} from '@consensys/kernel-utils/iterators';
import type { BatchingIterator } from '@consensys/kernel-utils/iterators';
import type {
  KernelObjectHost,
  KernelServiceRegistration,
} from '@consensys/ocap-kernel';

import type {
  ChatParams,
  ChatResult,
  ChatStreamChunk,
  ChatStreamReader,
  SampleParams,
  SampleResult,
} from './types.ts';

/**
 * Canonical service name for the language model service in `ClusterConfig.services`.
 */
export const LANGUAGE_MODEL_SERVICE_NAME = 'languageModelService';

/**
 * How long a chat stream's reader waits for its vat's next `next()` before it
 * aborts the request and releases itself, by default.
 */
export const DEFAULT_READER_IDLE_TIMEOUT_MS = 60_000;

/**
 * Backend functions wrapped by {@link makeKernelLanguageModelService}.
 */
export type KernelLanguageModelServiceOptions = {
  /** Performs a chat completion request. */
  chat: (params: ChatParams & { stream?: true & false }) => Promise<ChatResult>;
  /**
   * Performs a streaming chat completion request, which stops when `signal`
   * aborts. If omitted, `service.chatStream()` throws "streaming chat not
   * supported by this backend".
   */
  chatStream?: (
    params: ChatParams & { stream: true },
    options: { signal: AbortSignal },
  ) => AsyncIterable<ChatStreamChunk>;
  /**
   * Performs a raw token-prediction request. If omitted, `service.sample()`
   * throws "raw sampling not supported by this backend".
   */
  sample?: (params: SampleParams) => Promise<SampleResult>;
  /**
   * What hosts each chat stream's reader for the vat that reads it, from
   * `kernel.makeKernelObjectHost(LANGUAGE_MODEL_SERVICE_NAME)`. Required with
   * `chatStream`.
   */
  host?: KernelObjectHost;
  /**
   * How long a reader waits for its vat's next `next()` before it aborts the
   * request and releases itself. Defaults to
   * {@link DEFAULT_READER_IDLE_TIMEOUT_MS}.
   */
  readerIdleTimeoutMs?: number;
};

/**
 * Throw if a request asks for a stream: `chat` and `sample` return a whole
 * result. Use `chatStream` for a stream.
 *
 * @param method - The service method, for the error message.
 * @param params - The request parameters.
 */
const assertNotStreaming = (method: string, params: object): void => {
  if ((params as { stream?: unknown }).stream === true) {
    throw new Error(
      `languageModelService.${method} does not support stream: true`,
    );
  }
};

/**
 * End `batches` once its consumer has left it alone for `timeoutMs`: a vat
 * that stops reading, or is gone, would otherwise hold its request open and
 * its reader hosted until the kernel stops. The wait inside a `next()` does
 * not count, since a model may be slow to answer.
 *
 * @param batches - The reader's iterator.
 * @param timeoutMs - How long the consumer may leave it alone.
 * @returns The iterator, and a function that stops the timer.
 */
const endWhenIdle = <Item>(
  batches: BatchingIterator<Item>,
  timeoutMs: number,
): { batches: BatchingIterator<Item>; stopTimer: () => void } => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stopTimer = (): void => clearTimeout(timer);
  const startTimer = (): void => {
    stopTimer();
    timer = setTimeout(() => {
      // `return()` runs `onEnd`, which aborts the request and releases.
      batches.return().catch(() => undefined);
    }, timeoutMs);
  };
  startTimer();
  // A vat may have more than one `next()` waiting at once.
  let waiting = 0;
  const watched: BatchingIterator<Item> = harden({
    async next() {
      stopTimer();
      waiting += 1;
      let result;
      try {
        result = await batches.next();
      } finally {
        waiting -= 1;
      }
      if (!result.done && waiting === 0) {
        startTimer();
      }
      return result;
    },
    async return() {
      stopTimer();
      return batches.return();
    },
    async throw() {
      stopTimer();
      return batches.throw();
    },
    [Symbol.asyncIterator]: () => watched,
  });
  return { batches: watched, stopTimer };
};

/**
 * Wraps backend functions into a flat kernel service object. Use the returned
 * `{ name, service }` with `kernel.registerKernelServiceObject(name, service)`.
 *
 * `chat` and `sample` return plain hardened data. `chatStream` returns a
 * {@link ChatStreamReader} that `host` hosts until the vat drains or returns
 * it, or leaves it alone for `readerIdleTimeoutMs`; each of those also aborts
 * its upstream request.
 *
 * @param options - The backend functions.
 * @param options.chat - Performs a chat completion request.
 * @param options.chatStream - Performs a streaming chat completion request.
 * @param options.sample - Performs a raw token-prediction request.
 * @param options.host - Hosts each chat stream's reader.
 * @param options.readerIdleTimeoutMs - How long a reader waits for its vat.
 * @returns An object with `name` and `service` fields for use with the kernel.
 */
export const makeKernelLanguageModelService = ({
  chat,
  chatStream: streamChat,
  sample,
  host,
  readerIdleTimeoutMs = DEFAULT_READER_IDLE_TIMEOUT_MS,
}: KernelLanguageModelServiceOptions): { name: string; service: object } => {
  if (streamChat && !host) {
    throw new Error('languageModelService needs a host to stream chat');
  }
  const service = harden({
    async chat(params: ChatParams): Promise<ChatResult> {
      assertNotStreaming('chat', params);
      return harden(await chat(params as ChatParams & { stream?: never }));
    },
    async chatStream(params: ChatParams): Promise<ChatStreamReader> {
      if (!streamChat || !host) {
        throw new Error('streaming chat not supported by this backend');
      }
      const controller = new AbortController();
      let stopTimer: (() => void) | undefined;
      try {
        return await host.handOut((release) => {
          // The request starts here, so it is under way while the hosting
          // commits.
          const watched = endWhenIdle(
            makeBatchingIterator(
              streamChat(
                { ...params, stream: true },
                { signal: controller.signal },
              ),
              {
                // Release only once the vat is finished with the reader: an
                // earlier release would strand its next `next()`.
                onEnd: async () => {
                  stopTimer?.();
                  controller.abort();
                  await release();
                },
              },
            ),
            readerIdleTimeoutMs,
          );
          stopTimer = watched.stopTimer;
          // The exo's `return` takes a value, which the reader's type leaves
          // out: a vat's `return()` passes none.
          return makeIteratorRef(
            watched.batches,
          ) as unknown as ChatStreamReader;
        }, 'chat stream');
      } catch (error) {
        // Not hosted: nothing reads it.
        stopTimer?.();
        controller.abort();
        throw error;
      }
    },
    async sample(params: SampleParams): Promise<SampleResult> {
      if (!sample) {
        throw new Error('raw sampling not supported by this backend');
      }
      assertNotStreaming('sample', params);
      return harden(await sample(params));
    },
  });
  return harden({ name: LANGUAGE_MODEL_SERVICE_NAME, service });
};

/**
 * Makes the language model service's registration for `Kernel.make`'s
 * `kernelServices`, which gives it a host for its chat streams.
 *
 * @param options - The backend functions, as for
 * {@link makeKernelLanguageModelService}, less the host.
 * @returns The service's registration.
 */
export const makeKernelLanguageModelServiceRegistration = (
  options: Omit<KernelLanguageModelServiceOptions, 'host'>,
): KernelServiceRegistration =>
  harden({
    name: LANGUAGE_MODEL_SERVICE_NAME,
    makeService: (host: KernelObjectHost) =>
      makeKernelLanguageModelService({ ...options, host }).service,
  });
