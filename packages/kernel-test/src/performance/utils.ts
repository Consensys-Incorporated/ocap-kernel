import { NodejsPlatformServices } from '@consensys/kernel-node-runtime';
import type { KernelDatabase } from '@consensys/kernel-store';
import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import { Logger } from '@consensys/logger';
import { kunser } from '@consensys/ocap-kernel';
import type { ClusterConfig, Kernel, KRef } from '@consensys/ocap-kernel';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { makeTrackedKernel } from '../utils.ts';

// Large enough to reach 1e6 in 100 messages, small enough that no one message
// carries an unrealistic number of slots.
const MINT_BATCH = 10_000;

/**
 * Whether a string is a positive integer, written without sign, exponent or
 * leading zeros.
 *
 * @param value - The string.
 * @returns Whether it is one.
 */
export const isNat = (value: string): boolean => /^[1-9]\d*$/u.test(value);

/**
 * Parse a positive integer.
 *
 * @param value - The string.
 * @returns The number.
 */
export function coerceNat(value: string): number {
  if (!isNat(value)) {
    throw new Error(`expected a positive integer, got "${value}"`);
  }
  return Number(value);
}

/**
 * Parse a comma-separated list of positive integers.
 *
 * @param value - The string.
 * @returns The numbers.
 */
export function coerceNats(value: string): number[] {
  const items = value.split(',');
  if (!items.every(isNat)) {
    throw new Error(
      `expected a comma-separated list of positive integers, got "${value}"`,
    );
  }
  return items.map(Number);
}

/**
 * Read an environment variable, if set, so that a malformed value throws
 * rather than leaving a profile to run on `NaN` or zero.
 *
 * @param name - The variable's name.
 * @param coerce - Parses its value.
 * @returns The parsed value, or `undefined` if it is unset.
 */
export function fromEnv<Value>(
  name: string,
  coerce: (value: string) => Value,
): Value | undefined {
  // oxlint-disable-next-line node/no-process-env
  const value = process.env[name];
  if (value === undefined) {
    return undefined;
  }
  try {
    return coerce(value);
  } catch (error) {
    throw new Error(`${name}: ${(error as Error).message}`, { cause: error });
  }
}

export type Stats = {
  min: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  mean: number;
};

/**
 * Summarize a set of timings.
 *
 * @param samples - Timings in milliseconds.
 * @returns The summary statistics.
 */
export function summarize(samples: number[]): Stats {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (quantile: number): number =>
    sorted[
      Math.min(sorted.length - 1, Math.floor(quantile * sorted.length))
    ] as number;
  return {
    min: at(0),
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    max: at(1),
    mean: sum(sorted) / sorted.length,
  };
}

/**
 * Add up some numbers.
 *
 * @param values - The numbers.
 * @returns Their total.
 */
export function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/**
 * Count rows in the kernel's KV table.
 *
 * @param kernelDatabase - The kernel's database.
 * @param glob - SQLite GLOB pattern for the keys to count.
 * @returns The number of matching rows.
 */
export function countKeys(kernelDatabase: KernelDatabase, glob = '*'): number {
  const [row] = kernelDatabase.executeQuery(
    `SELECT count(*) AS n FROM kv WHERE key GLOB '${glob}'`,
  );
  return Number(row?.n);
}

/**
 * A kernel to profile, with holder/minter vat pairs to send to.
 */
export type ProfileKernel = {
  kernel: Kernel;
  kernelDatabase: KernelDatabase;
  /** Bytes in the kernel's database file. */
  getDbBytes: () => Promise<number>;
  /** Send to the holder of pair `pair % pairs`, and unserialize the reply. */
  send: (pair: number, method: string, args?: unknown[]) => Promise<unknown>;
  /** As `send`, but the raw `queueMessage` result. */
  sendRaw: (
    pair: number,
    method: string,
    args?: unknown[],
  ) => ReturnType<Kernel['queueMessage']>;
  /** How many tokens each pair's holder holds. */
  held: number[];
  /** Grow every pair's holdings to at least `perPair` tokens. */
  grow: (perPair: number) => Promise<void>;
  /** Stop the kernel and delete its database. */
  dispose: () => Promise<void>;
};

/**
 * Make a kernel with `pairs` holder/minter vat pairs, each in a subcluster of
 * its own. The holder imports and keeps every token its minter mints, so that
 * each token is a live kref.
 *
 * @param pairs - How many pairs to launch.
 * @returns The kernel and ways to drive it.
 */
