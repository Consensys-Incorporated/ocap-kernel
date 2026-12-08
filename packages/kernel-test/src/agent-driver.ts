/**
 * Host-side access to the agent vat, for `agent.test.ts` against a scripted
 * model and `src/local/` against a locally hosted one: how to launch it, how
 * to script a model for it, and how to read what it logged.
 */
import { LANGUAGE_MODEL_SERVICE_NAME } from '@consensys/kernel-language-model-service';
import { makeKernelLanguageModelService } from '@consensys/kernel-language-model-service/kernel-service';
import type { KernelLanguageModelServiceOptions } from '@consensys/kernel-language-model-service/kernel-service';
import { makeMockSample } from '@consensys/kernel-language-model-service/test-utils';
import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import { ifDefined, waitUntilQuiescent } from '@consensys/kernel-utils';
import type { LogEntry, Logger } from '@consensys/logger';
import { kunser } from '@consensys/ocap-kernel';
import type { VatConfig } from '@consensys/ocap-kernel';

import { extractTestLogs, makeKernelWithServices } from './utils.ts';

/** The strategies with an agent vat, `src/vats/<strategy>-agent-vat.ts`. */
export type AgentStrategy = 'json' | 'repl' | 'chat';

export type ChatBackend = KernelLanguageModelServiceOptions['chat'];
export type SampleBackend = NonNullable<
  KernelLanguageModelServiceOptions['sample']
>;

/**
 * Launch a strategy's agent vat on a fresh kernel whose language model service
 * answers from the given backends, and wait for the agent to finish.
 *
 * @param logger - The kernel's logger.
 * @param args - The arguments.
 * @param args.strategy - The agent's strategy, which names its vat.
 * @param args.parameters - The vat's parameters.
 * @param args.sample - The sample backend, for the `json` and `repl` strategies.
 * @param args.chat - The chat backend, for the `chat` strategy.
 * @returns The agent's result, or `undefined` if it failed.
 */
export const launchAgentVat = async (
  logger: Logger,
  {
    strategy,
    parameters,
    sample,
    chat = async () => {
      throw new Error('chat not mocked');
    },
  }: {
    strategy: AgentStrategy;
    parameters: NonNullable<VatConfig['parameters']>;
    sample?: SampleBackend;
    chat?: ChatBackend;
  },
): Promise<unknown> => {
  const kernel = await makeKernelWithServices(
    await makeSQLKernelDatabase({ dbFilename: ':memory:' }),
    logger,
    [makeKernelLanguageModelService({ chat, ...ifDefined({ sample }) })],
  );
  const { bootstrapResult } = await kernel.launchSubcluster({
    bootstrap: 'agent',
    services: [LANGUAGE_MODEL_SERVICE_NAME],
    vats: {
      agent: {
        bundleSpec: new URL(
          `./vats/${strategy}-agent-vat.bundle`,
          import.meta.url,
        ).toString(),
        parameters,
      },
    },
  });
  await waitUntilQuiescent(100);
  return bootstrapResult && kunser(bootstrapResult);
};

/**
 * The lines the agent vat logged: each capability invocation, then the task's
 * `result: …` or `error: …`.
 *
 * @param entries - A kernel's captured log entries.
 * @returns The lines.
 */
export const agentVatLogs = (entries: LogEntry[]): string[] =>
  extractTestLogs(entries, 'agent-vat');

/**
 * Script the JSON strategy's model. Its prompt ends with
 * `{"messageType":"assistant","`, which the reader prepends to the sample, so
 * each answer starts mid-object.
 *
 * @param messages - The assistant messages to answer with, in order.
 * @returns The sample backend.
 */
export const makeJsonSample = (messages: string[]): SampleBackend =>
  makeMockSample(messages.map((message) => `invoke":${message}}`));

/**
 * Script the REPL strategy's model. Its prompt ends with an opening token and
 * a `>` prompt, and its reader collects the sample up to the matching closing
 * token, which is random per task. This backend recovers the token from each
 * prompt.
 *
 * @param statements - The statements to answer with, in order.
 * @returns The sample backend.
 */
export const makeReplSample = (statements: string[]): SampleBackend => {
  let index = 0;
  return async ({ prompt }) => {
    const match = /〚(?<token>[^〛]+)〛>$/u.exec(prompt);
    const token = match?.groups?.token;
    if (!token) {
      throw new Error(`No REPL token at the end of the prompt: ${prompt}`);
    }
    const statement = statements[index] ?? '';
    index += 1;
    return harden({ text: ` ${statement}〚/${token}〛` });
  };
};
