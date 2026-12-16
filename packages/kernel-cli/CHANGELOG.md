# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Add `ocap daemon records`, the command line's form of `kernel-ui`'s Accountability tab: the kernel's accountability records as a table or, with `--json`, one record per line, selected by an option for each field of the record filter, and followed as they are written with `--follow`; `ocap daemon records export` writes the records with the kernel's attestations as a bundle signed by the kernel, `ocap daemon records prune --force` deletes them, and `ocap daemon attestations` prints the attestations the kernel holds ([#1355](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1355))

### Changed

- **BREAKING:** `ocap daemon records export` writes a JSON array of signed pages rather than one bundle, streaming each page as it arrives, and `--limit` is the page size, 1000 by default ([#1388](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1388))

## [0.2.0]

### Added

- The daemon registers a `languageModelService` kernel service at startup when `llm.json` is present in the OCAP home, backed by any OpenAI-style `/v1`-compatible endpoint (`provider`, `baseUrl`, and an API key indirected through `apiKeyEnv` or `apiKeyFile`); subclusters request it by listing the service name in their cluster config; `daemon purge` deletes it ([#1215](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1215))
- Add global `--home <dir>` flag overriding `$OCAP_HOME` for one invocation, so multiple OCAP daemons can run side by side ([#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))
- Add `--public-ip <addr>` to `kernel relay start` (also reads `$LIBP2P_RELAY_PUBLIC_IP`); the relay announces the supplied IPv4 alongside its bound NIC addresses, so a NAT-backed VPS can be reached from off-host peers ([#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))
- More legible output from `kernel relay status` ([#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))

### Changed

- **BREAKING:** Rename package from `@metamask/kernel-cli` to `@consensys/kernel-cli` ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))
- **BREAKING:** The `ocap` binary is `dist/app.js`, formerly `dist/app.mjs` ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))
- **BREAKING:** `daemon start`, `daemon exec`, `daemon redeem-url`, and `daemon queueMessage` fail on Windows ([#1157](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1157))
- **BREAKING:** `executeDBQuery`, `clearState`, and `terminateAllVats` are no longer served on the daemon control socket unless the daemon is started with `OCAP_DEV_MODE=true` ([#1034](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1034))
- `daemon start` fails at once, naming `daemon.log`, when the daemon exits during startup, rather than after a 30s timeout ([#1215](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1215))
- `$OCAP_HOME` is created `0700` and the daemon socket `0600`, instead of inheriting the ambient umask; the directory mode is reapplied on every start, so an existing `$OCAP_HOME` is tightened ([#1034](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1034))
- The daemon log filters entries below a minimum severity, defaulting to `info`; set `$OCAP_DAEMON_LOG_LEVEL` to `debug` to record everything ([#1008](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1008))
- Relay state files (`relay.pid`, `relay.addr`) now live in their own directory (default `~/.libp2p-relay`, overridable via `$LIBP2P_RELAY_HOME`) instead of under `$OCAP_HOME`, so one libp2p relay can serve daemons with different OCAP_HOMEs ([#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))
- Bump `@endo/promise-kit` from `^1.1.13` to `^1.2.1` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Bump `@metamask/utils` from `^11.9.0` to `^12.0.0` ([#1160](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1160))
- Bump `glob` from `^11.0.0` to `^14.0.6` ([#1251](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1251), [#1258](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1258), [#1354](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1354))
- Bump `vite` from `^7.3.0` to `^8.3.3` ([#919](https://github.com/Consensys-Incorporated/ocap-kernel/pull/919))

### Fixed

- `npm install` no longer fails when install scripts are enabled: `@consensys/streams` 0.7.0 drops the `postinstall` that ran a file `@metamask/streams` didn't ship ([#1376](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1376))
- `bundle` makes a vat bundle that SES accepts when a dependency contains text that only looks like an `import()` expression, such as acorn's error messages ([#1331](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1331))
- `daemon queueMessage` decodes a result that carries a `kpid` instead of printing it raw; `--raw` output includes the `kpid` ([#1285](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1285))
- `kernel daemon start` refuses to start when another daemon is already listening on the same Unix socket, instead of unlinking the socket and orphaning the running process ([#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))
- The daemon exits non-zero, after logging the cause, when the kernel's run loop dies, instead of staying up with a control socket that answers but never completes a message ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005))
- The daemon appends a line to `daemon.log` before exiting on `uncaughtException`, `unhandledRejection`, `SIGHUP`, or `exit` ([#966](https://github.com/Consensys-Incorporated/ocap-kernel/pull/966))

## [0.1.0]

### Added

- Initial release.

[Unreleased]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-cli@0.2.0...HEAD
[0.2.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-cli@0.1.0...@consensys/kernel-cli@0.2.0
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@metamask/kernel-cli@0.1.0
