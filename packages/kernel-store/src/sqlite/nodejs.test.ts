import { Logger, makeArrayTransport } from '@consensys/logger';
import type { LogEntry } from '@consensys/logger';
import Sqlite from 'better-sqlite3';
import { mkdir } from 'node:fs/promises';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { SQL_QUERIES } from './common.ts';
import { makeSQLKernelDatabase, getDBFilename } from './nodejs.ts';
import type { KernelDatabase } from '../types.ts';

const mockKVData = [
  { key: 'key1', value: 'value1' },
  { key: 'key2', value: 'value2' },
];

const mockKVDataForMap: [string, string][] = [
  ['key1', 'value1'],
  ['key2', 'value2'],
];

const makeMockStatement = () => ({
  run: vi.fn(),
  get: vi.fn(),
  all: vi.fn(),
  pluck: vi.fn(),
  iterate: vi.fn(() => mockKVData),
});

const mockStatement = makeMockStatement();
const mockBegin = makeMockStatement();
const mockCommit = makeMockStatement();
const mockAbort = makeMockStatement();

const mockDb = {
  prepare: vi.fn((sql: string) => {
    switch (sql) {
      case SQL_QUERIES.BEGIN_TRANSACTION:
        return mockBegin;
      case SQL_QUERIES.COMMIT_TRANSACTION:
        return mockCommit;
      case SQL_QUERIES.ABORT_TRANSACTION:
        return mockAbort;
      default:
        return mockStatement;
    }
  }),
  transaction: vi.fn((fn) => fn),
  exec: vi.fn(),
  // better-sqlite3 reports this live, so the mock has to move it the way SQLite
  // would: running BEGIN, COMMIT or ABORT is what changes it.
  inTransaction: false,

  _spStack: [] as string[],
  close: vi.fn(),
};

const resetStatements = (): void => {
  [mockStatement, mockBegin, mockCommit, mockAbort].forEach((statement) =>
    Object.values(statement).forEach((mock) => mock.mockReset()),
  );
  mockStatement.iterate.mockReturnValue(mockKVData);
  mockBegin.run.mockImplementation(() => {
    mockDb.inTransaction = true;
  });
  mockCommit.run.mockImplementation(() => {
    mockDb.inTransaction = false;
  });
  mockAbort.run.mockImplementation(() => {
    mockDb.inTransaction = false;
  });
};
resetStatements();

vi.mock('better-sqlite3', () => ({
  default: vi.fn(function () {
    return mockDb;
  }),
}));

vi.mock('node:fs/promises', () => ({
  mkdir: vi.fn(),
}));

vi.mock('node:os', () => ({
  tmpdir: vi.fn(() => '/mock-tmpdir'),
}));

