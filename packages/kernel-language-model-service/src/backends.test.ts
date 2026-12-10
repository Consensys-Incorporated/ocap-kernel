import { describe, it, expect, vi } from 'vitest';

import {
  DEFAULT_MODEL,
  makeLanguageModelSwitch,
  makeOpenV1Backend,
  withModel,
} from './backends.ts';
import type { LanguageModelBackend } from './backends.ts';
import { makeMockOpenV1Fetch } from './test-utils/mock-fetch.ts';
import type { ChatStreamChunk } from './types.ts';

const messages = [{ role: 'user' as const, content: 'Hi' }];

const drain = async (
  stream: AsyncIterable<ChatStreamChunk>,
): Promise<string> => {
  let text = '';
  for await (const { choices } of stream) {
    text += choices[0]?.delta.content ?? '';
  }
  return text;
};

describe('makeLanguageModelSwitch', () => {
  it('refuses while no backend is set', async () => {
    const { backend } = makeLanguageModelSwitch();

    await expect(backend.chat({ model: 'm', messages })).rejects.toThrow(
      'No language model is configured',
    );
  });

  it('asks the backend set last', async () => {
    const { backend, set } = makeLanguageModelSwitch();
    const first: LanguageModelBackend = {
      chat: vi.fn(),
      listModels: async () => ['first'],
    };
    const second: LanguageModelBackend = {
      chat: vi.fn(),
      listModels: async () => ['second'],
    };

    set(first);
    const before = await backend.listModels();
    set(second);

    expect({ before, after: await backend.listModels() }).toStrictEqual({
      before: ['first'],
      after: ['second'],
    });
  });

  it.each([
    ['stream', 'streaming chat not supported by this backend'],
    ['list models', 'listing models not supported by this backend'],
  ])('refuses to %s for a backend that cannot', async (what, message) => {
    const { backend, set } = makeLanguageModelSwitch();
    set({ chat: vi.fn() });

    const attempt = async (): Promise<unknown> =>
      what === 'stream'
        ? backend.chatStream(
            { model: 'm', messages, stream: true },
            { signal: new AbortController().signal },
          )
        : backend.listModels();

    await expect(attempt()).rejects.toThrow(message);
  });
});

describe('withModel', () => {
  it.each([
    [DEFAULT_MODEL, 'chosen', 'chosen'],
    ['named', 'chosen', 'named'],
    [DEFAULT_MODEL, undefined, DEFAULT_MODEL],
  ])('makes %s with %s ask for %s', (asked, configured, expected) => {
    expect(withModel({ model: asked, messages }, configured).model).toBe(
      expected,
    );
  });
});

describe('makeOpenV1Backend', () => {
  it('asks for its model when a request names the default', async () => {
    const fetchFn = vi.fn(makeMockOpenV1Fetch(['Hello']));
    const backend = makeOpenV1Backend({
      fetchFn,
      baseUrl: 'http://localhost:11434',
      model: 'llama3.2',
    });

    await backend.chat({ model: DEFAULT_MODEL, messages });

    const [, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string).model).toBe('llama3.2');
  });

  it('streams from the server', async () => {
    const backend = makeOpenV1Backend({
      fetchFn: makeMockOpenV1Fetch([['Hel', 'lo']]),
      baseUrl: 'http://localhost:11434',
    });

    const { chatStream } = backend;
    if (chatStream === undefined) {
      throw new Error('The backend does not stream');
    }

    expect(
      await drain(
        chatStream(
          { model: 'm', messages, stream: true },
          { signal: new AbortController().signal },
        ),
      ),
    ).toBe('Hello');
  });
});
