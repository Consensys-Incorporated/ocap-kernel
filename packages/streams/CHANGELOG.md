# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.7.0]

### Uncategorized

- ci: add Node 26 to test matrices ([#1271](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1271))
- chore: replace depcheck with knip ([#1268](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1268))
- chore(deps): update dependency @metamask/auto-changelog to v7 ([#1243](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1243))
- fix(deps): bump @arethetypeswrong/cli to ^0.18.5 to pull in fflate 0.8.3 ([#1238](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1238))
- build(deps): bump the npm_and_yarn group across 1 directory with 7 updates ([#1223](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1223))
- chore: convert and prune lint-disable directives for oxlint ([#1196](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1196))
- test: type-check test files in CI ([#1195](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1195))
- build: bump TypeScript to 7 ([#1194](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1194))
- chore: Replace `eslint` and `prettier` with `oxc` ([#1192](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1192))
- chore: remove baseUrl from tsconfigs ([#1190](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1190))
- fix(deps): update npm dependencies (major) ([#1160](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1160))
- Revert "fix(deps): update npm dependencies (major) (#1128)" ([#1136](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1136))
- fix(deps): update npm dependencies (major) ([#1128](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1128))
- fix(deps): update npm dependencies ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- chore: repoint repository references and fix npm publish permissions ([#1041](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1041))
- chore(ci): delete dead preview workflow, relax coverage and Slack requirements ([#1040](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1040))
- chore: migrate from Vite v7 to v8 (Rolldown/Oxc) ([#919](https://github.com/Consensys-Incorporated/ocap-kernel/pull/919))

### Added

- Export `BaseReader` and `BaseWriter` for one-way streams over any transport ([#1138](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1138))

### Changed

- **BREAKING:** Rename package from `@metamask/streams` to `@consensys/streams` ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))
- **BREAKING:** `NodePort` requires an `off` method, which `NodeWorkerDuplexStream` uses to remove its listener when the stream ends ([#1138](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1138))
- `split` accepts any number of predicates and narrows the type of each split ([#1138](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1138))
- The `ChromeRuntimeDuplexStream` constructor throws if `localTarget` and `remoteTarget` are the same, as `make()` already did ([#1138](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1138))

### Removed

- **BREAKING:** Remove the CommonJS build; the package is ESM-only. Its entry points are `.js` and `.d.ts` files, formerly `.mjs`/`.cjs` and `.d.mts`/`.d.cts` ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))
- **BREAKING:** Remove `browser.js`, the CommonJS mirror of the `./browser` export for Browserify ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))
- **BREAKING:** Remove the `MessagePortReader`, `MessagePortWriter`, `PostMessageReader`, `PostMessageWriter`, `ChromeRuntimeReader`, `ChromeRuntimeWriter`, `NodeWorkerReader`, and `NodeWorkerWriter` exports; use the corresponding duplex streams instead ([#1138](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1138))

### Fixed

- Remove the `postinstall` script, which ran a file the package doesn't ship and failed `npm install` when install scripts were enabled ([#1376](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1376))
- `PostMessageDuplexStream` calls `onEnd` once per stream, and writes after the remote side ends return a done result instead of throwing when `onEnd` closes the transport ([#1137](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1137))

## [0.6.0]

### Changed

- Bump compatible versions of sibling `@metamask/*` packages

## [0.5.0]

### Changed

- **BREAKING:** Drop Node 20 support ([#837](https://github.com/Consensys-Incorporated/ocap-kernel/pull/837))

## [0.4.0]

### Changed

- Dual-license package under MIT and/or Apache 2.0 ([#601](https://github.com/Consensys-Incorporated/ocap-kernel/pull/601))

### Removed

- Remove `/vat` export ([#600](https://github.com/Consensys-Incorporated/ocap-kernel/pull/600))

## [0.3.0]

### Added

- Add remoteable iterators and generators ([#574](https://github.com/Consensys-Incorporated/ocap-kernel/pull/574))

### Changed

- Bump Endo and Agoric dependencies ([#590](https://github.com/Consensys-Incorporated/ocap-kernel/pull/590), [#543](https://github.com/Consensys-Incorporated/ocap-kernel/pull/543))
- Use `@metamask/logger` ([#559](https://github.com/Consensys-Incorporated/ocap-kernel/pull/559))

## [0.2.0]

### Added

- Make export paths compatible with Browserify ([#533](https://github.com/Consensys-Incorporated/ocap-kernel/pull/533))

## [0.1.0]

### Added

- Initial release.

[Unreleased]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/streams@0.7.0...HEAD
[0.7.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/streams@0.6.0...@consensys/streams@0.7.0
[0.6.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/streams@0.5.0...@consensys/streams@0.6.0
[0.5.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/streams@0.4.0...@consensys/streams@0.5.0
[0.4.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/streams@0.3.0...@consensys/streams@0.4.0
[0.3.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/streams@0.2.0...@consensys/streams@0.3.0
[0.2.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/streams@0.1.0...@consensys/streams@0.2.0
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@consensys/streams@0.1.0
