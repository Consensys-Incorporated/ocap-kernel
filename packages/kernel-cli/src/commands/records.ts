import {
  AccountabilityExportStruct,
  AccountabilityRecordStruct,
  recordKinds,
  recordRow,
  recordTrace,
  witnesses,
} from '@consensys/ocap-kernel/accountability';
import type {
  AccountabilityExport,
  AccountabilityRecord,
  AccountabilityRecordFilter,
} from '@consensys/ocap-kernel/accountability';
import { array, assert, integer } from '@metamask/superstruct';
import { isJsonRpcFailure } from '@metamask/utils';
import { once } from 'node:events';
import { open } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { InferredOptionTypes } from 'yargs';

import { sendCommand, writeRpcError } from './daemon-client.ts';
import { formatTable } from '../table.ts';
import { filterOf, isErrorWithCode, parseCount } from '../utils.ts';

/** The record filter's fields as options, shared by the `records` commands. */
export const recordFilterOptions = {
  kind: {
    type: 'string',
    choices: recordKinds,
    describe: 'Records of this kind',
  },
  witness: {
    type: 'string',
    choices: witnesses,
    describe: "Records on this layer's word",
  },
  kref: { type: 'string', describe: 'Records of this object' },
  involving: {
    type: 'string',
    describe: 'Records whose endpoint or sender is this',
  },
  endpoint: { type: 'string', describe: 'Records whose endpoint is this' },
  sender: { type: 'string', describe: 'Records whose sender is this' },
  trace: { type: 'string', describe: 'Records on this trace' },
  crank: { type: 'number', describe: 'Records written in this crank' },
  'through-crank': {
    type: 'number',
    describe: 'Records written in cranks up to this one',
  },
  'after-seq': {
    type: 'number',
    describe: 'Records after this sequence number',
  },
  limit: { type: 'number', describe: 'At most this many records' },
} as const;

/**
 * The record filter the options name.
 *
 * @param args - The parsed options.
 * @returns The filter.
 * @throws If a count is not a non-negative integer.
 */
export const recordFilterOf = (
  args: InferredOptionTypes<typeof recordFilterOptions>,
): AccountabilityRecordFilter =>
  filterOf<AccountabilityRecordFilter>({
    kind: args.kind,
    witness: args.witness,
    kref: args.kref,
    involving: args.involving,
    endpoint: args.endpoint,
    sender: args.sender,
    trace: args.trace,
    crank: parseCount('crank', args.crank),
    throughCrank: parseCount('through-crank', args['through-crank']),
    afterSeq: parseCount('after-seq', args['after-seq']),
    limit: parseCount('limit', args.limit),
  });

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

/**
 * Print the kernel's accountability records.
 *
 * @param socketPath - The daemon socket path.
 * @param options - Which records, how to print them, and whether to follow.
 * @param options.filter - Which records.
 * @param options.json - Whether to print the records themselves, one per line.
 * @param options.follow - Whether to keep polling for records after the last.
 * @param options.intervalMs - How often to poll, when following.
 * @param options.signal - What stops the following, or a read in progress.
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
  }: {
    filter: AccountabilityRecordFilter;
    json?: boolean;
    follow?: boolean;
    intervalMs?: number;
    signal?: AbortSignal;
    timeoutMs?: number | undefined;
  },
): Promise<void> {
  let { afterSeq } = filter;
  let header = true;
  for (;;) {
    let response;
    try {
      response = await sendCommand({
        socketPath,
        method: 'getAccountabilityRecords',
        params: { ...filter, ...(afterSeq === undefined ? {} : { afterSeq }) },
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      if (signal?.aborted) {
        return;
      }
      throw error;
    }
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
    if (
      !follow &&
      filter.limit !== undefined &&
      records.length >= filter.limit
    ) {
      process.stderr.write(
        `Limit of ${count(filter.limit, 'record')} reached; raise --limit to read more.\n`,
      );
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

/** Where the pages of an export go, as JSON of an array of them. */
type ExportSink = {
  write(page: AccountabilityExport): Promise<void>;
  end(): Promise<void>;
  close(): Promise<void>;
};

/**
 * Open where an export goes: standard output, or a file readable by its
 * owner only.
 *
 * @param out - The file, if any.
 * @param overwrite - Whether to replace a file that exists.
 * @returns The sink, or undefined if the file exists and is to be left alone.
 */
