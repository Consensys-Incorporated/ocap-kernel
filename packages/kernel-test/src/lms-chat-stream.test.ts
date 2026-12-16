import { makePromiseKit } from '@endo/promise-kit';
import { LANGUAGE_MODEL_SERVICE_NAME } from '@consensys/kernel-language-model-service';
import type {
  ChatParams,
  ChatStreamChunk,
} from '@consensys/kernel-language-model-service';
import { waitUntilQuiescent } from '@consensys/kernel-utils';
import { kunser } from '@consensys/ocap-kernel';
import type { ClusterConfig, Kernel, KRef } from '@consensys/ocap-kernel';
import { describe, expect, it, vi } from 'vitest';

import { getBundleSpec, makeKernelWithStreaming } from './utils.ts';

// Releases go through the kernel's inbox, a crank after the read that ends
// the stream.
const RELEASE_SETTLE_MS = 100;

const config: ClusterConfig = {
  bootstrap: 'main',
  services: [LANGUAGE_MODEL_SERVICE_NAME],
  vats: { main: { bundleSpec: getBundleSpec('chat-stream-vat') } },
};

const makeChunk = (content: string): ChatStreamChunk => ({
  id: 'chat-1',
  model: 'test',
  choices: [
    { delta: { role: 'assistant', content }, index: 0, finish_reason: null },
  ],
});

/**
 * A streaming backend that yields `contents`, then ends, fails with `fail`,
 * or, with `hang`, waits for its request to abort.
 *
 * @param contents - Each chunk's content.
 * @param options - Options.
 * @param options.hang - Whether to wait for an abort after the chunks.
 * @param options.fail - The message to fail with after the chunks.
 * @returns The backend and what happened to its requests.
 */
const makeBackend = (
  contents: string[],
  { hang = false, fail }: { hang?: boolean; fail?: string } = {},
) => {
  const events: string[] = [];
  const chatStream = async function* (
    _params: ChatParams & { stream: true },
    { signal }: { signal: AbortSignal },
  ): AsyncGenerator<ChatStreamChunk> {
    for (const content of contents) {
      yield harden(makeChunk(content));
    }
    if (fail) {
      throw new Error(fail);
    }
    if (hang) {
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve());
      });
      events.push('request aborted');
      throw new Error('aborted');
    }
  };
  return { chatStream, events };
};

/**
 * @param kernel - The kernel.
 * @param root - The vat root's kref.
 * @param method - The method to call.
 * @returns What it returned.
 */
const call = async (
  kernel: Kernel,
  root: KRef,
  method: string,
): Promise<unknown> => kunser(await kernel.queueMessage(root, method, []));

describe('languageModelService.chatStream', () => {
  it('streams to a vat, which reads it to the end', async () => {
    const backend = makeBackend(['Al', 'ice', ' and ', 'B', 'ob']);
    const { kernel } = await makeKernelWithStreaming(backend);
    const { rootKref } = await kernel.launchSubcluster(config);

    const reads = (await call(kernel, rootKref, 'readAll')) as string[];
    await waitUntilQuiescent(RELEASE_SETTLE_MS);

    expect({ text: reads.join(''), events: backend.events }).toStrictEqual({
      text: 'Alice and Bob',
      events: ['hosted chat stream', 'released'],
    });
  });

  it('aborts the request when the vat leaves its loop early', async () => {
    const backend = makeBackend(['Alice'], { hang: true });
    const { kernel } = await makeKernelWithStreaming(backend);
    const { rootKref } = await kernel.launchSubcluster(config);

    const text = await call(kernel, rootKref, 'readFirstAndClose');
    await waitUntilQuiescent(RELEASE_SETTLE_MS);

    expect({ text, events: backend.events }).toStrictEqual({
      text: 'Alice',
      events: ['hosted chat stream', 'request aborted', 'released'],
    });
  });

  it('delivers every chunk of a request that ends before the reader is handed out', async () => {
    const backend = makeBackend(['Al', 'ice', ' and ', 'B', 'ob']);
    const ended = makePromiseKit<void>();
    const chatStream: typeof backend.chatStream = async function* (
      params,
      options,
    ) {
      yield* backend.chatStream(params, options);
      backend.events.push('upstream ended');
      ended.resolve();
    };
    const { kernel } = await makeKernelWithStreaming(
      { chatStream, events: backend.events },
      { settleAfter: ended.promise },
    );
    const { rootKref } = await kernel.launchSubcluster(config);

    const reads = (await call(kernel, rootKref, 'readAll')) as string[];
    await waitUntilQuiescent(RELEASE_SETTLE_MS);

    expect({ text: reads.join(''), events: backend.events }).toStrictEqual({
      text: 'Alice and Bob',
      events: ['hosted chat stream', 'upstream ended', 'released'],
    });
  });

  it('passes an upstream error to the vat', async () => {
    const backend = makeBackend(['Alice'], { fail: 'upstream failed' });
    const { kernel } = await makeKernelWithStreaming(backend);
    const { rootKref } = await kernel.launchSubcluster(config);

    const message = await call(kernel, rootKref, 'readUntilError');
    await waitUntilQuiescent(RELEASE_SETTLE_MS);

    expect({ message, events: backend.events }).toStrictEqual({
      message: '[KERNEL:DELIVERY_FAILED] upstream failed',
      events: ['hosted chat stream', 'released'],
    });
  });

  it('aborts the request and releases the reader when the vat leaves it alone', async () => {
    const backend = makeBackend(['Alice'], { hang: true });
    const { kernel, hosted } = await makeKernelWithStreaming(backend, {
      readerIdleTimeoutMs: 200,
    });
    const { subclusterId, rootKref } = await kernel.launchSubcluster(config);
    expect(await call(kernel, rootKref, 'readFirstAndKeep')).toBe('Alice');

    // The reader outlives its vat until it times out.
    await kernel.terminateSubcluster(subclusterId);
    await vi.waitFor(
      () =>
        expect(backend.events).toStrictEqual([
          'hosted chat stream',
          'request aborted',
          'released',
        ]),
      { timeout: 2_000 },
    );
    await expect(
      kernel.queueMessage(hosted[0] as KRef, 'next', []),
    ).rejects.toThrow('[KERNEL:');
  });
});
