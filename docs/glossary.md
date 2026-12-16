# Glossary

## Concepts

### kernel

A centralized manager of [vats](#vat) and [distributed objects](#distributed-object). See
the [Kernel](../packages/ocap-kernel/src/Kernel.ts) class.

### vat

A unit of compute managed by the [kernel](#kernel). See the
[VatHandle](../packages/ocap-kernel/src/VatHandle.ts) and
[VatSupervisor](../packages/ocap-kernel/src/VatSupervisor.ts) classes.

### baggage

Persistent key-value storage for a [vat's](#vat) durable state. Baggage survives vat
restarts (resuscitation) and is the primary mechanism for vat state persistence. Baggage
is provided as the third argument to `buildRootObject`.

### bootstrap

The initialization method called on the bootstrap [vat's](#vat) root object when a
[subcluster](#subcluster) is first launched. The bootstrap method receives references to
other vats and [kernel services](#kernel-service) and is called exactly once — it is not
called again after a vat restart.

### cluster

See [subcluster](#subcluster).

### exo

A remotable object created with `makeDefaultExo()` from `@consensys/kernel-utils/exo`. Exos
are the standard way to create objects that can be passed between [vats](#vat), stored in
[baggage](#baggage), and invoked via `E()`. Do not use `Far()` from `@endo/far`.

### distributed object

A persistent object residing in a [vat](#vat) and asynchronously accessible to other vats.
See the [implementation](../packages/ocap-kernel/src/store/methods/object.ts) in the
kernel's storage methods.

### kernel service

An object registered with the [kernel](#kernel) that [vats](#vat) can invoke via `E()`.
Kernel services run in the kernel's own context (not in a vat) and are registered using
`kernel.registerKernelServiceObject()`. Because service implementations do not participate
in the kernel's reference management, they cannot return [exos](#exo). Services marked
`systemOnly` can only be accessed by [system subclusters](#system-subcluster). A service is
called once the [crank](#crank) that delivers a message to it has committed, so at most
once for each message. See the
[KernelServiceManager](../packages/ocap-kernel/src/KernelServiceManager.ts).

### supervisor

A kernel-space component that manages the lifecycle and communication of a [vat](#vat).
The [VatSupervisor](../packages/ocap-kernel/src/VatSupervisor.ts) handles [message
delivery](#delivery), [syscalls](#syscall), and vat initialization.

### endowment

A host/Web API value — `setTimeout`, `Date`, `crypto`, `URL`, etc. — that is installed in
a [vat's](#vat) SES Compartment at initialization. Compartments do not expose these
APIs by default; vats request them by name via the `globals` field in their `VatConfig`.
Many endowments are _attenuated_ for security or isolation (e.g., per-vat timer queues
so one vat cannot clear another's timers, monotonically-clamped `Date.now()`) — they
are callable but deliberately differ from host semantics. See [Vat
Endowments](../docs/kernel-guide.md#vat-endowments) and the default factory in
[endowments.ts](../packages/ocap-kernel/src/vats/endowments.ts).

### liveslots

A framework for managing object lifecycles within [vats](#vat). Liveslots provides the
runtime environment for vat code and handles object persistence, distributed promise
management, and [syscall](#syscall) coordination.

### crank

A single execution cycle of the kernel's [run loop](#run-loop). Each crank processes one
item: an [inbox](#inbox) item such as a host call to `reset`, a message from a remote peer,
or an item off the [run queue](#run-queue), such as a message or notification for
[a vat](#vat). The first two wait in memory until their crank comes. Cranks can be aborted
and rolled back if errors occur. Cranks are numbered from 1 by a counter kept in the
[kernel store](../packages/ocap-kernel/src/store/index.ts), so the numbering continues
across kernel restarts; a crank that rolls back still used up its number, and the kernel
IDs it gave out. See the [KernelQueue](../packages/ocap-kernel/src/KernelQueue.ts) for the run
loop implementation.

### syscall

A system call made by a [vat](#vat) to request kernel services. Syscalls include
operations like sending messages, resolving [kernel promises](#kernel-promise), and accessing
persistent storage. See [VatSyscall](../packages/ocap-kernel/src/VatSyscall.ts) and the
[syscall service](../packages/ocap-kernel/src/services/syscall.ts).

### late syscall

A [syscall](#syscall) that reaches the kernel while its [vat](#vat) has no `initVat` or
[delivery](#delivery) to answer. A vat makes one from a timer or a fetch callback that fires
after the delivery that set it up has returned, so "late" is relative to that delivery. The
kernel puts it in the [inbox](#inbox), and the [run loop](#run-loop) applies it in a
[crank](#crank) of its own, before the vat's next delivery and in the order the vat made it. An
illegal one, or an `exit`, terminates the vat. See `handleLateSyscall` in
[VatSyscall](../packages/ocap-kernel/src/vats/VatSyscall.ts).

### delivery

The process of sending a message or notification to a [vat](#vat) in a [crank](#crank).
Deliveries can be of type 'message', 'notify', 'dropExports', 'retireExports',
'retireImports', or 'bringOutYourDead'. See the [kernel router](#kernel-router)
([KernelRouter](../packages/ocap-kernel/src/KernelRouter.ts)) for delivery logic.

### accountability record

A row the [kernel](#kernel) writes, inside the [crank's](#crank) transaction, about
something done with an object: an [introduction](#introduction), a delivery to a
[tracked object](#tracked-object), a conveyance of one, an [incorporation](#incorporation)
of one, or an exercise or hand-off a vat reports. Each names its [witness](#witness), the
layer vouching for it. Records outlive the objects they describe and are deleted only by
`Kernel.pruneAccountabilityRecords`, or with the rest of the store by `clearStorage`. See
[Accountability and provenance](./accountability.md) and
[accountability-records.ts](../packages/ocap-kernel/src/store/methods/accountability-records.ts).

### witness

The layer vouching for an [accountability record](#accountability-record): `kernel`, for
something the kernel saw on its own paths; `liveslots`, for something seen in the vat
process by code that is the kernel's but runs where the vat could have interfered with
it, such as an [incorporation](#incorporation) or the crank a timer callback was scheduled
in; or `vat`, for the vat's own word, as reported through the `accountability`
[kernel service](#kernel-service)'s `exercise` and `convey` by the `makeAccounting`
helpers in [accountable.ts](../packages/kernel-utils/src/accountable.ts). A chain of
custody, a receipt, and a [segment](#segment) are built from kernel-witnessed records
only; `history` and `trace` return every witness's, marked.

### incorporation

A [tracked object](#tracked-object) newly written into the state of a vat's durable
object, which the kernel reads from the state writes a delivery returns, before applying
them, and records with liveslots as [witness](#witness). See
[incorporations.ts](../packages/ocap-kernel/src/accountability/incorporations.ts).

### introduction

An endpoint's first acquisition of an object, recorded when the kernel allocates the
[clist](#clist) entry for it, naming the [crank](#crank) and the sender of the message or
[promise resolution](#promise-resolution) that carried it. Recorded for every object
unless the kernel is made with `accountability.recordIntroductions` off.

### tracked object

An object a holder has asked the `accountability` [kernel service](#kernel-service) to
record every delivery to and every conveyance of, in this kernel. It stays tracked, and
pinned, until the last holder that asked untracks it or is terminated, or its owner is.

### party

An identifiable external entity answerable for what happens in the system: a person, an
organization, or a legal entity. Endpoints are not parties; [attestations](#attestation)
bind them to parties. The [kernel](#kernel) treats a party identifier as an opaque string
but for its scheme, the part before the first colon, which names how the party's
signatures are checked: `ed25519:<hex public key>` is built in, and a host supplies
verifiers for other schemes through `Kernel.make`'s `accountability.partySignatureVerifiers`.
See [parties.ts](../packages/ocap-kernel/src/accountability/parties.ts).

### attestation

A [party's](#party) signed statement, kept by the [kernel](#kernel) once the signature
checks: an `operator` attestation, that the party answers for a kernel named by its peer
ID, which that kernel countersigns; an `implementer` attestation, that the party answers
for a bundle named by its [bundle hash](#bundle-hash); or an `intent` attestation, that
the party meant one act, passed in with the `queueMessage` that performs it and kept on
the resulting [accountability record](#accountability-record). See
[attestations.ts](../packages/ocap-kernel/src/accountability/attestations.ts).

### bundle hash

The SHA-256 of a vat's bundle as fetched, prefixed `sha256:`, which the
[supervisor](#supervisor) reports in its `initVat` reply and the kernel keeps under the
vat's prefix. `Kernel.getVatBundleHash` reads it, and an `implementer`
[attestation](#attestation) names a bundle by it.

### trace

What an act went on to cause, recorded: a context `{ id, hop, hopLimit }` that every
send and promise resolution a traced [crank](#crank) issues carries one hop further than
the delivery that crank handled, until the count reaches the limit, so that each delivery
and notify on it leaves an [accountability record](#accountability-record) naming the
trace. Started by the `trace` option of a [tracked object](#tracked-object) or of
`queueMessage`, and carried to a peer in the remote message envelope. See
[trace.ts](../packages/ocap-kernel/src/accountability/trace.ts).

### segment

A kernel's signed statement of its own chain of custody for an object, sent to a peer
with the object the first time a [tracked object](#tracked-object) crosses to it, and
kept by the peer with any segments the sender itself received, as far as each checks
against the peer ID it claims and the one before names. The `chain` method of the
`accountability` [kernel service](#kernel-service) returns them. See
[segments.ts](../packages/ocap-kernel/src/accountability/segments.ts).

### marshaling

The process of serializing and deserializing data for transmission between [vats](#vat).
The kernel uses marshaling to convert object references and data structures into a format
suitable for cross-vat communication. See the [kernel marshal
service](../packages/ocap-kernel/src/services/kernel-marshal.ts) for `kser` and `kunser`
functions.

### kernel promise

A persistent record in the kernel store that tracks the state of a promise across [vat](#vat)
boundaries. A kernel promise has a state (`unresolved`, `fulfilled`, or `rejected`), a
[decider](#decider), a list of subscribers, and (once settled) a value. Kernel promises
survive vat restarts and [crank](#crank) rollbacks.

Kernel promises are distinct from JavaScript promises. Vat code works with JS promises
and `E()` calls; [liveslots](#liveslots) translates between the vat's JS promises and
kernel promise IDs ([krefs](#kref)) via [syscalls](#syscall). Kernel-space code (e.g.,
[`enqueueMessage`](../packages/ocap-kernel/src/KernelQueue.ts)) may create both a kernel
promise (for routing) and a JS promise (for the caller to `await`), bridged by a
subscription callback. See the
[promise store methods](../packages/ocap-kernel/src/store/methods/promise.ts).

### decider

The endpoint authorized to settle (fulfill or reject) a [kernel promise](#kernel-promise).
Analogous to a function call: when vat A sends `E(obj).foo()` to vat B, vat A is the
caller waiting for a result, and vat B is the callee that computes it. B becomes the
decider of the result's kernel promise at [delivery](#delivery) time, just as a callee
determines the return value of a function call. From the send until then the kernel
promise has no decider, so terminating A while the message is still queued does not
reject it. Only the decider can resolve the kernel promise — attempts by other
endpoints are rejected. After [crank](#crank) rollback, the
decider reverts to its pre-delivery value, which matters for error handling (e.g.,
rejecting the kernel promise of a message sent to a terminated [vat](#vat)). See
[`setPromiseDecider`](../packages/ocap-kernel/src/store/methods/promise.ts) and the
authorization check in
[`resolvePromises`](../packages/ocap-kernel/src/KernelQueue.ts).

### promise resolution

The process of fulfilling or rejecting a [kernel promise](#kernel-promise). Promise
resolutions are delivered as notifications to [vats](#vat) and can trigger cascading
resolutions of dependent kernel promises. See the
[promise store methods](../packages/ocap-kernel/src/store/methods/promise.ts) for
implementation details.

### garbage collection (GC)

The process of identifying and cleaning up unreachable objects. The kernel performs GC by
tracking reference counts and delivering appropriate notifications to [vats](#vat).
**Important**: the garbage collection systems of the kernel, liveslots, and javascript are
all mutually independent. See the [GC
methods](../packages/ocap-kernel/src/store/methods/gc.ts) and [GC
service](../packages/ocap-kernel/src/services/garbage-collection.ts) for implementation
details.

### revocation

The process of invalidating an object reference, preventing further access to the object.
Revoked objects return errors when accessed. See the [revocation
methods](../packages/ocap-kernel/src/store/methods/revocation.ts) for implementation.

### narrowing

A form of attenuation in which every method of the derived [exo](#exo) is an unaltered
forward to the same method of the exo it narrows, admitting a subset of that method's
arguments. Narrowings of a common capability form a lattice whose join is
computable syntactically, which is what separates narrowing from attenuations that
rewrite arguments or add behavior. See [Attenuation by
narrowing](../docs/attenuation-by-narrowing.md).

### channel

A communication pathway between different components, such as between a [vat](#vat) and
the [kernel](#kernel), or between different [clusters](#cluster). Channels use
[streams](#stream) for message passing. See the
[BaseDuplexStream](../packages/streams/src/BaseDuplexStream.ts) for the core channel
implementation.

### stream

A remote asynchronous iterator that provides bidirectional communication between
components. Streams implement the `Reader` interface from `@endo/stream` and can be used
for message passing between [vats](#vat), kernel components, and external systems. See the
[BaseDuplexStream](../packages/streams/src/BaseDuplexStream.ts) for bidirectional
streams.

### subcluster

A logically related group of [vats](#vat), intended to be operated together. Defined by a
`ClusterConfig`. When a subcluster is launched, all its vats start and the
[bootstrap](#bootstrap) vat receives references to the other vats. See the `ClusterConfig`
type in [`packages/ocap-kernel/src/types.ts`](../packages/ocap-kernel/src/types.ts).

### system subcluster

A [subcluster](#subcluster) declared at [kernel](#kernel) initialization that can access
privileged (`systemOnly`) [kernel services](#kernel-service). System subclusters persist
across kernel restarts and are identified by a unique name. See the
[SubclusterManager](../packages/ocap-kernel/src/SubclusterManager.ts).

### run queue

The kernel's main execution queue that processes messages, notifications, and [garbage
collection](#garbage-collection-gc) actions. See the
[KernelQueue](../packages/ocap-kernel/src/KernelQueue.ts) class and
[queue methods](../packages/ocap-kernel/src/store/methods/queue.ts) for implementation
details.

### inbox

The [run loop](#run-loop)'s in-memory queue of work from outside it: the host calls
`clearStorage`, `reset`, `terminateAllVats`, `launchSubcluster`, `terminateSubcluster`,
`queueMessage`, `restartVat`, `terminateVat`, `revoke`, `pinVatRoot`, `unpinVatRoot`,
`reapVats`, `reapRemotes`, `collectGarbage`, `registerKernelServiceObject`, `initIdentity`,
`initRemoteComms` and `issueOcapURL`, and acting on a remote, for an ocap URL redemption or for a
peer's message when the peer has no handle yet or an earlier message of its own still waits.
The kernel's own code puts a kernel service's result there, a peer's acknowledgement, giving up
on a peer, a vat's [late syscall](#late-syscall), and the hosting and release of an IO
connection.
The run loop takes each in a [crank](#crank) of its own, and its caller hears nothing of it
before that crank commits. See `enqueueInbox` in
[KernelQueue](../packages/ocap-kernel/src/KernelQueue.ts).

### run loop

The loop in [KernelQueue](../packages/ocap-kernel/src/KernelQueue.ts) that takes items one
at a time, each in a [crank](#crank) of its own, and sleeps when none are waiting. It takes
an item from its [inbox](#inbox) first, then any garbage collection action or reap, then the
[run queue](#run-queue) and the messages remote peers have sent, in turns, so a peer that
sends faster than cranks finish cannot crowd out the run queue. It is the one writer meant
to change the kernel store: work
asked for from outside it, such as a vat restart or termination, or a peer's message or
change of incarnation, is queued for it to carry out rather than written into whichever
crank happens to be open. `stop` ends the run
loop between cranks, once the inbox items asked for before it have run. A crank that throws
kills the run loop for the life of the kernel instance; callers still waiting on queued
work, inbox items included, are then rejected.

### store fault

An error the kernel's database throws on a read or write, as when the disk is full. It is
the kernel's own fault, not that of the [vat](#vat) or peer it was serving, so the kernel
stops, by a [kernel panic](#kernel-panic) or a throw out of the [crank](#crank), rather
than terminate the vat or drop the peer's message. The kernel marks what its KV store
throws, so [`isStoreFault`](../packages/ocap-kernel/src/store/utils/store-fault.ts) can
tell a store fault from a failed check of the kernel's own.

### kernel panic

After SwingSet's `kernelPanic`: a fault recorded where a throw would not reach the
[run loop](#run-loop), such as a [store fault](#store-fault) in a [syscall](#syscall). The
run loop throws it before the open [crank](#crank) commits, so the crank rolls back and the
loop dies. See `panic` in [KernelQueue](../packages/ocap-kernel/src/KernelQueue.ts).

### kernel router

The component responsible for routing messages to the correct [vat](#vat) based on target
references and [kernel promise](#kernel-promise) states. The router handles
[delivery](#delivery) logic. See the
[KernelRouter](../packages/ocap-kernel/src/KernelRouter.ts) for routing logic.

## Abbreviations

### clist

A _clist_ (short for "capability list") is a bidirectional mapping between short,
channel-specific identifiers and actual object references. The clist is unique to a
channel-runtime pair, and translates between the javascript runtime which holds the object
references and the channel which communicates about them.

### eref

An _ERef_ (short for "endpoint reference") is a generic term for a ref which is either a
[vref](#vref) or an [rref](#rref).

### kref

A _KRef_ (short for "kernel reference") designates an Object within the scope of the
Kernel itself. It is used in the translation of References between one Vat and another. A
KRef is generated and assigned by the Kernel whenever an Object reference is imported into
or exported from a Vat for the first time.

### rref

An _RRef_ (short for "remote reference") designates an object within the scope of an
established point-to-point communications [Channel](#channel) between two Clusters. An
RRef does not survive the Channel it is associated with. An RRef is generated when the
Kernel for one Cluster exports an Object Reference into the Channel connecting it to
another Cluster's Kernel.

### vref

A _VRef_ (short for "vat reference") designates an Object within the scope of the Objects
known to a particular Vat. It is used across the Kernel/Vat boundary in the marshaling of
messages delivered into or sent by that Vat. A VRef is generated and assigned by the
Kernel when importing an Object Reference into a Vat for the first time and by the Vat
when exporting an Object Reference from it for the first time.
