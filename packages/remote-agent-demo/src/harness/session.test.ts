import type {
  ChatMessage,
  ChatResult,
} from '@consensys/kernel-language-model-service';
import { describe, it, expect, vi } from 'vitest';

import { makeAgentSession } from './session.ts';
import type { BoundChat } from './session.ts';
import type { AgentEvent, AgentTool } from './types.ts';

/**
 * @param message - The assistant's reply.
 * @returns A chat result carrying it.
 */
const reply = (message: Omit<ChatMessage & { role: 'assistant' }, 'role'>) =>
  ({
    id: 'r',
    model: 'm',
    choices: [
      {
        message: { role: 'assistant', ...message },
        index: 0,
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  }) as ChatResult;

const toolCall = (id: string, name: string, args: object) => ({
  id,
  type: 'function' as const,
  function: { name, arguments: JSON.stringify(args) },
});

/**
 * @param replies - What the model replies, in order.
 * @returns A chat that replies so, recording each request's messages.
 */
const makeChat = (replies: ChatResult[]) => {
  const requests: ChatMessage[][] = [];
  const chat: BoundChat = vi.fn(async ({ messages }) => {
    requests.push(messages);
    const next = replies.shift();
    if (!next) {
      throw new Error('no more replies');
    }
    return next;
  });
  return { chat, requests };
};

const echo: AgentTool = {
  name: 'echo',
  description: 'Echo',
  parameters: { text: { type: 'string', description: 'Text' } },
  run: async ({ text }) => `echo: ${String(text)}`,
};

const failing: AgentTool = {
  name: 'fail',
  description: 'Fail',
  parameters: {},
  run: async () => {
    throw new Error('nope');
  },
};

const record = () => {
  const events: AgentEvent[] = [];
  return { events, emit: (event: AgentEvent) => events.push(event) };
};

describe('makeAgentSession', () => {
  it('runs tool calls until the model replies without any', async () => {
    const { chat } = makeChat([
      reply({
        content: null,
        tool_calls: [toolCall('c1', 'echo', { text: 'hi' })],
      }),
      reply({ content: 'Done.' }),
    ]);
    const { events, emit } = record();

    await makeAgentSession({ chat, tools: [echo] }).turn('Say hi', emit);

    expect(events).toStrictEqual([
      { type: 'user', text: 'Say hi' },
      { type: 'tool-call', id: 'c1', name: 'echo', args: { text: 'hi' } },
      { type: 'tool-result', id: 'c1', ok: true, text: 'echo: hi' },
      { type: 'assistant', text: 'Done.' },
    ]);
  });

  it('reports a failing or unknown tool to the model as an error', async () => {
    const { chat, requests } = makeChat([
      reply({
        content: null,
        tool_calls: [toolCall('c1', 'fail', {}), toolCall('c2', 'nosuch', {})],
      }),
      reply({ content: 'Sorry.' }),
    ]);
    const { events, emit } = record();

    await makeAgentSession({ chat, tools: [failing] }).turn('Try', emit);

    expect({
      results: events.filter(({ type }) => type === 'tool-result'),
      toModel: requests[1]?.filter(({ role }) => role === 'tool'),
    }).toStrictEqual({
      results: [
        { type: 'tool-result', id: 'c1', ok: false, text: 'Error: nope' },
        {
          type: 'tool-result',
          id: 'c2',
          ok: false,
          text: 'Unknown tool "nosuch"',
        },
      ],
      toModel: [
        { role: 'tool', tool_call_id: 'c1', content: 'Error: nope' },
        { role: 'tool', tool_call_id: 'c2', content: 'Unknown tool "nosuch"' },
      ],
    });
  });

  it('keeps the conversation across turns, after the system prompt', async () => {
    const { chat, requests } = makeChat([
      reply({ content: 'First.' }),
      reply({ content: 'Second.' }),
    ]);
    const session = makeAgentSession({ chat, tools: [], system: 'Be brief.' });

    await session.turn('One', () => undefined);
    await session.turn('Two', () => undefined);

    expect(requests[1]).toStrictEqual([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'One' },
      { role: 'assistant', content: 'First.' },
      { role: 'user', content: 'Two' },
    ]);
  });

  it('offers the tools to the model, with every argument required', async () => {
    const { chat } = makeChat([reply({ content: 'ok' })]);

    await makeAgentSession({ chat, tools: [echo] }).turn('x', () => undefined);

    expect(vi.mocked(chat).mock.calls[0]?.[0].tools).toStrictEqual([
      {
        type: 'function',
        function: {
          name: 'echo',
          description: 'Echo',
          parameters: {
            type: 'object',
            properties: { text: { type: 'string', description: 'Text' } },
            required: ['text'],
          },
        },
      },
    ]);
  });

  it('stops a turn after its most model calls', async () => {
    const loop = () =>
      reply({
        content: null,
        tool_calls: [toolCall('c', 'echo', { text: '' })],
      });
    const { chat } = makeChat([loop(), loop(), loop()]);

    await expect(
      makeAgentSession({ chat, tools: [echo], maxSteps: 2 }).turn(
        'Loop',
        () => undefined,
      ),
    ).rejects.toThrow('Stopped after 2 model calls in one turn');
  });
});
