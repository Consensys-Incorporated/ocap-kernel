import type {
  ChatMessage,
  ChatResult,
  Tool,
} from '@consensys/kernel-language-model-service';

import { Message } from '../../types/messages.ts';

/**
 * What the chat strategy sends its language model: the conversation so far,
 * and the capabilities it may call as tools.
 */
export type ChatPrompt = { messages: ChatMessage[]; tools?: Tool[] };

/**
 * Ask a chat language model.
 */
export type BoundChat = (prompt: ChatPrompt) => Promise<ChatResult>;

/**
 * One message of the chat, as the transcript records it.
 */
export class ChatTurn extends Message<
  ChatMessage['role'],
  { content: string; message: ChatMessage }
> {
  /**
   * @param message - The chat message, sent back to the model on later turns.
   */
  constructor(message: ChatMessage) {
    const content =
      message.role === 'assistant' ? (message.content ?? '') : message.content;
    super(message.role, { content, message });
    harden(this);
  }
}

harden(ChatTurn);

/**
 * The tool messages answering an assistant turn's tool calls.
 */
export class ToolResults extends Message<'toolResults', { turns: ChatTurn[] }> {
  /**
   * @param turns - The tool messages, one per tool call.
   */
  constructor(turns: ChatTurn[]) {
    super('toolResults', { turns });
    harden(this);
  }
}

harden(ToolResults);

export type State = ChatTurn[];
export type Action = ChatTurn;
export type Observation = ToolResults;
