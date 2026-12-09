import type { ChatMessage } from '@consensys/kernel-language-model-service';
import { describe, it, expect, vi } from 'vitest';

import { NOT_RUN, makeAgentSession, unansweredToolCalls } from './session.ts';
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

    await makeAgentSession({ chatStream, tools: [echo], history: [] }).turn(
      'Say hi',
      emit,
    );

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

    await makeAgentSession({ chatStream, tools: [echo], history: [] }).turn(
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

    await makeAgentSession({ chatStream, tools: [failing], history: [] }).turn(
      'Try',
      emit,
    );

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
      history: [{ role: 'system', content: 'Be brief.' }],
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

    await makeAgentSession({ chatStream, tools: [echo], history: [] }).turn(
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
      makeAgentSession({
        chatStream,
        tools: [echo],
        history: [],
        maxSteps: 2,
      }).turn('Loop', () => undefined),
    ).rejects.toThrow('Stopped after 2 model calls in one turn');
  });

  describe('picking up a conversation kept from before', () => {
    const interrupted = (): ChatMessage[] => [
      { role: 'system', content: 'S' },
      { role: 'user', content: 'Echo twice' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'echo', arguments: '{"text":"one"}' },
          },
          {
            id: 'c2',
            type: 'function',
            function: { name: 'echo', arguments: '{"text":"two"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'echo: one' },
    ];

    it('finds the tool calls not yet answered', () => {
      expect(
        unansweredToolCalls(interrupted()).map(({ id }) => id),
      ).toStrictEqual(['c2']);
    });

    it('runs the unanswered calls before asking the model', async () => {
      const { chatStream, requests } = makeStreamingChat([
        { content: ['Both done.'] },
      ]);
      const history = interrupted();
      const { events, emit } = record();

      await makeAgentSession({ chatStream, tools: [echo], history }).run(emit);

      expect({
        events: events.map(({ type }) => type),
        toModel: requests[0]?.slice(-1),
        last: history.at(-1),
      }).toStrictEqual({
        events: ['tool-call', 'tool-result', 'reply', 'step-end'],
        toModel: [{ role: 'tool', tool_call_id: 'c2', content: 'echo: two' }],
        last: { role: 'assistant', content: 'Both done.' },
      });
    });

    it('does nothing when the model has the last word', async () => {
      const { chatStream } = makeStreamingChat([]);
      const history: ChatMessage[] = [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello.' },
      ];

      await makeAgentSession({ chatStream, tools: [], history }).run(
        () => undefined,
      );

      expect(chatStream).not.toHaveBeenCalled();
    });

    it('answers the unanswered calls as not run before a new message', () => {
      const history = interrupted();
      const onChange = vi.fn();

      makeAgentSession({
        chatStream: makeStreamingChat([]).chatStream,
        tools: [echo],
        history,
        onChange,
      }).addUserMessage('Stop, do something else');

      expect({
        added: history.slice(-2),
        changes: onChange.mock.calls.length,
      }).toStrictEqual({
        added: [
          { role: 'tool', tool_call_id: 'c2', content: NOT_RUN },
          { role: 'user', content: 'Stop, do something else' },
        ],
        changes: 2,
      });
    });
  });
});
