import { describe, it, expect, vi } from 'vitest';

import { makeAgentSession } from './session.ts';
import type { AgentEvent, AgentTool } from './types.ts';
import { makeStreamingChat } from '../../test/streaming-chat.ts';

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
  it('streams the thinking and reply, and runs tool calls until the model replies without any', async () => {
    const { chatStream } = makeStreamingChat([
      {
        thinking: ['I should ', 'echo.'],
        toolCalls: [{ id: 'c1', name: 'echo', args: { text: 'hi' } }],
      },
      { content: ['Do', 'ne.'] },
    ]);
    const { events, emit } = record();

    await makeAgentSession({ chatStream, tools: [echo] }).turn('Say hi', emit);

    expect(events).toStrictEqual([
      { type: 'user', text: 'Say hi' },
      { type: 'thinking', text: 'I should ' },
      { type: 'thinking', text: 'echo.' },
      { type: 'step-end' },
      { type: 'tool-call', id: 'c1', name: 'echo', args: { text: 'hi' } },
      { type: 'tool-result', id: 'c1', ok: true, text: 'echo: hi' },
      { type: 'reply', text: 'Do' },
      { type: 'reply', text: 'ne.' },
      { type: 'step-end' },
    ]);
  });

  it('puts the streamed reply and tool calls into the conversation', async () => {
    const { chatStream, requests } = makeStreamingChat([
      {
        content: ['Echoing.'],
        toolCalls: [{ id: 'c1', name: 'echo', args: { text: 'hi' } }],
      },
      { content: ['Done.'] },
    ]);

    await makeAgentSession({ chatStream, tools: [echo] }).turn(
      'Say hi',
      () => undefined,
    );

    expect(requests[1]?.slice(1)).toStrictEqual([
      {
        role: 'assistant',
        content: 'Echoing.',
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'echo', arguments: '{"text":"hi"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'echo: hi' },
    ]);
  });

  it('reports a failing or unknown tool to the model as an error', async () => {
    const { chatStream, requests } = makeStreamingChat([
      {
        toolCalls: [
          { id: 'c1', name: 'fail', args: {} },
          { id: 'c2', name: 'nosuch', args: {} },
        ],
      },
      { content: ['Sorry.'] },
    ]);
    const { events, emit } = record();

    await makeAgentSession({ chatStream, tools: [failing] }).turn('Try', emit);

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
    const { chatStream, requests } = makeStreamingChat([
      { content: ['First.'] },
      { content: ['Second.'] },
    ]);
    const session = makeAgentSession({
      chatStream,
      tools: [],
      system: 'Be brief.',
    });

    await session.turn('One', () => undefined);
    await session.turn('Two', () => undefined);

    expect(requests[1]).toStrictEqual([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'One' },
      { role: 'assistant', content: 'First.' },
      { role: 'user', content: 'Two' },
    ]);
  });

  it('asks the model to think, and offers it the tools, with every argument required', async () => {
    const { chatStream } = makeStreamingChat([{ content: ['ok'] }]);

    await makeAgentSession({ chatStream, tools: [echo] }).turn(
      'x',
      () => undefined,
    );

    expect(vi.mocked(chatStream).mock.calls[0]?.[0].reasoning_effort).toBe(
      'medium',
    );
    expect(vi.mocked(chatStream).mock.calls[0]?.[0].tools).toStrictEqual([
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
    const loop = {
      toolCalls: [{ id: 'c', name: 'echo', args: { text: '' } }],
    };
    const { chatStream } = makeStreamingChat([loop, loop, loop]);

    await expect(
      makeAgentSession({ chatStream, tools: [echo], maxSteps: 2 }).turn(
        'Loop',
        () => undefined,
      ),
    ).rejects.toThrow('Stopped after 2 model calls in one turn');
  });
});
