import { makeMockChat } from '@consensys/kernel-language-model-service/test-utils';
import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import { describe, expect, it } from 'vitest';

import {
  agentVatLogs,
  launchAgentVat,
  makeJsonSample,
  makeReplSample,
} from './agent-driver.ts';
import { makeKernel, makeTestLogger } from './utils.ts';

/**
 * `launchAgentVat` on a fresh kernel.
 *
 * @param args - As for `launchAgentVat`.
 * @returns The agent's result, or `undefined` if it failed, and the vat's
 * log lines.
 */
const runAgentVat = async (
  args: Parameters<typeof launchAgentVat>[1],
): Promise<{ result: unknown; logs: string[] }> => {
  const { logger, entries } = makeTestLogger();
  const kernel = await makeKernel(
    await makeSQLKernelDatabase({ dbFilename: ':memory:' }),
    true,
    logger,
  );
  const result = await launchAgentVat(kernel, args);
  return { result, logs: agentVatLogs(entries) };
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
