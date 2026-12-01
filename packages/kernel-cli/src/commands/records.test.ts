import '@metamask/kernel-shims/endoify';
import type { AccountabilityRecord } from '@metamask/ocap-kernel/accountability';
import type { Json, JsonRpcSuccess } from '@metamask/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sendCommand } from './daemon-client.ts';
import {
  formatRecords,
  handleDaemonRecords,
  recordsFilter,
} from './records.ts';

vi.mock('./daemon-client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./daemon-client.ts')>()),
  sendCommand: vi.fn(),
}));

const socketPath = '/tmp/test.sock';

const records = [
  {
    seq: 1,
    kind: 'introduction',
    witness: 'kernel',
    crankNumber: 1,
    kref: 'ko1',
    endpoint: 'v2',
    sender: 'v1',
    via: 'message',
  },
  {
    seq: 2,
    kind: 'delivery',
    witness: 'kernel',
    crankNumber: 2,
    target: 'ko1',
    targetEndpoint: 'v1',
    sender: 'v2',
    cause: 1,
    method: 'hello',
    slots: [],
    result: null,
    wallClock: 0,
    traceId: 't1',
    hop: 0,
    hopLimit: 8,
  },
] as unknown as AccountabilityRecord[];

const success = (result: unknown): JsonRpcSuccess => ({
  jsonrpc: '2.0',
  id: '1',
  result: result as Json,
});

describe('recordsFilter', () => {
  it('keeps the options given and drops the rest', () => {
    expect(
      recordsFilter({ kind: 'delivery', kref: undefined, crank: 3 }),
    ).toStrictEqual({ kind: 'delivery', crank: 3 });
  });
});

describe('formatRecords', () => {
  it('lays records out under the column names, padded to the widest', () => {
    expect(formatRecords(records)).toBe(
      [
        'Seq  Crank  Kind          Witness  Object  From  To  Detail                    Trace',
        '1    1      introduction  kernel   ko1     v1    v2  via message',
        '2    2      delivery      kernel   ko1     v2    v1  hello, caused in crank 1  t1 (0/8)',
      ]
        .map((line) => `${line}\n`)
        .join(''),
    );
  });

  it('leaves the column names out when told to', () => {
    expect(formatRecords(records.slice(0, 1), { header: false })).toBe(
      '1    1      introduction  kernel   ko1     v1    v2  via message\n',
    );
  });
});

describe('handleDaemonRecords', () => {
  let stdout: string;
  let stderr: string;

  beforeEach(() => {
    stdout = '';
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it('reads the records the filter selects and prints them as a table', async () => {
    vi.mocked(sendCommand).mockResolvedValueOnce(success(records));
    await handleDaemonRecords(socketPath, {
      filter: { kind: 'delivery', limit: 5 },
      timeoutMs: 2000,
    });
    expect(sendCommand).toHaveBeenCalledExactlyOnceWith({
      socketPath,
      method: 'getAccountabilityRecords',
      params: { kind: 'delivery', limit: 5 },
      timeoutMs: 2000,
    });
    expect(stdout).toBe(formatRecords(records));
  });

  it('prints the records themselves, one per line, as JSON', async () => {
    vi.mocked(sendCommand).mockResolvedValueOnce(success(records));
    await handleDaemonRecords(socketPath, { filter: {}, json: true });
    expect(
      stdout
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    ).toStrictEqual(records);
  });

  it('prints the error and sets the exit code when the daemon refuses', async () => {
    vi.mocked(sendCommand).mockResolvedValueOnce({
      jsonrpc: '2.0',
      id: '1',
      error: { code: -32602, message: 'Invalid params' },
    });
    await handleDaemonRecords(socketPath, { filter: {} });
    expect({ stdout, stderr, exitCode: process.exitCode }).toStrictEqual({
      stdout: '',
      stderr: 'Error: Invalid params (code -32602)\n',
      exitCode: 1,
    });
  });

  it('refuses a record the kernel could not have written', async () => {
    vi.mocked(sendCommand).mockResolvedValueOnce(
      success([{ ...records[0], kind: 'teleportation' }]),
    );
    await expect(
      handleDaemonRecords(socketPath, { filter: {} }),
    ).rejects.toThrow(/satisfy a union/u);
  });

  it('follows the records as they are written, reading after the last seen', async () => {
    const controller = new AbortController();
    vi.mocked(sendCommand)
      .mockResolvedValueOnce(success([]))
      .mockResolvedValueOnce(success(records.slice(0, 1)))
      .mockResolvedValueOnce(success([]))
      .mockImplementationOnce(async () => {
        controller.abort();
        return success(records.slice(1));
      });
    await handleDaemonRecords(socketPath, {
      filter: { kind: 'delivery', afterSeq: 0 },
      follow: true,
      intervalMs: 1,
      signal: controller.signal,
    });
    expect(
      vi.mocked(sendCommand).mock.calls.map(([{ params }]) => params),
    ).toStrictEqual([
      { kind: 'delivery', afterSeq: 0 },
      { kind: 'delivery', afterSeq: 0 },
      { kind: 'delivery', afterSeq: 1 },
      { kind: 'delivery', afterSeq: 1 },
    ]);
    expect(stdout).toBe(
      formatRecords(records.slice(0, 1)) +
        formatRecords(records.slice(1), { header: false }),
    );
  });

  it('stops following at once when told to while waiting', async () => {
    const controller = new AbortController();
    vi.mocked(sendCommand).mockImplementation(async () => {
      setTimeout(() => controller.abort(), 10);
      return success([]);
    });
    await handleDaemonRecords(socketPath, {
      filter: {},
      follow: true,
      intervalMs: 60_000,
      signal: controller.signal,
    });
    expect(sendCommand).toHaveBeenCalledTimes(1);
  });
});
