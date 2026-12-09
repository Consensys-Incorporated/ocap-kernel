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
  /**
   * Add the user's message, after giving any tool call an interruption left
   * unrun a result saying so.
   *
   * @param message - The user's message.
   */
  addUserMessage: (message: string) => void;
  /**
   * Carry the conversation on from where it stands: run any tool calls not
   * yet answered, then let the model answer, calling tools until it replies
   * without any. Nothing happens if the model has the last word.
   *
   * @param emit - Reports each step, the model's thinking and reply as they
   * stream.
   */
  run: (emit: Emit) => Promise<void>;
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

/** What the model is told of a tool call that an interruption left unrun. */
export const NOT_RUN = 'Not run: the task was interrupted before it ran.';

/**
 * @param history - A conversation.
 * @returns The tool calls of its last assistant message that have no result
 * in it yet.
 */
export const unansweredToolCalls = (history: ChatMessage[]): ToolCall[] => {
  const index = history.map(({ role }) => role).lastIndexOf('assistant');
  const last = history[index];
  if (last?.role !== 'assistant' || !last.tool_calls?.length) {
    return [];
  }
  const answered = new Set(
    history
      .slice(index + 1)
      .flatMap((message) =>
        message.role === 'tool' ? [message.tool_call_id] : [],
      ),
  );
  return last.tool_calls.filter(({ id }) => !answered.has(id));
};

/**
 * Make an agent session: a conversation with the model, in which the model
 * may call `tools`. The session works on `history` in place, so a
 * conversation kept from before picks up where it stopped.
 *
 * @param options - Options.
 * @param options.chatStream - Asks the model, streaming its answer.
 * @param options.tools - The tools the model may call.
 * @param options.history - The conversation, from the system prompt on.
 * @param options.onChange - Called after each message added to `history`.
 * @param options.maxSteps - Most model calls in one run.
 * @param options.reasoningEffort - How hard the model thinks. Asked for
 * explicitly, since a server may leave a model's thinking off otherwise.
 * @returns The session.
 */
export const makeAgentSession = ({
  chatStream,
  tools,
  history,
  onChange = () => undefined,
  maxSteps = 20,
  reasoningEffort = 'medium',
}: {
  chatStream: BoundChatStream;
  tools: AgentTool[];
  history: ChatMessage[];
  onChange?: () => void;
  maxSteps?: number;
  reasoningEffort?: NonNullable<ChatParams['reasoning_effort']>;
}): AgentSession => {
  const definitions = toToolDefinitions(tools);
  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  const add = (message: ChatMessage): void => {
    history.push(message);
    onChange();
  };

  const runTool = async (
    { id, function: call }: ToolCall,
    emit: Emit,
  ): Promise<void> => {
    let args: Record<string, unknown> = {};
    let result: { ok: boolean; text: string };
    const tool = byName.get(call.name);
    try {
      args = parseToolArguments(call.arguments);
      emit({ type: 'tool-call', id, name: call.name, args });
      result =
        tool === undefined
          ? { ok: false, text: `Unknown tool "${call.name}"` }
          : { ok: true, text: await tool.run(args, { toolCallId: id }) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, text: `Error: ${message}` };
    }
    emit({ type: 'tool-result', id, ...result });
    add({ role: 'tool', tool_call_id: id, content: result.text });
  };

  const addUserMessage = (message: string): void => {
    // A call an interruption left unrun gets a result first, as the model
    // expects one for every call before the next message.
    for (const { id } of unansweredToolCalls(history)) {
      add({ role: 'tool', tool_call_id: id, content: NOT_RUN });
    }
    add({ role: 'user', content: message });
  };

  const run = async (emit: Emit): Promise<void> => {
    for (let step = 0; ;) {
      const unanswered = unansweredToolCalls(history);
      if (unanswered.length > 0) {
        for (const call of unanswered) {
          await runTool(call, emit);
        }
        continue;
      }
      const last = history.at(-1);
      if (last?.role === 'assistant') {
        return;
      }
      if (step >= maxSteps) {
        throw new Error(`Stopped after ${maxSteps} model calls in one turn`);
      }
      step += 1;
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
      add({
        role: 'assistant',
        content: content || null,
        ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
      });
    }
  };

  const turn = async (message: string, emit: Emit): Promise<void> => {
    addUserMessage(message);
    emit({ type: 'user', text: message });
    await run(emit);
  };

  return harden({ addUserMessage, run, turn });
};
