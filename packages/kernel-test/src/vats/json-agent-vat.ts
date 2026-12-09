import { makeJsonAgent } from '@ocap/kernel-agents/json';

import { makeAgentRoot } from '../agent-root.ts';
import type { AgentParameters } from '../agent-root.ts';
import type { TestPowers } from '../test-powers.ts';

/**
 * A vat that runs a json agent against the kernel's language model service.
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
      makeJsonAgent({ languageModel, capabilities, logger }),
  });
}
