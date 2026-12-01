import {
  AccountabilityRecordStruct,
  recordRow,
  recordTrace,
} from '@metamask/ocap-kernel/accountability';
import type {
  AccountabilityRecord,
  AccountabilityRecordFilter,
} from '@metamask/ocap-kernel/accountability';
import { array, assert } from '@metamask/superstruct';
import { isJsonRpcFailure } from '@metamask/utils';
import { setTimeout as sleep } from 'node:timers/promises';

import { sendCommand, writeRpcError } from './daemon-client.ts';

/**
 * A record filter from command line options: an option left out is no
 * condition.
 *
 * @param options - The options, each as yargs parsed it.
 * @returns The filter.
 */
export function recordsFilter(
  options: Partial<{
    [Key in keyof AccountabilityRecordFilter & string]: unknown;
  }>,
): AccountabilityRecordFilter {
  return Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined),
  ) as AccountabilityRecordFilter;
}

const columns = [
  'Seq',
  'Crank',
  'Kind',
  'Witness',
  'Object',
  'From',
  'To',
  'Detail',
  'Trace',
] as const;

/**
 * A record's cells, in the order of {@link columns}.
 *
 * @param record - The record.
 * @returns The cells.
 */
const cellsOf = (record: AccountabilityRecord): string[] => {
  const row = recordRow(record);
  return [
    String(record.seq),
    String(record.crankNumber),
    record.kind,
    record.witness,
    row.object,
    row.from,
    row.to,
    row.detail,
    recordTrace(record)?.label ?? '',
  ];
};

/**
 * Lay records out as a text table, the columns of the Accountability tab.
 *
 * @param records - The records.
 * @param options - Options.
 * @param options.header - Whether to start with the column names.
 * @returns The table, one line per record, each ending in a newline.
 */
export function formatRecords(
  records: AccountabilityRecord[],
  { header = true }: { header?: boolean } = {},
): string {
  const rows = records.map(cellsOf);
  const widths = columns.map((column, index) =>
    Math.max(column.length, ...rows.map((row) => row[index]?.length ?? 0)),
  );
  const line = (cells: readonly string[]): string =>
    `${cells
      .map((cell, index) => cell.padEnd(widths[index] ?? 0))
      .join('  ')
      .trimEnd()}\n`;
  return [...(header ? [line(columns)] : []), ...rows.map(line)].join('');
}

export type RecordsOptions = {
  filter: AccountabilityRecordFilter;
  /** Print the records themselves, one per line, rather than a table. */
  json?: boolean;
  /** Keep polling for records written after the last one printed. */
  follow?: boolean;
  /** How often to poll, when following. */
  intervalMs?: number;
  /** What stops the following. */
  signal?: AbortSignal;
  timeoutMs?: number | undefined;
};

/**
 * Print the kernel's accountability records.
 *
 * @param socketPath - The daemon socket path.
 * @param options - Which records, how to print them, and whether to follow.
 * @param options.filter - Which records.
 * @param options.json - Whether to print the records themselves, one per line.
 * @param options.follow - Whether to keep polling for records after the last.
 * @param options.intervalMs - How often to poll, when following.
 * @param options.signal - What stops the following.
 * @param options.timeoutMs - Read timeout in milliseconds.
 */
export async function handleDaemonRecords(
  socketPath: string,
  {
    filter,
    json = false,
    follow = false,
    intervalMs = 1000,
    signal,
    timeoutMs,
  }: RecordsOptions,
): Promise<void> {
  let { afterSeq } = filter;
  let header = true;
  for (;;) {
    const response = await sendCommand({
      socketPath,
      method: 'getAccountabilityRecords',
      params: { ...filter, ...(afterSeq === undefined ? {} : { afterSeq }) },
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    if (isJsonRpcFailure(response)) {
      writeRpcError(response);
      return;
    }
    const { result: records } = response;
    assert(records, array(AccountabilityRecordStruct));
    if (json) {
      process.stdout.write(
        records.map((record) => `${JSON.stringify(record)}\n`).join(''),
      );
    } else if (records.length > 0 || !follow) {
      process.stdout.write(formatRecords(records, { header }));
      header = false;
    }
    afterSeq = records.at(-1)?.seq ?? afterSeq;
    if (!follow || signal?.aborted) {
      return;
    }
    try {
      await sleep(intervalMs, undefined, { signal });
    } catch {
      return; // Told to stop while waiting.
    }
  }
}