async function openExportSink(
  out: string | undefined,
  overwrite: boolean,
): Promise<ExportSink | undefined> {
  let pages = 0;
  const text = (page: AccountabilityExport): string => {
    pages += 1;
    return `${pages === 1 ? '[\n' : ',\n'}${JSON.stringify(page, null, 2)}`;
  };
  if (out === undefined) {
    // Waits for a slow pipe to drain, so that no more than a page is queued.
    const write = async (chunk: string): Promise<void> => {
      if (!process.stdout.write(chunk)) {
        await once(process.stdout, 'drain');
      }
    };
    return harden({
      write: async (page) => write(text(page)),
      end: async () => write('\n]\n'),
      close: async () => undefined,
    });
  }
  let file;
  try {
    file = await open(out, overwrite ? 'w' : 'wx', 0o600);
  } catch (error) {
    if (!isErrorWithCode(error, 'EEXIST')) {
      throw error;
    }
    process.stderr.write(`${out} exists; pass --overwrite to replace it.\n`);
    process.exitCode = 1;
    return undefined;
  }
  // Readable by the owner only, as the records are under `$OCAP_HOME`;
  // the mode given on opening applies only to a file made then.
  await file.chmod(0o600);
  // A write may be short, on a pipe or a slow disk; every byte goes.
  const writeAll = async (chunk: string): Promise<void> => {
    let pending = Buffer.from(chunk, 'utf8');
    while (pending.length > 0) {
      const { bytesWritten } = await file.write(pending);
      pending = pending.subarray(bytesWritten);
    }
  };
  return harden({
    write: async (page) => writeAll(text(page)),
    end: async () => writeAll('\n]\n'),
    close: async () => file.close(),
  });
}

/**
 * Export the records a filter selects, with the attestations the kernel
 * holds, as pages signed by the kernel, each naming the one before: a JSON
 * array of them, to standard output or to a file. The filter's `limit` is
 * the page size. No more than a page is held at a time, here or in the
 * kernel.
 *
 * @param socketPath - Path to the daemon's socket.
 * @param options - Options bag.
 * @param options.filter - Which records.
 * @param options.out - The file to write; standard output if omitted.
 * @param options.overwrite - Whether to replace a file that exists.
 * @param options.timeoutMs - How long to wait for each page.
 */
export async function handleDaemonRecordsExport(
  socketPath: string,
  {
    filter,
    out,
    overwrite = false,
    timeoutMs,
  }: {
    filter: AccountabilityRecordFilter;
    out?: string | undefined;
    overwrite?: boolean;
    timeoutMs?: number | undefined;
  },
): Promise<void> {
  let sink: ExportSink | undefined;
  let ended = false;
  let { afterSeq } = filter;
  let previous: string | undefined;
  const summary = { pages: 0, records: 0, attestations: 0, signer: '' };
  try {
    for (;;) {
      const response = await sendCommand({
        socketPath,
        method: 'exportAccountabilityRecords',
        params: {
          filter: {
            ...filter,
            ...(afterSeq === undefined ? {} : { afterSeq }),
          },
          ...(previous === undefined ? {} : { previous }),
        },
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      });
      if (isJsonRpcFailure(response)) {
        writeRpcError(response);
        return;
      }
      const { result: page } = response;
      assert(page, AccountabilityExportStruct);
      const { records, attestations, complete } = page.payload;
      const last = records.at(-1);
      if (!complete && last === undefined) {
        throw new Error(
          'The kernel sent a page with no records that says more follow',
        );
      }
      sink ??= await openExportSink(out, overwrite);
      if (sink === undefined) {
        return;
      }
      await sink.write(page);
      summary.pages += 1;
      summary.records += records.length;
      summary.attestations += attestations.length;
      summary.signer = page.signer;
      if (complete) {
        break;
      }
      afterSeq = (last as AccountabilityRecord).seq;
      previous = page.signature;
    }
    await sink.end();
    ended = true;
  } finally {
    await sink?.close();
    if (!ended && out !== undefined && sink !== undefined) {
      process.stderr.write(`${out} is incomplete.\n`);
    }
  }
  if (out !== undefined) {
    process.stderr.write(
      `Wrote ${count(summary.records, 'record')} and ${count(summary.attestations, 'attestation')} in ${count(summary.pages, 'page')}, signed by ${summary.signer}, to ${out}\n`,
    );
  }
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
