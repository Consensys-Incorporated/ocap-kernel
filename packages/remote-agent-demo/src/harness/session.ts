import type {
  ChatMessage,
  ChatParams,
  ChatStreamChunk,
  Tool,
  ToolCall,
} from '@consensys/kernel-language-model-service';
import { parseToolArguments } from '@consensys/kernel-language-model-service/utils/parse-tool-arguments';

import type { AgentTool, Emit } from './types.ts';

/** A streaming chat completion with the model already chosen. */
export type BoundChatStream = (params: {
  messages: ChatMessage[];
  tools?: Tool[];
  reasoning_effort?: NonNullable<ChatParams['reasoning_effort']>;
}) => AsyncIterable<ChatStreamChunk>;

export type AgentSession = {
  /**
   * Add the user's message and let the model answer it, calling tools until
   * it replies without any.
   *
   * @param message - The user's message.
   * @param emit - Reports each step, the model's thinking and reply as they
   * stream.
   */
  turn: (message: string, emit: Emit) => Promise<void>;
};

/**
 * @param tools - The tools.
 * @returns Their definitions, for the chat completion request.
 */
const toToolDefinitions = (tools: AgentTool[]): Tool[] =>
  tools.map(({ name, description, parameters }) => ({
    type: 'function' as const,
    function: {
      name,
      description,
      parameters: {
        type: 'object' as const,
        properties: parameters,
        required: Object.keys(parameters),
      },
    },
  }));

/**
 * Read one model call's stream, emitting its thinking and reply as they come,
 * and put together the message it amounts to.
 *
 * @param chunks - The stream.
 * @param emit - Reports the thinking and reply.
 * @returns The reply's text and tool calls.
 */
const readStep = async (
  chunks: AsyncIterable<ChatStreamChunk>,
  emit: Emit,
): Promise<{ content: string; toolCalls: ToolCall[] }> => {
  let content = '';
  // Fragments of each tool call, by its index in the reply.
  const calls: { id: string; name: string; arguments: string }[] = [];
  for await (const chunk of chunks) {
    const delta = chunk.choices[0]?.delta;
    if (delta === undefined) {
      continue;
    }
    if (delta.reasoning) {
      emit({ type: 'thinking', text: delta.reasoning });
    }
    if (delta.content) {
      content += delta.content;
      emit({ type: 'reply', text: delta.content });
    }
    for (const part of delta.tool_calls ?? []) {
      const index = part.index ?? Math.max(calls.length - 1, 0);
      calls[index] ??= { id: '', name: '', arguments: '' };
      const call = calls[index];
      call.id ||= part.id ?? '';
      call.name += part.function?.name ?? '';
      call.arguments += part.function?.arguments ?? '';
    }
  }
  emit({ type: 'step-end' });
  return {
    content,
    toolCalls: calls
      .filter((call) => call !== undefined)
      .map((call, index) => ({
        id: call.id || `call-${index}`,
        type: 'function' as const,
        function: { name: call.name, arguments: call.arguments || '{}' },
      })),
  };
};

/**
 * Make an agent session: one conversation with the model, kept across turns,
 * in which the model may call `tools`.
 *
 * @param options - Options.
 * @param options.chatStream - Asks the model, streaming its answer.
 * @param options.tools - The tools the model may call.
 * @param options.system - The system prompt.
 * @param options.maxSteps - Most model calls in one turn.
 * @param options.reasoningEffort - How hard the model thinks. Asked for
 * explicitly, since a server may leave a model's thinking off otherwise.
 * @returns The session.
 */
export const makeAgentSession = ({
  chatStream,
  tools,
  system,
  maxSteps = 20,
  reasoningEffort = 'medium',
}: {
  chatStream: BoundChatStream;
  tools: AgentTool[];
  system?: string;
  maxSteps?: number;
  reasoningEffort?: NonNullable<ChatParams['reasoning_effort']>;
}): AgentSession => {
  const history: ChatMessage[] = system
    ? [{ role: 'system', content: system }]
    : [];
  const definitions = toToolDefinitions(tools);
  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  const runTool = async (
    name: string,
    argsJson: string,
  ): Promise<{ ok: boolean; text: string }> => {
    const tool = byName.get(name);
    if (tool === undefined) {
      return { ok: false, text: `Unknown tool "${name}"` };
    }
    try {
      return { ok: true, text: await tool.run(parseToolArguments(argsJson)) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, text: `Error: ${message}` };
    }
  };

  const turn = async (message: string, emit: Emit): Promise<void> => {
    history.push({ role: 'user', content: message });
    emit({ type: 'user', text: message });

    for (let step = 0; step < maxSteps; step += 1) {
      // A copy, because a chat that crosses a kernel boundary hardens its
      // arguments, and the history grows after the call.
      const { content, toolCalls } = await readStep(
        chatStream({
          messages: [...history],
          ...(definitions.length > 0 && { tools: definitions }),
          reasoning_effort: reasoningEffort,
        }),
        emit,
      );
      history.push({
        role: 'assistant',
        content: content || null,
        ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
      });

      if (toolCalls.length === 0) {
        return;
      }
      for (const { id, function: call } of toolCalls) {
        let args: Record<string, unknown> = {};
        try {
          args = parseToolArguments(call.arguments);
        } catch {
          // Reported by `runTool`, which parses it again.
        }
        emit({ type: 'tool-call', id, name: call.name, args });
        const { ok, text } = await runTool(call.name, call.arguments);
        emit({ type: 'tool-result', id, ok, text });
        history.push({ role: 'tool', tool_call_id: id, content: text });
      }
    }
    throw new Error(`Stopped after ${maxSteps} model calls in one turn`);
  };

  return harden({ turn });
};
