import {
  LANGUAGE_MODEL_SERVICE_NAME,
  makeKernelLanguageModelService,
} from '@consensys/kernel-language-model-service';
import type {
  ChatParams,
  ChatStreamChunk,
} from '@consensys/kernel-language-model-service';
import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import { waitUntilQuiescent } from '@consensys/kernel-utils';
import { kunser } from '@consensys/ocap-kernel';
import type {
  ClusterConfig,
  Kernel,
  KRef,
  SubclusterServiceFactory,
} from '@consensys/ocap-kernel';
import { describe, expect, it } from 'vitest';

import {
  getBundleSpec,
  makeKernelWithServices,
  makeTestLogger,
} from './utils.ts';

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
 * Make a kernel whose language model service streams from `chatStream`,
 * recording what each instance hosts and releases.
 *
 * @param chatStream - The streaming backend.
 * @param events - Where to record hosting and release.
 * @param hosted - Where to record each hosted reader's kref.
 * @returns The kernel.
 */
const makeKernelWithStreaming = async (
  chatStream: ReturnType<typeof makeBackend>['chatStream'],
  events: string[],
  hosted: KRef[] = [],
): Promise<Kernel> => {
  const { name, factory } = makeKernelLanguageModelService({
    chat: async () => {
      throw new Error('chat not mocked');
    },
    chatStream,
  });
  const recorded: SubclusterServiceFactory = async ({ subclusterId, host }) =>
    factory({
      subclusterId,
      host: {
        ...host,
        handOut: async (make, label) => {
          const reader = await host.handOut(
            (release) =>
              make(async () => {
                await release();
                events.push('released');
              }),
            label,
          );
          hosted.push((reader as { getKref: () => KRef }).getKref());
          events.push(`hosted ${label}`);
          return reader;
        },
      },
    });
  const { logger } = makeTestLogger();
  return makeKernelWithServices(
    await makeSQLKernelDatabase({ dbFilename: ':memory:' }),
    logger,
    [{ name, factory: recorded }],
  );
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
    const kernel = await makeKernelWithStreaming(
      backend.chatStream,
      backend.events,
    );
    const { subclusterId, rootKref } = await kernel.launchSubcluster(config);

    const reads = (await call(kernel, rootKref, 'readAll')) as string[];
    await waitUntilQuiescent(100);

    expect({ text: reads.join(''), events: backend.events }).toStrictEqual({
      text: 'Alice and Bob',
      events: [`hosted chat stream of ${subclusterId}`, 'released'],
    });
  });

  it('aborts the request when the vat leaves its loop early', async () => {
    const backend = makeBackend(['Alice'], { hang: true });
    const kernel = await makeKernelWithStreaming(
      backend.chatStream,
      backend.events,
    );
    const { subclusterId, rootKref } = await kernel.launchSubcluster(config);

    const text = await call(kernel, rootKref, 'readFirstAndClose');
    await waitUntilQuiescent(100);

    expect({ text, events: backend.events }).toStrictEqual({
      text: 'Alice',
      events: [
        `hosted chat stream of ${subclusterId}`,
        'request aborted',
        'released',
      ],
    });
  });

  it('passes an upstream error to the vat', async () => {
    const backend = makeBackend(['Alice'], { fail: 'upstream failed' });
    const kernel = await makeKernelWithStreaming(
      backend.chatStream,
      backend.events,
    );
    const { subclusterId, rootKref } = await kernel.launchSubcluster(config);

    const message = await call(kernel, rootKref, 'readUntilError');
    await waitUntilQuiescent(100);

    expect({ message, events: backend.events }).toStrictEqual({
      message: '[KERNEL:DELIVERY_FAILED] upstream failed',
      events: [`hosted chat stream of ${subclusterId}`, 'released'],
    });
  });

  it('aborts the request and releases the reader when the subcluster is terminated', async () => {
    const backend = makeBackend(['Alice'], { hang: true });
    const hosted: KRef[] = [];
    const kernel = await makeKernelWithStreaming(
      backend.chatStream,
      backend.events,
      hosted,
    );
    const { subclusterId, rootKref } = await kernel.launchSubcluster(config);
    expect(await call(kernel, rootKref, 'readFirstAndKeep')).toBe('Alice');

    await kernel.terminateSubcluster(subclusterId);
    await waitUntilQuiescent(100);

    // The instance's teardown releases the reader, not the reader itself.
    expect(backend.events).toStrictEqual([
      `hosted chat stream of ${subclusterId}`,
      'request aborted',
    ]);
    await expect(
      kernel.queueMessage(hosted[0] as KRef, 'next', []),
    ).rejects.toThrow(/./u);
  });
});
