# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Cap the accountability records. `Kernel.make` takes `accountability.retention`, `{ maxRecords, onFull }`: a million records and `warn` by default, which logs as the count passes the cap and keeps writing; `prune` deletes the oldest past it in the crank that writes past it. `getStatus()` reports the count against the cap under `accountability` ([#1387](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1387))
- Add `getAttestations`, `exportAccountabilityRecords` and `pruneAccountabilityRecords` RPC methods, over the kernel methods of those names, and the `@metamask/ocap-kernel/accountability` entry point: the accountability record and attestation types and structs, `recordKinds`, `witnesses` and `attestationKinds`, `verifyKernelSignature`, and `recordRow`, `recordTrace` and `describeCause`, which lay a record out as the Accountability tab and `ocap daemon records` show one, for a reader that does not run a kernel ([#1355](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1355))
- Record who did what with which object. A vat asks the `accountability` kernel service to `track` an object it holds, and every message delivered to it and every time it is carried to another endpoint is then recorded; `untrack` stops that, and `history` reads the records back a page at a time, all of them for the owner and its own chain of custody for another holder, without crank numbers and with each cause named by the record of its delivery. Each endpoint's first acquisition of each object is recorded regardless, which `Kernel.make`'s `accountability.recordIntroductions` option turns off. `Kernel.exportAccountabilityRecords` produces the records, the filter that selected them and the kernel's attestations as a bundle signed with the kernel's identity key, and `Kernel.pruneAccountabilityRecords`, the only thing that deletes records, deletes them ([#1308](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1308), [#1316](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1316))
- Bind endpoints to the parties answerable for them. `Kernel.attest` keeps a party's signed `operator` attestation for a kernel, which the kernel countersigns, or `implementer` attestation for a bundle, and `Kernel.getAttestations` reads them back; `Kernel.make`'s `accountability.operator` installs one at start. A party identifier's scheme, the part before its first colon, names how its signatures are checked: `ed25519:<hex public key>` is built in, and `accountability.partySignatureVerifiers` supplies the rest. The `accountability` service's `chain` resolves each holder in the caller's chain of custody to its parties, and `receipt` signs the record of the delivery the caller is handling. `verifyKernelSignature`, `attestationSigningBytes`, `makePartyVerifier`, `partyScheme`, `canonicalJson` and `signingBytes` are exported for hosts and auditors ([#1316](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1316))
- `Kernel.queueMessage` and the `queueMessage` RPC method take an attribution, `{ onBehalfOf, intent }`: the party the host did the act for, and that party's signed intent. An attributed send is recorded as a delivery whether or not its target is tracked, with the attribution on the record; an intent of another kind, or whose signature does not check, is refused before anything is queued ([#1316](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1316))
- Trace what an act goes on to cause. `track` takes `trace`, which starts a trace at each delivery to the object, and `Kernel.queueMessage` and the `queueMessage` RPC method take `trace` beside the attribution. Either records the delivery and, up to `hopLimit` hops (8 unless said, at most 64), every send and every promise resolution it causes, as `delivery`, `conveyance` and `resolution` records sharing a trace id. The `accountability` service's `trace(traceId)` reads a trace back for an endpoint that took part in it, and `exportAccountabilityRecords({ trace })` for the host. A trace crosses to a peer in the remote message envelope, which a peer that does not know it ignores; a peer may carry on a trace only if it reached the peer from here ([#1317](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1317))
- A tracked object carries its chain of custody across kernels. When it first crosses to a peer, the sending kernel attaches a segment, its own chain for the object signed with its identity key, followed by the segments the object came with; the receiving kernel keeps the list as far as each segment is signed by the kernel the one before names, at most 64, and the `accountability` service's `chain` returns it as `segments`. `verifySegments` is exported for hosts and auditors ([#1318](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1318))
- See inside the vat, each layer marked by its `witness`. On liveslots' word, a tracked reference newly written into a durable object's state is recorded as an `incorporation`, and a send from a timer or fetch callback is charged to the delivery that scheduled it, as `{ crankNumber, witness: 'liveslots' }` rather than `'async'`, carrying that delivery's trace on. On the vat's own word, the `accountability` service's `exercise` records a method invoked on an object of the caller's and `convey` a hand-off it declares; `history` and `trace` return these marked `witness: 'vat'`, and no receipt, chain or segment includes them. The record filter takes `witness` ([#1330](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1330))
- Add `Kernel.getAccountabilityRecords`, also as a `getAccountabilityRecords` RPC method: the records a filter selects, unsigned and hardened, for a host or panel that wants to look rather than to export. `AccountabilityRecordStruct` checks a record's shape, and `recordKinds` and `witnesses` list the kinds and witnesses ([#1336](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1336))
- Name each vat by the hash of its bundle: the supervisor reports the SHA-256 of the bundle it loaded in its `initVat` reply, and `Kernel.getVatBundleHash` reads it ([#1316](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1316))
- `registerKernelServiceObject` takes `withCaller`, which has each method of the service called with `{ caller, cause }`, the sending endpoint as the kernel saw it and the crank it sent from, ahead of the arguments ([#1308](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1308), [#1316](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1316))
- Every send on the run queue carries its `sender` and `cause`, the crank it was issued in or `'async'`, and a settled kernel promise remembers its `resolver`. A system vat's `queueMessage` through the kernel facet is sent by that vat, which `Kernel.queueMessage`'s `sender` option names. The `@@@@` delivery log lines say who sent each message ([#1308](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1308))
- `Kernel.makeKernelObjectHost(owner)` gives a kernel service registered with `registerKernelServiceObject` a way to hand a vat an object of its own making, such as a session or a stream reader, reachable only by reference. Its `handOut(make, label)` hosts the object `make` returns and resolves with a reference to it once the hosting commits; `make` is given a `release`, of the exported `ReleaseHosted` type. The hosting and the release each run in an inbox crank of their own, and `reset` and `clearStorage` release what is still hosted. A service in `Kernel.make`'s `kernelServices` can be given as `makeService(host)`, to be made with a host of its own, of the exported `KernelServiceRegistration` type ([#1382](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1382))

### Changed

- A kernel in which nothing is tracked looks nothing up for the accountability records it would never produce: the store counts the tracked objects, `KernelStore.hasTrackedObjects()` reads the count, and `recordDelivery` takes `recordArgs` ([#1389](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1389))
- **BREAKING:** `Kernel.exportAccountabilityRecords` returns one signed page at a time, as many records as the filter's `limit`, 1000 by default, with `previous`, the signature of the page before, and `complete` on the payload and the attestations on the first page only; a page size below one is refused. The `exportAccountabilityRecords` RPC method takes `{ filter?, previous? }`. `verifyAccountabilityExport`, from the root and from `@consensys/ocap-kernel/accountability`, checks the pages as one export ([#1388](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1388))
- **BREAKING:** `KernelQueue.enqueueSend` takes an options bag naming the `sender`, `resolveKernelPromise` takes one naming the `resolver`, `enqueuePromiseMessage` and the promise queues carry each message with its provenance, and `invokeKernelService` takes the sender ([#1308](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1308))
- The kernel registers an `accountability` service at construction, so every kernel object it creates after that has a kref one higher than before ([#1308](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1308))
- **BREAKING:** Remove `URL` and `URLSearchParams` from `AllowedGlobalName`, since SES 2.4 permits them in every compartment and the kernel no longer endows them. A `VatConfig.globals` still naming either fails validation and rejects the whole launch with `invalid cluster config`, so drop them from cluster configs. A vat's `URL` lacks `createObjectURL` and `revokeObjectURL` ([#1390](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1390))
- Bump `ses` from `^2.3.0` to `^2.4.0` ([#1390](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1390))
- Bump `@endo/marshal` from `^1.10.0` to `^1.11.0` ([#1393](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1393))

### Fixed

- A vat's `dropImports` or `retireImports` that names anything but an object it imports, or `retireExports` or `abandonExports` that names anything but an object it exports, is an illegal syscall. A vat that retired its own export as an import stopped the kernel at the next message to that object, and again at every start ([#1372](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1372))
- A vat's `send` that names a result promise the vat has named before is an illegal syscall. A send to a promise that waited on the send's own result was never delivered ([#1372](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1372))
- A send to a promise that was fulfilled to another promise, or to a value the kernel cannot read, rejects with `BAD_PROMISE_RESOLUTION`. The first used to be queued on the second promise, and was never delivered if that promise was the send's own result or was already settled. The second stopped the kernel, and again at every start ([#1373](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1373))
- A notify for a promise whose value leads through a long chain of settled promises is delivered. About 20,000 of them overflowed the stack, which stopped the kernel ([#1373](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1373))
- A crash or a full disk while the kernel terminates a vat whose worker will not start at boot no longer leaves a promise rejected with no value, which made every later `Kernel.make` reject ([#1395](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1395))

## [0.8.0]

### Added

- Add `Kernel.releaseResult`, also on the kernel facet and as a `releaseResult` RPC method. A `queueMessage` result that carries krefs, or a `bootstrapResult` that does, now has a `kpid`, and the kernel keeps its krefs alive for the caller until it is released or the kernel next starts; releasing a result the kernel holds nothing for, or after the kernel has stopped, does nothing ([#1285](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1285))
- Number cranks from 1 with a counter that persists across restarts; `KernelStore.getCrankNumber()` reports the current crank's number, or the last one's between cranks ([#1281](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1281))
- `Kernel.make` takes `kernelServices`, kernel services registered before the run loop starts ([#1215](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1215))
- Configurable vat endowments: `createDefaultEndowments()` builds the default set, `VatSupervisor` accepts `makeAllowedGlobals` to replace it, and `Kernel.make` accepts `allowedGlobalNames` to limit which of them vats may request ([#933](https://github.com/Consensys-Incorporated/ocap-kernel/pull/933), [#937](https://github.com/Consensys-Incorporated/ocap-kernel/pull/937), [#941](https://github.com/Consensys-Incorporated/ocap-kernel/pull/941), [#942](https://github.com/Consensys-Incorporated/ocap-kernel/pull/942), [#1163](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1163))
  - The defaults add `URL`, `URLSearchParams`, `atob`, `btoa`, `AbortController`, `AbortSignal`, `setInterval`, `clearInterval`, `crypto`, `SubtleCrypto`, `Math` (with crypto-backed `Math.random`), `Request`, `Headers` and `Response`; the last three are for `makeFetch` from `@consensys/kernel-platforms`
  - Exports `AllowedGlobalName`, `AllowedGlobalNameStruct`, `MakeAllowedGlobals` and `VatEndowments`
- Report run loop health in `KernelStatus.runLoop` (`{ state: 'idle' | 'running' | 'stopped' }` or `{ state: 'failed', error, detail }`) and add an `onRunLoopFailure` option to `Kernel.make`, called with the error that killed the run loop so an embedder that outlives the kernel can exit or restart. Exports `RunLoopStatus`, `RunLoopStatusStruct` and `OnRunLoopFailure` ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005), [#1105](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1105))
  - `idle` means never started, and a loop parked on an empty queue reports `running`
  - `error` is the failure's message and `detail` its whole cause chain
- Add a `vatRelaunchTimeoutMs` option to `Kernel.make`: how long a vat's start, at boot, on restart or in a launch, waits for its worker before giving up, 30 seconds by default ([#1096](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1096), [#1246](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1246), [#1304](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1304))
- Add `getRemoteIDs`, `orphanKernelObject`, `setReachableFlag`, `getPinCount`, `getOcapURLObjects`, `retainForOcapURL` and `releaseOcapURLRetentions` to the kernel store ([#1088](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1088), [#1091](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1091), [#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
- Add reference-count auditing: a `Kernel.make` option `auditRefCounts` verifies every kref's counts against the references the kernel holds at the end of each crank, and the kernel store gains `auditRefCounts`, `recomputeRefCounts`, `formatRefCountViolations`, `assertRefCountsIfAuditing` and `setRefCountAuditing`. Exports the `RefCountViolation` type ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
  - `recomputeRefCounts` repairs a drifted store and is never run automatically: opening an existing store does not migrate it
- Launch all vats in a subcluster concurrently during `launchSubcluster` ([#983](https://github.com/Consensys-Incorporated/ocap-kernel/pull/983))
- Export `OcapURLIssuerService` and `OcapURLRedemptionService` types so vats can type the corresponding kernel-service endowments ([#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))
- A `@@NAME` string in the args of a `queueMessage` RPC call, where `NAME` is a kref, names that live kernel object as the argument; `Kernel.queueMessage` called directly is unaffected, and a literal string argument of that form must be wrapped in an object ([#984](https://github.com/Consensys-Incorporated/ocap-kernel/pull/984))

### Changed

- **BREAKING:** Rename package from `@metamask/ocap-kernel` to `@consensys/ocap-kernel` ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))
- **BREAKING:** `KernelStatus` gains a required `runLoop` property, so a `getStatus` reply from a kernel built before this release fails result validation ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005), [#1105](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1105))
- **BREAKING:** `revoke`, `pinVatRoot`, `unpinVatRoot`, `reapVats`, `reapRemotes`, `collectGarbage` and `registerKernelServiceObject` return promises ([#1303](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1303))
- **BREAKING:** `revoke`, `pinVatRoot`, `unpinVatRoot`, `reapVats`, `reapRemotes`, `collectGarbage`, `registerKernelServiceObject`, `initIdentity`, `initRemoteComms` and `issueOcapURL` are refused once `stop` has begun or the run loop has died ([#1303](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1303))
- **BREAKING:** `clearStorage`, `reset` and `terminateAllVats` are refused once the run loop has died; restart the kernel instead, with `resetStorage` to clear its state ([#1105](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1105))
- **BREAKING:** A `queueMessage`, `restartVat`, `terminateVat`, `launchSubcluster` or `terminateSubcluster` call, or an ocap URL redemption, asked for while the kernel is stopping is refused; before, all but a restart were written for the next start ([#1302](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1302))
  - A launch already queued when `stop` is called commits, then rejects and keeps its subcluster; the next start delivers its `bootstrap`; `terminateSubcluster` removes it
- **BREAKING:** `restartVat` waits behind the run queue and is carried out in a crank of its own, so a crank can no longer observe a vat between workers as dead. It rejects if the run loop dies or the kernel is stopped, reset or has its storage cleared first, and concurrent restarts of one vat are carried out once ([#1096](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1096))
- **BREAKING:** A vat whose relaunch fails, or whose new worker does not start within `vatRelaunchTimeoutMs`, is terminated rather than left persisted with no worker ([#1096](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1096))
- **BREAKING:** `terminateVat` waits behind the run queue and is answered only once its crank commits, so an unrelated rollback can no longer undo a death its caller was told succeeded. It rejects if the run loop dies or the kernel is stopped, reset or has its storage cleared first. A restart of the vat waiting on it, or asked for before it is carried out, is answered by the termination, and a reason carrying slots is refused ([#1097](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1097), [#1287](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1287))
- **BREAKING:** A persisted vat whose worker will not start at boot is terminated and the failure logged, rather than `Kernel.make` rejecting. A system subcluster whose bootstrap vat is gone at boot is launched again from its config and its other vats are terminated; `Kernel.make` rejects if that launch fails, as on a first boot ([#1162](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1162), [#1246](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1246))
- **BREAKING:** `launchSubcluster` is carried out in a crank of its own: nothing else is delivered while its vats start, and a vat whose worker does not start within `vatRelaunchTimeoutMs` fails the launch, which used to wait without limit ([#1304](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1304))
- **BREAKING:** `getImporters` returns `EndpointId[]`, and includes remotes and terminated vats ([#1088](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1088))
- **BREAKING:** `Kernel.make`'s `ioChannelFactory` option is now `ioListenerFactory`, and the exported `IOChannelFactory` type is replaced by `IOListener` and `IOListenerFactory`. A cluster config's `io` entries now create listeners; vats call `accept()` to obtain an `IOChannel` per connection instead of reading and writing the endowment directly ([#1007](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1007), [#1335](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1335))
  - A listener's `accept()` resolves `null` once it is closed, and `direction` is enforced per connection
  - Each accepted connection is a distinct kernel object with no service name, so holding one conveys no way to reach another. Connections are recorded persistently and swept at kernel init, so one abandoned by a previous incarnation is not left pinned
  - A connection is hosted on `accept()` and released on `close()`, each in a crank of its own, and `stop` and a failed boot close the kernel's listeners
- **BREAKING:** Replace `VatConfig.platformConfig.fetch` with `platformConfig.http`, an exo that vat code wraps as a `fetch` with `makeFetch` from `@consensys/kernel-platforms`; see its changelog ([#942](https://github.com/Consensys-Incorporated/ocap-kernel/pull/942), [#1163](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1163))
  - Its requests are made with the `fetch` the vat's endowments supply, so terminating the vat aborts them
- **BREAKING:** `VatConfig.platformConfig.fs` supplies an exo taking absolute path segments in place of a `node:fs` lookalike; see the `@consensys/kernel-platforms` changelog ([#1135](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1135))
- **BREAKING:** Type `VatConfig.globals` as `AllowedGlobalName[]` (a literal union) instead of `string[]`; unknown names are now rejected at the `initVat` RPC boundary instead of ignored ([#941](https://github.com/Consensys-Incorporated/ocap-kernel/pull/941))
- **BREAKING:** `setTimeout` enforces a 10 ms minimum delay; shorter delays are coerced to 10 ms ([#937](https://github.com/Consensys-Incorporated/ocap-kernel/pull/937))
- **BREAKING:** `Date.now()` adds up to 1 ms of random jitter to each read, clamped monotonic non-decreasing ([#937](https://github.com/Consensys-Incorporated/ocap-kernel/pull/937))
- **BREAKING:** `clearTimeout` and `clearInterval` only clear handles created by the same vat's `setTimeout` and `setInterval`; passing any other handle does nothing ([#937](https://github.com/Consensys-Incorporated/ocap-kernel/pull/937))
- **BREAKING:** `Float16Array`, `Float32Array` and `Float64Array` are no longer reachable from vat code, following the upgrade to SES 2 ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
  - They are not available as endowments either: SES withholds them because a shared `ArrayBuffer` view makes a `NaN`'s bit pattern readable as a side channel
  - Migrate to `DataView`, whose `setFloat*` methods write only canonical `NaN`s. This applies to bundled dependencies as much as to vat code: a library reaching for `Float64Array` at module scope throws on vat startup
- **BREAKING:** Remove `TextEncoder` and `TextDecoder` from `AllowedGlobalName`, since SES 2 permits them in every compartment and the kernel no longer endows them. A `VatConfig.globals` still naming either fails validation and rejects the whole launch with `invalid cluster config`, so drop them from cluster configs ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
  - Vats keep access to both, and `allowedGlobalNames` can no longer withhold them
- **BREAKING:** Make c-list reference accounting symmetric: creating an import c-list entry takes a reference, as tearing one down always released one ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
  - Kernel objects are born at `(0, 0)` rather than `(1, 1)`, a vat's root is pinned for the life of its vat and released on termination, and issuing an ocap URL pins its target so the URL stays redeemable. `releaseOcapURLRetentions` drops that pin for a caller disavowing every URL naming a target
  - **A store written by an earlier version must be reset.** There is no migration: its objects are still at `(1, 1)` and no vat root is pinned, so a second importer's `dropImports` underflows mid-crank and the last importer's drop can retire a live vat's root. Pins also moved from a single `pinnedObjects` row to a count per object at `pinned.${kref}`, so every pin in such a store is lost on open
- **BREAKING:** `krefsToErefs` replaces `krefsToExistingErefs` and throws on an unmapped kref instead of silently dropping it; `getPinnedObjects` names each pinned object once, however many pins it holds; and `incrementRefCount` throws on a kref the kernel has already deleted instead of writing a resurrected row ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
- Attribute a failed subcluster vat launch to the specific vat by kernel id and `ClusterConfig` name (e.g. `Failed to launch vat v3 (bob)`), preserving the original error as the `cause` ([#975](https://github.com/Consensys-Incorporated/ocap-kernel/pull/975))
- Bound relay hints in OCAP URLs to a maximum of 3 and cap the relay pool at 20 entries, evicting the oldest non-bootstrap relays ([#929](https://github.com/Consensys-Incorporated/ocap-kernel/pull/929))
- Bump `@agoric/swingset-liveslots` from `0.10.3-u21.0.1` to `0.11.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Bump `@endo/errors` from `^1.2.13` to `^1.3.1` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Bump `@endo/eventual-send` from `^1.3.4` to `^1.5.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Bump `@endo/marshal` from `^1.8.0` to `^1.10.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Bump `@endo/pass-style` from `^1.6.3` to `^1.8.2` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Bump `@endo/promise-kit` from `^1.1.13` to `^1.2.1` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Bump `@libp2p/crypto` from `5.1.14` to `5.1.23`, so remote comms start on Node 24.22 instead of throwing `Invalid JWK OKP key` ([#1185](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1185))
- Bump `@libp2p/interface` from `3.1.1` to `3.3.0` ([#1116](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1116))
- Bump `@metamask/superstruct` from `^3.2.1` to `^3.4.1` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Bump `@metamask/utils` from `^11.9.0` to `^12.0.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112), [#1160](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1160))
- Bump `ses` from `^1.14.0` to `^2.3.0` ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- Add `@metamask/snaps-execution-environments` `^11.3.2` as a dependency ([#937](https://github.com/Consensys-Incorporated/ocap-kernel/pull/937), [#1141](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1141), [#1164](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1164))

### Removed

- **BREAKING:** Remove the kernel store's `createSavepoint`, `releaseSavepoint`, `rollbackSavepoint` and `releaseAllSavepoints`; called from outside the run loop's own crank handling, they could commit or roll back part of a crank ([#1106](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1106))
- **BREAKING:** Remove the CommonJS build; the package is ESM-only. Its entry points are `.js` and `.d.ts` files, formerly `.mjs`/`.cjs` and `.d.mts`/`.d.cts` ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))
- **BREAKING:** Remove `rpc.js`, the CommonJS mirror of the `./rpc` export for Browserify ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))

### Fixed

- **BREAKING:** A kernel service is called once the crank that delivers a message to it has committed, so at most once for each message. A message redelivered after its crank rolled back used to call the service a second time ([#1359](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1359))
- **BREAKING:** A vat whose worker answers a delivery with an error or a malformed result is terminated. The error used to reject a message with `DELIVERY_FAILED`, and kill the run loop for a notify or GC delivery ([#1290](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1290))
- **BREAKING:** A `send` that names a result its sender does not decide, or one already settled, is refused: from a vat it is an illegal syscall, and from a peer the message is dropped ([#1325](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1325))
- `npm install` no longer fails when install scripts are enabled: `@consensys/streams` 0.7.0 drops the `postinstall` that ran a file `@metamask/streams` didn't ship ([#1376](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1376))
- Fix work that arrives while a crank is open being written into that crank, whose abort undid it after the caller was told it succeeded. Each of these now runs in a crank of its own and is answered once that crank commits:
  - `revoke`, `pinVatRoot`, `unpinVatRoot`, `reapVats`, `reapRemotes`, `collectGarbage`, `registerKernelServiceObject`, `initIdentity`, `initRemoteComms` and `issueOcapURL` ([#1303](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1303))
  - `clearStorage`, `reset`, `terminateAllVats` and `stop`, which also reject pending `queueMessage` callers who used to wait forever; a message `stop` leaves queued is delivered on the next start ([#1105](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1105), [#1301](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1301))
  - `queueMessage`, `restartVat`, `terminateVat`, a new peer's setup and a peer's first message, so a store fault partway rolls the write back and stops the kernel; and an ocap URL redemption, which once the run loop has died is refused at once instead of timing out ([#1204](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1204), [#1302](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1302))
  - A syscall a vat makes outside its own delivery, from a timer or a fetch callback; one that arrives once `stop` has begun is refused and logged ([#1323](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1323))
  - A kernel service's result, giving up on a peer, and a peer's acknowledgement ([#1319](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1319))
  - A message from a remote peer, which is acknowledged only once its crank commits, and a peer's restart ([#1103](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1103), [#1104](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1104))
  - An IO connection's hosting and release ([#1335](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1335))
  - A queued `terminateSubcluster` and `launchSubcluster`, so a launch that fails hands none of its vat or subcluster IDs to a later one ([#1304](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1304))
  - A `clearStorage`, `reset` or `terminateAllVats` still waiting behind a `reset` or `clearStorage` is rejected instead of carried out on the fresh kernel ([#1301](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1301))
- A `queueMessage` caller is answered once the crank that settles its result has committed, and `reset` and `clearStorage` tell the callers they abandon once the wipe has ([#1359](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1359))
- A message to a kernel service whose method is not a string, or whose arguments are not an array, rejects its result instead of stopping the kernel at every start; a service that rejects with a reason that cannot be converted to a string rejects the caller's result instead of leaving it unresolved ([#1359](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1359))
- A `queueMessage` naming a kref the kernel does not have, as its target or in an argument, rejects with `OBJECT_DELETED` instead of an internal error that leaked its result promise [#1204](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1204)
- Fix conditions that killed the run loop or stalled the kernel without a report:
  - A run queue that stranded messages, going quiet with no error, after a rollback or at startup ([#1007](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1007))
  - A store write that fails while adding to or taking from a queue breaking the queue for every later read, even after a restart ([#1204](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1204))
  - A message to a kernel-owned kref with no registered service, now rejected with `ENDPOINT_UNREACHABLE` ([#1007](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1007))
  - A delivery failure re-rejecting a result promise the endpoint had already settled ([#1084](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1084))
  - Two pending garbage-collection actions of one type for one endpoint, which sorted a frozen array ([#1082](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1082))
  - A notify, GC action or reap addressed to a vat that has ended ([#1098](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1098)), or to a remote before `initRemoteComms` or with a full send queue ([#1098](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1098), [#1099](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1099), [#1248](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1248), [#1371](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1371))
  - A notify, GC action or reap that cannot be handed to a remote, such as one too large to serialize ([#1371](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1371))
  - A message from a peer that names a malformed reference, such as `ro+abc`, which used to be stored and kill the run loop at every start ([#1371](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1371))
  - A kernel object whose owner retires or abandons it keeping owner and reference-count records past its c-list entry ([#1091](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1091))
  - A crank rollback leaving in-memory caches built over the discarded writes: a vat it marked terminated, a GC action it queued, a collection candidate whose promise was deleted, or a deleted run queue row after `clearStorage` ([#1087](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1087))
  - An aborted crank's later writes, such as the vat's death, being autocommitted one statement at a time outside any transaction ([#1090](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1090))
- Report a dead run loop instead of a healthy kernel ([#1005](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1005), [#1094](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1094))
  - `getStatus` used to keep returning a healthy-looking record while nothing was processed and every `queueMessage` hung. Results in flight now reject with the killing error as their `cause`, later calls reject immediately, and `getStatus` answers without waiting on a crank that may never end
  - The crank the run loop died in is rolled back instead of committed, so a restart re-dequeues the item that killed it; an item that reliably kills a crank needs `reset` rather than a restart
  - Inbound remote deliveries are refused without acknowledgement, so the peer retries and gives up, and `launchSubcluster` is refused, once the run loop is dead
  - When a rollback or end of the crank also fails, the reported error is an `AggregateError` keeping both failures, so the store error behind the second, such as `SQLITE_FULL`, is not lost
  - After the run loop dies committing a crank, a later write no longer persists the values that crank had cached
- `Kernel.stop` runs every teardown step even when one fails, rejecting with every failure, and records its last-active timestamp best-effort, so a store that can no longer persist anything does not keep it from releasing remote comms, the vat workers and the database handle ([#1094](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1094), [#1105](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1105))
- `Kernel.reset` no longer throws between clearing the store and restoring the identity keys it keeps (`keySeed`, `peerId`, `ocapURLKey`), which cost the kernel its network identity ([#1094](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1094))
- A store fault (a read or write the kernel's database refuses, as on a full disk) in a syscall, a peer's handshake, a peer's message, a vat's state write after a delivery or a vat's worker start stops the kernel and rolls back the open crank, and at boot `Kernel.make` rejects, instead of going on with the vat terminated, the handshake failed, the message dropped or the state unwritten ([#1288](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1288), [#1289](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1289), [#1290](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1290), [#1329](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1329))
- A vat's termination that fails partway rolls back with its crank and kills the run loop, instead of leaving the vat persisted with no worker; the next start relaunches the vat and carries out a queued `terminateVat` again ([#1287](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1287))
- Fix vat lifecycle faults:
  - A vat's death is recorded in one synchronous step, so a crank can no longer observe a half-terminated vat ([#1093](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1093))
  - `terminateVat` retires a vat that is persisted but not running, such as one whose relaunch failed, instead of throwing `VatNotFoundError`; `Kernel.terminateAllVats` does the same, and `reset` terminates every vat even when a termination retires one while it runs ([#1093](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1093), [#1097](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1097), [#1100](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1100))
  - `terminateSubcluster` retires a member the kernel has no handle for ([#1097](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1097))
  - A worker whose vat fails to finish launching is stopped rather than left running with no record, and `cleanupTerminatedVat` discards the vat's `vatConfig` row so a partly retired vat is not relaunched on the next boot ([#1093](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1093))
  - A vat whose channel to its worker fails or closes is terminated, rather than kept as running over a dead channel, where the next delivery could wait forever and stall every other vat. A delivery during which its vat loses its channel is rolled back, and a `queueMessage` caller awaiting its result is told why the vat ended ([#1093](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1093), [#1100](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1100))
  - Terminating a vat, or giving up on a peer, while one of its messages is still queued no longer rejects that message's result, which got the receiver terminated when it answered and then killed the run loop ([#1325](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1325))
  - A subcluster's new vat is registered before `runVat` is awaited, so a garbage-collection pass during bundle load cannot delete the still-empty subcluster ([#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))
  - IO endpoints of persisted subclusters are restored at kernel init, so a re-incarnated vat finds its IO references live instead of dead ([#963](https://github.com/Consensys-Incorporated/ocap-kernel/pull/963))
  - A service or IO channel named `__proto__` in a cluster config reaches the bootstrap vat as an ordinary key of `services` instead of replacing that object's prototype ([#1121](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1121))
- Fix reference counting and garbage collection, which could drop a live capability, keep a dead one alive or kill the run loop:
  - A delivery that queued a message for later is no longer reported as a leak by the audit, which now runs before the crank's messages are handed on ([#1095](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1095))
  - An endpoint can no longer retire or abandon a kernel object it does not own, nor one it names only as an import ([#1085](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1085))
  - Retiring a kernel object tells the remote importers and terminated vats that cleanup had not reached, instead of leaving them a c-list entry for the deleted kref ([#1088](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1088))
  - `dropExports` and `retireExports` sent to a remote name the object they mean, where they could name another object the peer held or a phantom it then minted ([#1088](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1088))
  - A pending garbage-collection pass drains pending work first, so a vat reports the imports it has already let go of on the `bringOutYourDead` that asks ([#1083](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1083))
  - `getPromisesByDecider` matched nothing, so promises a terminating vat or restarting peer was deciding were never rejected ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
  - Garbage-collection delivery moves the kernel's own c-list, so the same action is no longer re-derived and retired entries no longer outlive their objects; a delivered message's reference is charged to the run-queue item's own target, a queued notification's reference is released on every path, and references a message carries are transferred rather than duplicated when it is re-enqueued on resolution ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
  - A kref the kernel has deleted is refused as an import into a c-list or as an ocap URL target, instead of being resurrected as an object with no owner ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
  - A subcluster deleted without its vats having run releases their root pins ([#1020](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1020))
- Fix remote comms:
  - A channel to a peer that a newer one replaced no longer drops the newer one when it ends; reconnecting to a live peer used to redial in a loop until the rate limit blocked sends to it for up to a minute ([#1274](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1274))
  - Sends to a peer no longer fail or time out after it reconnects, which happened when several sends dialed it at once, and a send's dial retry follows `reconnectionBaseDelayMs` and `reconnectionMaxDelayMs` instead of always backing off up to 10 s ([#1188](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1188))
  - A delivery to a remote peer is sent once its crank commits, in sequence order across crank length and restarts, and is not sent to a peer whose promise for it has just been rejected. Before, a crank that failed after the send left the kernel's send sequence behind what the peer had seen ([#1101](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1101))
  - Remote messages larger than the transport's per-frame cutoff, such as `@libp2p/webrtc`'s 16 KB, are reassembled instead of silently dropped, and size violations on the receiver surface as `ResourceLimitError` with `limitType: 'messageSize'` ([#957](https://github.com/Consensys-Incorporated/ocap-kernel/pull/957))
  - A restarted peer's `seq=1` messages are no longer silently dropped after the receiver lost its state: the peer's incarnation is persisted and compared on every handshake, and `resetStorage=true` regenerates the kernel's own `incarnationId` ([#948](https://github.com/Consensys-Incorporated/ocap-kernel/pull/948), [#950](https://github.com/Consensys-Incorporated/ocap-kernel/pull/950))
  - A kernel whose peer restarts clears the peer's c-list contributions and rejects the promises it was deciding, and an ocap URL redemption in that window is rejected with `Remote peer restarted`; reconnecting to a restarted peer can take up to twice `maxRetryAttempts` attempts ([#948](https://github.com/Consensys-Incorporated/ocap-kernel/pull/948), [#1104](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1104))
  - Every stored remote has a handle from boot ([#1248](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1248))
- Fix serialization and validation:
  - `Kernel.queueMessage` rejects with plain `Error` objects, deserialized from the vat's CapData ([#928](https://github.com/Consensys-Incorporated/ocap-kernel/pull/928))
  - Durable, virtual and faceted vrefs such as `o+d10/1` and `o+v3/4:0` are accepted, where a vat using `defineDurableKind` failed outgoing-send validation and persisted-slot reads ([#949](https://github.com/Consensys-Incorporated/ocap-kernel/pull/949))

### Security

- **BREAKING:** A vat that sends a syscall over 12,000,000 characters of JSON, or writes a state entry over 12,000,000 characters, is terminated, or fails to launch. Liveslots accepts some values that are stored over that size: a durable collection value full of quotes or other characters JSON escapes, or a virtual object whose properties add up past it ([#1286](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1286))
- **BREAKING:** The promises a terminated vat was deciding are rejected with a fixed `VAT_TERMINATED` error; the vat's reason is logged instead, so it can't fill the disk with a copy per promise ([#1286](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1286))
- A vat's text in a rejection reason or error the kernel builds is cut to 10,000 characters ([#1286](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1286))
- A peer's first message or an ocap URL redemption that arrives while a crank aborts no longer leaves two peers sharing one c-list, through which either could reach objects the kernel exported to the other ([#1204](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1204))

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
[0.8.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/ocap-kernel@0.7.0...@consensys/ocap-kernel@0.8.0
[0.7.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/ocap-kernel@0.6.0...@metamask/ocap-kernel@0.7.0
[0.6.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/ocap-kernel@0.5.0...@metamask/ocap-kernel@0.6.0
[0.5.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/ocap-kernel@0.4.0...@metamask/ocap-kernel@0.5.0
[0.4.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/ocap-kernel@0.3.0...@metamask/ocap-kernel@0.4.0
[0.3.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/ocap-kernel@0.2.0...@metamask/ocap-kernel@0.3.0
[0.2.0]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@metamask/ocap-kernel@0.1.0...@metamask/ocap-kernel@0.2.0
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@metamask/ocap-kernel@0.1.0
