import { makeChatClient } from '@consensys/kernel-language-model-service';
import { makeChatAgent } from '@ocap/kernel-agents/chat';

import { makeAgentRoot } from '../agent-root.ts';
import type { AgentParameters } from '../agent-root.ts';
import type { TestPowers } from '../test-powers.ts';

/**
 * A vat that runs a chat agent against the kernel's language model service.
 *
 * @param vatPowers - The powers of the vat.
 * @param parameters - The parameters of the vat.
 * @returns A default Exo instance.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject(
  vatPowers: TestPowers,
  parameters: AgentParameters,
) {
  return makeAgentRoot({
    vatPowers,
    parameters,
    makeAgent: ({ languageModelService, capabilities, logger }) => {
      const { completions } = makeChatClient(
        languageModelService,
        parameters.model,
      ).chat;
      return makeChatAgent({
        chat: async (params) => completions.create(params),
        capabilities,
        logger,
      });
    },
  });
}
