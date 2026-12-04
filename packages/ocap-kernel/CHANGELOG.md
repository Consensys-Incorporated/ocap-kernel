# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.8.0]

### Uncategorized

- chore: replace depcheck with knip ([#1268](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1268))
- chore(deps): update dependency @metamask/auto-changelog to v7 ([#1243](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1243))
- build(deps): bump the npm_and_yarn group across 1 directory with 7 updates ([#1223](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1223))
- chore: remove patch-package publishing machinery ([#1210](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1210))
- chore: convert and prune lint-disable directives for oxlint ([#1196](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1196))
- test: type-check test files in CI ([#1195](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1195))
- build: bump TypeScript to 7 ([#1194](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1194))
- chore: Replace `eslint` and `prettier` with `oxc` ([#1192](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1192))
- chore: remove baseUrl from tsconfigs ([#1190](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1190))
- fix(deps): update npm dependencies (major) ([#1160](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1160))
- fix(deps): update npm dependencies ([#1164](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1164))
- feat(kernel-platforms)!: vend fs as a narrowable exo ([#1135](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1135))
- test(ocap-kernel): add crank-isolation and run-loop-exit invariant matrices ([#1153](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1153))
- fix(deps): update npm dependencies ([#1141](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1141))
- refactor(streams): build duplex streams from a single transport shape ([#1138](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1138))
- Revert "fix(deps): update npm dependencies (major) (#1128)" ([#1136](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1136))
- fix(deps): update npm dependencies (major) ([#1128](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1128))
- chore(deps): fix Dependabot alerts ([#1116](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1116))
- chore: repoint repository references and fix npm publish permissions ([#1041](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1041))
- chore(ci): delete dead preview workflow, relax coverage and Slack requirements ([#1040](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1040))
- fix(ocap-kernel): request only the URL the fetch caveat approved ([#1026](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1026))
- chore: migrate from Vite v7 to v8 (Rolldown/Oxc) ([#919](https://github.com/Consensys-Incorporated/ocap-kernel/pull/919))

### Added

- Add `Kernel.releaseResult`, also on the kernel facet and as a `releaseResult` RPC method. A `queueMessage` result that carries krefs, or a `bootstrapResult` that does, now has a `kpid`, and the kernel keeps its krefs alive for the caller until it is released or the kernel next starts; releasing a result the kernel holds nothing for, such as one without a `kpid` or one already released, does nothing, as does releasing after the kernel has stopped ([#1285](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1285))
- Number cranks, from 1, with a counter that persists across restarts. `KernelStore.getCrankNumber()` reports the current crank's number, or the last one's between cranks, and the `@@@@` delivery log lines carry it ([#1281](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1281))
- `Kernel.make` takes `kernelServices`, kernel services registered before the run loop starts ([#1215](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1215))
- Add `Request`, `Headers`, and `Response` to the globals a vat may request, for `makeFetch` from `@consensys/kernel-platforms` ([#942](https://github.com/Consensys-Incorporated/ocap-kernel/pull/942), [#1163](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1163))
- Add `getRemoteIDs` to the kernel store, listing every remote the kernel knows about ([#1088](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1088))
- Add a `vatRelaunchTimeoutMs` option to `Kernel.make`: how long a vat's start, at boot, on restart or in a launch, waits for its worker before giving up, 30 seconds by default ([#1096](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1096), [#1246](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1246), [#1304](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1304))
- A `CrankResult` may carry `afterCommit`, work the run loop runs once the crank has committed, after an abort too, for what a rollback could not undo anyway: in-memory state, and sending a message the crank has already written down. While it runs it may not write the kernel store, since by then there is no transaction to write into ([#1101](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1101))
- Add `orphanKernelObject` to the kernel store, which gives up the kernel's record of who owns an object ([#1091](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1091))
- Add `IOListener`, an endpoint peers connect to that yields one `IOChannel` per connection via `accept()`, replacing the previous one-client-at-a-time channel. Each accepted connection is a distinct object, so holding one conveys no way to reach another, and `direction` is enforced per connection. `accept()` resolves `null` once the listener is closed so an accept loop can terminate rather than hang ([#1007](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1007))
- Anonymous kernel-hosted objects are recorded persistently and swept at kernel init, so one abandoned by a previous incarnation is not left pinned forever, accumulating with every restart — an anonymous object has no name to be re-registered under on boot, unlike a named service. The sweep unpins but cannot delete an object a vat import or queued message still references, so it does not by itself make a delivery to a survivor safe; the `invokeKernelService` fix below is what does ([#1007](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1007))
- Add `KernelServiceManager.registerAnonymousKernelObject()` / `releaseAnonymousKernelObject()`, which make a kernel-hosted object routable by kref without entering it in the service-name index, so it has no name in the global service namespace and cannot be requested via a cluster config's `services` list. Used to host accepted IO connections, whose authority comes from holding the reference ([#1007](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1007))
- Report run loop health in `KernelStatus.runLoop` (`{ state: 'idle' | 'running' | 'stopped' }` or `{ state: 'failed', error, detail }`), exporting `RunLoopStatus`, `RunLoopStatusStruct`, and `OnRunLoopFailure` ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005), [#1105](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1105))
  - `idle` means never started; a loop parked on an empty queue reports `running`; `stopped` means `stop` has ended the loop
  - `error` is the failure's message and `detail` its whole cause chain, because only strings cross the wire: when a crank dies and its rollback then fails, the message names the rollback and only the chain names what killed the kernel
  - **BREAKING:** `runLoop` is required, so `KernelStatus` gains a mandatory property and a `getStatus` reply from a kernel built before this field fails result validation outright. It cannot be made optional: `exactOptional` would leave the type and the validator disagreeing inside a `type()`, and `optional` widens the property to `| undefined`, which an RPC result may not be
- Add `onRunLoopFailure` to `Kernel.make` options, called with the error that killed the run loop so an embedder that outlives the kernel can exit or restart ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005))
- Launch all vats in a subcluster concurrently during `launchSubcluster`, reducing startup latency from serial to parallel ([#983](https://github.com/Consensys-Incorporated/ocap-kernel/pull/983))
- Integrate Snaps attenuated endowment factories into vat globals ([#937](https://github.com/Consensys-Incorporated/ocap-kernel/pull/937))
  - Add `setInterval`, `clearInterval`, `crypto`, `SubtleCrypto`, and `Math` (crypto-backed `Math.random`) to the default vat endowments
  - **BREAKING:** `setTimeout` now enforces a 10 ms minimum delay (upstream Snaps `MINIMUM_TIMEOUT`); shorter delays are silently coerced to 10 ms
  - **BREAKING:** `Date.now()` is attenuated — each read adds up to 1 ms of random jitter, clamped monotonic non-decreasing; precise sub-millisecond timing no longer leaks through
  - **BREAKING:** `clearTimeout`/`clearInterval` only clear handles created by the same vat's `setTimeout`/`setInterval`; passing a host-format handle is a no-op
  - **BREAKING:** replace exported `DEFAULT_ALLOWED_GLOBALS` constant with `createDefaultEndowments()` factory and `VatEndowments` type; `VatSupervisor` now accepts `makeAllowedGlobals` in place of `allowedGlobals`
- Make vat global allowlist configurable and expand available endowments ([#933](https://github.com/Consensys-Incorporated/ocap-kernel/pull/933))
  - Export `DEFAULT_ALLOWED_GLOBALS` with `URL`, `URLSearchParams`, `atob`, `btoa`, `AbortController`, and `AbortSignal` in addition to the existing globals
  - Accept optional `allowedGlobals` on `VatSupervisor` for custom allowlists
  - Log a warning when a vat requests an unknown global
- Export `OcapURLIssuerService` and `OcapURLRedemptionService` types so vats can type the corresponding kernel-service endowments ([#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))
- Reference-marker sigil (`@@NAME`) at the `queueMessage` RPC boundary lets JSON-RPC callers name a live kernel object as a call argument ([#984](https://github.com/Consensys-Incorporated/ocap-kernel/pull/984))
  - Anywhere in the args tree, a string of the form `@@NAME` (NAME is one or more alphanumeric characters, currently a well-formed kref) is expanded to a `kslot` standin so `kser` encodes it as a real CapData slot in the dispatched message
  - Purely an RPC-boundary concern: internal callers of `Kernel.queueMessage` are unaffected
  - Caveat: a legitimate string argument that begins with `@@` followed by alphanumerics will be misinterpreted as a marker; wrap such literals inside an object
- Reference-count auditing: `auditRefCounts`, `recomputeRefCounts`, `formatRefCountViolations`, `assertRefCountsIfAuditing`, and `setRefCountAuditing` on the kernel store, plus a `Kernel.make` option `auditRefCounts` that verifies every kref's counts against the references the kernel actually holds at the end of each crank ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
  - Reports drift in both directions: counts too low, which lets a live capability be collected, and counts too high, which keeps a dead one alive. A holder that should have been torn down but wasn't is not detectable this way, since it justifies its own count
  - Only references visible in the kernel's own state are checkable, so a holder that keeps a kref outside them has to take a pin to be counted at all
  - `recomputeRefCounts` is a repair tool for a drifted store, offered to embedders and never run automatically: opening an existing store does not migrate it. Reach it by calling `makeKernelStore` over the kernel's own database
  - Exports the `RefCountViolation` type
- Add `setReachableFlag` to the kernel store, the counterpart to `clearReachableFlag` ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
- Add `getOcapURLObjects`, `getOcapURLIssuanceCount`, `retainForOcapURL` and `releaseOcapURLRetentions` to the kernel store, and `VatManager.releaseVatRootPin` ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
  - `releaseOcapURLRetentions` drops a target's whole retention, for disavowing every URL naming it at once
- Add `getPinCount` to the kernel store, which reports how many pins are held on an object ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))

### Changed

- **BREAKING:** Rename package from `@metamask/ocap-kernel` to `@consensys/ocap-kernel` ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))
- **BREAKING:** `revoke`, `pinVatRoot`, `unpinVatRoot`, `reapVats`, `reapRemotes`, `collectGarbage` and `registerKernelServiceObject` return promises ([#1303](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1303))
- **BREAKING:** `revoke`, `pinVatRoot`, `unpinVatRoot`, `reapVats`, `reapRemotes`, `collectGarbage`, `registerKernelServiceObject`, `initIdentity`, `initRemoteComms` and `issueOcapURL` are refused once `stop` has begun or the run loop has died ([#1303](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1303))
- **BREAKING:** `clearStorage`, `reset` and `terminateAllVats` are refused once the run loop has died; restart the kernel instead, with `resetStorage` to clear its state ([#1105](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1105))
- **BREAKING:** `getImporters` returns `EndpointId[]`, and includes remotes and terminated vats ([#1088](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1088))
- **BREAKING:** `Kernel.make`'s `ioChannelFactory` option is now `ioListenerFactory`, and the exported `IOChannelFactory` type is replaced by `IOListener` and `IOListenerFactory`. A cluster config's `io` entries now create listeners; vats call `accept()` to obtain a channel instead of reading and writing the endowment directly ([#1007](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1007))
- Attribute a failed subcluster vat launch to the specific vat by kernel id and `ClusterConfig` name (e.g. `Failed to launch vat v3 (bob)`), preserving the original error as the `cause` ([#975](https://github.com/Consensys-Incorporated/ocap-kernel/pull/975))
- **BREAKING:** Replace `VatConfig.platformConfig.fetch` with `platformConfig.http`, an exo that vat code wraps as a `fetch` with `makeFetch` from `@consensys/kernel-platforms`; see its changelog ([#942](https://github.com/Consensys-Incorporated/ocap-kernel/pull/942), [#1163](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1163))
  - Its requests are made with the `fetch` the vat's endowments supply, so terminating the vat aborts them; a `MakeAllowedGlobals` factory supplies it as `VatEndowments.fetch`
- **BREAKING:** `MakeAllowedGlobals` now takes a `{ logger }` options bag ([#942](https://github.com/Consensys-Incorporated/ocap-kernel/pull/942))
- **BREAKING:** Type `VatConfig.globals` and `Kernel.make`'s `allowedGlobalNames` as `AllowedGlobalName[]` (a literal union) instead of `string[]`; unknown names are now rejected at the `initVat` RPC boundary ([#941](https://github.com/Consensys-Incorporated/ocap-kernel/pull/941))
  - Exports: `AllowedGlobalName`, `AllowedGlobalNameStruct`, `MakeAllowedGlobals`, `VatEndowmentsStruct`
- Bound relay hints in OCAP URLs to a maximum of 3 and cap the relay pool at 20 entries with eviction of oldest non-bootstrap relays ([#929](https://github.com/Consensys-Incorporated/ocap-kernel/pull/929))
- **BREAKING:** Rename `krefsToExistingErefs` to `krefsToErefs`, which now throws on an unmapped kref instead of silently dropping it ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
- **BREAKING:** `getPinnedObjects` now names each pinned object once, however many pins it holds; `getPinCount` gives the number of pins ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
- **BREAKING:** `incrementRefCount` now throws on a kref the kernel has already deleted, rather than writing a resurrected row ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
  - A missing object row read as `(0, 0)` and was written back as a live-looking object with no owner; a missing promise row read as `NaN`, which no decrement can bring to zero, so the promise could never be collected. `decrementRefCount` still tolerates a missing object row, since releasing a reference to something already gone is ordinary teardown
- **BREAKING:** `Float16Array`, `Float32Array`, and `Float64Array` are no longer reachable from vat code, following the upgrade to SES 2 ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
  - They are not available as endowments either: SES withholds them because a shared `ArrayBuffer` view makes a `NaN`'s bit pattern readable as a side channel, and endowing one would reopen it for the vat that asked
  - Migrate to `DataView`, whose `setFloat*` methods lockdown repairs to write only canonical `NaN`s. This applies to bundled dependencies as much as to vat code: a library reaching for `Float64Array` at module scope will now throw on vat startup
- **BREAKING:** Remove `TextEncoder` and `TextDecoder` from `AllowedGlobalName`, since SES 2 permits them in every compartment and the kernel no longer endows them. A `VatConfig.globals` still naming either now fails validation, rejecting the whole launch with `invalid cluster config`, so drop them from cluster configs ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
  - Vats keep access to both, and `allowedGlobalNames` can no longer withhold them
- **BREAKING:** `restartVat` is carried out by the run loop in a crank of its own, so a crank can no longer observe a vat between workers as dead. It now waits behind the run queue, and rejects if the run loop dies or the kernel is stopped, reset or has its storage cleared first. Concurrent restarts of one vat are carried out once ([#1096](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1096))
- **BREAKING:** A vat whose relaunch fails, or whose new worker does not start within `vatRelaunchTimeoutMs`, is terminated rather than left persisted with no worker ([#1096](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1096))
- **BREAKING:** `terminateVat` is carried out by the run loop as a run queue item, so an unrelated rollback can no longer undo a death its caller was told succeeded. It now waits behind the run queue, is answered only once its crank commits, and rejects if the run loop dies or the kernel is stopped, reset or has its storage cleared first. A restart of the vat waiting on it, or asked for before it is carried out, is not carried out, and is answered by the termination. A reason carrying slots is refused ([#1097](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1097), [#1287](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1287))
- **BREAKING:** A persisted vat whose worker will not start at boot is terminated and the failure logged, rather than `Kernel.make` rejecting. A system subcluster whose bootstrap vat is gone at boot, terminated this way or earlier, is launched again from its config and its other vats are terminated; `Kernel.make` rejects if that launch fails, as on a first boot ([#1162](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1162), [#1246](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1246))
- **BREAKING:** `launchSubcluster` is carried out by the run loop in a crank of its own: nothing else is delivered while its vats start, and a vat whose worker does not start within `vatRelaunchTimeoutMs` fails the launch, which used to wait without limit ([#1304](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1304))
- **BREAKING:** A `queueMessage`, `restartVat`, `terminateVat`, `launchSubcluster` or `terminateSubcluster` call, or an ocap URL redemption, asked for while the kernel is stopping is refused; before, all but a restart were written for the next start ([#1302](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1302))
  - A launch already queued when `stop` is called commits, then rejects and keeps its subcluster; the next start delivers its `bootstrap`; `terminateSubcluster` removes it

### Removed

- **BREAKING:** Remove the kernel store's `createSavepoint`, `releaseSavepoint`, `rollbackSavepoint` and `releaseAllSavepoints`; called from outside the run loop's own crank handling, they could commit or roll back part of a crank ([#1106](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1106))
- **BREAKING:** Remove the CommonJS build; the package is ESM-only. Its entry points are `.js` and `.d.ts` files, formerly `.mjs`/`.cjs` and `.d.mts`/`.d.cts` ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))
- **BREAKING:** Remove `rpc.js`, the CommonJS mirror of the `./rpc` export for Browserify ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))

### Fixed

- A notify, GC action or reap that cannot be handed to a remote, such as one too large to serialize, is logged and dropped instead of killing the run loop ([#1371](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1371))
- A message from a peer that names a malformed reference, such as `ro+abc`, is discarded. The reference used to be stored, and to kill the run loop when the kernel next named it to the peer, and again at every start ([#1371](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1371))
- A `queueMessage` caller is answered once the crank that settles its result has committed, and `reset` and `clearStorage` tell the callers they abandon once the wipe has. A crank that rolled back used to leave its caller with an answer the store had dropped ([#1359](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1359))
- **BREAKING:** A kernel service is called once the crank that delivers a message to it has committed, so at most once for each message. A message redelivered after its crank rolled back used to call the service a second time ([#1359](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1359))
- A message to a kernel service whose method is not a string, or whose arguments are not an array, rejects its result. It used to stop the kernel, and again at every start ([#1359](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1359))
- A kernel service that rejects with a reason that cannot be converted to a string rejects the caller's result, which used to stay unresolved ([#1359](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1359))
- An IO connection is hosted on `accept()` and released on `close()`, each in a crank of its own. An abort of the crank open at the time used to hand the vat a connection the store no longer had, or leave a closed one pinned until the next start ([#1335](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1335))
- `stop` closes the kernel's IO listeners, and so does a boot that fails. They used to stay open, taking peers nothing would answer ([#1335](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1335))
- A `close()` of an IO connection or listener that finishes after a `reset` releases nothing. It used to release its old kref, which the fresh store may have given to another object ([#1335](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1335))
- Terminating a vat, or giving up on a peer, while one of its messages is still queued no longer rejects that message's result, which got the receiver terminated when it answered and then killed the run loop ([#1325](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1325))
- **BREAKING:** A `send` that names a result its sender does not decide, or one already settled, is refused: from a vat it is an illegal syscall, and from a peer the message is dropped ([#1325](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1325))
- A syscall a vat makes outside its own delivery, from a timer or a fetch callback, runs in a crank of its own, ahead of the vat's next delivery. It used to join whatever crank was open, whose abort undid it after the vat was told it succeeded. One that arrives once `stop` has begun is refused and logged ([#1323](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1323))
- A kernel service's result is written in a crank of its own, so one that settles while another crank is open is no longer lost, leaving the calling vat waiting, when that crank aborts. A result that cannot be written, such as one that settles after `stop` or after a wipe, is logged instead of raising an unhandled rejection ([#1319](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1319))
- Giving up on a peer runs in a crank of its own, so the rejections of its promises are no longer lost when the crank open at the time aborts, and a failure while giving up stops the kernel ([#1319](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1319))
- A peer's acknowledgement is written to the store in a crank of its own instead of on arrival, where an abort of the open crank took it back ([#1319](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1319))
- A `launchSubcluster` whose vat will not start leaves nothing behind: the vats that did start are stopped and the launch is rolled back before `bootstrap` is sent ([#1304](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1304))
- `terminateSubcluster` stops every member and deletes the record in one crank; a fault writing a member's death rolls the crank back and kills the run loop ([#1304](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1304))
- A crank that rolls back keeps the kernel IDs it gave out, so a launch that fails hands none of its vat or subcluster IDs to a later one ([#1304](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1304))
- A `revoke`, `pinVatRoot`, `unpinVatRoot`, `reapVats`, `reapRemotes`, `collectGarbage`, `registerKernelServiceObject`, `initIdentity`, `initRemoteComms` or `issueOcapURL` call made while a crank is running no longer writes into that crank, whose abort undid it after the caller was told it succeeded. Each runs in a crank of its own and none is answered before that crank commits ([#1303](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1303))
- A `queueMessage`, `restartVat` or `terminateVat` call, a new peer's setup and a peer's first message each run in a crank of their own: a store fault partway now rolls the write back and stops the kernel, instead of keeping half of it ([#1302](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1302))
- An ocap URL redemption runs in a crank of its own, so one asked for while another crank was open is no longer lost when that crank aborts, and one asked for once the run loop has died is refused at once instead of timing out ([#1302](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1302))
- A `clearStorage`, `reset` or `terminateAllVats` still waiting behind a `reset` or `clearStorage` is rejected, instead of carried out on the fresh kernel ([#1301](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1301))
- A store fault (a read or write the kernel's database refuses, as on a full disk) in a syscall, in a peer's handshake, while taking a peer's message or while writing a vat's state after a delivery stops the kernel and rolls back the open crank, instead of going on with the vat terminated, the handshake failed, the message dropped or the state unwritten ([#1288](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1288), [#1289](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1289), [#1290](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1290))
- A store fault while a vat's worker starts stops the kernel, and at boot `Kernel.make` rejects, instead of the vat being terminated or only its launch failing. So does one in a delivery whose vat lost its channel meanwhile ([#1329](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1329))
- **BREAKING:** A vat whose worker answers a delivery with an error or a malformed result is terminated. The error used to reject a message with `DELIVERY_FAILED`, and kill the run loop for a notify or GC delivery ([#1290](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1290))
- A vat's termination that fails partway, as when the store refuses a write, rolls back with its crank and kills the run loop, instead of leaving the vat persisted with no worker. The next start relaunches the vat and carries out a queued `terminateVat` again ([#1287](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1287))
- A channel to a peer that a newer one replaced no longer drops the newer one when it ends. Reconnecting to a live peer used to redial in a loop until the connection rate limit blocked sends to it for up to a minute ([#1274](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1274))
- A message, notify, GC action or reap addressed to a remote before `initRemoteComms` joins that remote's send queue and goes out once remote comms start. A message used to be rejected as `ENDPOINT_UNREACHABLE`, and the others to kill the run loop on every later boot ([#1098](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1098), [#1099](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1099), [#1248](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1248))
- A reap addressed to a remote whose send queue is full is skipped, and a notify or GC action is sent anyway, instead of killing the run loop ([#1099](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1099), [#1248](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1248), [#1371](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1371))
- A `queueMessage` made while a crank is running is no longer lost if that crank aborts; its caller used to wait forever or get another promise's value ([#1204](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1204))
- A `queueMessage` naming a kref the kernel does not have, as its target or in an argument, rejects with `OBJECT_DELETED` instead of an internal error that leaked its result promise and could leave its target uncollectable ([#1204](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1204))
- A store write that fails while adding to or taking from a queue, such as the run queue, no longer breaks the queue for every later read, even after a restart ([#1204](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1204))
- Sends to a peer no longer fail or time out after it reconnects, which happened when several sends dialed it at once ([#1188](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1188))
- A send's dial retry follows `reconnectionBaseDelayMs` and `reconnectionMaxDelayMs`, as it already followed `maxRetryAttempts`, rather than always backing off up to 10 s ([#1188](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1188))
- Retiring a kernel object tells remote importers and terminated vats cleanup has not reached, rather than leaving them a c-list entry for the deleted kref ([#1088](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1088))
- `dropExports` and `retireExports` sent to a remote name the object they mean. They could name another object the peer held, or a phantom the peer then minted, so a drop hit the wrong object and a retirement was usually refused ([#1088](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1088))
- Bump `@libp2p/crypto` from `5.1.14` to `5.1.23`, so remote comms start on Node 24.22 instead of throwing `Invalid JWK OKP key` ([#1185](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1185))
- `Kernel.stop` records its last-active timestamp best-effort, so a store that can no longer persist anything does not stop it from releasing remote comms, the vat workers and the database handle ([#1094](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1094))
- After the run loop dies committing a crank, a later write no longer persists the values that crank had cached, and `Kernel.reset` no longer throws between clearing the store and restoring the identity keys it keeps (`keySeed`, `peerId`, `ocapURLKey`), which cost the kernel its network identity ([#1094](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1094))
- When the run loop dies and its crank cannot be rolled back or ended, the error it reports is an `AggregateError` that keeps both failures, so the store error behind the second one, such as `SQLITE_FULL`, is no longer lost ([#1094](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1094))
- A delivery during which its vat loses its channel is rolled back, so nothing the vat did in it takes effect, and a `queueMessage` caller awaiting its result is told why the vat ended ([#1100](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1100))
- `Kernel.terminateAllVats` also terminates vats that are persisted but have no worker ([#1100](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1100))
- A service or IO channel named `__proto__` in a cluster config reaches the bootstrap vat as an ordinary key of `services` instead of replacing that object's prototype ([#1121](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1121))
- A message from a remote peer is processed in a crank of its own, instead of inside whichever crank was open, whose abort lost the message after the peer had been acknowledged for it ([#1103](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1103))
  - The peer is acknowledged only once that crank commits, so a busy kernel acknowledges later than before
  - A `queueMessage` caller whose result the peer resolves is no longer answered from a crank that rolls back
- A peer's restart is recorded in a crank of its own, instead of in a savepoint nested inside whichever crank was open, so that crank aborting no longer loses the new incarnation or leaves the promises the peer was deciding unresolved ([#1104](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1104))
  - An ocap URL redemption for a peer, made between its restart and the kernel recording it, is rejected with `Remote peer restarted`
  - A failure to record a restart kills the run loop instead of failing the handshake
  - Reconnecting to a peer that has restarted can take up to twice `maxRetryAttempts` attempts
- `clearStorage`, `reset`, `terminateAllVats` and `stop` no longer write into a crank that is already open, whose abort undid their writes after the caller was told they succeeded ([#1105](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1105))
  - `clearStorage`, `reset` and `terminateAllVats` each run in a crank of their own, which the run loop takes ahead of other work. A failure partway rolls back their store writes and kills the run loop, as a failed crank does
  - `stop` ends the run loop between cranks, once the calls asked for before it that take a crank of their own have run. One asked for after it is refused, as is work queued once the loop has ended, and another `stop` settles as the first did
  - `stop` runs every teardown step even when one fails, and rejects with every failure
  - `clearStorage`, `reset` and `stop` reject pending `queueMessage` callers, who used to wait forever. A message `stop` leaves queued is still delivered on the next start
- A delivery to a remote peer is written down inside the crank making it and sent once that crank commits, instead of going out mid-crank. A crank that then failed took the kernel's record of the message back while the peer already had it, leaving the kernel's next send sequence behind what the peer had seen. The send sequence counters move with that record rather than in memory beside it, so a crank that rolls back takes them too, and outgoing messages reach the peer in sequence order however long a crank takes to commit — and across a restart, which sends the queue it inherits before anything numbered after it. Giving up on a peer covers a delivery whose crank has yet to commit, so it is not sent to a peer whose promise for it has just been rejected. A peer's messages go to the transport one at a time, since a send that has to dial and shake hands first can otherwise be overtaken by one issued after it, and one whose turn comes after a peer restart or a give-up has retired the queue is dropped rather than sent to a peer it is no longer owed to ([#1101](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1101))
- With the reference count audit crediting the crank buffer, a delivery that queued a message for later no longer reads as a leak, and the audit runs before the flush hands those messages on — so a violation kills the run loop while the crank can still be undone, rather than after the answers have gone out ([#1095](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1095))
- A notify, GC action or reap addressed to a vat that has ended is skipped instead of killing the run loop, which the rolled-back crank made happen again on every later boot ([#1098](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1098))
- `reset` terminates every vat even when a termination retires one while it runs, instead of stopping part-way before clearing state ([#1097](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1097))
- `terminateSubcluster` retires a member the kernel has no handle for ([#1097](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1097))
- A vat's death is recorded in one synchronous step, so a crank can no longer observe a half-terminated vat ([#1093](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1093))
- `terminateVat` retires a vat that is persisted but not running, such as one whose relaunch failed, instead of throwing `VatNotFoundError` ([#1093](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1093))
- A worker whose vat fails to finish launching is stopped rather than left running with no record ([#1093](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1093))
- A vat whose channel to its worker fails or closes is terminated, rather than kept as running over a dead channel, where the next delivery to it could wait forever and stall the run loop and every other vat. One whose channel is lost as it starts fails its launch, or is terminated as a failed restart ([#1093](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1093), [#1100](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1100))
- `cleanupTerminatedVat` discards the vat's `vatConfig` row, so a partly retired vat is not relaunched on the next boot ([#1093](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1093))
- A kernel object whose owner retires or abandons it is now orphaned, so its owner and reference-count records no longer outlive the c-list entry they were reachable through; before, the next collection to visit such a kref read an entry that was gone and killed the run loop ([#1091](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1091))
- A crank that aborts keeps the writes that follow the abort — the vat's death, the collection after it — instead of autocommitting them one statement at a time outside any transaction ([#1090](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1090))
- A crank rollback reverts the in-memory caches built over the writes it discards, so an abandoned crank no longer leaves the kernel reading its own undone state: a vat it marked terminated, a GC action it queued, or a collection candidate whose promise the rollback deleted — the last of which killed the run loop on the next crank ([#1087](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1087))
- `clearStorage` re-reads the caches it emptied the database under, so the next crank no longer dies dequeueing a run queue row that is gone ([#1087](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1087))
- A delivery failure no longer re-rejects a result promise the endpoint had already settled, which threw from the delivery's own catch and killed the run loop ([#1084](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1084))
- Two pending garbage-collection actions of one type for one endpoint no longer kill the run loop: `processGCActionSet` sorted the kref list after hardening it, and sorting a frozen array throws ([#1082](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1082))
- `makeGCAndFinalize` drains pending work before collecting, so a vat reports the imports it has already let go of on the `bringOutYourDead` that asks rather than on a later one ([#1083](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1083))
- A message delivered to a kernel-owned kref with no registered service now rejects the caller with `ENDPOINT_UNREACHABLE` instead of throwing, which escaped the crank and killed the run loop — turning one unreachable reference into a dead kernel ([#1007](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1007))
  - Reachable without any kernel bug: an anonymous kernel object hosts something that cannot outlive the process, such as an accepted socket connection, so a vat holding one across a restart or a message to one still queued from the previous incarnation lands here. That surviving reference is exactly what stops the init sweep deleting the object, so its `kernel` owner survives with it
  - Matches what `KernelRouter` already does for a delivery whose endpoint has vanished. A message sent with no result promise has nobody to report to, so it is logged instead
- The kernel run queue no longer strands messages, going quiet with no error, no log, and no crash. `runQueueLengthCache` uses a negative value to mean "unknown, re-read from the database", but `enqueueRun`/`dequeueRun` adjusted it arithmetically without materializing it first — so an enqueue while the cache held `-1` produced `0` for a queue that actually held an item, and because `0` is not negative it was never re-read again. The run loop then saw an empty queue, went to sleep, and stranded everything behind it. Two paths reach that `-1`: kernel startup, and `rollbackCrank`, which invalidates the cache because a rollback may have restored dequeued items. The rollback path is the more likely of the two in practice, since a rollback is normally followed immediately by enqueueing an error or termination message. The run loop is also now woken by any non-empty queue rather than only by the empty-to-one transition, so a drifted count cannot silently lose the wakeup either ([#1007](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1007))
- Stop reporting a healthy kernel after the run loop dies ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005))
  - The error was logged and swallowed, so `getStatus` kept returning its healthy-looking record while nothing on the run queue was processed and every `queueMessage` hung forever. Results in flight now reject with the killing error as their `cause`, later calls reject immediately, and `getStatus` answers without waiting on a crank that may never end
- Roll back the crank the run loop died in instead of committing it, so a restart resumes from a consistent boundary ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005))
  - Because the killing item is no longer consumed, a restart re-dequeues it; an item that reliably kills a crank needs `clearState`/`reset` rather than a restart
  - Store state only — a crank that had already flushed its buffer settled JS-side subscriptions irreversibly
- Refuse inbound remote deliveries once the run loop is dead, rolling back without acknowledging them, so the peer retries and gives up instead of waiting on a kernel that will never deliver ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005))
  - Covers `bringOutYourDead` as well as `message` and `notify`: a reap is queue work too, consumed only by the run loop. The remaining GC arms need no guard, since they only touch refcounts
- Refuse `launchSubcluster` once the run loop is dead ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005))
  - The bootstrap message can't be queued either way, but the launch reached that point having already spawned a vat worker per entry in the config, none of which its cleanup path tears down
- Keep crank bookkeeping consistent when the database misbehaves: `endCrank` settles its `waitForCrank` waiters even if releasing savepoints throws (previously stranding `getStatus`, `stop`, `reset`, `clearStorage`, and the `VatManager`/`SubclusterManager` waiters), `rollbackCrank` forgets its savepoint even if the rollback throws (which otherwise had `endCrank` commit the crank being abandoned), and `createCrankSavepoint` records a name only once the database created it ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005))
- Report the database error when an aborted crank cannot be rolled back, instead of a spurious "no such savepoint" ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005))
  - The abort path recorded the rollback only after it succeeded, so a throwing rollback had the run loop try again against the savepoint `rollbackCrank` had already discarded. The second attempt's "no such savepoint" then became the reported cause of death — and since only `error.message` crosses the wire, the real failure reached neither `getStatus` nor the daemon log
- Reject the run loop's promise with the same `Error` its status reports, rather than re-throwing a non-`Error` for the embedder to normalize a second time ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005))
- **BREAKING:** Make c-list reference accounting symmetric: creating an import c-list entry now takes a reference, as tearing one down has always released one ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
  - `initKernelObject` now births objects at `(0, 0)` instead of `(1, 1)`. The old constant made the arithmetic come out right for exactly one importer, masking the missing increment; with two importers a live capability could be dropped and retired out from under a holder
  - Removes the owner-side baseline decrements in `cleanupTerminatedVat` and `forgetEndpointImports`, which double-claimed the same unit an importer's drop also spent — the source of `"koNN" underflow -1,0` escaping mid-cleanup and leaving a vat half-cleaned
  - `translateRefKtoE` now re-establishes reachability, so a vat handed an object it previously dropped is counted as holding it live again
  - **A store written by an earlier version must be reset.** There is no migration: every object in it is still at `(1, 1)` and no vat root is pinned, so the second importer's `dropImports` underflows mid-crank and the last importer's drop can retire a live vat's root. Pins also moved from a single `pinnedObjects` row to a count per object at `pinned.${kref}`, and the old row is no longer read by anything — so every pin in such a store is silently lost on open while the refcount unit each one took remains. `recomputeRefCounts` can rebuild the counts, but not the pins, so it is a diagnostic rather than an upgrade path
- Pin vat root objects for the lifetime of their vat, and release the pin on termination ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
  - A root is addressable while its vat lives whether or not anyone imports it; the old `(1, 1)` birth baseline was standing in for this
- Garbage-collection action delivery now moves the kernel's own c-list: `dropExports` clears the owner's reachable flag and `retireExports`/`retireImports` tear the entry down ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
  - Previously the owner's flag never cleared, so the same action could be re-derived, and retired entries outlived the objects they named
- Charge a delivered message's target reference against the run-queue item's own target rather than the routed target, so a message routed through a resolved promise no longer decrements an object nobody charged while leaking the promise ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
- Release a queued notification's reference before the paths that decide there is nothing to deliver, and stop decrementing references on promises retired alongside it that nobody had taken ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
- Transfer, rather than duplicate, the references a message carries when it is queued on an unresolved promise and later re-enqueued on resolution ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
- Fix the stale `cle.`/`clk.` key prefixes in `getPromisesByDecider` and `deleteEndpoint`, which no longer matched the `${endpointId}.c.` c-list layout ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
  - `getPromisesByDecider` matched nothing, so promises a terminating vat or restarting peer was deciding were never rejected
- Issuing an ocap URL now retains its target, so the URL stays redeemable ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
  - A URL carries its kref inside an encrypted bearer token and nothing else, so the kernel cannot see from its own state that a holder exists. Under the old `(1, 1)` birth baseline nothing exported was ever collectable and this went unnoticed; at `(0, 0)` the target is collected as soon as the message that carried it to the issuer is delivered, and the URL names a dead capability
  - One pin for as long as any URL names the target, and nothing releases it automatically: the token is persistent and unexpiring, so revocation is what kills the capability — though it only stops deliveries, and leaves the target retained. `releaseOcapURLRetentions` drops a target's retention for a caller that is disavowing every URL naming it
  - Issuing a URL for a kref the kernel has already deleted is now refused rather than resurrecting its counts
  - The retention is taken before the token is minted, since minting awaits and a collection crank can run in that window, and unwound again if minting fails. A failed issuance never disturbs the retention a URL minted for the same target alongside it depends on
- Refuse to import a kref the kernel has deleted into an endpoint's c-list ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
  - `getObjectRefCount` reads a missing entry as `(0, 0)`, so the new entry's own increment wrote it back and resurrected a live-looking object with no owner — deliverable to by nobody, and endorsed by the audit, since the entry is a legitimate holder for exactly the count it finds
- Release a vat's root pin when a subcluster is deleted without its vats having run ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
  - `deleteSubcluster` bypasses `stopVat`, so nothing released the pin `launchVat` took in the incarnation that did run them, leaving the root's count permanently above zero and a pin outstanding on a vat that no longer exists
- Deserialize CapData rejections in `Kernel.queueMessage` so vat errors surface as plain `Error` objects to all callers ([#928](https://github.com/Consensys-Incorporated/ocap-kernel/pull/928))
- Detect peer restart across receiver state loss so the receiving kernel no longer silently drops a restarted peer's `seq=1` messages ([#948](https://github.com/Consensys-Incorporated/ocap-kernel/pull/948))
  - Persist the peer's last-observed incarnation and compare it on every successful handshake; on a detected restart, clear the peer's c-list contributions and reject the promises it was deciding before the new incarnation reuses any erefs
- Accept liveslots-allocated durable, virtual, and faceted vrefs (e.g. `o+d10/1`, `o+v3/4:0`) in `isVRef` / `insistERef` / `EndpointMessageStruct` validation ([#949](https://github.com/Consensys-Incorporated/ocap-kernel/pull/949))
  - Previously the regex only matched plain `[op][+-]N`, so any vat using `defineDurableKind` failed outgoing-send validation and persisted-slot reads
- Regenerate `incarnationId` when `resetStorage=true` clears the rest of kernel state, completing the #948 peer-restart detection on browser/extension kernel reloads ([#950](https://github.com/Consensys-Incorporated/ocap-kernel/pull/950))
  - The previous except-list preserved `incarnationId` across `resetStorage` wipes, so a restarted sender signalled the same incarnation it had before the wipe and the matching receiver's handshake decided "no restart" — leaving stale `highestReceivedSeq` in place and silently dropping the sender's fresh `seq=1` messages
- Register a new vat with its subcluster before awaiting `runVat`, so a garbage-collection pass during bundle load cannot delete the still-empty subcluster out from under the in-progress vat creation ([#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))
- Use length-prefixed framing for remote messages so payloads larger than the underlying transport's per-frame cutoff (e.g. `@libp2p/webrtc`'s 16 KB datachannel limit) are reassembled correctly on the receiver ([#957](https://github.com/Consensys-Incorporated/ocap-kernel/pull/957))
  - Replace `byteStream` with `lpStream` on every remote channel; the byte-oriented stream did not preserve `write()` boundaries, so any message the transport split into multiple frames was parsed from the first frame only, silently dropped without acknowledgement, and the sender retried until giving up after `MAX_RETRIES`
  - Surface receiver-side framing-cap violations (`InvalidDataLengthError`, `InvalidDataLengthLengthError`) as `ResourceLimitError` with `limitType: 'messageSize'` so size errors look the same whether they tripped on the sender's `validateMessageSize` or the receiver's framing decoder
- Restore IO channels for persisted subclusters at kernel init so re-incarnated vats find their IOService references live ([#963](https://github.com/Consensys-Incorporated/ocap-kernel/pull/963))
  - `SubclusterManager.restorePersistedIOChannels()` walks every persisted subcluster, finds those whose config declares `io`, and re-creates the channels via `IOManager` before `initializeAllVats` runs
  - Without this, any vat that opened an IO channel via `launchSubcluster` lost its channel across `daemon stop` / `daemon start` and silently held a dead IOService reference

### Security

- **BREAKING:** A vat that sends a syscall over 12,000,000 characters of JSON, or writes a state entry over 12,000,000 characters, is terminated, or fails to launch. Liveslots accepts some values that are stored over that size: a durable collection value full of quotes or other characters JSON escapes, or a virtual object whose properties add up past it ([#1286](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1286))
- **BREAKING:** The promises a terminated vat was deciding are rejected with a fixed `VAT_TERMINATED` error; the vat's reason is logged instead, so it can't fill the disk with a copy per promise ([#1286](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1286))
- A vat's text in a rejection reason or error the kernel builds is cut to 10,000 characters ([#1286](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1286))
- A peer's first message or an ocap URL redemption that arrives while a crank aborts no longer leaves two peers sharing one c-list, through which either could reach objects the kernel exported to the other ([#1204](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1204))
- An endpoint can no longer retire or abandon a kernel object it does not own, nor one it names only as an import: `abandonExports` on an import ref tore that import down unchecked ([#1085](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1085))

## [0.7.0]

### Added

- Add various configurable timeouts for remote communications ([#906](https://github.com/Consensys-Incorporated/ocap-kernel/pull/906))
- Propagate relay hints from redeemed ocap URLs ([#887](https://github.com/Consensys-Incorporated/ocap-kernel/pull/887))
- Add `allowedWsHosts` parameter to `initializeRemoteComms()` ([#878](https://github.com/Consensys-Incorporated/ocap-kernel/pull/878))

### Changed

- **BREAKING:** Adopt branded string types for kernel identifiers ([#917](https://github.com/Consensys-Incorporated/ocap-kernel/pull/917), [#921](https://github.com/Consensys-Incorporated/ocap-kernel/pull/921))
- Standardize vat-observable kernel errors ([#913](https://github.com/Consensys-Incorporated/ocap-kernel/pull/913))
- Upgrade libp2p to v3 and improve remote communication reliability ([#900](https://github.com/Consensys-Incorporated/ocap-kernel/pull/900), [#915](https://github.com/Consensys-Incorporated/ocap-kernel/pull/915))
- Auto-extract `allowedWsHosts` from plain `ws://` relay multiaddrs in `ConnectionFactory` ([#881](https://github.com/Consensys-Incorporated/ocap-kernel/pull/881))
- Use `E()` for kernel service invocation to support remote presences as services ([#872](https://github.com/Consensys-Incorporated/ocap-kernel/pull/872))

### Fixed

- Attempt to reconnect to unreachable relays on startup ([#918](https://github.com/Consensys-Incorporated/ocap-kernel/pull/918))
- Restore single-delivery guarantee per crank and prevent rollback cache staleness ([#879](https://github.com/Consensys-Incorporated/ocap-kernel/pull/879))

## [0.6.0]

### Added

- Add `TextEncoder`, `TextDecoder`, `setTimeout`, and `clearTimeout` to vat globals allowlist ([#856](https://github.com/Consensys-Incorporated/ocap-kernel/pull/856))
- Add `IOManager` and IO kernel service for vat I/O streams ([#840](https://github.com/Consensys-Incorporated/ocap-kernel/pull/840))
- Add system subclusters and kernel facet service ([#803](https://github.com/Consensys-Incorporated/ocap-kernel/pull/803))
  - Restrict kernel services to system subclusters only ([#833](https://github.com/Consensys-Incorporated/ocap-kernel/pull/833))
  - Return generic "no registered kernel service" error for system-only services requested by non-system subclusters ([#838](https://github.com/Consensys-Incorporated/ocap-kernel/pull/838))
- Buffer vat outputs to make cranks transactional ([#794](https://github.com/Consensys-Incorporated/ocap-kernel/pull/794))
  - Enqueue async vat syscalls immediately when outside a crank ([#848](https://github.com/Consensys-Incorporated/ocap-kernel/pull/848))
- Add caplet vat type for lightweight vat configurations ([#753](https://github.com/Consensys-Incorporated/ocap-kernel/pull/753))
- Add CapTP infrastructure for kernel-to-kernel communication ([#751](https://github.com/Consensys-Incorporated/ocap-kernel/pull/751))
- Prevent vat endowment names from being overridden ([#619](https://github.com/Consensys-Incorporated/ocap-kernel/pull/619))
- Add kernel-to-kernel remote communication via libp2p ([#578](https://github.com/Consensys-Incorporated/ocap-kernel/pull/578))
  - Add `remoteComms` status to `Kernel.getStatus()` output ([#637](https://github.com/Consensys-Incorporated/ocap-kernel/pull/637))
  - Add `relays` parameter to `initRemoteComms` for configuring relay servers ([#638](https://github.com/Consensys-Incorporated/ocap-kernel/pull/638))
  - Add location hint support to OCAP URL handling ([#666](https://github.com/Consensys-Incorporated/ocap-kernel/pull/666))
  - Fix kernel restart with open remote connections ([#677](https://github.com/Consensys-Incorporated/ocap-kernel/pull/677))
  - Add automatic reconnection with exponential backoff for remote comms ([#678](https://github.com/Consensys-Incorporated/ocap-kernel/pull/678))
  - Fix remote endpoint initialization to occur during registration rather than construction ([#681](https://github.com/Consensys-Incorporated/ocap-kernel/pull/681))
  - Fix shutdown handling to properly sequence crank completion, stream closing, and remote comms teardown ([#692](https://github.com/Consensys-Incorporated/ocap-kernel/pull/692))
  - Fix remote message queueing during connection establishment ([#697](https://github.com/Consensys-Incorporated/ocap-kernel/pull/697))
  - Add explicit connection management for intentional disconnects ([#699](https://github.com/Consensys-Incorporated/ocap-kernel/pull/699))
  - Reject pending promises on connection loss ([#706](https://github.com/Consensys-Incorporated/ocap-kernel/pull/706))
  - Refactor remote location hint handling and add `registerLocationHints` platform service ([#712](https://github.com/Consensys-Incorporated/ocap-kernel/pull/712))
  - Add timeout handling for remote message sends and URL redemptions ([#713](https://github.com/Consensys-Incorporated/ocap-kernel/pull/713))
  - Add resource limits for remote communications ([#714](https://github.com/Consensys-Incorporated/ocap-kernel/pull/714))
  - Add message sequencing and acknowledgment to remote messaging ([#744](https://github.com/Consensys-Incorporated/ocap-kernel/pull/744))
  - Persist pending messages and sequence state in `RemoteHandle` across restarts ([#760](https://github.com/Consensys-Incorporated/ocap-kernel/pull/760))
  - Add rate limiting for remote messages and connections ([#776](https://github.com/Consensys-Incorporated/ocap-kernel/pull/776))
  - Add BIP39 mnemonic support for kernel identity seed recovery ([#780](https://github.com/Consensys-Incorporated/ocap-kernel/pull/780))
  - Add kernel incarnation detection protocol for identifying peer restarts ([#788](https://github.com/Consensys-Incorporated/ocap-kernel/pull/788))
  - Add permanent failure detection for reconnection attempts ([#789](https://github.com/Consensys-Incorporated/ocap-kernel/pull/789))
  - Add incarnation ID infrastructure and handshake module ([#800](https://github.com/Consensys-Incorporated/ocap-kernel/pull/800))
  - Handle reconnection to restarted peers with incarnation ID detection ([#807](https://github.com/Consensys-Incorporated/ocap-kernel/pull/807))
  - Complete Ken protocol implementation for reliable remote message delivery ([#811](https://github.com/Consensys-Incorporated/ocap-kernel/pull/811))
  - Implement distributed garbage collection protocol for remote references ([#814](https://github.com/Consensys-Incorporated/ocap-kernel/pull/814))
  - Add cross-incarnation wake detection to reset backoffs on peer restart ([#822](https://github.com/Consensys-Incorporated/ocap-kernel/pull/822))
  - Enable OCAP URL issuance and redemption without active remote comms ([#823](https://github.com/Consensys-Incorporated/ocap-kernel/pull/823))
  - Add direct transport support (QUIC + TCP) for Node.js peer connections ([#839](https://github.com/Consensys-Incorporated/ocap-kernel/pull/839))
  - Add `initRemoteComms` and `registerLocationHints` RPC methods for kernel control ([#849](https://github.com/Consensys-Incorporated/ocap-kernel/pull/849))
  - Fix trailing comma in OCAP URLs when no relays are known ([#850](https://github.com/Consensys-Incorporated/ocap-kernel/pull/850))
  - Allow plain `ws://` connections for relay dialing ([#855](https://github.com/Consensys-Incorporated/ocap-kernel/pull/855))
  - Restrict plain `ws://` relay dialing to private and explicitly allowed addresses ([#857](https://github.com/Consensys-Incorporated/ocap-kernel/pull/857))
  - Accept `allowedWsHosts` parameter in `initRemoteComms` RPC ([#858](https://github.com/Consensys-Incorporated/ocap-kernel/pull/858))
  - Re-dial relays on connection close with exponential backoff ([#860](https://github.com/Consensys-Incorporated/ocap-kernel/pull/860))

### Changed

- **BREAKING:** Drop Node 20 support ([#837](https://github.com/Consensys-Incorporated/ocap-kernel/pull/837))
- Close database in `Kernel.stop()` ([#845](https://github.com/Consensys-Incorporated/ocap-kernel/pull/845))
- Remove `reloadConfig` and `reloadSubcluster` methods from `Kernel` ([#836](https://github.com/Consensys-Incorporated/ocap-kernel/pull/836))
- Export `Baggage` and `VatPowers` types ([#801](https://github.com/Consensys-Incorporated/ocap-kernel/pull/801))
- Load vat bundles via Vite instead of `@endo/import-bundle` ([#763](https://github.com/Consensys-Incorporated/ocap-kernel/pull/763))
- Extract `VatManager` and `SubclusterManager` from `Kernel` class ([#651](https://github.com/Consensys-Incorporated/ocap-kernel/pull/651))
  - Extract `RemoteManager` and `KernelServiceManager` from `Kernel` class ([#653](https://github.com/Consensys-Incorporated/ocap-kernel/pull/653))
- Migrate kernel service dispatch from `Far` to `makeExo` ([#612](https://github.com/Consensys-Incorporated/ocap-kernel/pull/612))

### Fixed

- Disable cache for default bundle fetch ([#802](https://github.com/Consensys-Incorporated/ocap-kernel/pull/802))
- Clean up orphan messages during recovery ([#769](https://github.com/Consensys-Incorporated/ocap-kernel/pull/769))
- Fix message delivery to terminated vats ([#617](https://github.com/Consensys-Incorporated/ocap-kernel/pull/617))
- Handle messages remaining in queue after kernel restart ([#611](https://github.com/Consensys-Incorporated/ocap-kernel/pull/611))
- Fix kernel initialization and operation with persistent storage ([#604](https://github.com/Consensys-Incorporated/ocap-kernel/pull/604))

## [0.5.0]

### Changed

- Dual-license package under MIT and/or Apache 2.0 ([#601](https://github.com/Consensys-Incorporated/ocap-kernel/pull/601))

## [0.4.0]

### Added

- Add kernel service object support ([#563](https://github.com/Consensys-Incorporated/ocap-kernel/pull/563))

### Changed

- Wait for crank to run kernel actions ([#595](https://github.com/Consensys-Incorporated/ocap-kernel/pull/595))
- Bump Endo and Agoric dependencies ([#590](https://github.com/Consensys-Incorporated/ocap-kernel/pull/590))
- Throw if subcluster launch fails ([#566](https://github.com/Consensys-Incorporated/ocap-kernel/pull/566))
- Use `@metamask/logger` ([#559](https://github.com/Consensys-Incorporated/ocap-kernel/pull/559))

### Fixed

- Remove redundant kernel promise ref count increment ([#565](https://github.com/Consensys-Incorporated/ocap-kernel/pull/565))

## [0.3.0]

### Added

- Add `revoke` kernel command ([#544](https://github.com/Consensys-Incorporated/ocap-kernel/pull/544))
- Support multiple subclusters ([#530](https://github.com/Consensys-Incorporated/ocap-kernel/pull/530))

### Removed

- Remove support for launching vats outside a subcluster ([#535](https://github.com/Consensys-Incorporated/ocap-kernel/pull/535))

### Fixed

- Throwing from remotable method rejects result ([#545](https://github.com/Consensys-Incorporated/ocap-kernel/pull/545))

## [0.2.0]

### Added

- Make export paths compatible with Browserify ([#533](https://github.com/Consensys-Incorporated/ocap-kernel/pull/533))
- Properly handle syscall failures ([#520](https://github.com/Consensys-Incorporated/ocap-kernel/pull/520))
- Add `Kernel.getStatus()` ([#522](https://github.com/Consensys-Incorporated/ocap-kernel/pull/522))
- Use JSON-RPC notifications for vat syscalls ([#528](https://github.com/Consensys-Incorporated/ocap-kernel/pull/528))

### Removed

- Remove `waitForSyscallsToComplete()` ([#527](https://github.com/Consensys-Incorporated/ocap-kernel/pull/527))

## [0.1.0]

### Added

- Initial release.

[Unreleased]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/ocap-kernel@0.8.0...HEAD
[0.8.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/ocap-kernel@0.7.0...@consensys/ocap-kernel@0.8.0
[0.7.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/ocap-kernel@0.6.0...@consensys/ocap-kernel@0.7.0
[0.6.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/ocap-kernel@0.5.0...@consensys/ocap-kernel@0.6.0
[0.5.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/ocap-kernel@0.4.0...@consensys/ocap-kernel@0.5.0
[0.4.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/ocap-kernel@0.3.0...@consensys/ocap-kernel@0.4.0
[0.3.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/ocap-kernel@0.2.0...@consensys/ocap-kernel@0.3.0
[0.2.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/ocap-kernel@0.1.0...@consensys/ocap-kernel@0.2.0
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@consensys/ocap-kernel@0.1.0
