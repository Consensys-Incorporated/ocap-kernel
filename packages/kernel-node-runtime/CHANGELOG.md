# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `kernelServices` on `makeKernel` also takes per-subcluster services, as on `Kernel.make` ([#1352](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1352))

### Changed

- Bump `ses` from `^2.3.0` to `^2.4.0` ([#1390](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1390))

## [0.2.0]

### Added

- Add `kernelServices` to `makeKernel`, registering kernel services before the run loop starts ([#1215](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1215))
- Add `onRunLoopFailure` to `makeKernel`, called with the error that killed the kernel's run loop ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005))
- Add `assertSupportedPlatform`, exported from the package root and `./daemon`, which throws on Windows ([#1157](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1157))

### Changed

- **BREAKING:** Rename package from `@metamask/kernel-node-runtime` to `@consensys/kernel-node-runtime` ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))
- **BREAKING:** `makeKernel` throws on Windows ([#1157](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1157))
- **BREAKING:** Rename `makeIOChannelFactory` to `makeIOListenerFactory`, `makeSocketIOChannel` to `makeSocketIOListener`, and the `makeKernel` option `ioChannelFactory` to `ioListenerFactory` ([#1007](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1007))
  - The Unix-socket server hands each connection to `accept()` as its own `IOChannel`, so any number of peers can be served concurrently. Connections that arrive before `accept()` is called are queued.
- **BREAKING:** `startRpcSocketServer` and `startDaemon` no longer serve `executeDBQuery`, `clearState`, or `terminateAllVats` by default; pass `devMode: true` to restore them ([#1034](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1034))
  - The exported `DEV_ONLY_METHODS` lists the withheld methods.
  - This is not a security boundary: `launchSubcluster` and `queueMessage` remain reachable, and anyone who can open the socket controls the kernel.
- **BREAKING:** Vats now run under SES 2: `Float16Array`, `Float32Array` and `Float64Array` are no longer reachable from vat code, and `TextEncoder`/`TextDecoder` must be dropped from `VatConfig.globals` (see `@consensys/ocap-kernel` 0.8.0) ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- The RPC socket is created with mode `0600`, and a failed `chmod` closes the server ([#1034](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1034))
- `makeKernel` gives the kernel store a `kernel-store`-tagged sub-logger, which logs the database path at `debug` ([#1086](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1086))
- Bump `ses` from `^1.14.0` to `^2.3.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Bump `@endo/eventual-send` from `^1.3.4` to `^1.5.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Bump `@endo/promise-kit` from `^1.1.13` to `^1.2.1` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Bump `@libp2p/interface` from `3.1.1` to `3.3.0` ([#1116](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1116))

### Removed

- **BREAKING:** Drop `platformOptions.fetch` from `makeNodeJsVatSupervisor`; `fetch` is now a vat endowment, so stub `globalThis.fetch` directly if needed ([#942](https://github.com/Consensys-Incorporated/ocap-kernel/pull/942))
- **BREAKING:** Remove the CommonJS build; the package is ESM-only. Its entry points are `.js` and `.d.ts` files, formerly `.mjs`/`.cjs` and `.d.mts`/`.d.cts` ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))

### Fixed

- `npm install` no longer fails when install scripts are enabled: `@consensys/streams` 0.7.0 drops the `postinstall` that ran a file `@metamask/streams` didn't ship ([#1376](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1376))
- Fix vat worker failures that went unnoticed or took down the kernel ([#1161](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1161))
  - A worker that exits after its handshake fails its channel with its exit code, so the kernel notices the vat is gone.
  - A worker that exits during the handshake fails its launch instead of leaving it pending.
  - An uncaught exception in a worker is logged instead of crashing the kernel's process, including one raised while the worker is stopping.
- Fix `NodejsPlatformServices.terminate` hangs and refusals ([#1100](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1100), [#1149](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1149))
  - It resolves at once for a vat with no worker, and for a second call while the first is still stopping.
  - It forgets a worker that fails to stop, so the vat's next worker is not refused as a duplicate, and kills the worker even if its channel will not close.
- The RPC socket server refuses to bind a Unix socket with a live listener instead of unlinking it; stale socket files are still cleaned up ([#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))

## [0.1.0]

### Added

- Initial release.

[Unreleased]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-node-runtime@0.2.0...HEAD
[0.2.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-node-runtime@0.1.0...@consensys/kernel-node-runtime@0.2.0
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@metamask/kernel-node-runtime@0.1.0
