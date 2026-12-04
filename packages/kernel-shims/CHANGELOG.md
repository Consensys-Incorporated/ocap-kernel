# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.0]

### Uncategorized

- chore: replace depcheck with knip ([#1268](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1268))
- chore(deps): update dependency @metamask/auto-changelog to v7 ([#1243](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1243))
- build(deps): bump the npm_and_yarn group across 1 directory with 7 updates ([#1223](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1223))
- chore: convert and prune lint-disable directives for oxlint ([#1196](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1196))
- test: type-check test files in CI ([#1195](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1195))
- build: bump TypeScript to 7 ([#1194](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1194))
- chore: Replace `eslint` and `prettier` with `oxc` ([#1192](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1192))
- chore: remove baseUrl from tsconfigs ([#1190](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1190))
- fix(deps): update npm dependencies (major) ([#1128](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1128))
- chore: repoint repository references and fix npm publish permissions ([#1041](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1041))
- chore(ci): delete dead preview workflow, relax coverage and Slack requirements ([#1040](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1040))
- chore: migrate from Vite v7 to v8 (Rolldown/Oxc) ([#919](https://github.com/Consensys-Incorporated/ocap-kernel/pull/919))

### Changed

- **BREAKING:** Rename package from `@metamask/kernel-shims` to `@consensys/kernel-shims` ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))
- **BREAKING:** Upgrade `ses` to 2.x, so `endoify` no longer makes `Float16Array`, `Float32Array`, and `Float64Array` available in compartments the caller creates ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
  - They remain on the start compartment, so only compartment code is affected, and they can still be endowed explicitly — at the cost of reopening the `NaN` bit-pattern side channel SES withholds them to close
  - `lockdown()` now repairs `DataView.prototype.setFloat*` to write only canonical `NaN`s, making `DataView` the safe alternative

## [0.5.0]

### Changed

- Update libp2p webrtc peer dependency to v6 ([#900](https://github.com/Consensys-Incorporated/ocap-kernel/pull/900))

## [0.4.0]

### Added

- Add `./endoify-node` export for Node.js-specific lockdown initialization ([#787](https://github.com/Consensys-Incorporated/ocap-kernel/pull/787))
- Add `./endoify-repair` export for `repairIntrinsics`-only lockdown ([#578](https://github.com/Consensys-Incorporated/ocap-kernel/pull/578))

### Changed

- **BREAKING:** Drop Node 20 support ([#837](https://github.com/Consensys-Incorporated/ocap-kernel/pull/837))

## [0.3.0]

### Changed

- Dual-license package under MIT and/or Apache 2.0 ([#601](https://github.com/Consensys-Incorporated/ocap-kernel/pull/601))
- Bump Endo and Agoric dependencies ([#590](https://github.com/Consensys-Incorporated/ocap-kernel/pull/590), [#543](https://github.com/Consensys-Incorporated/ocap-kernel/pull/543))

## [0.2.0]

### Added

- Add eventual send shim ([#536](https://github.com/Consensys-Incorporated/ocap-kernel/pull/536))

### Fixed

- Enable `sideEffects` in `package.json` ([#522](https://github.com/Consensys-Incorporated/ocap-kernel/pull/522))
  - This indicates to bundlers and other tools that imports from this package may cause side effects, as they all do.

## [0.1.0]

### Added

- Initial release.

[Unreleased]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-shims@0.6.0...HEAD
[0.6.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-shims@0.5.0...@consensys/kernel-shims@0.6.0
[0.5.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-shims@0.4.0...@consensys/kernel-shims@0.5.0
[0.4.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-shims@0.3.0...@consensys/kernel-shims@0.4.0
[0.3.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-shims@0.2.0...@consensys/kernel-shims@0.3.0
[0.2.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-shims@0.1.0...@consensys/kernel-shims@0.2.0
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@consensys/kernel-shims@0.1.0
