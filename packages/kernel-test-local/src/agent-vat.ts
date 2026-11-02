import { agentVatLogs, launchAgentVat } from '@ocap/kernel-test/agent-driver';

import { makeLocalKernel } from './local-kernel.ts';

/**
 * Run the agent vat of `@ocap/kernel-test` on a fresh hardened kernel whose
 * language model service answers from the given backends. The kernel is
 * stopped afterwards.
 *
 * @param args - As for `launchAgentVat`.
 * @returns The agent's result, or `undefined` if it failed, and the vat's
 * log lines.
 */
export const runAgentVat = async (
  args: Parameters<typeof launchAgentVat>[1],
): Promise<{ result: unknown; logs: string[] }> => {
  const { kernel, entries } = await makeLocalKernel();
  try {
    const result = await launchAgentVat(kernel, args);
    return { result, logs: agentVatLogs(entries) };
  } finally {
    await kernel.stop();
  }
};
