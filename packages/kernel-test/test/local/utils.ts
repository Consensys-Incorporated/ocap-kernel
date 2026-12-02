import { makeSQLKernelDatabase } from '@metamask/kernel-store/sqlite/nodejs';
import {
  Logger,
  makeArrayTransport,
  makeConsoleTransport,
} from '@metamask/logger';
import type { LogEntry } from '@metamask/logger';

import { agentVatLogs, launchAgentVat } from '../../src/agent-driver.ts';
import { makeKernel } from '../../src/utils.ts';
import { IGNORE_TAGS } from './constants.ts';

/**
 * Echo log entries to the console, less those with an ignored tag.
 *
 * @returns The transport.
 */
const makeFilteredConsoleTransport = (): ((entry: LogEntry) => void) => {
  if (IGNORE_TAGS.includes('all')) {
    return () => undefined;
  }
  const transport = makeConsoleTransport();
  return (entry) => {
    if (!IGNORE_TAGS.some((tag) => entry.tags.includes(tag))) {
      transport(entry);
    }
  };
};

/**
 * Run the agent vat on a fresh kernel whose language model service answers
 * from the given backends. The kernel is stopped after the test.
 *
 * @param args - As for `launchAgentVat`.
 * @returns The agent's result, or `undefined` if it failed, and the vat's
 * log lines.
 */
export const runAgentVat = async (
  args: Parameters<typeof launchAgentVat>[1],
): Promise<{ result: unknown; logs: string[] }> => {
  const entries: LogEntry[] = [];
  const logger = new Logger({
    transports: [makeFilteredConsoleTransport(), makeArrayTransport(entries)],
  });
  const kernel = await makeKernel(
    await makeSQLKernelDatabase({ dbFilename: ':memory:' }),
    true,
    logger,
  );
  const result = await launchAgentVat(kernel, args);
  return { result, logs: agentVatLogs(entries) };
};

/**
 * Generate a random letter.
 *
 * @returns A random letter.
 */
export function randomLetter(): string {
  return String.fromCharCode(Math.floor(Math.random() * 26) + 97);
}
