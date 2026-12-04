# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.0]

### Uncategorized

- chore: replace depcheck with knip ([#1268](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1268))
- fix(ocap-kernel): run clearStorage, reset and terminateAllVats in cranks of their own, and end the run loop on stop ([#1105](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1105))
- fix(deps): update npm dependencies ([#1242](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1242))
- chore(deps): update dependency @metamask/auto-changelog to v7 ([#1243](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1243))
- fix(deps): bump @arethetypeswrong/cli to ^0.18.5 to pull in fflate 0.8.3 ([#1238](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1238))
- build(deps): bump the npm_and_yarn group across 1 directory with 7 updates ([#1223](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1223))
- fix(deps): update npm dependencies ([#1202](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1202))
- chore: convert and prune lint-disable directives for oxlint ([#1196](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1196))
- test: type-check test files in CI ([#1195](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1195))
- build: bump TypeScript to 7 ([#1194](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1194))
- chore: Replace `eslint` and `prettier` with `oxc` ([#1192](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1192))
- chore: remove baseUrl from tsconfigs ([#1190](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1190))
- fix(deps): update npm dependencies (major) ([#1160](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1160))
- fix(deps): update npm dependencies ([#1141](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1141))
- Revert "fix(deps): update npm dependencies (major) (#1128)" ([#1136](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1136))
- fix(deps): update npm dependencies (major) ([#1128](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1128))
- fix(deps): update npm dependencies ([#1123](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1123))
- fix(deps): update npm dependencies ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- chore: repoint repository references and fix npm publish permissions ([#1041](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1041))
- chore(ci): delete dead preview workflow, relax coverage and Slack requirements ([#1040](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1040))
- chore: migrate from Vite v7 to v8 (Rolldown/Oxc) ([#919](https://github.com/Consensys-Incorporated/ocap-kernel/pull/919))
- test(kernel-ui): Robustify SendMessageForm tests ([#924](https://github.com/Consensys-Incorporated/ocap-kernel/pull/924))

### Added

- Show a banner when `getStatus` reports the kernel's run loop as failed; the vat and subcluster tables keep rendering their last known contents, so a dead kernel otherwise looks like a healthy idle one ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005))
  - The banner's details section shows `runLoop.detail`, the whole cause chain: when a crank dies and its rollback then fails, the headline names the rollback and only the chain names what killed the kernel

### Changed

- **BREAKING:** Rename package from `@metamask/kernel-ui` to `@consensys/kernel-ui` ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))
- List each object the kernel has issued an ocap URL for, with a button that issues another URL for it to show, instead of reading the URLs out of settled promises in c-lists ([#1229](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1229))

### Removed

- **BREAKING:** Remove the CommonJS build; the package is ESM-only. Its entry points are `.js` and `.d.ts` files, formerly `.mjs`/`.cjs` and `.d.mts`/`.d.cts` ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))

## [0.5.0]

### Changed

- **BREAKING:** Adopt branded string types for kernel identifiers ([#917](https://github.com/Consensys-Incorporated/ocap-kernel/pull/917), [#921](https://github.com/Consensys-Incorporated/ocap-kernel/pull/921))
- Bump `@metamask/design-system-react` to `^0.10.0` ([#885](https://github.com/Consensys-Incorporated/ocap-kernel/pull/885))
- Improve `SendMessageForm` error display ([#879](https://github.com/Consensys-Incorporated/ocap-kernel/pull/879))

### Fixed

- Fix type error in `PanelContext` pending request queue ([#908](https://github.com/Consensys-Incorporated/ocap-kernel/pull/908))

## [0.4.0]

### Added

- Add Remote Comms UI panel ([#637](https://github.com/Consensys-Incorporated/ocap-kernel/pull/637))
  - Update `RemoteComms` status display to use `state` (`'connected'` | `'identity-only'` | `'disconnected'`) instead of `isInitialized` boolean ([#823](https://github.com/Consensys-Incorporated/ocap-kernel/pull/823))
- Include error details in garbage collection failure messages ([#578](https://github.com/Consensys-Incorporated/ocap-kernel/pull/578))

### Changed

- **BREAKING:** Drop Node 20 support ([#837](https://github.com/Consensys-Incorporated/ocap-kernel/pull/837))
- Remove `reload` kernel action and `reloadSubcluster` from UI controls ([#836](https://github.com/Consensys-Incorporated/ocap-kernel/pull/836))
- Update MetaMask design system dependencies and React peer dependency to v18 ([#746](https://github.com/Consensys-Incorporated/ocap-kernel/pull/746))
- Use `connectToKernel` instead of `establishKernelConnection` for kernel stream setup ([#709](https://github.com/Consensys-Incorporated/ocap-kernel/pull/709))

### Fixed

- Move `react` and `react-dom` to `peerDependencies` and fix build externals ([#652](https://github.com/Consensys-Incorporated/ocap-kernel/pull/652))

## [0.3.0]

### Changed

- Dual-license package under MIT and/or Apache 2.0 ([#601](https://github.com/Consensys-Incorporated/ocap-kernel/pull/601))

## [0.2.0]

### Changed

- Use the MetaMask design system ([#577](https://github.com/Consensys-Incorporated/ocap-kernel/pull/577))
- Wait for crank to run kernel actions ([#595](https://github.com/Consensys-Incorporated/ocap-kernel/pull/595))
- Bump Endo and Agoric dependencies ([#590](https://github.com/Consensys-Incorporated/ocap-kernel/pull/590))

### Fixed

- Restore sourcemaps ([#567](https://github.com/Consensys-Incorporated/ocap-kernel/pull/567))

## [0.1.0]

### Added

- Initial release.

[Unreleased]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-ui@0.6.0...HEAD
[0.6.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-ui@0.5.0...@consensys/kernel-ui@0.6.0
[0.5.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-ui@0.4.0...@consensys/kernel-ui@0.5.0
[0.4.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-ui@0.3.0...@consensys/kernel-ui@0.4.0
[0.3.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-ui@0.2.0...@consensys/kernel-ui@0.3.0
[0.2.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-ui@0.1.0...@consensys/kernel-ui@0.2.0
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@consensys/kernel-ui@0.1.0
