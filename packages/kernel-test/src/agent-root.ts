import type { ERef } from '@endo/eventual-send';
import { makeSampleLanguageModel } from '@consensys/kernel-language-model-service';
import type {
  ChatService,
  SampleService,
} from '@consensys/kernel-language-model-service';
import { ifDefined } from '@consensys/kernel-utils';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import type { Logger } from '@consensys/logger';
import type { Agent, CapabilityRecord } from '@ocap/kernel-agents';
import { exampleCapabilities } from '@ocap/kernel-agents/capabilities/examples';
import mathCapabilities from '@ocap/kernel-agents/capabilities/math';

import { unwrapTestLogger } from './test-powers.ts';
import type { TestPowers } from './test-powers.ts';

type LanguageModelService = ERef<SampleService & ChatService>;

const builtinCapabilities = { ...mathCapabilities, ...exampleCapabilities };

export type AgentParameters = {
  model: string;
  intent: string;
  /** Capabilities granted to the agent; each invocation is logged. */
  capabilities?: (keyof typeof builtinCapabilities)[];
  invocationBudget?: number;
  /**
   * A cap on tokens per sample. The kernel service cannot stream, so a sample
   * runs until the model stops on its own; the cap bounds that for models that
   * would otherwise continue past the statement the agent needed.
   */
  maxTokens?: number;
};

/**
 * Make the root object of an agent vat: on bootstrap it runs an agent against
 * the kernel's language model service and logs what the agent did, each
 * capability invocation and then the task's result or error.
 *
 * @param args - The arguments.
 * @param args.vatPowers - The powers of the vat.
 * @param args.parameters - The parameters of the vat.
 * @param args.makeAgent - Make the vat's agent.
 * @returns A default Exo instance.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function makeAgentRoot({
  vatPowers,
  parameters,
  makeAgent,
}: {
  vatPowers: TestPowers;
  parameters: AgentParameters;
  makeAgent: (args: {
    languageModel: ReturnType<typeof makeSampleLanguageModel>;
    languageModelService: LanguageModelService;
    capabilities: CapabilityRecord;
    logger: Logger;
  }) => Agent;
}) {
  const {
    model,
    intent,
    capabilities: names = [],
    invocationBudget,
    maxTokens,
  } = parameters;
  const tlog = unwrapTestLogger(vatPowers, 'agent-vat');
  const logger = vatPowers.logger.subLogger({ tags: ['agent'] });

  const capabilities: CapabilityRecord = Object.fromEntries(
    names.map((name) => {
      const { func, schema } = builtinCapabilities[name];
      const logged = async (args: never): Promise<unknown> => {
        tlog(`${name} ${JSON.stringify(args)}`);
        return await func(args);
      };
      return [name, { func: logged, schema }];
    }),
  );

  return makeDefaultExo('root', {
    async bootstrap(
      _roots: unknown,
      { languageModelService }: { languageModelService: LanguageModelService },
    ) {
      try {
        const agent = makeAgent({
          languageModel: makeSampleLanguageModel({
            lmsRef: languageModelService,
            model,
            ...ifDefined({ maxTokens }),
          }),
          languageModelService,
          capabilities,
          logger,
        });
        const result = await agent.task(intent, undefined, {
          ...ifDefined({ invocationBudget }),
          logger: logger.subLogger({ tags: ['transcript'] }),
        });
        tlog(`result: ${String(result)}`);
        return result;
      } catch (error) {
        tlog(
          `error: ${error instanceof Error ? error.message : String(error)}`,
        );
        return undefined;
      }
    },
  });
}
