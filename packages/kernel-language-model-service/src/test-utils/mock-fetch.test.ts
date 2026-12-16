import { describe, expect, it } from 'vitest';

import { OpenV1BaseService } from '../open-v1/base.ts';
import type { ChatParams } from '../types.ts';
import { makeMockOpenV1Fetch } from './mock-fetch.ts';

const params = {
  model: 'test-model',
  messages: [{ role: 'user', content: 'hi' }],
} satisfies ChatParams;

const makeService = (responses: (string | string[])[]): OpenV1BaseService =>
  new OpenV1BaseService(makeMockOpenV1Fetch(responses), 'http://localhost');

describe('makeMockOpenV1Fetch', () => {
  it('answers each request with the next response, then with empty content', async () => {
    const service = makeService(['one', ['Al', 'ice']]);
    const contents = [];
    for (let i = 0; i < 3; i++) {
      const result = await service.chat(params);
      contents.push(result.choices[0]?.message.content);
    }
    expect(contents).toStrictEqual(['one', 'Alice', '']);
  });

  it('streams one event per chunk, then a final stop event', async () => {
    const service = makeService([['Al', 'ice'], 'whole']);
    const streams = [];
    for (let i = 0; i < 2; i++) {
      const chunks = [];
      for await (const chunk of service.chat({ ...params, stream: true })) {
        chunks.push(chunk);
      }
      streams.push(chunks);
    }
    const makeChunk = (id: string, content?: string): object => ({
      id,
      model: 'test-model',
      choices: [
        {
          delta: {
            role: 'assistant',
            ...(content === undefined ? {} : { content }),
          },
          index: 0,
          finish_reason: content === undefined ? 'stop' : null,
        },
      ],
    });
    expect(streams).toStrictEqual([
      [
        makeChunk('chat-1', 'Al'),
        makeChunk('chat-1', 'ice'),
        makeChunk('chat-1'),
      ],
      [makeChunk('chat-2', 'whole'), makeChunk('chat-2')],
    ]);
  });
});
