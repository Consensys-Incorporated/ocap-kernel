import type {
  ChatMessage,
  ChatResult,
  Tool,
} from '@consensys/kernel-language-model-service';
import { parseToolArguments } from '@consensys/kernel-language-model-service/utils/parse-tool-arguments';

import type { AgentTool, Emit } from './types.ts';

/** A chat completion with the model already chosen. */
export type BoundChat = (params: {
  messages: ChatMessage[];
  tools?: Tool[];
}) => Promise<ChatResult>;

export type AgentSession = {
  /**
   * Add the user's message and let the model answer it, calling tools until
   * it replies without any.
   *
   * @param message - The user's message.
   * @param emit - Reports each step.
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
 * Make an agent session: one conversation with the model, kept across turns,
 * in which the model may call `tools`.
 *
 * @param options - Options.
 * @param options.chat - Asks the model.
 * @param options.tools - The tools the model may call.
 * @param options.system - The system prompt.
 * @param options.maxSteps - Most model calls in one turn.
 * @returns The session.
 */
export const makeAgentSession = ({
  chat,
  tools,
  system,
  maxSteps = 20,
}: {
  chat: BoundChat;
  tools: AgentTool[];
  system?: string;
  maxSteps?: number;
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
      const result = await chat({
        messages: [...history],
        ...(definitions.length > 0 && { tools: definitions }),
      });
      const reply = result.choices[0]?.message;
      if (reply?.role !== 'assistant') {
        throw new Error('No reply from the model');
      }
      history.push(reply);
      if (reply.content) {
        emit({ type: 'assistant', text: reply.content });
      }

      const toolCalls = reply.tool_calls ?? [];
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
