import { withModel } from '@consensys/kernel-language-model-service';
import type {
  ChatParams,
  ChatResult,
  ChatStreamChunk,
  LanguageModelBackend,
} from '@consensys/kernel-language-model-service';
import { krefOf, kunser } from '@consensys/ocap-kernel';
import type { Kernel, KRef, SlotValue } from '@consensys/ocap-kernel';

/** What the remote backend needs of the kernel. */
export type RemoteBackendKernel = Pick<
  Kernel,
  | 'redeemOcapURL'
  | 'pinObject'
  | 'unpinObject'
  | 'queueMessage'
  | 'releaseResult'
>;

/** A model in another kernel, connected. */
export type RemoteBackend = {
  backend: LanguageModelBackend;
  /** Stop holding the remote model. */
  disconnect: () => Promise<void>;
};

/**
 * Connect to a model in another kernel by its ocap URL: an object with
 * `chat`, `chatStream` and `listModels`, as the model-provider vat hands out.
 * The kernel's host holds it, pinned, until disconnected, and asks it through
 * the kernel.
 *
 * @param options - Options.
 * @param options.kernel - The kernel.
 * @param options.url - The model's ocap URL.
 * @param options.model - The model to ask for a request naming the default;
 * the remote model's own default if omitted.
 * @returns The backend.
 */
export const connectRemoteBackend = async ({
  kernel,
  url,
  model,
}: {
  kernel: RemoteBackendKernel;
  url: string;
  model?: string | undefined;
}): Promise<RemoteBackend> => {
  const remote = await kernel.redeemOcapURL(url);
  // Before the first message, which would otherwise be its last.
  await kernel.pinObject(remote);

  /**
   * Send a message, and release the kernel's hold on its result unless it
   * carries an object the caller goes on to use.
   *
   * @param target - The object to send to.
   * @param method - The method.
   * @param args - Its arguments.
   * @param options - Options.
   * @param options.keep - Keep the hold on the result.
   * @returns The result, and the hold kept on it, if kept.
   */
  const send = async (
    target: KRef,
    method: string,
    args: unknown[],
    { keep = false } = {},
  ): Promise<{ value: unknown; hold: KRef | undefined }> => {
    const result = await kernel.queueMessage(target, method, args);
    const value = kunser(result);
    if (keep) {
      return { value, hold: result.kpid };
    }
    await kernel.releaseResult({ kpid: result.kpid });
    return { value, hold: undefined };
  };

  /**
   * @param params - The request.
   * @param options - Options.
   * @param options.signal - Stops the stream.
   * @yields Each chunk, as the remote model streams it.
   */
  async function* chatStream(
    params: ChatParams,
    { signal }: { signal: AbortSignal },
  ): AsyncGenerator<ChatStreamChunk> {
    // The result holds the reader: kept until the stream is done with.
    const { value, hold } = await send(
      remote,
      'chatStream',
      [withModel(params, model)],
      { keep: true },
    );
    const reader = krefOf(value as SlotValue);
    let done = false;
    try {
      while (!signal.aborted) {
        const next = (await send(reader, 'next', [])).value as IteratorResult<
          ChatStreamChunk[]
        >;
        if (next.done) {
          done = true;
          return;
        }
        yield* next.value;
      }
    } finally {
      if (!done) {
        await send(reader, 'return', []).catch(() => undefined);
      }
      await kernel.releaseResult({ kpid: hold });
    }
  }

  return harden({
    backend: harden({
      chat: async (params) =>
        (await send(remote, 'chat', [withModel(params, model)]))
          .value as ChatResult,
      chatStream,
      listModels: async () =>
        (await send(remote, 'listModels', [])).value as string[],
    }),
    disconnect: async () => kernel.unpinObject(remote),
  });
};
