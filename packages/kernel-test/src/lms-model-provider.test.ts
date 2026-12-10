import {
  LANGUAGE_MODEL_SERVICE_NAME,
  makeKernelLanguageModelService,
} from '@consensys/kernel-language-model-service';
import type {
  ChatResult,
  ChatStreamChunk,
} from '@consensys/kernel-language-model-service';
import { krefOf, kunser } from '@consensys/ocap-kernel';
import type { Kernel, KRef, SlotValue } from '@consensys/ocap-kernel';
import { describe, expect, it } from 'vitest';

import { makeKernelWithServices, makeTestLogger } from './utils.ts';

const chunk = (model: string, content: string): ChatStreamChunk => ({
  id: 'chat-1',
  model,
  choices: [
    { delta: { role: 'assistant', content }, index: 0, finish_reason: null },
  ],
});

/**
 * Run the model-provider vat on a backend that answers with the model asked.
 *
 * @param model - The provider's model parameter.
 * @returns The kernel and the provider's root.
 */
const launch = async (model?: string) => {
  const { name, factory } = makeKernelLanguageModelService({
    chat: async (params) =>
      ({
        id: 'chat-1',
        model: params.model,
        choices: [
          {
            message: { role: 'assistant', content: 'Hello' },
            index: 0,
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }) satisfies ChatResult,
    async *chatStream(params) {
      yield chunk(params.model, 'Hel');
      yield chunk(params.model, 'lo');
    },
    listModels: async () => ['big', 'small'],
  });
  const kernel = await makeKernelWithServices({
    logger: makeTestLogger().logger,
    kernelServices: [{ name, factory }],
  });
  const { rootKref } = await kernel.launchSubcluster({
    bootstrap: 'main',
    services: [LANGUAGE_MODEL_SERVICE_NAME],
    vats: {
      main: {
        bundleSpec: new URL(
          './vats/model-provider-vat.bundle',
          import.meta.url,
        ).toString(),
        parameters: model === undefined ? {} : { model },
      },
    },
  });
  return { kernel, rootKref };
};

const send = async (
  kernel: Kernel,
  target: KRef,
  method: string,
  args: unknown[] = [],
): Promise<unknown> => kunser(await kernel.queueMessage(target, method, args));

/**
 * Read a streamed reply as another kernel's host reads it.
 *
 * @param kernel - The kernel.
 * @param rootKref - The provider's root.
 * @param model - The model to ask for.
 * @returns The model each chunk names, and the reply's text.
 */
const readStream = async (kernel: Kernel, rootKref: KRef, model: string) => {
  const reader = krefOf(
    (await send(kernel, rootKref, 'chatStream', [
      { model, messages: [{ role: 'user', content: 'Hi' }] },
    ])) as SlotValue,
  );
  const chunks: ChatStreamChunk[] = [];
  for (;;) {
    const next = (await send(kernel, reader, 'next')) as IteratorResult<
      ChatStreamChunk[]
    >;
    if (next.done) {
      break;
    }
    chunks.push(...next.value);
  }
  return {
    models: [...new Set(chunks.map((each) => each.model))],
    text: chunks.map((each) => each.choices[0]?.delta.content).join(''),
  };
};

describe('model-provider vat', () => {
  it.each([
    ['the default model as its own', 'mine', 'default', 'mine'],
    ['a named model as named', 'mine', 'other', 'other'],
    [
      'the default model as named, without its own',
      undefined,
      'default',
      'default',
    ],
  ])('asks for %s', async (_title, own, asked, expected) => {
    const { kernel, rootKref } = await launch(own);

    const reply = (await send(kernel, rootKref, 'chat', [
      { model: asked, messages: [{ role: 'user', content: 'Hi' }] },
    ])) as ChatResult;

    expect({
      chat: reply.model,
      stream: await readStream(kernel, rootKref, asked),
    }).toStrictEqual({
      chat: expected,
      stream: { models: [expected], text: 'Hello' },
    });
  });

  it("lists its kernel's models", async () => {
    const { kernel, rootKref } = await launch();

    expect(await send(kernel, rootKref, 'listModels')).toStrictEqual([
      'big',
      'small',
    ]);
  });

  it('refuses to be bootstrapped again', async () => {
    const { kernel, rootKref } = await launch();

    await expect(send(kernel, rootKref, 'bootstrap', [{}, {}])).rejects.toThrow(
      'Already bootstrapped',
    );
  });
});
