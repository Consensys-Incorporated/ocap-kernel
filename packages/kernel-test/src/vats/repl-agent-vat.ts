import { makeReplAgent } from '@ocap/kernel-agents/repl';

import { makeAgentRoot } from '../agent-root.ts';
import type { AgentParameters } from '../agent-root.ts';
import type { TestPowers } from '../test-powers.ts';

/**
 * A vat that runs a repl agent against the kernel's language model service.
 * The agent parses its statements in the vat.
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
    makeAgent: ({ languageModel, capabilities, logger }) =>
      makeReplAgent({ languageModel, capabilities, logger }),
  });
}
