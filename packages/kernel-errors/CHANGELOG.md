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
- feat(ocap-kernel): carry out a peer incarnation change on the run loop ([#1104](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1104))
- test: type-check test files in CI ([#1195](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1195))
- build: bump TypeScript to 7 ([#1194](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1194))
- chore: Replace `eslint` and `prettier` with `oxc` ([#1192](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1192))
- chore: remove baseUrl from tsconfigs ([#1190](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1190))
- fix(deps): update npm dependencies (major) ([#1160](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1160))
- Revert "fix(deps): update npm dependencies (major) (#1128)" ([#1136](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1136))
- fix(deps): update npm dependencies (major) ([#1128](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1128))
- chore(deps): fix Dependabot alerts ([#1116](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1116))
- fix(deps): update npm dependencies ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- chore: repoint repository references and fix npm publish permissions ([#1041](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1041))
- chore(ci): delete dead preview workflow, relax coverage and Slack requirements ([#1040](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1040))
- chore: migrate from Vite v7 to v8 (Rolldown/Oxc) ([#919](https://github.com/Consensys-Incorporated/ocap-kernel/pull/919))

### Added

- Add `PeerRestartedError`, `IntentionalCloseError`, and `NetworkStoppedError` sentinel errors for the remote-comms transport ([#948](https://github.com/Consensys-Incorporated/ocap-kernel/pull/948))
- Add `isTerminalSendError` utility to discriminate retry-worthy from terminal `sendRemoteMessage` errors ([#948](https://github.com/Consensys-Incorporated/ocap-kernel/pull/948))

### Changed

- **BREAKING:** Rename package from `@metamask/kernel-errors` to `@consensys/kernel-errors` ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))

### Removed

- **BREAKING:** Remove the CommonJS build; the package is ESM-only. Its entry points are `.js` and `.d.ts` files, formerly `.mjs`/`.cjs` and `.d.mts`/`.d.cts` ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))

## [0.6.0]

### Added

- Standardize vat-observable kernel errors ([#913](https://github.com/Consensys-Incorporated/ocap-kernel/pull/913))

## [0.5.0]

### Added

- Add permanent failure detection and network error code utilities ([#789](https://github.com/Consensys-Incorporated/ocap-kernel/pull/789))
- Add `isResourceLimitError()` utility ([#776](https://github.com/Consensys-Incorporated/ocap-kernel/pull/776))
- Add `ResourceLimitError` error class ([#714](https://github.com/Consensys-Incorporated/ocap-kernel/pull/714))
- Add `EvaluatorError` and `SampleGenerationError` error classes ([#695](https://github.com/Consensys-Incorporated/ocap-kernel/pull/695))
- Add `AbortError` and `isRetryableNetworkError()` utility ([#678](https://github.com/Consensys-Incorporated/ocap-kernel/pull/678))
- Add `DuplicateEndowmentError` ([#619](https://github.com/Consensys-Incorporated/ocap-kernel/pull/619))

### Changed

- **BREAKING:** Drop Node 20 support ([#837](https://github.com/Consensys-Incorporated/ocap-kernel/pull/837))

### Fixed

- Improve retryable network error detection ([#697](https://github.com/Consensys-Incorporated/ocap-kernel/pull/697))

## [0.4.0]

### Changed

- Dual-license package under MIT and/or Apache 2.0 ([#601](https://github.com/Consensys-Incorporated/ocap-kernel/pull/601))

## [0.3.0]

### Changed

- Bump Endo and Agoric dependencies ([#590](https://github.com/Consensys-Incorporated/ocap-kernel/pull/590))

## [0.2.0]

### Added

- Add `SubclusterNotFoundError` ([#530](https://github.com/Consensys-Incorporated/ocap-kernel/pull/530))

## [0.1.0]

### Added

- Initial release.

[Unreleased]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-errors@0.7.0...HEAD
[0.7.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-errors@0.6.0...@consensys/kernel-errors@0.7.0
[0.6.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-errors@0.5.0...@consensys/kernel-errors@0.6.0
[0.5.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-errors@0.4.0...@consensys/kernel-errors@0.5.0
[0.4.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-errors@0.3.0...@consensys/kernel-errors@0.4.0
[0.3.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-errors@0.2.0...@consensys/kernel-errors@0.3.0
[0.2.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-errors@0.1.0...@consensys/kernel-errors@0.2.0
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@consensys/kernel-errors@0.1.0