export async function makeProfileKernel(pairs: number): Promise<ProfileKernel> {
  // A file rather than `:memory:`, so the profile includes disk I/O as a
  // deployed kernel sees it.
  const dbDir = await mkdtemp(path.join(os.tmpdir(), 'kernel-perf-'));
  const dbFilename = path.join(dbDir, 'kernel.db');
  let kernel: Kernel | undefined;
  // The `utils.ts` teardown stops the kernel too, but only after this
  // directory would be gone.
  const dispose = async (): Promise<void> => {
    await kernel?.stop();
    await rm(dbDir, { recursive: true, force: true });
  };

  const config: ClusterConfig = {
    bootstrap: 'holder',
    vats: {
      holder: { bundleSpec: getBundleSpec('kref-holder-vat') },
      minter: { bundleSpec: getBundleSpec('kref-minter-vat') },
    },
  };
  const holders: KRef[] = [];
  let kernelDatabase: KernelDatabase;
  try {
    kernelDatabase = await makeSQLKernelDatabase({ dbFilename });
    const logger = new Logger({ transports: [] });
    // Reference count auditing walks the whole store every crank, so it is
    // left off here.
    kernel = await makeTrackedKernel(
      new NodejsPlatformServices({ logger }),
      kernelDatabase,
      { resetStorage: true, logger },
    );
    for (let pair = 0; pair < pairs; pair += 1) {
      holders.push((await kernel.launchSubcluster(config)).rootKref);
    }
  } catch (error) {
    // The caller never gets `dispose`, so clean up here.
    await dispose().catch(() => undefined);
    throw error;
  }
  const running = kernel;

  const sendRaw = async (
    pair: number,
    method: string,
    args: unknown[] = [],
  ): ReturnType<Kernel['queueMessage']> =>
    running.queueMessage(holders[pair % pairs] as KRef, method, args);
  const send = async (
    pair: number,
    method: string,
    args: unknown[] = [],
  ): Promise<unknown> => kunser(await sendRaw(pair, method, args));

  const held: number[] = Array.from({ length: pairs }, () => 0);
  const grow = async (perPair: number): Promise<void> => {
    // Round robin, so that every pair's c-lists grow together.
    while (held.some((count) => count < perPair)) {
      for (let pair = 0; pair < pairs; pair += 1) {
        const count = held[pair] as number;
        if (count < perPair) {
          held[pair] = (await send(pair, 'grow', [
            Math.min(MINT_BATCH, perPair - count),
          ])) as number;
        }
      }
    }
  };

  return {
    kernel: running,
    kernelDatabase,
    getDbBytes: async () => (await stat(dbFilename)).size,
    send,
    sendRaw,
    held,
    grow,
    dispose,
  };
}

/**
 * Send `count` messages from `concurrency` clients at once, each sending its
 * next as soon as its last is answered.
 *
 * @param options - Options bag.
 * @param options.send - Sends message `n`, and checks the reply.
 * @param options.count - How many messages to send in all.
 * @param options.concurrency - How many clients send at once.
 * @returns The latency of each message and the time it took to send them all.
 */
export async function runClosedLoop({
  send,
  count,
  concurrency,
}: {
  send: (message: number) => Promise<void>;
  count: number;
  concurrency: number;
}): Promise<{ latencies: number[]; elapsedMs: number }> {
  const latencies: number[] = [];
  let next = 0;
  const client = async (): Promise<void> => {
    while (next < count) {
      const message = next;
      next += 1;
      const start = performance.now();
      await send(message);
      latencies.push(performance.now() - start);
    }
  };
  const start = performance.now();
  await Promise.all(Array.from({ length: concurrency }, client));
  return { latencies, elapsedMs: performance.now() - start };
}

/**
 * Render rows as a Markdown table.
 *
 * @param headers - The column headers.
 * @param rows - The cells, row by row.
 * @returns The table.
 */
export function toMarkdown(headers: string[], rows: string[][]): string {
  return [headers, headers.map(() => '---:'), ...rows]
    .map((cells) => `| ${cells.join(' | ')} |`)
    .join('\n');
}

/**
 * Where profiles leave their results tables. The performance workflow uploads
 * it.
 */
export const RESULTS_DIR = fileURLToPath(
  new URL('../../logs/performance/', import.meta.url),
);

/**
 * Write a profile's results table to {@link RESULTS_DIR}, from which the
 * performance workflow shows it in the run summary. Profiles call it after each
 * step, so that a run cut short keeps the steps it finished.
 *
 * @param stem - The file name, less its extension.
 * @param table - The Markdown table.
 */
export async function writeTable(stem: string, table: string): Promise<void> {
  const platform = `Node ${process.version}, ${os.cpus().length}× ${os.cpus()[0]?.model ?? 'unknown CPU'}, ${(os.totalmem() / 2 ** 30).toFixed(0)} GiB`;
  await mkdir(RESULTS_DIR, { recursive: true });
  await writeFile(
    path.join(RESULTS_DIR, `${stem}.md`),
    `### ${stem}\n\n${platform}\n\n${table}\n`,
  );
}

/**
 * Print a profile's finished results table.
 *
 * @param stem - The profile's name.
 * @param table - The Markdown table.
 */
export function printTable(stem: string, table: string): void {
  // Shown through the filter in `vitest.config.perf.ts`.
  // oxlint-disable-next-line no-console
  console.log(`[performance] ${stem}\n\n${table}\n`);
}

/**
 * Format milliseconds for a table.
 *
 * @param value - Milliseconds.
 * @returns The formatted value.
 */
export const ms = (value: number): string => value.toFixed(3);

/**
 * Format bytes as MiB for a table.
 *
 * @param bytes - Bytes.
 * @returns The formatted value.
 */
export const mib = (bytes: number): string => (bytes / 2 ** 20).toFixed(1);

/**
 * Locate a bundle among the performance vats.
 *
 * @param name - The bundle's name.
 * @returns The bundle's URL.
 */
function getBundleSpec(name: string): string {
  return new URL(`./vats/${name}.bundle`, import.meta.url).toString();
}
