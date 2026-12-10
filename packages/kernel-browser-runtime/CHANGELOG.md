# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- The kernel worker registers the language model service, which the UI configures while the kernel runs through `getLanguageModelConfig`, `setLanguageModelConfig` and `listLanguageModels`: an Open /v1 server, with an optional API key the UI never reads back, or a model in another kernel by its ocap URL, which the worker pins while it is configured. The configuration is kept in the kernel's store and put in effect as the kernel starts
- `rpcMethodSpecs` takes in those methods, beside the kernel's

### Fixed

- Handle each request on an internal connection, such as the UI's, without waiting on the ones before it. A `queueMessage` whose result waits on a later request, as a reader's `next` waits on the answer that unblocks it, held that request back for good

## [0.7.0]

### Added

- Add `isIframeWindow` for authenticating `message` events from vat iframes, whose origin is opaque, by their `source` window ([#1122](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1122))
- Log a fatal message when the kernel's run loop dies, since the worker outlives the kernel and has no exit to take ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005))
- Expose `releaseResult` through the re-exported `rpcHandlers` and `rpcMethodSpecs`, for releasing the hold the kernel keeps on a `queueMessage` result ([#1285](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1285))

### Changed

- **BREAKING:** Rename package from `@metamask/kernel-browser-runtime` to `@consensys/kernel-browser-runtime`, and update imports of the `@metamask/`-scoped monorepo packages it re-exports from to `@consensys/` ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))
- **BREAKING:** Vats now run under SES 2: `Float16Array`, `Float32Array` and `Float64Array` are no longer reachable from vat code, and `TextEncoder`/`TextDecoder` must be dropped from `VatConfig.globals` (see `@consensys/ocap-kernel` 0.8.0) ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- The kernel worker gives the kernel store a `kernel-store`-tagged sub-logger, and installs console forwarding before opening the database, so the driver's warning that OPFS is unavailable, and that the store is therefore in-memory, reaches the background console instead of dying in the worker ([#1086](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1086))
- Bump `@endo/captp` from `^4.4.8` to `4.5.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Bump `@metamask/json-rpc-engine` from `^10.2.0` to `^11.0.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112), [#1160](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1160))
- Bump `@metamask/snaps-utils` from `^12.1.0` to `^12.6.1` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112), [#1164](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1164))
- Bump `@metamask/superstruct` from `^3.2.1` to `^3.4.1` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Bump `@metamask/utils` from `^11.9.0` to `^12.0.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112), [#1160](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1160))
- Bump `ses` from `^1.14.0` to `^2.3.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))

### Removed

- **BREAKING:** Remove the CommonJS build; the package is ESM-only. Its entry points are `.js` and `.d.ts` files, formerly `.mjs`/`.cjs` and `.d.mts`/`.d.cts` ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))

### Fixed

