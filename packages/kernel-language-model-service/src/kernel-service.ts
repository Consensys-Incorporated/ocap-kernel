import {
  makeBatchingIterator,
  makeIteratorRef,
} from '@consensys/kernel-utils/iterators';
import type { BatchingIterator } from '@consensys/kernel-utils/iterators';
import type { SubclusterServiceFactory } from '@consensys/ocap-kernel';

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
 * Makes the language model service for `Kernel.make`'s `kernelServices`:
 * each subcluster that names it gets an instance of its own.
 *
 * `chat` and `sample` return plain hardened data. `chatStream` returns a
 * {@link ChatStreamReader} that the instance hosts until the vat drains or
 * returns it, or the subcluster goes, which also aborts its upstream request.
 *
 * @param options - The backend functions.
 * @param options.chat - Performs a chat completion request.
 * @param options.chatStream - Performs a streaming chat completion request.
 * @param options.sample - Performs a raw token-prediction request.
 * @returns The service's registration.
 */
export const makeKernelLanguageModelService = ({
  chat,
  chatStream,
  sample,
}: KernelLanguageModelServiceOptions): {
  name: string;
  factory: SubclusterServiceFactory;
} => {
  const factory: SubclusterServiceFactory = ({ subclusterId, host }) => {
    const inFlight = new Set<AbortController>();
    let destroyed = false;
    const openChatStream = async (
      backend: NonNullable<KernelLanguageModelServiceOptions['chatStream']>,
      params: ChatParams,
    ): Promise<ChatStreamReader> => {
      const controller = new AbortController();
      inFlight.add(controller);
      let batches: BatchingIterator<ChatStreamChunk> | undefined;
      try {
        return (await host.handOut((release) => {
          // The request starts here, so it is under way while the hosting
          // commits.
          batches = makeBatchingIterator(
            backend({ ...params, stream: true }, { signal: controller.signal }),
            {
              // Once the vat has drained, failed or returned the reader: a
              // release before then would leave its next `next()` unreachable.
              onEnd: async () => {
                controller.abort();
                inFlight.delete(controller);
                await release();
              },
            },
          );
          return makeIteratorRef(batches);
        }, `chat stream of ${subclusterId}`)) as ChatStreamReader;
      } catch (error) {
        await batches?.return?.();
        throw error;
      }
    };

    const service = harden({
      async chat(params: ChatParams): Promise<ChatResult> {
        assertNotStreaming('chat', params);
        return harden(await chat(params as ChatParams & { stream?: never }));
      },
      async chatStream(params: ChatParams): Promise<ChatStreamReader> {
        if (!chatStream) {
          throw new Error('streaming chat not supported by this backend');
        }
        if (destroyed) {
          throw new Error(`languageModelService of ${subclusterId} is gone`);
        }
        return openChatStream(chatStream, params);
      },
      async sample(params: SampleParams): Promise<SampleResult> {
        if (!sample) {
          throw new Error('raw sampling not supported by this backend');
        }
        assertNotStreaming('sample', params);
        return harden(await sample(params));
      },
    });
    return {
      service,
      destroy: () => {
        destroyed = true;
        for (const controller of inFlight) {
          controller.abort();
        }
      },
    };
  };
  return harden({ name: LANGUAGE_MODEL_SERVICE_NAME, factory });
};
