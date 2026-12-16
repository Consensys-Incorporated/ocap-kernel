# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Add `makeAccounting(service)` under `./accountable`, which gives a vat `accountable(exo)`, a wrapper that reports each invocation of a method of it to the kernel's `accountability` service as an exercise, and `convey(obj, to)`, which reports a hand-off the vat declares; both on the vat's own word ([#1330](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1330))
- Add `@consensys/kernel-utils/iterators`, for async iterators that cross a vat boundary ([#1381](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1381))
  - `makeBatchingIterator(source, { onEnd })` drains `source` in the background and answers each `next()` with every item since the last, so that a remote consumer pays one round trip per batch. `onEnd` runs once, when the consumer is finished
  - `makeIteratorRef` and `makeRefIterator` make a remotable iterator, and an iterator of a remote one

## [0.6.0]

### Added

- Add `raceAbort(promise, signal)`, which settles as `promise` does or rejects with `signal`'s reason if it aborts first ([#1163](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1163))
- Add `pathUnder(segments)`, which builds an `@endo/patterns` pattern matching segment arrays under a prefix, with `..` excluded past the prefix so that traversal out of it is unrepresentable. Empty `segments` matches every `..`-free segment array. A pattern cannot see inside a segment, so a segment such as `'x/../../etc'` still matches; the capability using the pattern must reject empty, `.`, `..`, and separator-bearing segments itself ([#1134](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1134), [#1135](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1135))
- Add `narrow({ name, base, delta })`, which reads the base's interface guard over `E()` and returns an exo under the derived guard whose methods forward to the base. Narrowing a narrowing flattens: the result forwards straight to the original base under both deltas conjoined, so a chain of any depth stays one hop deep and costs one guard read. Every method of the result returns a promise, and the delta is hardened. A base built with `makeDefaultExo` names no method guards, so each method the delta names gets its patterns as its whole guard, and a method the base does not implement rejects when called rather than when narrowing ([#1134](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1134))
- Add `join({ name, refs })`, which returns a narrowing of its refs' common base admitting exactly what any of them admits: the result's methods are the union of the operands', and a call is admitted when some operand admits all of its arguments, never by combining arguments that different operands admit. A method that more than one operand constrains gets a guard with no fixed arguments and a rest guard matching the whole argument list against each operand's positions, so a receiver in another vat sees that form rather than per-position guards. Every ref must be one `narrow` minted from that base, or the base itself, which admits everything and so absorbs. A ref minted from some other base, or by nothing at all, throws, as does a base built with `makeDefaultExo`, whose methods cannot be enumerated for it to absorb ([#1134](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1134))
- Add the `NarrowingDelta`, `NarrowOptions`, and `JoinOptions` types ([#1134](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1134))
- Add `getInterfaceMethodGuards`, `getMethodPayload`, `getGuardAt`, `buildMethodGuard`, and `asyncifyMethodGuards`, plus the `MethodGuardPayload` and `BuildMethodGuardOptions` types, for reading an `@endo/patterns` interface guard by argument position (required arguments, then optionals, then the rest guard) and reassembling it ([#1048](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1048))
- Add `makeGuardedFetch` and the `FetchGuard` type, which wrap a `fetch` so that a guard runs before every request it makes, redirect hops included ([#1026](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1026))
  - `redirect: 'follow'`, in the caller's `init` or on a `Request`, is overridden so that each hop can be checked; `manual` and `error` are honoured. `baseFetch` is therefore always called with `redirect: 'manual'` and must honour it
  - A `dispatcher` in `init` is rejected, and a redirect that keeps the request body fails when that body cannot be sent again, which includes any `Request` carrying one
  - An `integrity`, from `init` or from a `Request`, is withheld from `baseFetch` and checked against the body the chain ends on. Metadata naming no hash algorithm subresource integrity is defined over is refused rather than ignored
  - Where a runtime answers a manual redirect opaquely, as browsers do, a redirect fails rather than being followed
- Add `resolveFetchInput` and the `FetchInput` and `ResolvedFetchInput` types, which resolve a `fetch` input to the URL that will actually be requested and return a stand-in to forward in its place, so the URL checked and the URL requested cannot disagree ([#1026](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1026))
- Add an `interface` variant to `JsonSchema`, `{ type: 'interface', description?, methods }`, describing an object whose methods can be invoked, so a method that returns an object reference can declare that object's API inline. The `methods` field is recursive, so a returned interface can itself return interfaces ([#1007](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1007))
- Add a `./described` export, also available from the package root, with a combinator namespace `S` (`S.string`, `S.number`, `S.boolean`, `S.arrayOf`, `S.record`, `S.object`, `S.nothing`, plus `S.arg`, `S.method`, `S.interface`) that authors an `@endo/patterns` interface guard and a matching `MethodSchema` from a single source, so a discoverable exo's enforced shape and its `__getDescription__` hint cannot drift ([#958](https://github.com/Consensys-Incorporated/ocap-kernel/pull/958))
- Add an optional `required` field to `MethodSchema`, naming which arguments are required, and a `{ required }` option on `methodArgsToStruct` that validates unlisted arguments as optional ([#958](https://github.com/Consensys-Incorporated/ocap-kernel/pull/958))
- Add `getLibp2pRelayHome()` to the `./nodejs` exports, returning the libp2p relay's bookkeeping directory (default `~/.libp2p-relay`, overridable via `$LIBP2P_RELAY_HOME`), kept separate from `$OCAP_HOME` so one relay can serve daemons with different `OCAP_HOME`s ([#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))
- `startRelay()` accepts an optional `{ publicIp }` that it announces alongside its bound addresses, so a relay on a NAT-backed host can announce its public IPv4 ([#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))
- Add `replaceNodeEnvPlugin` and the `ReplaceNodeEnvPluginOptions` type to the `./vite-plugins` exports, a Rolldown transform plugin that inlines `process.env.NODE_ENV` as a string literal (configurable via `{ value }`, default `'production'`), and `removeDynamicImportsPlugin`, which replaces `import()` calls with literal specifiers by `Promise.resolve({})`. `bundleVat` uses both ([#967](https://github.com/Consensys-Incorporated/ocap-kernel/pull/967), [#919](https://github.com/Consensys-Incorporated/ocap-kernel/pull/919))

### Changed

- **BREAKING:** Rename package from `@metamask/kernel-utils` to `@consensys/kernel-utils`; update dependencies and imports to the new name ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))
- **BREAKING:** `bundleVat` and `bundleVats` bundle with Rolldown through Vite 8: the `vite` peer dependency moves from `^7.3.0` to `^8.0.6`, and `rolldown` `^1.0.0-rc.0` is a new optional peer dependency ([#919](https://github.com/Consensys-Incorporated/ocap-kernel/pull/919))
- **BREAKING:** `bundleVat` and `bundleVats` need the optional peer dependency `@endo/evasive-transform` `^2.3.1` ([#1331](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1331), [#1368](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1368))
- `bundleVat` and `bundleVats` serialize concurrent builds, because Rolldown corrupts shared state when IIFE builds overlap ([#919](https://github.com/Consensys-Incorporated/ocap-kernel/pull/919))
- `stringify` includes an `AggregateError`'s `errors`, each with its own `cause` chain ([#1094](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1094))
- `startRelay` logs peers under short `<PEER-n>` labels and prints the active peer list on each connection change; the discovery and relay peer-event log lines are gone ([#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))
- Update `@endo/errors` to `^1.3.1`, `@endo/exo` to `^1.7.0`, `@endo/promise-kit` to `^1.2.1`, and `@metamask/superstruct` to `^3.4.1` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Update `@endo/patterns` from `^1.7.0` to `^1.9.1` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Update `@metamask/utils` from `^11.9.0` to `^12.0.0` ([#1160](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1160))
- Update `@libp2p/interface` from `3.1.1` to `3.3.0` ([#1116](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1116))
- Replace the `@endo/captp` dependency with `@endo/pass-style` `^1.8.2`, and add `@endo/eventual-send` `^1.5.0` and `@multiformats/multiaddr` `^13.0.1` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112), [#1134](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1134), [#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))

### Removed

- **BREAKING:** Remove the CommonJS build; the package is ESM-only. Its entry points are `.js` and `.d.ts` files, formerly `.mjs`/`.cjs` and `.d.mts`/`.d.cts` ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))

### Fixed

- `bundleVat` and `bundleVats` rewrite text that SES rejects outside an `import()` expression, such as `"import()"` in a dependency's error message, so that the vat starts ([#1331](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1331))
- Bump `@libp2p/crypto` from `5.1.14` to `5.1.23`, so `startRelay` no longer throws `Invalid JWK OKP key` on Node 24.22 ([#1185](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1185))

## [0.5.0]

### Added

- Add `./vite-plugins` export with `bundleVat` and `bundleVats` vat bundling utilities (moved from `@ocap/repo-tools`) ([#875](https://github.com/Consensys-Incorporated/ocap-kernel/pull/875))
- Add `vite` as an optional peer dependency for the `./vite-plugins` subpath ([#875](https://github.com/Consensys-Incorporated/ocap-kernel/pull/875))
- Add `CapDataStruct` export ([#917](https://github.com/Consensys-Incorporated/ocap-kernel/pull/917))
- Add JSON Schema to superstruct utilities ([#876](https://github.com/Consensys-Incorporated/ocap-kernel/pull/876))
- Add `@metamask/kernel-cli` utilities ([#896](https://github.com/Consensys-Incorporated/ocap-kernel/pull/896))
  - `getOcapHome()` for obtaining the CLI config dir
  - `prettifySmallcaps()` for formatting smallcaps values for display
- Add `isCapData()` utility ([#879](https://github.com/Consensys-Incorporated/ocap-kernel/pull/879))

### Changed

- **BREAKING:** Rename discoverable exo `describe()` method to `__getDescription__()` ([#869](https://github.com/Consensys-Incorporated/ocap-kernel/pull/869))

## [0.4.0]

### Added

- Add vat bundle utilities ([#763](https://github.com/Consensys-Incorporated/ocap-kernel/pull/763))
- Add `./libp2p` export with `startRelay()` and `ifDefined()` utility ([#843](https://github.com/Consensys-Incorporated/ocap-kernel/pull/843))
- Add `Promisified<T>` utility type ([#752](https://github.com/Consensys-Incorporated/ocap-kernel/pull/752))
- Add `makeDiscoverableExo()` constructor ([#705](https://github.com/Consensys-Incorporated/ocap-kernel/pull/705))
- Add retry utilities with exponential backoff and wake detection ([#678](https://github.com/Consensys-Incorporated/ocap-kernel/pull/678))
- Add `mergeDisjointRecords()` utility ([#619](https://github.com/Consensys-Incorporated/ocap-kernel/pull/619))
- Add `makeDefaultExo` utility ([#612](https://github.com/Consensys-Incorporated/ocap-kernel/pull/612))
- Add hex encoding utilities ([#578](https://github.com/Consensys-Incorporated/ocap-kernel/pull/578))

### Changed

- **BREAKING:** Drop Node 20 support ([#837](https://github.com/Consensys-Incorporated/ocap-kernel/pull/837))

## [0.3.0]

### Changed

- Dual-license package under MIT and/or Apache 2.0 ([#601](https://github.com/Consensys-Incorporated/ocap-kernel/pull/601))

## [0.2.0]

### Changed

- Bump Endo and Agoric dependencies ([#590](https://github.com/Consensys-Incorporated/ocap-kernel/pull/590), [#543](https://github.com/Consensys-Incorporated/ocap-kernel/pull/543))

## [0.1.0]

### Added

- Initial release.

[Unreleased]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-utils@0.6.0...HEAD
[0.6.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-utils@0.5.0...@consensys/kernel-utils@0.6.0
[0.5.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-utils@0.4.0...@metamask/kernel-utils@0.5.0
[0.4.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-utils@0.3.0...@metamask/kernel-utils@0.4.0
[0.3.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-utils@0.2.0...@metamask/kernel-utils@0.3.0
[0.2.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/kernel-utils@0.1.0...@metamask/kernel-utils@0.2.0
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@metamask/kernel-utils@0.1.0
