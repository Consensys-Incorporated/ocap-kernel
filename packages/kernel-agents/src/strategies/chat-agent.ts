import type { ChatResult } from '@consensys/kernel-language-model-service';

import { makeAgent } from '../agent.ts';
import type { AgentBaseArgs } from '../agent.ts';
import type { Agent } from '../types.ts';
import type {
  Action,
  BoundChat,
  ChatPrompt,
  Observation,
  State,
} from './chat/messages.ts';
import { prepareAttempt } from './chat/prepare-attempt.ts';

export type { BoundChat } from './chat/messages.ts';

export type MakeChatAgentArgs = AgentBaseArgs & { chat: BoundChat };

/**
 * Make an agent that calls its capabilities as the tools of a chat model.
 *
 * @param args - The arguments.
 * @param args.chat - Ask the chat model.
 * @param args.capabilities - The agent's capabilities.
 * @param args.logger - The logger for the agent's diagnostics.
 * @returns The agent.
 */
export const makeChatAgent = ({ chat, ...args }: MakeChatAgentArgs): Agent =>
  harden(
    makeAgent<State, Action, Observation, ChatPrompt, ChatResult>(
      { ...args, query: chat },
      prepareAttempt,
    ),
  );
