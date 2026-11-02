/**
 * Host-side access to the agent vat for tests in this package and in
 * `@ocap/kernel-test-local`: how to launch it, how to script a model for it,
 * and how to read what it logged. It imports no vitest, so other packages can
 * use it.
 */
import {
  LANGUAGE_MODEL_SERVICE_NAME,
  makeKernelLanguageModelService,
} from '@metamask/kernel-language-model-service';
import type { KernelLanguageModelServiceOptions } from '@metamask/kernel-language-model-service';
import { makeMockSample } from '@metamask/kernel-language-model-service/test-utils';
import { ifDefined, waitUntilQuiescent } from '@metamask/kernel-utils';
import type { LogEntry } from '@metamask/logger';
import { kunser } from '@metamask/ocap-kernel';
import type { Kernel, VatConfig } from '@metamask/ocap-kernel';

import { extractTestLogs } from './test-logs.ts';

/** The strategies with an agent vat, `src/vats/<strategy>-agent-vat.ts`. */
export type AgentStrategy = 'json' | 'repl' | 'chat';

export type ChatBackend = KernelLanguageModelServiceOptions['chat'];
export type SampleBackend = NonNullable<
  KernelLanguageModelServiceOptions['sample']
>;

/**
 * Launch a strategy's agent vat on a kernel whose language model service
 * answers from the given backends, and wait for the agent to finish.
 *
 * @param kernel - The kernel.
 * @param args - The arguments.
 * @param args.strategy - The agent's strategy, which names its vat.
 * @param args.parameters - The vat's parameters.
 * @param args.sample - The sample backend, for the `json` and `repl` strategies.
 * @param args.chat - The chat backend, for the `chat` strategy.
 * @returns The agent's result, or `undefined` if it failed.
 */
export const launchAgentVat = async (
  kernel: Kernel,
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
  const languageModel = makeKernelLanguageModelService({
    chat,
    ...ifDefined({ sample }),
  });
  await kernel.registerKernelServiceObject(
    languageModel.name,
    languageModel.service,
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
