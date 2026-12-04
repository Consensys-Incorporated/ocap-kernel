# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.7.0]

### Uncategorized

- chore: replace depcheck with knip ([#1268](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1268))
- chore(deps): update dependency @metamask/auto-changelog to v7 ([#1243](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1243))
- fix(deps): bump @arethetypeswrong/cli to ^0.18.5 to pull in fflate 0.8.3 ([#1238](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1238))
- build(deps): bump the npm_and_yarn group across 1 directory with 7 updates ([#1223](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1223))
- chore: convert and prune lint-disable directives for oxlint ([#1196](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1196))
- test: type-check test files in CI ([#1195](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1195))
- build: bump TypeScript to 7 ([#1194](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1194))
- chore: Replace `eslint` and `prettier` with `oxc` ([#1192](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1192))
- chore: remove baseUrl from tsconfigs ([#1190](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1190))
- fix(deps): update npm dependencies (major) ([#1128](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1128))
- fix(deps): update npm dependencies ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- chore: repoint repository references and fix npm publish permissions ([#1041](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1041))
- chore(ci): delete dead preview workflow, relax coverage and Slack requirements ([#1040](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1040))
- chore: migrate from Vite v7 to v8 (Rolldown/Oxc) ([#919](https://github.com/Consensys-Incorporated/ocap-kernel/pull/919))

### Changed

- **BREAKING:** Rename package from `@metamask/kernel-store` to `@consensys/kernel-store` ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))
- **BREAKING:** Bump `better-sqlite3` from `^12.4.1` to `^13.0.3`, which requires Node 22 or later — the same floor this package already declares ([#1113](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1113))
  - On Node 24.20.0, 12.x aborts the process during teardown: `Statement::~Statement` reaches `RemoveEnvironmentCleanupHook` after the environment is gone, and Node asserts. The tests it kills have already passed, so it surfaces as a worker dying rather than as a failure anyone can read
  - Nothing in this package's driver changes. The 13.x major touches none of `prepare`, `run`, `get`, `all`, `iterate`, `pluck`, `transaction`, `exec`, or `close`

### Removed

- **BREAKING:** Remove the CommonJS build; the package is ESM-only. Its entry points are `.js` and `.d.ts` files, formerly `.mjs`/`.cjs` and `.d.mts`/`.d.cts` ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))
- **BREAKING:** Remove `sqlite/nodejs.js` and `sqlite/wasm.js`, the CommonJS mirrors of the `./sqlite/*` exports for Browserify ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))

### Fixed

- A failed `COMMIT` or outermost `RELEASE`, a `SAVEPOINT` that fails in a transaction `createSavepoint` opened for it, or a Node vat store update or `clear` whose own rollback fails, now discards that transaction instead of leaving it open with nothing meant to end it. Every later write joined it and reported success, then vanished on close or was committed by an unrelated savepoint's release ([#1094](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1094))
- Once an abort fails, both drivers refuse every write until the database is reopened, instead of reporting success for one that cannot land ([#1094](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1094))
- A savepoint name the driver rejects no longer leaves a transaction open behind it ([#1094](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1094))
- Once SQLite has rolled back a transaction on its own, both drivers refuse writes instead of committing each alone, until one of its savepoints is rolled back or released. That call throws `SQLite already ended the transaction holding savepoint <name>`, with the error of the write SQLite rolled back on as `cause` ([#1094](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1094))
- A wasm vat store update that fails reports its own error, not that of an abort that failed after it ([#1094](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1094))
- After SQLite rolls a transaction back on its own, as it can on a full disk or an I/O error, the transactions that follow commit: the wasm driver threw `cannot commit - no transaction is active` from each of their releases, and the Node driver never committed them if savepoints had been open ([#1089](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1089), [#1094](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1094))
- A read or write that fails in the wasm driver no longer makes every later call to the same operation throw `SQLITE_MISUSE` ([#1089](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1089))
- A COMMIT that fails in the wasm driver no longer keeps a read lock on the database after the transaction rolls back, which made `DROP TABLE` and `VACUUM` fail until the next commit ([#1092](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1092))
- Neither SQLite driver logs the contents of the store any more: the Node driver opens the database without `verbose`, and the wasm driver no longer logs kv keys and values. Both wrote vat state in plain text to whatever logger the embedder supplied ([#1086](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1086))
- `rollbackSavepoint` discards the enclosing transaction when `ROLLBACK TO` itself fails, instead of leaving the savepoint on its stack and the transaction open ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005))
  - Nothing would ever commit or abort that transaction, so every later write on the connection silently joined it, reported success, and vanished on close. Discarding it also discards the work of every savepoint below the one being rolled back
  - The rollback failure is still what gets thrown, even if aborting the transaction fails too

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
[0.7.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-store@0.6.0...@consensys/kernel-store@0.7.0
[0.6.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-store@0.5.0...@consensys/kernel-store@0.6.0
[0.5.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-store@0.4.0...@consensys/kernel-store@0.5.0
[0.4.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-store@0.3.0...@consensys/kernel-store@0.4.0
[0.3.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-store@0.2.0...@consensys/kernel-store@0.3.0
[0.2.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-store@0.1.0...@consensys/kernel-store@0.2.0
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@consensys/kernel-store@0.1.0
