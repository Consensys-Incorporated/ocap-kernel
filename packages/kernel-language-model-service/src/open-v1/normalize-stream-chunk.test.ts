import { describe, it, expect } from 'vitest';

import { normalizeAssistantStreamDelta } from './normalize-stream-chunk.ts';

describe('normalizeAssistantStreamDelta', () => {
  it.each([
    ['content', { content: 'Hi' }, { role: 'assistant', content: 'Hi' }],
    [
      "Ollama's reasoning",
      { reasoning: 'Hmm' },
      { role: 'assistant', reasoning: 'Hmm' },
    ],
    [
      "vLLM's reasoning_content",
      { reasoning_content: 'Hmm' },
      { role: 'assistant', reasoning: 'Hmm' },
    ],
    [
      'tool calls',
      { tool_calls: [{ index: 0, function: { arguments: '{' } }] },
      {
        role: 'assistant',
        tool_calls: [{ index: 0, function: { arguments: '{' } }],
      },
    ],
    ['nothing', { role: 'assistant' as const }, { role: 'assistant' }],
  ])('keeps %s', (_name, delta, expected) => {
    expect(normalizeAssistantStreamDelta(delta)).toStrictEqual(expected);
  });

  it('refuses a role other than assistant', () => {
    expect(() =>
      normalizeAssistantStreamDelta({ role: 'user' } as never),
    ).toThrow('Expected stream delta role to be "assistant" or omitted');
  });
});
