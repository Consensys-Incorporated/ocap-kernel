import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import { kslot } from '@consensys/ocap-kernel';
import type {
  KRef,
  ObjectHostFacet,
  SubclusterServiceFactory,
} from '@consensys/ocap-kernel';

import { LANGUAGE_MODEL_SERVICE_NAME } from './constants.ts';
import type {
  ChatParams,
  ChatResult,
  ChatStreamChunk,
  ChatStreamReader,
  SampleParams,
  SampleResult,
} from './types.ts';

export { LANGUAGE_MODEL_SERVICE_NAME } from './constants.ts';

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
 * Start a streaming chat completion and host a reader for it.
 *
 * @param args - The arguments.
 * @param args.chatStream - The backend's streaming chat.
 * @param args.params - The request parameters.
 * @param args.host - The instance's host.
 * @param args.label - The reader's label, for diagnostics.
 * @param args.inFlight - The instance's in-flight requests, which its
 * `destroy` aborts.
 * @param args.isDestroyed - Whether the instance has been destroyed.
 * @returns The reader, for the vat.
 */
const openChatStream = async ({
  chatStream,
  params,
  host,
  label,
  inFlight,
  isDestroyed,
}: {
  chatStream: NonNullable<KernelLanguageModelServiceOptions['chatStream']>;
  params: ChatParams;
  host: ObjectHostFacet;
  label: string;
  inFlight: Set<AbortController>;
  isDestroyed: () => boolean;
}): Promise<ChatStreamReader> => {
  const controller = new AbortController();
  inFlight.add(controller);

  const buffered: ChatStreamChunk[] = [];
  let outcome: { error: unknown } | { done: true } | undefined;
  let closed = false;
  let waiters: (() => void)[] = [];
  const wake = (): void => {
    const woken = waiters;
    waiters = [];
    for (const resolve of woken) {
      resolve();
    }
  };
  const nextWake = async (): Promise<void> =>
    new Promise((resolve) => {
      waiters.push(resolve);
    });

  // Started before the hosting, so the request is under way while it commits.
  // Its errors are kept for `read()`.
  const pump = async (): Promise<void> => {
    try {
      for await (const chunk of chatStream(
        { ...params, stream: true },
        { signal: controller.signal },
      )) {
        buffered.push(chunk);
        wake();
      }
      outcome = { done: true };
    } catch (error) {
      outcome = { error };
    } finally {
      inFlight.delete(controller);
      wake();
    }
  };
  pump().catch(() => undefined);

  let kref: KRef | undefined;
  let released: Promise<void> | undefined;
  const release = async (): Promise<void> => {
    released ??= (async () => {
      controller.abort();
      if (kref !== undefined) {
        await host.release(kref);
      }
    })();
    return released;
  };

  const reader = makeDefaultExo('ChatStreamReader', {
    async read(): Promise<ChatStreamChunk[] | null> {
      for (;;) {
        if (closed) {
          return null;
        }
        if (buffered.length > 0) {
          return harden(buffered.splice(0));
        }
        if (outcome !== undefined) {
          // Released only once the vat has drained it: a release before then
          // would leave its next `read()` unreachable.
          await release();
          if ('error' in outcome) {
            throw outcome.error;
          }
          return null;
        }
        await nextWake();
      }
    },
    async close(): Promise<void> {
      closed = true;
      wake();
      await release();
    },
  });

  try {
    kref = await host.host(reader, label);
  } catch (error) {
    controller.abort();
    throw error;
  }
  if (isDestroyed()) {
    // Hosted before the instance was destroyed, so its teardown has released
    // the reader and aborted the request.
    throw new Error(`"${label}" was hosted after its service was destroyed`);
  }
  return kslot(kref, 'ChatStreamReader') as unknown as ChatStreamReader;
};

/**
 * Makes the language model service for `Kernel.make`'s `kernelServices`:
 * each subcluster that names it gets an instance of its own.
 *
 * `chat` and `sample` return plain hardened data. `chatStream` returns a
 * reader that the instance hosts until the vat drains or closes it, or the
 * subcluster goes, which also aborts its upstream request.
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
        return openChatStream({
          chatStream,
          params,
          host,
          label: `chat stream of ${subclusterId}`,
          inFlight,
          isDestroyed: () => destroyed,
        });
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