describe('makeSQLKernelDatabase', () => {
  const mockMkdir = vi.mocked(mkdir).mockResolvedValue('');

  beforeEach(() => {
    resetStatements();
    mockDb.inTransaction = false;
    mockDb._spStack = [];
  });

  it('creates kv table', async () => {
    await makeSQLKernelDatabase({});
    expect(mockDb.prepare).toHaveBeenCalledWith(SQL_QUERIES.CREATE_TABLE);
    expect(mockDb.prepare).toHaveBeenCalledWith(SQL_QUERIES.CREATE_TABLE_VS);
  });

  it('opens the database without statement logging', async () => {
    const entries: LogEntry[] = [];
    const logger = new Logger({ transports: [makeArrayTransport(entries)] });

    await makeSQLKernelDatabase({ dbFilename: 'test.db', logger });

    const [, options] = vi.mocked(Sqlite).mock.calls[0] ?? [];
    expect(options?.verbose).toBeUndefined();
    expect(entries).toContainEqual(
      expect.objectContaining({
        message: 'dbPath:',
        data: ['/mock-tmpdir/ocap-sqlite/test.db'],
      }),
    );
  });

  it('keeps store contents out of the log', async () => {
    const entries: LogEntry[] = [];
    const logger = new Logger({ transports: [makeArrayTransport(entries)] });
    mockStatement.get.mockReturnValue('value1');
    mockStatement.iterate.mockReturnValue([{ key: 'key1', value: 'value1' }]);

    const db = await makeSQLKernelDatabase({ logger });
    const store = db.kernelKVStore;
    store.set('key1', 'value1');
    store.get('key1');
    store.getNextKey('key1');
    store.delete('key1');
    const vatStore = db.makeVatStore('v1');
    vatStore.updateKVData([['key1', 'value1']], ['key1']);
    vatStore.getKVData();

    const logged = JSON.stringify(entries);
    expect(logged).not.toContain('key1');
    expect(logged).not.toContain('value1');
  });

  it('get retrieves a value by key', async () => {
    const mockValue = 'test-value';
    mockStatement.get.mockReturnValue(mockValue);
    const db = await makeSQLKernelDatabase({});
    const store = db.kernelKVStore;
    const result = store.get('test-key');
    expect(result).toBe(mockValue);
    expect(mockStatement.get).toHaveBeenCalledWith('test-key');
  });

  it('getRequired throws when key not found', async () => {
    mockStatement.get.mockReturnValue(undefined);
    const db = await makeSQLKernelDatabase({});
    const store = db.kernelKVStore;
    expect(() => store.getRequired('missing-key')).toThrowError(
      "no record matching key 'missing-key'",
    );
  });

  it('set inserts or updates a value', async () => {
    const db = await makeSQLKernelDatabase({});
    const store = db.kernelKVStore;
    store.set('test-key', 'test-value');
    expect(mockStatement.run).toHaveBeenCalledWith('test-key', 'test-value');
  });

  it('delete removes a key-value pair', async () => {
    const db = await makeSQLKernelDatabase({});
    const store = db.kernelKVStore;
    store.delete('test-key');
    expect(mockStatement.run).toHaveBeenCalledWith('test-key');
  });

  it('clear empties every table', async () => {
    const store = await makeSQLKernelDatabase({});
    mockStatement.run.mockClear();
    store.clear();
    expect(mockStatement.run).toHaveBeenCalledTimes(3);
  });

  it('executeQuery runs arbitrary SQL queries', async () => {
    const mockResults = [{ key: 'value' }];
    mockStatement.all.mockReturnValue(mockResults);
    const store = await makeSQLKernelDatabase({});
    const result = store.executeQuery('SELECT * FROM kv');
    expect(result).toStrictEqual(mockResults);
  });

  it('getNextKey returns the next key in sequence', async () => {
    const mockNextKey = 'next-key';
    mockStatement.get.mockReturnValue(mockNextKey);
    const db = await makeSQLKernelDatabase({});
    const store = db.kernelKVStore;
    const result = store.getNextKey('current-key');
    expect(result).toBe(mockNextKey);
    expect(mockStatement.get).toHaveBeenCalledWith('current-key');
  });

  it('makeVatStore returns a VatStore', async () => {
    const db = await makeSQLKernelDatabase({});
    const vatStore = db.makeVatStore('vvat');
    expect(Object.keys(vatStore).sort()).toStrictEqual([
      'getKVData',
      'getKVValue',
      'updateKVData',
    ]);
  });

  it('vatStore.getKVData returns the data', async () => {
    const db = await makeSQLKernelDatabase({});
    const vatStore = db.makeVatStore('vvat');
    const data = vatStore.getKVData();
    expect(data).toStrictEqual([...mockKVDataForMap]);
  });

  it('vatStore.getKVValue returns one entry, or nothing', async () => {
    const db = await makeSQLKernelDatabase({});
    const vatStore = db.makeVatStore('vvat');
    mockStatement.get.mockReturnValueOnce('value1');
    expect(vatStore.getKVValue('key1')).toBe('value1');
    expect(mockStatement.get).toHaveBeenCalledWith('vvat', 'key1');
    expect(vatStore.getKVValue('absent')).toBeUndefined();
  });

  it('vatStore.updateKVData updates the database', async () => {
    const db = await makeSQLKernelDatabase({});
    const vatStore = db.makeVatStore('vvat');
    vatStore.updateKVData([...mockKVDataForMap], ['del1', 'del2']);
    expect(mockStatement.run).toHaveBeenCalled(); // begin transaction
    expect(mockStatement.run).toHaveBeenCalledWith('vvat', 'key1', 'value1'); // set
    expect(mockStatement.run).toHaveBeenCalledWith('vvat', 'key2', 'value2'); // set
    expect(mockStatement.run).toHaveBeenCalledWith('vvat', 'del1'); // delete
    expect(mockStatement.run).toHaveBeenCalledWith('vvat', 'del2'); // delete
    expect(mockStatement.run).toHaveBeenCalled(); // commit transaction
  });

  describe('deleteVatStore functionality', () => {
    beforeEach(() => {
      Object.values(mockStatement).forEach((mock) => mock.mockReset());
    });

    it('deleteVatStore removes all data for a given vat', async () => {
      const db = await makeSQLKernelDatabase({});
      const vatId = 'test-vat';
      db.deleteVatStore(vatId);
      expect(mockDb.prepare).toHaveBeenCalledWith(SQL_QUERIES.DELETE_VS_ALL);
      expect(mockStatement.run).toHaveBeenCalledWith(vatId);
    });

    it('deleteVatStore handles empty vatId correctly', async () => {
      const db = await makeSQLKernelDatabase({});
      db.deleteVatStore('');
      expect(mockStatement.run).toHaveBeenCalledWith('');
    });

    it("deleteVatStore doesn't affect other vat stores", async () => {
      const db = await makeSQLKernelDatabase({});
      db.makeVatStore('vat1');
      const vatStore2 = db.makeVatStore('vat2');
      db.deleteVatStore('vat1');
      mockStatement.iterate.mockReturnValueOnce([
        { key: 'testKey', value: 'testValue' },
      ]);
      const data = vatStore2.getKVData();
      expect(data).toStrictEqual([['testKey', 'testValue']]);
      expect(mockStatement.iterate).toHaveBeenCalledWith('vat2');
    });

    it('deleteVatStore handles errors correctly', async () => {
      const db = await makeSQLKernelDatabase({});
      mockStatement.run.mockImplementationOnce(() => {
        throw new Error('Database error during delete');
      });
      expect(() => db.deleteVatStore('test-vat')).toThrowError(
        'Database error during delete',
      );
    });
  });

  describe('getDBFilename', () => {
    it('returns in-memory database path when label starts with ":"', async () => {
      const result = await getDBFilename(':memory:');
      expect(result).toBe(':memory:');
    });

    it('creates file-based database path for normal labels with .db suffix', async () => {
      const result = await getDBFilename('test.db');
      expect(result).toBe('/mock-tmpdir/ocap-sqlite/test.db');
      expect(mockMkdir).toHaveBeenCalledWith('/mock-tmpdir/ocap-sqlite', {
        recursive: true,
      });
    });

    it('returns absolute path as-is and ensures parent directory exists', async () => {
      const result = await getDBFilename('/home/user/.ocap/store.db');
      expect(result).toBe('/home/user/.ocap/store.db');
      expect(mockMkdir).toHaveBeenCalledWith('/home/user/.ocap', {
        recursive: true,
      });
    });
  });

  describe('savepoint functionality', () => {
    it('runs the transaction statements it prepared', async () => {
      const db = await makeSQLKernelDatabase({});

      db.createSavepoint('t0');
      expect(mockBegin.run).toHaveBeenCalledOnce();
      expect(mockDb.exec).toHaveBeenCalledWith('SAVEPOINT t0');

      db.releaseSavepoint('t0');
      expect(mockDb.exec).toHaveBeenCalledWith('RELEASE SAVEPOINT t0');
      expect(mockCommit.run).toHaveBeenCalledOnce();

      db.createSavepoint('t1');
      db.rollbackSavepoint('t1');
      expect(mockDb.exec).toHaveBeenCalledWith('ROLLBACK TO SAVEPOINT t1');
      expect(mockAbort.run).toHaveBeenCalledOnce();
    });
  });

  it.each([
    {
      what: 'a kv write',
      write: (kdb: KernelDatabase) => kdb.kernelKVStore.set('k', 'v'),
    },
    {
      what: 'a kv delete',
      write: (kdb: KernelDatabase) => kdb.kernelKVStore.delete('k'),
    },
    {
      what: 'a clear',
      write: (kdb: KernelDatabase) => kdb.clear(),
    },
    {
      what: 'a vatstore delete',
      write: (kdb: KernelDatabase) => kdb.deleteVatStore('v1'),
    },
    {
      what: 'a vatstore update',
      write: (kdb: KernelDatabase) =>
        kdb.makeVatStore('v1').updateKVData([['k', 'v']], []),
    },
  ])(
    'refuses $what once SQLite rolls the transaction back',
    async ({ write }) => {
      const kdb = await makeSQLKernelDatabase({});
      kdb.createSavepoint('t0');
      mockDb.inTransaction = false;
      mockStatement.run.mockClear();

      expect(() => write(kdb)).toThrow('refusing writes until');
      expect(mockStatement.run).not.toHaveBeenCalled();
    },
  );

  it('logs an abort that fails while discarding a transaction', async () => {
    const entries: LogEntry[] = [];
    const logger = new Logger({ transports: [makeArrayTransport(entries)] });
    const kdb = await makeSQLKernelDatabase({ logger });
    kdb.createSavepoint('t0');
    mockDb.exec.mockImplementationOnce(() => {
      throw new Error('SQLITE_IOERR');
    });
    mockAbort.run.mockImplementationOnce(() => {
      throw new Error('SQLITE_IOERR: abort');
    });

    expect(() => kdb.rollbackSavepoint('t0')).toThrow('SQLITE_IOERR');

    expect(entries).toContainEqual(
      expect.objectContaining({
        level: 'error',
        message: 'failed to discard transaction after rollback',
      }),
    );
  });

  it('discards a vatstore update that better-sqlite3 could not roll back', async () => {
    const kdb = await makeSQLKernelDatabase({});
    // `db.transaction` began it, a write failed, and so did its ROLLBACK.
    mockDb.transaction.mockImplementationOnce(() => () => {
      mockDb.inTransaction = true;
      throw new Error('SQLITE_IOERR: ROLLBACK');
    });

    expect(() => kdb.makeVatStore('v1').updateKVData([['k', 'v']], [])).toThrow(
      'SQLITE_IOERR: ROLLBACK',
    );

    expect(mockAbort.run).toHaveBeenCalledOnce();
    expect(mockDb.inTransaction).toBe(false);
  });

  describe('close functionality', () => {
    it('closes the database', async () => {
      const db = await makeSQLKernelDatabase({});
      db.close();
      expect(mockDb.close).toHaveBeenCalled();
    });
  });
});
