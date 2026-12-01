import {
  AccountabilityExportStruct,
  AccountabilityRecordStruct,
  recordRow,
  recordTrace,
} from '@metamask/ocap-kernel/accountability';
import type {
  AccountabilityRecord,
  AccountabilityRecordFilter,
} from '@metamask/ocap-kernel/accountability';
import { array, assert, integer } from '@metamask/superstruct';
import { isJsonRpcFailure } from '@metamask/utils';
import { writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

import { sendCommand, writeRpcError } from './daemon-client.ts';
import { formatTable } from '../table.ts';

/**
 * A filter from command line options: an option left out is no condition.
 *
 * @param options - The options, each as yargs parsed it.
 * @returns The filter.
 */
export function filterOf<Filter extends object>(
  options: Partial<{ [Key in keyof Filter & string]: unknown }>,
): Filter {
  return Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined),
  ) as Filter;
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
export const formatRecords = (
  records: AccountabilityRecord[],
  options: { header?: boolean } = {},
): string => formatTable(columns, records.map(cellsOf), options);

/**
 * A count with its noun.
 *
 * @param howMany - The count.
 * @param noun - The noun, singular.
 * @returns The count and the noun, plural unless the count is one.
 */
const count = (howMany: number, noun: string): string =>
  `${howMany} ${noun}${howMany === 1 ? '' : 's'}`;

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

/**
 * Write the records a filter selects, with the attestations the kernel
 * holds, as a bundle signed by the kernel.
 *
 * @param socketPath - The daemon socket path.
 * @param options - Which records and where to write them.
 * @param options.filter - Which records.
 * @param options.out - The file to write; standard output if omitted.
 * @param options.timeoutMs - Read timeout in milliseconds.
 */
export async function handleDaemonRecordsExport(
  socketPath: string,
  {
    filter,
    out,
    timeoutMs,
  }: {
    filter: AccountabilityRecordFilter;
    out?: string | undefined;
    timeoutMs?: number | undefined;
  },
): Promise<void> {
  const response = await sendCommand({
    socketPath,
    method: 'exportAccountabilityRecords',
    params: filter,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  if (isJsonRpcFailure(response)) {
    writeRpcError(response);
    return;
  }
  const { result: bundle } = response;
  assert(bundle, AccountabilityExportStruct);
  const text = `${JSON.stringify(bundle, null, 2)}\n`;
  if (out === undefined) {
    process.stdout.write(text);
    return;
  }
  await writeFile(out, text);
  const { records, attestations } = bundle.payload;
  process.stderr.write(
    `Wrote ${count(records.length, 'record')} and ${count(attestations.length, 'attestation')}, signed by ${bundle.signer}, to ${out}\n`,
  );
}

/**
 * Delete the records a filter selects.
 *
 * @param socketPath - The daemon socket path.
 * @param options - Which records.
 * @param options.filter - Which records.
 * @param options.timeoutMs - Read timeout in milliseconds.
 */
export async function handleDaemonRecordsPrune(
  socketPath: string,
  {
    filter,
    timeoutMs,
  }: { filter: AccountabilityRecordFilter; timeoutMs?: number | undefined },
): Promise<void> {
  const response = await sendCommand({
    socketPath,
    method: 'pruneAccountabilityRecords',
    params: filter,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  if (isJsonRpcFailure(response)) {
    writeRpcError(response);
    return;
  }
  const { result: deleted } = response;
  assert(deleted, integer());
  process.stdout.write(`Deleted ${count(deleted, 'record')}.\n`);
}
