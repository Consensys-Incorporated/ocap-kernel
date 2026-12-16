import { describe, it, expect, vi } from 'vitest';

import {
  makeChatClient,
  makeChatStreamClient,
  makeSampleClient,
  makeSampleLanguageModel,
} from './client.ts';
import type { ChatResult, ChatStreamChunk, SampleResult } from './types.ts';

const MODEL = 'glm-4.7-flash';

vi.mock('@endo/eventual-send', () => ({
  E: vi.fn((obj: unknown) => obj),
}));

const makeChatResult = (): ChatResult => ({
  id: 'chat-1',
  model: MODEL,
  choices: [
    {
      message: { role: 'assistant', content: 'hello' },
      index: 0,
      finish_reason: 'stop',
    },
  ],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
});

const makeSampleResult = (): SampleResult => ({ text: 'hi there' });

const readAll = async <Chunk>(
  stream: AsyncIterable<Chunk>,
): Promise<Chunk[]> => {
  const chunks: Chunk[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return chunks;
};

describe('makeChatClient', () => {
  it('calls chat on the lmsRef with merged model', async () => {
    const chatResult = makeChatResult();
    const lmsRef = { chat: vi.fn().mockResolvedValue(chatResult) };

    const client = makeChatClient(lmsRef, MODEL);
    const result = await client.chat.completions.create({
      messages: [{ role: 'user', content: 'hello' }],
    });

    expect(lmsRef.chat).toHaveBeenCalledWith(
      expect.objectContaining({
        model: MODEL,
        messages: [{ role: 'user', content: 'hello' }],
      }),
    );
    expect(result).toStrictEqual(chatResult);
  });

  it('params.model overrides defaultModel', async () => {
    const lmsRef = { chat: vi.fn().mockResolvedValue(makeChatResult()) };
    const client = makeChatClient(lmsRef, 'gpt-3.5');

    await client.chat.completions.create({
      messages: [{ role: 'user', content: 'hi' }],
      model: MODEL,
    });

    expect(lmsRef.chat).toHaveBeenCalledWith(
      expect.objectContaining({ model: MODEL }),
    );
  });

  it('throws when no model is available', async () => {
    const lmsRef = { chat: vi.fn() };
    const client = makeChatClient(lmsRef);

    await expect(
      client.chat.completions.create({
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toThrow('model is required');
  });
});

describe('makeSampleClient', () => {
  it('calls sample on the lmsRef with merged model', async () => {
    const rawResult = makeSampleResult();
    const lmsRef = { sample: vi.fn().mockResolvedValue(rawResult) };

    const client = makeSampleClient(lmsRef, 'llama3');
    const result = await client.sample({ prompt: 'Once upon' });

    expect(lmsRef.sample).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'llama3', prompt: 'Once upon' }),
    );
    expect(result).toStrictEqual(rawResult);
  });

  it('params.model overrides defaultModel', async () => {
    const lmsRef = {
      sample: vi.fn().mockResolvedValue(makeSampleResult()),
    };
    const client = makeSampleClient(lmsRef, 'llama3');

    await client.sample({ prompt: 'hi', model: 'mistral' });

    expect(lmsRef.sample).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'mistral' }),
    );
  });

  it('throws when no model is available', async () => {
    const lmsRef = { sample: vi.fn() };
    const client = makeSampleClient(lmsRef);

    await expect(client.sample({ prompt: 'hi' })).rejects.toThrow(
      'model is required',
    );
  });
});

