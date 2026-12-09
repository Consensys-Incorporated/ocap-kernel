import type {
  ChatMessage,
  ChatStreamChunk,
} from '@consensys/kernel-language-model-service';
import { vi } from 'vitest';

import type { BoundChatStream } from '../src/harness/session.ts';

/** What the model streams for one call. */
export type StreamedReply = {
  /** Its thinking, in pieces. */
  thinking?: string[];
  /** Its reply, in pieces. */
  content?: string[];
  /** Its tool calls, each streamed as a name, then its arguments in two halves. */
  toolCalls?: { id: string; name: string; args: object }[];
};

const chunk = (delta: ChatStreamChunk['choices'][number]['delta']) =>
  ({
    id: 'c',
    model: 'm',
    choices: [{ index: 0, finish_reason: null, delta }],
  }) as ChatStreamChunk;

/**
 * @param reply - What the model streams.
 * @param reply.thinking - Its thinking, in pieces.
 * @param reply.content - Its reply, in pieces.
 * @param reply.toolCalls - Its tool calls.
 * @returns The chunks it streams, as an Open /v1 server would.
 */
export const toChunks = ({
  thinking = [],
  content = [],
  toolCalls = [],
}: StreamedReply): ChatStreamChunk[] => [
  ...thinking.map((text) => chunk({ role: 'assistant', reasoning: text })),
  ...content.map((text) => chunk({ role: 'assistant', content: text })),
  ...toolCalls.flatMap(({ id, name, args }, index) => {
    const json = JSON.stringify(args);
    const half = Math.ceil(json.length / 2);
    return [
      chunk({
        role: 'assistant',
        tool_calls: [{ index, id, type: 'function', function: { name } }],
      }),
      chunk({
        role: 'assistant',
        tool_calls: [{ index, function: { arguments: json.slice(0, half) } }],
      }),
      chunk({
        role: 'assistant',
        tool_calls: [{ index, function: { arguments: json.slice(half) } }],
      }),
    ];
  }),
];

/**
 * @param replies - What the model streams for each call, in order.
 * @returns A streaming chat that does so, and the messages of each request.
 */
export const makeStreamingChat = (replies: StreamedReply[]) => {
  const requests: ChatMessage[][] = [];
  const chatStream: BoundChatStream = vi.fn(({ messages }) => {
    requests.push(messages);
    const reply = replies.shift();
    return (async function* () {
      if (!reply) {
        throw new Error('no more replies');
      }
      yield* toChunks(reply);
    })();
  });
  return { chatStream, requests };
};
