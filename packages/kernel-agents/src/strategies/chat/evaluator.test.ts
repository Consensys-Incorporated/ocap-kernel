import type { ToolCall } from '@consensys/kernel-language-model-service';
import { S } from '@consensys/kernel-utils';
import { describe, it, expect, vi } from 'vitest';

import { makeEvaluator } from './evaluator.ts';
import { ChatTurn, ToolResults } from './messages.ts';
import type { State } from './messages.ts';
import { makeMethodCapability } from '../../../test/make-method-capability.ts';

const ping = makeMethodCapability(
  'Server',
  'ping',
  async () => 'pong',
  S.method('Ping the server', [], S.string()),
);

const toolCall = (id: string, args: string): ToolCall => ({
  id,
  type: 'function',
  function: { name: 'ping', arguments: args },
});

describe('makeEvaluator', () => {
  it('answers each tool call of a turn, in order', async () => {
    const onAnswer = vi.fn();
    const evaluator = makeEvaluator({ capabilities: { ping }, onAnswer });
    const action = new ChatTurn({
      role: 'assistant',
      content: null,
      tool_calls: [toolCall('c1', '{}'), toolCall('c2', '{}')],
    });
    const history: State = [];

    const observation = await evaluator(history, action);

    const results = [
      new ChatTurn({ role: 'tool', tool_call_id: 'c1', content: '"pong"' }),
      new ChatTurn({ role: 'tool', tool_call_id: 'c2', content: '"pong"' }),
    ];
    expect(observation).toStrictEqual(new ToolResults(results));
    expect(history).toStrictEqual([action, ...results]);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it.each([
    ['text', 'done'],
    ['no content', null],
  ])(
    'takes a turn with %s and no tool call as the answer',
    async (_case, content) => {
      const onAnswer = vi.fn();
      const evaluator = makeEvaluator({ capabilities: {}, onAnswer });
      const action = new ChatTurn({ role: 'assistant', content });
      const history: State = [];

      expect(await evaluator(history, action)).toBeNull();
      expect(onAnswer).toHaveBeenCalledWith(content);
      expect(history).toStrictEqual([action]);
    },
  );

  it('answers a tool call with malformed arguments with an error', async () => {
    const evaluator = makeEvaluator({
      capabilities: { ping },
      onAnswer: vi.fn(),
    });
    const action = new ChatTurn({
      role: 'assistant',
      content: null,
      tool_calls: [toolCall('c1', '{')],
    });

    const observation = await evaluator([], action);

    const [result] = observation?.messageBody.turns ?? [];
    expect(result?.messageBody.content).toMatch(/^Error calling ping: /u);
  });
});