describe('makeSampleLanguageModel', () => {
  it('reports the model', async () => {
    const lmsRef = { sample: vi.fn() };
    const languageModel = makeSampleLanguageModel({ lmsRef, model: 'llama3' });

    expect(await languageModel.getInfo()).toStrictEqual({
      model: 'llama3',
      options: {},
    });
  });

  it('streams the sampled text as one chunk', async () => {
    const lmsRef = { sample: vi.fn().mockResolvedValue(makeSampleResult()) };
    const languageModel = makeSampleLanguageModel({
      lmsRef,
      model: 'llama3',
      maxTokens: 7,
    });

    const { stream } = await languageModel.sample('Once upon');
    const chunks = await readAll(stream);

    expect(lmsRef.sample).toHaveBeenCalledWith({
      model: 'llama3',
      prompt: 'Once upon',
      max_tokens: 7,
    });
    expect(chunks).toStrictEqual([{ response: 'hi there' }]);
  });

  it('omits an unset token cap', async () => {
    const lmsRef = { sample: vi.fn().mockResolvedValue(makeSampleResult()) };
    const languageModel = makeSampleLanguageModel({ lmsRef, model: 'llama3' });

    await languageModel.sample('Once upon');

    // toHaveBeenCalledWith ignores keys whose value is undefined.
    expect(lmsRef.sample.mock.calls).toStrictEqual([
      [{ model: 'llama3', prompt: 'Once upon' }],
    ]);
  });

  it('rejects the stream without the answer when aborted', async () => {
    const lmsRef = { sample: vi.fn().mockResolvedValue(makeSampleResult()) };
    const languageModel = makeSampleLanguageModel({ lmsRef, model: 'llama3' });

    const { stream, abort } = await languageModel.sample('Once upon');
    await abort();

    await expect(readAll(stream)).rejects.toThrow('Operation aborted.');
  });

  it('rejects the stream when the service rejects', async () => {
    const lmsRef = { sample: vi.fn().mockRejectedValue(new Error('boom')) };
    const languageModel = makeSampleLanguageModel({ lmsRef, model: 'llama3' });

    const { stream } = await languageModel.sample('Once upon');

    await expect(readAll(stream)).rejects.toThrow('boom');
  });
});

const makeChunk = (content?: string): ChatStreamChunk => ({
  id: 'chat-1',
  model: MODEL,
  choices: [
    {
      delta: {
        role: 'assistant',
        ...(content === undefined ? {} : { content }),
      },
      index: 0,
      finish_reason: null,
    },
  ],
});

/**
 * A reader that answers `next()` with each of `batches`, then `done`.
 *
 * @param batches - The batches to answer with.
 * @returns The reader.
 */
const makeReader = (batches: ChatStreamChunk[][]) => {
  const queue = [...batches];
  return {
    next: vi.fn(async () => {
      const value = queue.shift();
      return value
        ? { done: false as const, value }
        : { done: true as const, value: undefined };
    }),
    return: vi.fn(async () => ({ done: true as const, value: undefined })),
    // Not called: here for the reader's type.
    throw: vi.fn(async () => ({ done: true as const, value: undefined })),
  };
};

describe('makeChatStreamClient', () => {
  const messages = [{ role: 'user' as const, content: 'plan' }];

  it.each([
    ['the default', MODEL, undefined, MODEL],
    ['the request', undefined, 'other', 'other'],
    ['the request over the default', MODEL, 'other', 'other'],
  ])(
    'opens the stream with the model of %s',
    async (_case, defaultModel, model, expected) => {
      const lmsRef = { chatStream: vi.fn(async () => makeReader([])) };
      const client = makeChatStreamClient(lmsRef, defaultModel);

      await readAll(client.stream({ messages, ...(model && { model }) }));

      expect(lmsRef.chatStream).toHaveBeenCalledWith({
        messages,
        model: expected,
      });
    },
  );

  it('yields every chunk of every batch, in order', async () => {
    const reader = makeReader([
      [makeChunk('Al'), makeChunk('ice')],
      [makeChunk(' and Bob')],
    ]);
    const client = makeChatStreamClient(
      { chatStream: async () => reader },
      MODEL,
    );

    expect(await readAll(client.stream({ messages }))).toStrictEqual([
      makeChunk('Al'),
      makeChunk('ice'),
      makeChunk(' and Bob'),
    ]);
  });

  it('text yields each content, skipping chunks with none', async () => {
    const reader = makeReader([
      [makeChunk(), makeChunk('Al')],
      [makeChunk('ice')],
    ]);
    const client = makeChatStreamClient(
      { chatStream: async () => reader },
      MODEL,
    );

    expect(await readAll(client.text({ messages }))).toStrictEqual([
      'Al',
      'ice',
    ]);
  });

  it('returns the reader when the loop is left early', async () => {
    const reader = makeReader([[makeChunk('Al'), makeChunk('ice')]]);
    const client = makeChatStreamClient(
      { chatStream: async () => reader },
      MODEL,
    );

    const read: string[] = [];
    for await (const text of client.text({ messages })) {
      read.push(text);
      break;
    }

    expect({ read, returned: reader.return.mock.calls.length }).toStrictEqual({
      read: ['Al'],
      returned: 1,
    });
  });

  it('rejects without a model', async () => {
    const lmsRef = { chatStream: vi.fn() };

    await expect(
      readAll(makeChatStreamClient(lmsRef).stream({ messages })),
    ).rejects.toThrow('model is required');
    expect(lmsRef.chatStream).not.toHaveBeenCalled();
  });
});