- `npm install` no longer fails when install scripts are enabled: `@consensys/streams` 0.7.0 drops the `postinstall` that ran a file `@metamask/streams` didn't ship ([#1376](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1376))
- The platform services server forgets a vat worker that fails to terminate, so the vat's next worker is no longer refused as a duplicate ([#1149](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1149))
- Process platform-services RPC request handlers in the background so a request handler that fires a reentrant outbound RPC (e.g. transport handshake calling back into the kernel) cannot deadlock waiting for its response ([#948](https://github.com/Consensys-Incorporated/ocap-kernel/pull/948))

## [0.6.0]

### Added

- Pass full `RemoteCommsOptions` via worker URL ([#881](https://github.com/Consensys-Incorporated/ocap-kernel/pull/881), [#906](https://github.com/Consensys-Incorporated/ocap-kernel/pull/906), [#915](https://github.com/Consensys-Incorporated/ocap-kernel/pull/915))

## [0.5.0]

### Added

- Add console forwarding utilities (`setupConsoleForwarding`, `handleConsoleForwardMessage`, `isConsoleForwardMessage`) ([#798](https://github.com/Consensys-Incorporated/ocap-kernel/pull/798))
- Add caplet vat support to kernel facade and subcluster launching ([#753](https://github.com/Consensys-Incorporated/ocap-kernel/pull/753))
- Add CapTP infrastructure (`background-captp`, `kernel-captp`, `kernel-facade`) ([#751](https://github.com/Consensys-Incorporated/ocap-kernel/pull/751))
  - Add system subclusters support and kernel facet service via CapTP ([#803](https://github.com/Consensys-Incorporated/ocap-kernel/pull/803))
  - Add RPC handler modules and export `ocapUrl*` methods for offline use ([#823](https://github.com/Consensys-Incorporated/ocap-kernel/pull/823))
- Add relay query string utilities and relay-based kernel worker initialization ([#638](https://github.com/Consensys-Incorporated/ocap-kernel/pull/638))
  - Add `resetStorage` query parameter support and remove `createWorkerUrlWithRelays` export ([#642](https://github.com/Consensys-Incorporated/ocap-kernel/pull/642))
- Add `PlatformServicesClient` and `PlatformServicesServer` for kernel-to-kernel network comms ([#578](https://github.com/Consensys-Incorporated/ocap-kernel/pull/578))
  - Add location hints parameter to `sendRemoteMessage` in `PlatformServicesClient` and `PlatformServicesServer` ([#666](https://github.com/Consensys-Incorporated/ocap-kernel/pull/666))
  - Add automatic reconnection with exponential backoff to `PlatformServicesClient` and `PlatformServicesServer` ([#678](https://github.com/Consensys-Incorporated/ocap-kernel/pull/678))
  - Change `PlatformServicesServer` to no-op instead of throwing when stopping uninitialized remote comms ([#692](https://github.com/Consensys-Incorporated/ocap-kernel/pull/692))
  - Add explicit connection management (`closeConnection`) to `PlatformServicesClient` and `PlatformServicesServer` ([#699](https://github.com/Consensys-Incorporated/ocap-kernel/pull/699))
  - Reject promises on connection loss in `PlatformServicesClient` and `PlatformServicesServer` ([#706](https://github.com/Consensys-Incorporated/ocap-kernel/pull/706))
  - Refactor remote location hint handling in `PlatformServicesClient` and `PlatformServicesServer` ([#712](https://github.com/Consensys-Incorporated/ocap-kernel/pull/712))
  - Add message sequencing and acknowledgment to `PlatformServicesClient` and `PlatformServicesServer` ([#744](https://github.com/Consensys-Incorporated/ocap-kernel/pull/744))
  - Rename `initNetwork` to `initTransport` in `PlatformServicesServer` ([#749](https://github.com/Consensys-Incorporated/ocap-kernel/pull/749))
  - Add kernel incarnation detection to `PlatformServicesClient` and `PlatformServicesServer` ([#788](https://github.com/Consensys-Incorporated/ocap-kernel/pull/788))
  - Handle reconnection to restarted peers with incarnation ID detection ([#807](https://github.com/Consensys-Incorporated/ocap-kernel/pull/807))
  - Update `PlatformServicesClient` and `PlatformServicesServer` for ken protocol ([#811](https://github.com/Consensys-Incorporated/ocap-kernel/pull/811))
  - Add cross-incarnation wake detection to `PlatformServicesClient` and `PlatformServicesServer` ([#822](https://github.com/Consensys-Incorporated/ocap-kernel/pull/822))
  - Add `getListenAddresses()` method to `PlatformServicesClient` (returns empty array in browser) ([#839](https://github.com/Consensys-Incorporated/ocap-kernel/pull/839))

### Changed

- **BREAKING:** Drop Node 20 support ([#837](https://github.com/Consensys-Incorporated/ocap-kernel/pull/837))
- **BREAKING:** Remove `./default-cluster` export ([#834](https://github.com/Consensys-Incorporated/ocap-kernel/pull/834))
- Simplify kernel worker initialization ([#718](https://github.com/Consensys-Incorporated/ocap-kernel/pull/718))
- Move default cluster startup to background and add internal comms infrastructure ([#709](https://github.com/Consensys-Incorporated/ocap-kernel/pull/709))
- Migrate to `JsonRpcEngine` v2 for kernel worker middleware ([#707](https://github.com/Consensys-Incorporated/ocap-kernel/pull/707))
- Bump `@metamask/snaps-utils` from `^9.1.0` to `^11.6.1` ([#682](https://github.com/Consensys-Incorporated/ocap-kernel/pull/682))

### Fixed

- Fix persistence handling in `VatWorkerClient` and `VatWorkerServer` ([#604](https://github.com/Consensys-Incorporated/ocap-kernel/pull/604))

## [0.4.0]

### Changed

- Dual-license package under MIT and/or Apache 2.0 ([#601](https://github.com/Consensys-Incorporated/ocap-kernel/pull/601))

## [0.3.0]

### Changed

- Use the MetaMask design system ([#577](https://github.com/Consensys-Incorporated/ocap-kernel/pull/577))
- Wait for crank to run kernel actions ([#595](https://github.com/Consensys-Incorporated/ocap-kernel/pull/595))
- Bump Endo and Agoric dependencies ([#590](https://github.com/Consensys-Incorporated/ocap-kernel/pull/590))

### Fixed

- Restore `kernel-browser-runtime` sourcemaps in extension ([#575](https://github.com/Consensys-Incorporated/ocap-kernel/pull/575))

## [0.2.0]

### Added

- Add `revoke` kernel command ([#544](https://github.com/Consensys-Incorporated/ocap-kernel/pull/544))
- Support multiple subclusters ([#530](https://github.com/Consensys-Incorporated/ocap-kernel/pull/530))

### Removed

- Remove support for launching vats outside a subcluster ([#535](https://github.com/Consensys-Incorporated/ocap-kernel/pull/535))

## [0.1.0]

### Added

- Initial release.

[Unreleased]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-browser-runtime@0.7.0...HEAD
[0.7.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-browser-runtime@0.6.0...@consensys/kernel-browser-runtime@0.7.0
[0.6.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-browser-runtime@0.5.0...@metamask/kernel-browser-runtime@0.6.0
[0.5.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-browser-runtime@0.4.0...@metamask/kernel-browser-runtime@0.5.0
[0.4.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-browser-runtime@0.3.0...@metamask/kernel-browser-runtime@0.4.0
[0.3.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-browser-runtime@0.2.0...@metamask/kernel-browser-runtime@0.3.0
[0.2.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-browser-runtime@0.1.0...@metamask/kernel-browser-runtime@0.2.0
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@metamask/kernel-browser-runtime@0.1.0
