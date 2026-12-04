# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0]

### Uncategorized

- feat(ocap-kernel): take every host call through the inbox ([#1303](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1303))
- fix(ocap-kernel): ignore the end of a replaced channel instead of redialing a live peer ([#1274](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1274))
- chore: replace depcheck with knip ([#1268](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1268))
- chore(deps): update dependency @metamask/auto-changelog to v7 ([#1243](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1243))
- fix(deps): bump @arethetypeswrong/cli to ^0.18.5 to pull in fflate 0.8.3 ([#1238](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1238))
- build(deps): bump the npm_and_yarn group across 1 directory with 7 updates ([#1223](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1223))
- feat(ocap-kernel): carry out a peer incarnation change on the run loop ([#1104](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1104))
- chore: convert and prune lint-disable directives for oxlint ([#1196](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1196))
- test: type-check test files in CI ([#1195](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1195))
- build: bump TypeScript to 7 ([#1194](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1194))
- chore: Replace `eslint` and `prettier` with `oxc` ([#1192](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1192))
- chore: remove baseUrl from tsconfigs ([#1190](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1190))
- fix(ocap-kernel): handshake once per channel shared by concurrent dials ([#1188](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1188))
- fix(deps): update npm dependencies (major) ([#1128](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1128))
- chore(deps): fix Dependabot alerts ([#1116](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1116))
- fix(deps): update npm dependencies ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- chore: repoint repository references and fix npm publish permissions ([#1041](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1041))
- chore(ci): delete dead preview workflow, relax coverage and Slack requirements ([#1040](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1040))
- test(kernel): two-kernel revocation test ([#1028](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1028))
- fix(ocap-kernel): regenerate incarnationId on resetStorage=true ([#950](https://github.com/Consensys-Incorporated/ocap-kernel/pull/950))
- fix(ocap-kernel): peer-incarnation restart detection across receiver state loss ([#948](https://github.com/Consensys-Incorporated/ocap-kernel/pull/948))
- feat(ocap-kernel): integrate Snaps attenuated endowment factories ([#937](https://github.com/Consensys-Incorporated/ocap-kernel/pull/937))
- fix(ocap-kernel): deserialize CapData rejections in queueMessage RPC handler ([#928](https://github.com/Consensys-Incorporated/ocap-kernel/pull/928))
- test(kernel-node-runtime): Fix flaky remote-comms E2E tests ([#927](https://github.com/Consensys-Incorporated/ocap-kernel/pull/927))
- chore: migrate from Vite v7 to v8 (Rolldown/Oxc) ([#919](https://github.com/Consensys-Incorporated/ocap-kernel/pull/919))

### Added

- `makeKernel` takes `kernelServices`, kernel services registered before the run loop starts ([#1215](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1215))
- Add `assertSupportedPlatform`, exported from the package root and `./daemon`, which throws on Windows ([#1157](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1157))
- Add `onRunLoopFailure` to `makeKernel`, forwarded to `Kernel.make` and called with the error that killed the kernel's run loop ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005))

### Changed

- **BREAKING:** Rename package from `@metamask/kernel-node-runtime` to `@consensys/kernel-node-runtime` ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))
- **BREAKING:** `makeKernel` throws on Windows ([#1157](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1157))
- `makeKernel` gives the kernel store a `kernel-store`-tagged sub-logger. The SQLite driver's only diagnostic is the database path, at `debug`, so a daemon has to be run at that level to see it ([#1086](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1086))
- **BREAKING:** `startRpcSocketServer` and `startDaemon` no longer serve `executeDBQuery`, `clearState`, or `terminateAllVats` by default; pass `devMode: true` to restore them ([#1034](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1034))
  - In default mode the handlers are withheld rather than merely refused by name, so the `executeDBQuery` hook is never constructed and no handler can reach `kernelDatabase.executeQuery`. The exported `DEV_ONLY_METHODS` names the withheld set.
  - This is not a security boundary on its own: `launchSubcluster` and `queueMessage` remain reachable and either suffices to drive the kernel arbitrarily. Anyone able to open the socket controls the kernel — see the trust model in `@consensys/kernel-cli`'s README.
- The RPC socket is created `0600`. The bind runs under a `0o177` umask, except when the server is started off the main thread (`process.umask` throws on a worker thread), so the socket is not briefly reachable by other local users between bind and `chmod`; a `chmod` that fails closes the server rather than leaving it listening on a socket whose mode is unknown ([#1034](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1034))
- **BREAKING:** `makeIOChannelFactory` is now `makeIOListenerFactory`, and `makeSocketIOChannel` is now `makeSocketIOListener`. The Unix-socket server hands each connection to `accept()` as its own `IOChannel`, whose receive buffer, decoder, line queue, and reader queue are local to that connection, so any number of peers can be served concurrently. Connections arriving before `accept()` is called are queued rather than dropped. Gone with the single-client design: the shared `currentSocket`, the session-boundary latch, the merged line queue, and the `socket.destroy()` that rejected every second connection ([#1007](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1007))
- **BREAKING:** Drop `platformOptions.fetch` from `makeNodeJsVatSupervisor` ([#942](https://github.com/Consensys-Incorporated/ocap-kernel/pull/942))
  - `fetch` is now a vat endowment; stub `globalThis.fetch` directly if needed

### Removed

- **BREAKING:** Remove the CommonJS build; the package is ESM-only. Its entry points are `.js` and `.d.ts` files, formerly `.mjs`/`.cjs` and `.d.mts`/`.d.cts` ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))

### Fixed

- A vat worker that exits after its handshake has its channel failed with its exit code, so the kernel notices the vat is gone and says why ([#1161](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1161))
- An uncaught exception in a vat worker is logged instead of crashing the kernel's process, including one raised while the worker is being stopped ([#1161](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1161))
- A vat worker that exits during the handshake fails its launch instead of leaving it pending ([#1161](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1161))
- `NodejsPlatformServices.terminate` resolves at once for a vat with no worker instead of throwing, and so does a second call for a worker the first is still stopping, instead of leaving the first waiting forever ([#1100](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1100))
- `NodejsPlatformServices.terminate` forgets a worker that fails to stop, so the vat's next worker is no longer refused as a duplicate, and kills the worker even when its channel will not close ([#1149](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1149))
- The RPC socket server refuses to bind a Unix socket that has a live listener, rather than unlinking it and orphaning the previous owner; stale socket files with no listener are still cleaned up automatically ([#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))

## [0.1.0]

### Added

- Initial release.

[Unreleased]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-node-runtime@0.2.0...HEAD
[0.2.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-node-runtime@0.1.0...@consensys/kernel-node-runtime@0.2.0
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@consensys/kernel-node-runtime@0.1.0
