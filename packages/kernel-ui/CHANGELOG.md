# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Add an `extraTabs` prop to `App` for tabs after the panel's own, with their type `AppTab`
- Add `AgentConsole`, a panel that connects a console subcluster to an agent harness and a model by their ocap URLs, and remembers them. It lists the tasks the harness keeps, with their status, and replays the one picked: the thinking in a fold, then the reply, each step as it streams. A task takes feedback and follow-ups, and approvals; one the harness was running when it restarted can be resumed, or answered if it was waiting on an approval. New tasks set each shared directory's read and write to on, ask or off
- Add `StreamDemo`, a panel that reads the two readers of text a subcluster's root hands out from `streamPlan()`, each into its own box

## [0.6.0]

### Added

- Show a banner when `getStatus` reports the kernel's run loop as failed, with the cause chain in its details; the vat and subcluster tables otherwise keep rendering their last known contents, so a dead kernel looks like a healthy idle one ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005))

### Changed

- **BREAKING:** Rename package from `@metamask/kernel-ui` to `@consensys/kernel-ui` ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))
- List each object the kernel has issued an ocap URL for, with a button that issues another URL for it to show, instead of reading the URLs out of settled promises in c-lists ([#1229](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1229))
- Bump `@metamask/design-system-react` from `^0.10.0` to `^0.48.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112), [#1123](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1123), [#1141](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1141), [#1202](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1202), [#1242](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1242))
- Bump `@metamask/design-system-tailwind-preset` from `^0.6.1` to `^0.15.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112), [#1123](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1123), [#1202](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1202))
- Bump `@metamask/design-tokens` from `^8.1.1` to `^12.0.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112), [#1160](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1160), [#1202](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1202))
- Bump `@metamask/utils` from `^11.9.0` to `^12.0.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112), [#1160](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1160))

### Removed

- **BREAKING:** Remove the CommonJS build; the package is ESM-only. Its entry points are `.js` and `.d.ts` files, formerly `.mjs`/`.cjs` and `.d.mts`/`.d.cts` ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))

### Fixed

- `npm install` no longer fails when install scripts are enabled: `@consensys/streams` 0.7.0 drops the `postinstall` that ran a file `@metamask/streams` didn't ship ([#1376](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1376))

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
[0.6.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-ui@0.5.0...@consensys/kernel-ui@0.6.0
[0.5.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-ui@0.4.0...@metamask/kernel-ui@0.5.0
[0.4.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-ui@0.3.0...@metamask/kernel-ui@0.4.0
[0.3.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-ui@0.2.0...@metamask/kernel-ui@0.3.0
[0.2.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-ui@0.1.0...@metamask/kernel-ui@0.2.0
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@metamask/kernel-ui@0.1.0
