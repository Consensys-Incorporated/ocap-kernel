import { Logger } from '@consensys/logger';
import type {
  Database as SqliteDatabase,
  PreparedStatement,
  Sqlite3Static,
} from '@sqlite.org/sqlite-wasm';
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';

import {
  DEFAULT_DB_FILENAME,
  SQL_QUERIES,
  buildAccountabilityRecordsCount,
  buildAccountabilityRecordsDelete,
  buildAccountabilityRecordsQuery,
  accountabilityRecordRowFromValues,
} from './common.ts';
import { getDBFolder } from './env.ts';
import { makeTransactionMethods } from './transactions.ts';
import type { TransactionMethods } from './transactions.ts';
import type {
  KVStore,
  VatStore,
  KernelDatabase,
  AccountabilityRecordFilter,
  AccountabilityRecordRow,
  AccountabilityRecordStore,
} from '../types.ts';

export type Database = SqliteDatabase & {
  /**
   * Asked of SQLite on every read, never cached: SQLite can roll a transaction
   * back on its own after an error such as SQLITE_FULL or SQLITE_IOERR.
   */
  readonly inTransaction: boolean;
  // savepoint names, innermost last
  _spStack: string[];
};

/** `sqlite3_get_autocommit` is bound by the wasm build but absent from its types. */
type AutocommitCapi = { sqlite3_get_autocommit: (pDb: number) => number };

/**
 * Ensure that SQLite is initialized.
 *
 * @param dbFilename - The filename of the database to use.
 * @param logger - The logger to use, if any.
 * @returns The SQLite database object.
 */
export async function initDB(
  dbFilename: string,
  logger?: Logger,
): Promise<Database> {
  const sqlite3 = await sqlite3InitModule();
  const { sqlite3_get_autocommit: getAutocommit } =
    sqlite3.capi as Sqlite3Static['capi'] & AutocommitCapi;
  if (typeof getAutocommit !== 'function') {
    throw Error('sqlite3 capi lacks sqlite3_get_autocommit');
  }

  let db: SqliteDatabase;

  if (sqlite3.oo1.OpfsDb) {
    const dbName = dbFilename.startsWith(':')
      ? dbFilename
      : ['ocap', getDBFolder(), dbFilename].filter(Boolean).join('-');
    db = new sqlite3.oo1.OpfsDb(dbName, 'cw');
  } else {
    logger?.warn(`OPFS not enabled, database will be ephemeral`);
    db = new sqlite3.oo1.DB(`:memory:`, 'cw');
  }

  const dbWithTx = db as Database;
  Object.defineProperty(dbWithTx, 'inTransaction', {
    get: () =>
      dbWithTx.pointer !== undefined && getAutocommit(dbWithTx.pointer) === 0,
  });
  dbWithTx._spStack = [];

  return dbWithTx;
}

/**
 * Makes a {@link KVStore} on top of a SQLite database
 *
 * @param db - The (open) database to use.
 * @param options - Options for the store.
 * @param options.guardWrite - The transaction methods' write guard.
 * @returns A key/value store using the given database.
 */
