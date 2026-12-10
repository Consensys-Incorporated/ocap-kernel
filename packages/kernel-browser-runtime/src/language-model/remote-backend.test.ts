import type { ChatStreamChunk } from '@consensys/kernel-language-model-service';

import { describe, it, expect } from 'vitest';

import { connectRemoteBackend } from './remote-backend.ts';
import { makeRemoteKernel } from '../../test/remote-kernel.ts';

const messages = [{ role: 'user' as const, content: 'Hi' }];

const chunk = (content: string): ChatStreamChunk => ({
  id: 'c',
  model: 'm',
  choices: [
    { index: 0, finish_reason: null, delta: { role: 'assistant', content } },
  ],
});

const stream = (
  backend: Awaited<ReturnType<typeof connectRemoteBackend>>['backend'],
): AsyncIterable<ChatStreamChunk> => {
  const { chatStream } = backend;
  if (chatStream === undefined) {
    throw new Error('The backend does not stream');
  }
  return chatStream(
    { model: 'm', messages, stream: true },
    { signal: new AbortController().signal },
  );
};

describe('connectRemoteBackend', () => {
  it('pins the remote model, lists its models, and unpins it on disconnect', async () => {
    const { kernel, calls } = makeRemoteKernel();

    const { backend, disconnect } = await connectRemoteBackend({
      kernel: kernel as never,
      url: 'ocap:model',
    });
    const models = await backend.listModels?.();
    await disconnect();

    expect({ models, calls }).toStrictEqual({
      models: ['remote-model'],
      calls: ['pin ko1', 'ko1.listModels', 'release kp1', 'unpin ko1'],
    });
  });

  it('streams from the remote reader, keeping the hold on it until done', async () => {
    const { kernel, calls } = makeRemoteKernel([[chunk('Hel')], [chunk('lo')]]);
    const { backend } = await connectRemoteBackend({
      kernel: kernel as never,
      url: 'ocap:model',
    });

    let text = '';
    for await (const { choices } of stream(backend)) {
      text += choices[0]?.delta.content ?? '';
    }

    expect({ text, calls: calls.slice(1) }).toStrictEqual({
      text: 'Hello',
      calls: [
        'ko1.chatStream',
        'ko2.next',
        'release kp2',
        'ko2.next',
        'release kp3',
        'ko2.next',
        'release kp4',
        'release kp1',
      ],
    });
  });

  it('returns the remote reader when the stream stops early', async () => {
    const { kernel, calls } = makeRemoteKernel([[chunk('Hel')], [chunk('lo')]]);
    const { backend } = await connectRemoteBackend({
      kernel: kernel as never,
      url: 'ocap:model',
    });

    // oxlint-disable-next-line typescript/no-unused-vars
    for await (const _ of stream(backend)) {
      break;
    }

    expect(calls.slice(-3)).toStrictEqual([
      'ko2.return',
      'release kp3',
      'release kp1',
    ]);
  });

  it('asks for its model when a request names the default', async () => {
    const { kernel } = makeRemoteKernel();
    const { backend } = await connectRemoteBackend({
      kernel: kernel as never,
      url: 'ocap:model',
      model: 'chosen',
    });

    await backend.chat({ model: 'default', messages });

    expect(kernel.queueMessage).toHaveBeenCalledWith('ko1', 'chat', [
      { model: 'chosen', messages },
    ]);
  });
});
