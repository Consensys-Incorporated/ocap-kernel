import '@consensys/kernel-shims/endoify';
import type {
  AccountabilityExport,
  AccountabilityRecord,
} from '@consensys/ocap-kernel/accountability';
import type { Json, JsonRpcSuccess } from '@metamask/utils';
import { open } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import { sendCommand } from './daemon-client.ts';
import {
  formatRecords,
  handleDaemonRecords,
  handleDaemonRecordsExport,
  handleDaemonRecordsPrune,
  recordFilterOf,
} from './records.ts';

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  open: vi.fn(),
}));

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

describe('recordFilterOf', () => {
  it('names the filter fields the options stand for, dropping those not given', () => {
    expect(
      recordFilterOf({
        kind: 'delivery',
        witness: undefined,
        kref: undefined,
        involving: undefined,
        endpoint: undefined,
        sender: 'v1',
        trace: undefined,
        crank: undefined,
        'through-crank': 10,
        'after-seq': 0,
        limit: undefined,
      }),
    ).toStrictEqual({
      kind: 'delivery',
      sender: 'v1',
      throughCrank: 10,
      afterSeq: 0,
    });
  });

  it('refuses a count that is not one, naming the option', () => {
    expect(() =>
      recordFilterOf({
        kind: undefined,
        witness: undefined,
        kref: undefined,
        involving: undefined,
        endpoint: undefined,
        sender: undefined,
        trace: undefined,
        crank: undefined,
        'through-crank': undefined,
        'after-seq': undefined,
        limit: -1,
      }),
    ).toThrow('--limit must be a non-negative integer, got: -1');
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
    expect({ stdout, stderr }).toStrictEqual({
      stdout: formatRecords(records),
      stderr: '',
    });
  });

  it('says when the read reached its limit', async () => {
    vi.mocked(sendCommand).mockResolvedValueOnce(success(records));
    await handleDaemonRecords(socketPath, { filter: { limit: 2 } });
    expect(stderr).toBe(
      'Limit of 2 records reached; raise --limit to read more.\n',
    );
  });

  it('gives up on a read in progress when told to, saying nothing', async () => {
    const controller = new AbortController();
    vi.mocked(sendCommand).mockImplementationOnce(async ({ signal }) => {
      controller.abort();
      signal?.throwIfAborted();
      return success([]);
    });
    await handleDaemonRecords(socketPath, {
      filter: {},
      signal: controller.signal,
    });
    expect({ stdout, stderr, exitCode: process.exitCode }).toStrictEqual({
      stdout: '',
      stderr: '',
      exitCode: undefined,
    });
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

  // Real timers: fake ones do not reach `node:timers/promises`, and cannot
  // be installed under lockdown anyway.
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

describe('handleDaemonRecordsExport', () => {
  const page = (
    payload: Partial<AccountabilityExport['payload']>,
    signature = 'ff',
  ): AccountabilityExport => ({
    payload: {
      filter: { kind: 'delivery', limit: 1 },
      records,
      attestations: [],
      previous: null,
      complete: true,
      ...payload,
    },
    signer: '12D3KooWPeer',
    incarnationId: 'i',
    signature,
  });
  const whole = page({});
  const first = page({
    records: [records[0] as AccountabilityRecord],
    complete: false,
  });
  const second = page(
    {
      filter: { kind: 'delivery', limit: 1, afterSeq: 1 },
      records: [records[1] as AccountabilityRecord],
      previous: 'ff',
    },
    'ee',
  );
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

  it('prints the signed pages for the filter, each selected from where the one before left off', async () => {
    vi.mocked(sendCommand)
      .mockResolvedValueOnce(success(first))
      .mockResolvedValueOnce(success(second));
    await handleDaemonRecordsExport(socketPath, {
      filter: { kind: 'delivery', limit: 1 },
    });
    expect(
      vi.mocked(sendCommand).mock.calls.map(([call]) => call),
    ).toStrictEqual([
      {
        socketPath,
        method: 'exportAccountabilityRecords',
        params: { filter: { kind: 'delivery', limit: 1 } },
      },
      {
        socketPath,
        method: 'exportAccountabilityRecords',
        params: {
          filter: { kind: 'delivery', limit: 1, afterSeq: 1 },
          previous: 'ff',
        },
      },
    ]);
    expect(stdout).toBe(
      `[\n${JSON.stringify(first, null, 2)},\n${JSON.stringify(second, null, 2)}\n]\n`,
    );
  });

  it('starts from the record a filter names, then from where each page left off', async () => {
    vi.mocked(sendCommand)
      .mockResolvedValueOnce(success(first))
      .mockResolvedValueOnce(success(second));
    await handleDaemonRecordsExport(socketPath, {
      filter: { afterSeq: 5, limit: 1 },
    });
    expect(
      vi.mocked(sendCommand).mock.calls.map(([call]) => call.params),
    ).toStrictEqual([
      { filter: { afterSeq: 5, limit: 1 } },
      { filter: { afterSeq: 1, limit: 1 }, previous: 'ff' },
    ]);
  });

  /**
   * A file as `open` hands one over, recording what is done with it.
   *
   * @returns The file.
   */
  const makeFile = (): {
    chmod: ReturnType<typeof vi.fn>;
    write: Mock<(chunk: Buffer) => Promise<{ bytesWritten: number }>>;
    close: ReturnType<typeof vi.fn>;
  } => ({
    chmod: vi.fn(async () => undefined),
    write: vi.fn(async (chunk: Buffer) => ({ bytesWritten: chunk.length })),
    close: vi.fn(async () => undefined),
  });

  it('writes the pages to a new file, for its owner only, and says what it wrote', async () => {
    vi.mocked(sendCommand).mockResolvedValueOnce(success(whole));
    const file = makeFile();
    vi.mocked(open).mockResolvedValueOnce(file as never);
    await handleDaemonRecordsExport(socketPath, {
      filter: { kind: 'delivery' },
      out: '/tmp/records.json',
    });
    expect(open).toHaveBeenCalledExactlyOnceWith(
      '/tmp/records.json',
      'wx',
      0o600,
    );
    expect({
      chmod: file.chmod.mock.calls,
      written: file.write.mock.calls.map(([chunk]) => String(chunk)).join(''),
      closed: file.close.mock.calls.length,
      stdout,
      stderr,
    }).toStrictEqual({
      chmod: [[0o600]],
      written: `[\n${JSON.stringify(whole, null, 2)}\n]\n`,
      closed: 1,
      stdout: '',
      stderr:
        'Wrote 2 records and 0 attestations in 1 page, signed by 12D3KooWPeer, to /tmp/records.json\n',
    });
  });

  it('writes several pages to a file and counts them', async () => {
    vi.mocked(sendCommand)
      .mockResolvedValueOnce(success(first))
      .mockResolvedValueOnce(success(second));
    const file = makeFile();
    vi.mocked(open).mockResolvedValueOnce(file as never);
    await handleDaemonRecordsExport(socketPath, {
      filter: { kind: 'delivery', limit: 1 },
      out: '/tmp/records.json',
    });
    expect({
      written: file.write.mock.calls.map(([chunk]) => String(chunk)).join(''),
      stderr,
    }).toStrictEqual({
      written: `[\n${JSON.stringify(first, null, 2)},\n${JSON.stringify(second, null, 2)}\n]\n`,
      stderr:
        'Wrote 2 records and 0 attestations in 2 pages, signed by 12D3KooWPeer, to /tmp/records.json\n',
    });
  });

  it('writes the rest of a page a short write left', async () => {
    vi.mocked(sendCommand).mockResolvedValueOnce(success(whole));
    const file = makeFile();
    file.write.mockImplementationOnce(async (chunk: Buffer) => ({
      bytesWritten: Math.floor(chunk.length / 2),
    }));
    vi.mocked(open).mockResolvedValueOnce(file as never);
    await handleDaemonRecordsExport(socketPath, {
      filter: { kind: 'delivery' },
      out: '/tmp/records.json',
    });
    expect(file.write.mock.calls.map(([chunk]) => String(chunk))).toStrictEqual(
      [
        `[\n${JSON.stringify(whole, null, 2)}`,
        `[\n${JSON.stringify(whole, null, 2)}`.slice(
          Math.floor(`[\n${JSON.stringify(whole, null, 2)}`.length / 2),
        ),
        '\n]\n',
      ],
    );
  });

  it('leaves a file that exists alone unless told to replace it, for its owner only', async () => {
    vi.mocked(sendCommand).mockResolvedValue(success(whole));
    vi.mocked(open).mockRejectedValueOnce(
      Object.assign(new Error('exists'), { code: 'EEXIST' }),
    );
    await handleDaemonRecordsExport(socketPath, {
      filter: {},
      out: '/tmp/records.json',
    });
    expect({ stderr, exitCode: process.exitCode }).toStrictEqual({
      stderr: '/tmp/records.json exists; pass --overwrite to replace it.\n',
      exitCode: 1,
    });
    const file = makeFile();
    vi.mocked(open).mockResolvedValueOnce(file as never);
    await handleDaemonRecordsExport(socketPath, {
      filter: {},
      out: '/tmp/records.json',
      overwrite: true,
    });
    expect(open).toHaveBeenLastCalledWith('/tmp/records.json', 'w', 0o600);
    expect(file.chmod).toHaveBeenCalledExactlyOnceWith(0o600);
  });

  it.each([
    [
      'a page the kernel could not have signed',
      { ...whole, signature: 7 },
      /signature/u,
    ],
    [
      'a page with no records that says more follow',
      page({ records: [], complete: false }),
      /no records/u,
    ],
  ])('refuses %s', async (_what, sent, error) => {
    vi.mocked(sendCommand).mockResolvedValueOnce(success(sent));
    await expect(
      handleDaemonRecordsExport(socketPath, { filter: {} }),
    ).rejects.toThrow(error);
    expect(open).not.toHaveBeenCalled();
  });

  const refusal = {
    jsonrpc: '2.0' as const,
    id: '1',
    error: { code: -32603, message: 'Kernel run loop died' },
  };

  it('prints the error and sets the exit code when the daemon refuses', async () => {
    vi.mocked(sendCommand).mockResolvedValueOnce(refusal);
    await handleDaemonRecordsExport(socketPath, {
      filter: {},
      out: '/tmp/records.json',
    });
    expect({ stdout, stderr, exitCode: process.exitCode }).toStrictEqual({
      stdout: '',
      stderr: 'Error: Kernel run loop died (code -32603)\n',
      exitCode: 1,
    });
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the daemon refuses a later page',
      () => vi.mocked(sendCommand).mockResolvedValueOnce(refusal),
      () => undefined,
      `[\n${JSON.stringify(first, null, 2)}`,
      'Error: Kernel run loop died (code -32603)\n',
      undefined,
    ],
    [
      'a later page does not arrive',
      () =>
        vi
          .mocked(sendCommand)
          .mockRejectedValueOnce(new Error('Timeout waiting for response')),
      () => undefined,
      `[\n${JSON.stringify(first, null, 2)}`,
      '',
      'Timeout waiting for response',
    ],
    [
      "the first page's write fails",
      () => undefined,
      (file: ReturnType<typeof makeFile>) =>
        file.write.mockRejectedValueOnce(new Error('ENOSPC: no space left')),
      `[\n${JSON.stringify(first, null, 2)}`,
      '',
      'ENOSPC: no space left',
    ],
  ])(
    'leaves the file unterminated and says so when %s',
    async (_what, failLater, failWrite, written, printed, thrown) => {
      vi.mocked(sendCommand).mockResolvedValueOnce(success(first));
      failLater();
      const file = makeFile();
      failWrite(file);
      vi.mocked(open).mockResolvedValueOnce(file as never);
      const outcome = await handleDaemonRecordsExport(socketPath, {
        filter: {},
        out: '/tmp/records.json',
      }).then(
        () => undefined,
        (error: Error) => error.message,
      );
      expect({
        outcome,
        written: file.write.mock.calls.map(([chunk]) => String(chunk)).join(''),
        closed: file.close.mock.calls.length,
        stderr,
      }).toStrictEqual({
        outcome: thrown,
        written,
        closed: 1,
        stderr: `${printed}/tmp/records.json is incomplete.\n`,
      });
    },
  );
});

describe('handleDaemonRecordsPrune', () => {
  let stdout: string;

  beforeEach(() => {
    stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it.each([
    [3, 'Deleted 3 records.\n'],
    [1, 'Deleted 1 record.\n'],
  ])(
    'deletes the records the filter selects and says how many: %s',
    async (deleted, line) => {
      vi.mocked(sendCommand).mockResolvedValueOnce(success(deleted));
      await handleDaemonRecordsPrune(socketPath, {
        filter: { throughCrank: 10 },
        timeoutMs: 2000,
      });
      expect(sendCommand).toHaveBeenCalledExactlyOnceWith({
        socketPath,
        method: 'pruneAccountabilityRecords',
        params: { throughCrank: 10 },
        timeoutMs: 2000,
      });
      expect(stdout).toBe(line);
    },
  );

  it('sets the exit code when the daemon refuses', async () => {
    vi.mocked(sendCommand).mockResolvedValueOnce({
      jsonrpc: '2.0',
      id: '1',
      error: { code: -32602, message: 'Invalid params' },
    });
    await handleDaemonRecordsPrune(socketPath, { filter: {} });
    expect({ stdout, exitCode: process.exitCode }).toStrictEqual({
      stdout: '',
      exitCode: 1,
    });
  });
});