function makeKVStore(
  db: Database,
  { guardWrite }: Pick<TransactionMethods, 'guardWrite'>,
): KVStore {
  db.exec(SQL_QUERIES.CREATE_TABLE);

  const sqlKVGet = db.prepare(SQL_QUERIES.GET);

  /**
   * Read a key's value from the database.
   *
   * @param key - A key to fetch.
   * @param required - True if it is an error for the entry not to be there.
   * @returns The value at that key.
   */
  function kvGet(key: string, required: boolean): string | undefined {
    let result: string | null = null;
    // Reset even when the step throws: SQLite refuses to bind a statement left
    // unreset, so one failure would fail every later call.
    try {
      sqlKVGet.bind([key]);
      if (sqlKVGet.step()) {
        result = sqlKVGet.getString(0);
      }
    } finally {
      sqlKVGet.reset();
    }
    if (result) {
      return result;
    }
    if (required) {
      throw Error(`no record matching key '${key}'`);
    }
    return undefined;
  }

  const sqlKVGetNextKey = db.prepare(SQL_QUERIES.GET_NEXT);

  /**
   * Get the lexicographically next key in the KV store after a given key.
   *
   * @param previousKey - The key you want to know the key after.
   *
   * @returns The key after `previousKey`, or undefined if `previousKey` is the
   *   last key in the store.
   */
  function kvGetNextKey(previousKey: string): string | undefined {
    let result: string | null = null;
    try {
      sqlKVGetNextKey.bind([previousKey]);
      if (sqlKVGetNextKey.step()) {
        result = sqlKVGetNextKey.getString(0);
      }
    } finally {
      sqlKVGetNextKey.reset();
    }
    if (result) {
      return result;
    }
    return undefined;
  }

  const sqlKVSet = db.prepare(SQL_QUERIES.SET);

  /**
   * Set the value associated with a key in the database.
   *
   * @param key - A key to assign.
   * @param value - The value to assign to it.
   */
  function kvSet(key: string, value: string): void {
    try {
      sqlKVSet.bind([key, value]);
      sqlKVSet.step();
    } finally {
      sqlKVSet.reset();
    }
  }

  const sqlKVDelete = db.prepare(SQL_QUERIES.DELETE);

  /**
   * Delete a key from the database.
   *
   * @param key - The key to remove.
   */
  function kvDelete(key: string): void {
    try {
      sqlKVDelete.bind([key]);
      sqlKVDelete.step();
    } finally {
      sqlKVDelete.reset();
    }
  }

  return {
    get: <Value extends string = string>(key: string) =>
      kvGet(key, false) as Value | undefined,
    getNextKey: kvGetNextKey,
    getRequired: <Value extends string = string>(key: string) =>
      kvGet(key, true) as Value,
    set: guardWrite(kvSet),
    delete: guardWrite(kvDelete),
  };
}

/**
 * Bind a statement's parameters. SQLite refuses to bind an empty list to a
 * statement with no parameter markers.
 *
 * @param statement - The statement.
 * @param params - The values for its markers, if it has any.
 */
function bindIfAny(
  statement: PreparedStatement,
  params: (string | number)[],
): void {
  if (params.length > 0) {
    statement.bind(params);
  }
}

/**
 * Makes a {@link AccountabilityRecordStore} on top of a SQLite database.
 *
 * @param db - The (open) database to use.
 * @param options - Options for the store.
 * @param options.guardWrite - The transaction methods' write guard.
 * @returns An accountability record store using the given database.
 */
function makeAccountabilityRecordStore(
  db: Database,
  { guardWrite }: Pick<TransactionMethods, 'guardWrite'>,
): AccountabilityRecordStore {
  db.exec(SQL_QUERIES.CREATE_TABLE_ACCOUNTABILITY_RECORDS);
  db.exec(SQL_QUERIES.CREATE_INDEX_ACCOUNTABILITY_RECORDS_KREF);
  db.exec(SQL_QUERIES.CREATE_INDEX_ACCOUNTABILITY_RECORDS_ENDPOINT);
  db.exec(SQL_QUERIES.CREATE_INDEX_ACCOUNTABILITY_RECORDS_SENDER);
  db.exec(SQL_QUERIES.CREATE_INDEX_ACCOUNTABILITY_RECORDS_TRACE);
  db.exec(SQL_QUERIES.CREATE_INDEX_ACCOUNTABILITY_RECORDS_CRANK);
  const sqlAppend = db.prepare(SQL_QUERIES.APPEND_ACCOUNTABILITY_RECORD);

  /**
   * Append a record.
   *
   * @param row - The record, without its sequence number.
   * @returns The sequence number it was given.
   */
  function append(row: Omit<AccountabilityRecordRow, 'seq'>): number {
    try {
      sqlAppend.bind([
        row.kind,
        row.witness,
        row.crank,
        row.kref,
        row.endpoint,
        row.sender,
        row.trace,
        row.data,
      ]);
      sqlAppend.step();
    } finally {
      sqlAppend.reset();
    }
    return Number(db.selectValue('SELECT last_insert_rowid()'));
  }

  /**
   * Read records, in sequence order.
   *
   * @param filter - Which records.
   * @returns The records.
   */
  function query(
    filter: AccountabilityRecordFilter = {},
  ): AccountabilityRecordRow[] {
    const { sql, params } = buildAccountabilityRecordsQuery(filter);
    const statement = db.prepare(sql);
    const rows: AccountabilityRecordRow[] = [];
    try {
      bindIfAny(statement, params);
      while (statement.step()) {
        rows.push(accountabilityRecordRowFromValues(statement.get([])));
      }
    } finally {
      statement.finalize();
    }
    return rows;
  }

  /**
   * Delete records.
   *
   * @param filter - Which records.
   * @returns How many were deleted.
   */
  function deleteAccountabilityRecords(
    filter: AccountabilityRecordFilter = {},
  ): number {
    const { sql, params } = buildAccountabilityRecordsDelete(filter);
    const statement = db.prepare(sql);
    try {
      bindIfAny(statement, params);
      statement.step();
    } finally {
      statement.finalize();
    }
    return db.changes();
  }

  /**
   * Count records.
   *
   * @param filter - Which records.
   * @returns How many there are.
   */
  function count(filter: AccountabilityRecordFilter = {}): number {
    const { sql, params } = buildAccountabilityRecordsCount(filter);
    const statement = db.prepare(sql);
    try {
      bindIfAny(statement, params);
      statement.step();
      return Number(statement.get([])[0]);
    } finally {
      statement.finalize();
    }
  }

  return {
    append: guardWrite(append),
    query,
    delete: guardWrite(deleteAccountabilityRecords),
    count,
  };
}

