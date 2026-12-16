# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **BREAKING:** `KernelDatabase` gains a required `accountabilityRecords` member, an `AccountabilityRecordStore` over an `accountability_records` table: `append`, `query` and `delete`, the last two by an `AccountabilityRecordFilter`. `clear` empties it with the rest ([#1308](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1308), [#1316](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1316))
- **BREAKING:** `VatStore` gains a required `getKVValue(key)`, which reads one entry, and `AccountabilityRecordFilter` takes `witness` ([#1330](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1330))
- `AccountabilityRecordStore` gains `count(filter?)`, how many records a filter selects ([#1387](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1387))
- Bump `ses` from `^2.3.0` to `^2.4.0` ([#1390](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1390))

## [0.7.0]

### Changed

- **BREAKING:** Rename package from `@metamask/kernel-store` to `@consensys/kernel-store`, and its `@metamask/logger` dependency to `@consensys/logger` ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))
- **BREAKING:** Bump `better-sqlite3` from `^12.4.1` to `^13.0.3`, which requires Node 22 or later, the floor this package already declares ([#1113](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1113))
- Bump `ses` from `^1.14.0` to `^2.3.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))

### Removed

- **BREAKING:** Remove the CommonJS build; the package is ESM-only. Its entry points are `.js` and `.d.ts` files, formerly `.mjs`/`.cjs` and `.d.mts`/`.d.cts` ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))
- **BREAKING:** Remove `sqlite/nodejs.js` and `sqlite/wasm.js`, the CommonJS mirrors of the `./sqlite/*` exports for Browserify ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))

### Fixed

- `npm install` no longer fails when install scripts are enabled: `@consensys/streams` 0.7.0 drops the `postinstall` that ran a file `@metamask/streams` didn't ship ([#1376](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1376))
- Fix transactions left open or silently lost after a SQLite failure in `makeSQLKernelDatabase`, from both `./sqlite/nodejs` and `./sqlite/wasm` ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005), [#1089](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1089), [#1092](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1092), [#1094](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1094))
  - A failed `COMMIT`, outermost `RELEASE`, or `SAVEPOINT`, a failed `rollbackSavepoint`, or a Node vat store update or `clear` whose own rollback fails now discards the transaction. Before, it stayed open and every later write joined it, reported success, then vanished on close or was committed by an unrelated savepoint's release
  - Once an abort fails, writes throw until the database is reopened
  - Once SQLite rolls a transaction back on its own, as on a full disk or an I/O error, writes throw until a savepoint of that transaction is rolled back or released. That call throws `SQLite already ended the transaction holding savepoint <name>`, with the error of the failed write as `cause`. Afterwards, new transactions commit: the wasm driver used to throw `cannot commit - no transaction is active`, and the Node driver never committed them if savepoints had been open
  - A savepoint name the driver rejects no longer leaves a transaction open
  - A wasm vat store update that fails reports its own error, not that of an abort that failed after it
- Fix the wasm driver failing after an error: a failed read or write no longer makes every later call to the same operation throw `SQLITE_MISUSE`, and a failed `COMMIT` no longer holds a read lock that made `DROP TABLE` and `VACUUM` fail until the next commit ([#1089](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1089), [#1092](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1092))
- Stop logging store contents: the Node driver opens the database without `verbose`, and the wasm driver no longer logs kv keys and values, both of which wrote vat state in plain text to the embedder's logger ([#1086](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1086))

## [0.6.0]

### Changed

- **BREAKING:** Remove `store.kv` property and adopt branded string types for kernel identifiers ([#917](https://github.com/Consensys-Incorporated/ocap-kernel/pull/917))

## [0.5.0]

### Added

- Support absolute database paths ([#821](https://github.com/Consensys-Incorporated/ocap-kernel/pull/821))
- Add `close()` method to `KernelDatabase` ([#692](https://github.com/Consensys-Incorporated/ocap-kernel/pull/692))

### Changed

- **BREAKING:** Drop Node 20 support ([#837](https://github.com/Consensys-Incorporated/ocap-kernel/pull/837))

## [0.4.0]

### Changed

- Dual-license package under MIT and/or Apache 2.0 ([#601](https://github.com/Consensys-Incorporated/ocap-kernel/pull/601))

## [0.3.0]

### Changed

- Bump Endo and Agoric dependencies ([#590](https://github.com/Consensys-Incorporated/ocap-kernel/pull/590), [#543](https://github.com/Consensys-Incorporated/ocap-kernel/pull/543))
- Use `@metamask/logger` ([#559](https://github.com/Consensys-Incorporated/ocap-kernel/pull/559))

## [0.2.0]

### Added

- Make export paths compatible with Browserify ([#533](https://github.com/Consensys-Incorporated/ocap-kernel/pull/533))

## [0.1.0]

### Added

- Initial release.

[Unreleased]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-store@0.7.0...HEAD
[0.7.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-store@0.6.0...@consensys/kernel-store@0.7.0
[0.6.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-store@0.5.0...@metamask/kernel-store@0.6.0
[0.5.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-store@0.4.0...@metamask/kernel-store@0.5.0
[0.4.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-store@0.3.0...@metamask/kernel-store@0.4.0
[0.3.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-store@0.2.0...@metamask/kernel-store@0.3.0
[0.2.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-store@0.1.0...@metamask/kernel-store@0.2.0
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@metamask/kernel-store@0.1.0
