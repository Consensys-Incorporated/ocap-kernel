import type { ToolCall } from '@consensys/kernel-language-model-service';
import { parseToolArguments } from '@consensys/kernel-language-model-service/utils/parse-tool-arguments';
import type { Logger } from '@consensys/logger';

import { ChatTurn, ToolResults } from './messages.ts';
import type { Action, Observation, State } from './messages.ts';
import type { CapabilityRecord } from '../../types.ts';

/**
 * Answer a tool call by invoking its capability. A failure becomes the
 * answer, so that the model can correct itself.
 *
 * @param capabilities - The capabilities the model may call.
 * @param toolCall - The tool call.
 * @returns The content of the tool message.
 */
const answerToolCall = async (
  capabilities: CapabilityRecord,
  toolCall: ToolCall,
): Promise<string> => {
  const { name } = toolCall.function;
  const argsJson = toolCall.function.arguments;
  const spec = Object.hasOwn(capabilities, name)
    ? capabilities[name]
    : undefined;
  if (spec === undefined) {
    return `Unknown capability "${name}"`;
  }

  let args: Record<string, unknown>;
  try {
    args = parseToolArguments(argsJson);
  } catch (error) {
    // Malformed tool-call JSON from the model — never reaches the
    // capability, so the membrane can't frame it; name it here.
    const message = error instanceof Error ? error.message : String(error);
    return `Error calling ${name}: ${message}`;
  }

  let result: unknown;
  try {
    // The capability is backed by a pattern-guarded exo whose interface guard
    // is the sole argument enforcer. On a mismatch the membrane rejects with a
    // descriptive `Error calling <signature>: …`, which we surface verbatim so
    // the model can self-correct.
    result = await spec.func(args as never);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return JSON.stringify(result);
};

/**
 * Make the chat strategy's evaluator: answer the assistant turn's tool calls,
 * or, when it calls none, take its content as the task's answer.
 *
 * @param args - The arguments.
 * @param args.capabilities - The capabilities the model may call.
 * @param args.onAnswer - Called with the content of an assistant turn that
 * calls no tool.
 * @param args.logger - The logger for the evaluator's diagnostics.
 * @returns The evaluator.
 */
export const makeEvaluator =
  ({
    capabilities,
    onAnswer,
    logger,
  }: {
    capabilities: CapabilityRecord;
    onAnswer: (content: string | null) => void;
    logger?: Logger;
  }) =>
  async (history: State, action: Action): Promise<Observation | null> => {
    history.push(action);
    const { message } = action.messageBody;
    if (message.role !== 'assistant') {
      throw new Error(`Internal: Expected an assistant turn: ${message.role}`);
    }
    const { tool_calls: toolCalls } = message;
    if (!toolCalls?.length) {
      onAnswer(message.content);
      return null;
    }
    const results: ChatTurn[] = [];
    for (const toolCall of toolCalls) {
      logger?.info(`Invoking capability: ${toolCall.function.name}`);
      const result = new ChatTurn({
        role: 'tool',
        tool_call_id: toolCall.id,
        content: await answerToolCall(capabilities, toolCall),
      });
      history.push(result);
      results.push(result);
    }
    return new ToolResults(results);
  };
