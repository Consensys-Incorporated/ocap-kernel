import type { Tool } from '@consensys/kernel-language-model-service';

import type { ChatPrompt, State } from './messages.ts';
import { extractCapabilitySchemas } from '../../capabilities/capability.ts';
import type { CapabilityRecord } from '../../types.ts';

/**
 * Describe capabilities as the tools of a chat request.
 *
 * @param capabilities - The capabilities.
 * @returns The tools.
 */
const buildTools = (capabilities: CapabilityRecord): Tool[] =>
  Object.entries(extractCapabilitySchemas(capabilities)).map(
    ([name, schema]) => ({
      type: 'function' as const,
      function: {
        name,
        description: schema.description,
        parameters: {
          type: 'object' as const,
          properties: schema.args,
          required: Object.keys(schema.args),
        },
      },
    }),
  );

/**
 * Make the chat strategy's prompter: the history as chat messages, with the
 * capabilities as tools.
 *
 * @param args - The arguments.
 * @param args.capabilities - The capabilities the model may call.
 * @returns The prompter.
 */
export const makePrompter = ({
  capabilities,
}: {
  capabilities: CapabilityRecord;
}) => {
  const tools = buildTools(capabilities);
  return (history: State): { prompt: ChatPrompt } => ({
    prompt: {
      // A new array each turn, because a chat that crosses a kernel boundary
      // hardens its arguments, and the history grows after.
      messages: history.map((turn) => turn.messageBody.message),
      ...(tools.length > 0 && { tools }),
    },
  });
};