/**
 * Makes a {@link KernelDatabase} for low-level persistent storage.
 *
 * @param options - The options for the database.
 * @param options.dbFilename - The filename of the database to use. Defaults to {@link DEFAULT_DB_FILENAME}.
 * @param options.logger - A logger to use.
 * @returns A key/value store to base higher level stores on.
 */
export async function makeSQLKernelDatabase({
  dbFilename,
  logger,
}: {
  dbFilename?: string | undefined;
  logger?: Logger;
}): Promise<KernelDatabase> {
  const db = await initDB(dbFilename ?? DEFAULT_DB_FILENAME, logger);

  logger?.debug('Initializing kernel store');

  const sqlBeginTransaction = db.prepare(SQL_QUERIES.BEGIN_TRANSACTION);
  const sqlCommitTransaction = db.prepare(SQL_QUERIES.COMMIT_TRANSACTION);
  const sqlAbortTransaction = db.prepare(SQL_QUERIES.ABORT_TRANSACTION);

  /**
   * Step and reset a prepared statement.
   *
   * @param statement - The statement to run.
   */
  function runStatement(statement: PreparedStatement): void {
    // A COMMIT that fails and leaves the transaction open stays busy until it
    // is reset, and a busy statement keeps a read lock past the ROLLBACK that
    // ends the transaction.
    try {
      statement.step();
    } finally {
      statement.reset();
    }
  }

  const {
    guardWrite,
    beginIfNeeded,
    commitIfNeeded,
    createSavepoint,
    rollbackSavepoint,
    releaseSavepoint,
  } = makeTransactionMethods({
    db,
    begin: () => runStatement(sqlBeginTransaction),
    commit: () => runStatement(sqlCommitTransaction),
    abort: () => runStatement(sqlAbortTransaction),
    logger,
  });

  const kvStore = makeKVStore(db, { guardWrite });
  const accountabilityRecords = makeAccountabilityRecordStore(db, {
    guardWrite,
  });

  db.exec(SQL_QUERIES.CREATE_TABLE_VS);

  const sqlKVClear = db.prepare(SQL_QUERIES.CLEAR);
  const sqlKVClearVS = db.prepare(SQL_QUERIES.CLEAR_VS);
  const sqlClearAccountabilityRecords = db.prepare(
    SQL_QUERIES.CLEAR_ACCOUNTABILITY_RECORDS,
  );
  const sqlVatstoreGetAll = db.prepare(SQL_QUERIES.GET_ALL_VS);
  const sqlVatstoreGet = db.prepare(SQL_QUERIES.GET_VS);
  const sqlVatstoreSet = db.prepare(SQL_QUERIES.SET_VS);
  const sqlVatstoreDelete = db.prepare(SQL_QUERIES.DELETE_VS);
  const sqlVatstoreDeleteAll = db.prepare(SQL_QUERIES.DELETE_VS_ALL);

  /**
   * Delete everything from the database.
   */
  function kvClear(): void {
    logger?.debug('clearing all kernel state');
    runStatement(sqlKVClear);
    runStatement(sqlKVClearVS);
    runStatement(sqlClearAccountabilityRecords);
  }

  /**
   * Execute a SQL query.
   *
   * @param sql - The SQL query to execute.
   * @returns An array of results.
   */
  function executeQuery(sql: string): Record<string, string>[] {
    const stmt = db.prepare(sql);
    const results: Record<string, string>[] = [];
    try {
      const { columnCount } = stmt;
      while (stmt.step()) {
        const row: Record<string, string> = {};
        for (let i = 0; i < columnCount; i++) {
          const columnName = stmt.getColumnName(i);
          if (columnName) {
            row[columnName] = String(stmt.get(i) as string);
          }
        }
        results.push(row);
      }
    } finally {
      stmt.reset();
    }
    return results;
  }

  /**
   * Create a new VatStore for a vat.
   *
   * @param vatID - The vat for which this is being done.
   *
   * @returns a a VatStore object for the given vat.
   */
  function makeVatStore(vatID: string): VatStore {
    /**
     * Fetch all the data in the vatstore.
     *
     * @returns the vatstore contents as a key-value Map.
     */
    function getKVData(): [string, string][] {
      const result: [string, string][] = [];
      sqlVatstoreGetAll.bind([vatID]);
      try {
        while (sqlVatstoreGetAll.step()) {
          const key = sqlVatstoreGetAll.getString(0) as string;
          const value = sqlVatstoreGetAll.getString(1) as string;
          result.push([key, value]);
        }
      } finally {
        sqlVatstoreGetAll.reset();
      }
      return result;
    }

    /**
     * Read one entry of the vatstore.
     *
     * @param key - The key.
     * @returns The value, if present.
     */
    function getKVValue(key: string): string | undefined {
      try {
        sqlVatstoreGet.bind([vatID, key]);
        return sqlVatstoreGet.step()
          ? (sqlVatstoreGet.getString(0) as string)
          : undefined;
      } finally {
        sqlVatstoreGet.reset();
      }
    }

    /**
     * Update the state of the vatstore
     *
     * @param sets - A map of key values that have been changed.
     * @param deletes - A set of keys that have been deleted.
     */
    function updateKVData(sets: [string, string][], deletes: string[]): void {
      // A statement that throws leaves a transaction this began open, for
      // `guardWrite` to discard.
      const startedTx = beginIfNeeded();
      for (const [key, value] of sets) {
        try {
          sqlVatstoreSet.bind([vatID, key, value]);
          sqlVatstoreSet.step();
        } finally {
          sqlVatstoreSet.reset();
        }
      }
      for (const value of deletes) {
        try {
          sqlVatstoreDelete.bind([vatID, value]);
          sqlVatstoreDelete.step();
        } finally {
          sqlVatstoreDelete.reset();
        }
      }
      if (startedTx) {
        commitIfNeeded();
      }
    }

    return {
      getKVData,
      getKVValue,
      updateKVData: guardWrite(updateKVData),
    };
  }

  /**
   * Delete an entire VatStore.
   *
   * @param vatId - The vat whose store is to be deleted.
   */
  function deleteVatStore(vatId: string): void {
    try {
      sqlVatstoreDeleteAll.bind([vatId]);
      sqlVatstoreDeleteAll.step();
    } finally {
      sqlVatstoreDeleteAll.reset();
    }
  }

  return {
    kernelKVStore: kvStore,
    accountabilityRecords,
    clear: guardWrite(kvClear),
    executeQuery,
    makeVatStore,
    deleteVatStore: guardWrite(deleteVatStore),
    createSavepoint,
    rollbackSavepoint,
    releaseSavepoint,
    close: () => db.close(),
  };
}
