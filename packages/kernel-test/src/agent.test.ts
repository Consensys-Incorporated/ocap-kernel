import {
  LANGUAGE_MODEL_SERVICE_NAME,
  makeKernelLanguageModelService,
} from '@metamask/kernel-language-model-service';
import type { KernelLanguageModelServiceOptions } from '@metamask/kernel-language-model-service';
import {
  makeMockChat,
  makeMockSample,
} from '@metamask/kernel-language-model-service/test-utils';
import { makeSQLKernelDatabase } from '@metamask/kernel-store/sqlite/nodejs';
import { ifDefined, waitUntilQuiescent } from '@metamask/kernel-utils';
import { kunser } from '@metamask/ocap-kernel';
import type { VatConfig } from '@metamask/ocap-kernel';
import { describe, expect, it } from 'vitest';

import {
  extractTestLogs,
  getBundleSpec,
  makeKernel,
  makeTestLogger,
} from './utils.ts';

type SampleBackend = NonNullable<KernelLanguageModelServiceOptions['sample']>;

/**
 * Launch a strategy's agent vat on a fresh kernel whose language model service
 * answers from the given backends, and wait for the agent to finish.
 *
 * @param args - The arguments.
 * @param args.strategy - The agent's strategy, which names its vat.
 * @param args.parameters - The vat's parameters.
 * @param args.sample - The sample backend, for the `json` and `repl` strategies.
 * @param args.chat - The chat backend, for the `chat` strategy.
 * @returns The agent's result, or `undefined` if it failed, and the vat's
 * log lines.
 */
const runAgentVat = async ({
  strategy,
  parameters,
  sample,
  chat = async () => {
    throw new Error('chat not mocked');
  },
}: {
  strategy: 'json' | 'repl' | 'chat';
  parameters: NonNullable<VatConfig['parameters']>;
  sample?: SampleBackend;
  chat?: KernelLanguageModelServiceOptions['chat'];
}): Promise<{ result: unknown; logs: string[] }> => {
  const { logger, entries } = makeTestLogger();
  const kernel = await makeKernel(
    await makeSQLKernelDatabase({ dbFilename: ':memory:' }),
    true,
    logger,
  );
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
      agent: { bundleSpec: getBundleSpec(`${strategy}-agent-vat`), parameters },
    },
  });
  await waitUntilQuiescent(100);
  return {
    result: bootstrapResult && kunser(bootstrapResult),
    logs: extractTestLogs(entries, 'agent-vat'),
  };
};

/**
 * Script the JSON strategy's model. Its prompt ends with
 * `{"messageType":"assistant","`, which the reader prepends to the sample, so
 * each answer starts mid-object.
 *
 * @param messages - The assistant messages to answer with, in order.
 * @returns The sample backend.
 */
const makeJsonSample = (messages: string[]): SampleBackend =>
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
const makeReplSample = (statements: string[]): SampleBackend => {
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

const intent = 'What is 1 plus 2?';
const final = 'The sum is 3.';

describe('agent vat', () => {
  it.each([
    [
      'json',
      {
        sample: makeJsonSample([
          '[{"name":"add","args":{"summands":[1,2]}}]',
          `[{"name":"end","args":{"final":"${final}"}}]`,
        ]),
      },
    ],
    [
      'repl',
      {
        sample: makeReplSample([
          'await add({ summands: [1, 2] });',
          `await end({ final: "${final}" });`,
        ]),
      },
    ],
    [
      'chat',
      {
        chat: makeMockChat([
          [{ name: 'add', args: { summands: [1, 2] } }],
          final,
        ]),
      },
    ],
  ] as const)(
    'runs the %s agent against the kernel language model service',
    async (strategy, backends) => {
      const { result, logs } = await runAgentVat({
        strategy,
        parameters: {
          model: 'test-model',
          intent,
          capabilities: ['add'],
        },
        ...backends,
      });
      expect(logs).toStrictEqual([
        'add {"summands":[1,2]}',
        `result: ${final}`,
      ]);
      expect(result).toBe(final);
    },
  );

  it('reports an agent that exhausts its budget', async () => {
    const { result, logs } = await runAgentVat({
      strategy: 'json',
      parameters: {
        model: 'test-model',
        intent,
        capabilities: ['count'],
        invocationBudget: 1,
      },
      sample: makeJsonSample(['[{"name":"count","args":{"word":"three"}}]']),
    });
    expect(logs).toStrictEqual([
      'count {"word":"three"}',
      'error: Failed to complete task in 1 attempt\n1: Invocation budget exceeded',
    ]);
    expect(result).toBeUndefined();
  });
});
