import type { ChatResult } from '@consensys/kernel-language-model-service';

import { ChatTurn } from './messages.ts';
import type { Action } from './messages.ts';

/**
 * Make the chat strategy's reader: the assistant turn of a chat result.
 *
 * @returns The reader.
 */
export const makeReader =
  () =>
  async ({ choices }: ChatResult): Promise<Action> => {
    const message = choices[0]?.message;
    if (!message || message.role !== 'assistant') {
      throw new Error('No response from model');
    }
    return new ChatTurn(message);
  };
