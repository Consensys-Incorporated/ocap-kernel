import type { CapData } from '@endo/marshal';
import type { KernelDatabase } from '@consensys/kernel-store';
import { isCapData } from '@consensys/kernel-utils';
import { Logger } from '@consensys/logger';
import { assert } from '@metamask/superstruct';

import { IOManager } from './io/IOManager.ts';
import type { IOListenerFactory } from './io/types.ts';
import { makeKernelFacet, makeKernelFacetService } from './kernel-facet.ts';
import type { KernelFacet } from './kernel-facet.ts';
import { makeKernelObjectHost } from './kernel-object-host.ts';
import type {
  KernelObjectHost,
  KernelServiceRegistration,
} from './kernel-object-host.ts';
import { attempt, KernelQueue } from './KernelQueue.ts';
import { KernelRouter } from './KernelRouter.ts';
import { makeAttestationKeeper } from './accountability/attestations.ts';
import { DEFAULT_EXPORT_PAGE_SIZE } from './accountability/export.ts';
import type {
  AttestationFilter,
  AttestationKeeper,
} from './accountability/attestations.ts';
import { makePartyVerifier } from './accountability/parties.ts';
import type {
  PartySignatureVerifier,
  PartyVerifier,
} from './accountability/parties.ts';
import { makeSegmentIssuer } from './accountability/segments.ts';
import { makeAccountabilityService } from './accountability/service.ts';
import { makeKernelSigner } from './accountability/signing.ts';
import type { KernelSigner } from './accountability/signing.ts';
import type { AccountabilityExport } from './accountability/record-struct.ts';
import type {
  AccountabilityRecordFilter,
  AccountabilityRetention,
} from './accountability/types.ts';
import {
  AccountabilityRetentionStruct,
  DEFAULT_RETENTION,
  QueueMessageOptionsStruct,
  takeAccountabilityRecordFilter,
} from './accountability/types.ts';
import type {
  AccountabilityRecord,
  Attribution,
  QueueMessageOptions,
  StoredAttestation,
} from './accountability/types.ts';
import { KernelServiceManager } from './KernelServiceManager.ts';
import type { KernelService } from './KernelServiceManager.ts';
import { kslot, kunser } from './liveslots/kernel-marshal.ts';
import type { SlotValue } from './liveslots/kernel-marshal.ts';
import { OcapURLManager } from './remotes/kernel/OcapURLManager.ts';
import { RemoteManager } from './remotes/kernel/RemoteManager.ts';
import type { RemoteCommsOptions } from './remotes/types.ts';
import type { PingVatResult } from './rpc/index.ts';
import { makeKernelStore } from './store/index.ts';
import type { KernelStore } from './store/index.ts';
import { isPromiseRef } from './store/utils/promise-ref.ts';
import { isStoreFault } from './store/utils/store-fault.ts';
import type {
  VatId,
  RemoteId,
  EndpointId,
  SubclusterId,
  KRef,
  PlatformServices,
  ClusterConfig,
  VatConfig,
  KernelStatus,
  OnRunLoopFailure,
  Subcluster,
  SubclusterLaunchResult,
  EndpointHandle,
  SystemSubclusterConfig,
  QueueMessageResult,
  Sender,
} from './types.ts';
import { isVatId, isRemoteId } from './types.ts';
import type { AllowedGlobalName } from './vats/endowments.ts';
import { SubclusterManager } from './vats/SubclusterManager.ts';
import type { VatHandle } from './vats/VatHandle.ts';
import { VatManager } from './vats/VatManager.ts';

/** What `Kernel.make` takes under `accountability`. */
export type AccountabilityOptions = {
  /**
   * Whether to record each endpoint's first acquisition of each object, one
   * record per c-list entry. Defaults to `true`.
   */
  recordIntroductions?: boolean;
  /** How many records to keep, and what to do past that, over `DEFAULT_RETENTION`. */
  retention?: Partial<AccountabilityRetention>;
  /**
   * The operator attestation to install at start: a party's signed statement
   * that it answers for this kernel, which the kernel countersigns.
   */
  operator?: StoredAttestation;
  /**
   * How to check a party's signature, by the scheme of its identifier. The
   * kernel checks `ed25519` itself.
   */
  partySignatureVerifiers?: Record<string, PartySignatureVerifier>;
};

/**
 * The main class for the ocap kernel. It is responsible for
 * managing the lifecycle of the kernel and the vats.
 *
 * @param commandStream - Command channel from whatever external software is driving the kernel.
 * @param platformServices - Service to do things the kernel worker can't.
 * @param kernelDatabase - Database holding the kernel's persistent state.
 * @param options - Options for the kernel constructor.
 * @param options.resetStorage - If true, the storage will be cleared.
 * @param options.logger - Optional logger for error and diagnostic output.
 * @param options.keySeed - Optional seed for libp2p key generation.
 * @returns A new {@link Kernel}.
 */
export class Kernel {
  /** Manages vat lifecycle operations */
  readonly #vatManager: VatManager;

  /** Signs with the kernel's identity key */
  readonly #signer: KernelSigner;

  /** Checks parties' signatures */
  readonly #partyVerifier: PartyVerifier;

  /** Keeps the attestations binding endpoints to parties */
  readonly #attestations: AttestationKeeper;

  /** The operator attestation to install once the run loop starts */
  readonly #operator: StoredAttestation | undefined;

  /** Manages subcluster operations */
  readonly #subclusterManager: SubclusterManager;

  /** Manages remote kernel connections */
  readonly #remoteManager: RemoteManager;

  /** Manages OCAP URL issuing and redemption */
  readonly #ocapURLManager: OcapURLManager;

  /** Manages kernel service registration and invocation */
  readonly #kernelServiceManager: KernelServiceManager;

  /**
   * Service to to things the kernel worker can't do: network communications
   * and spawning workers (in iframes) for vats to run in
   */
  readonly #platformServices: PlatformServices;

  /** Storage holding the kernel's own persistent state */
  readonly #kernelStore: KernelStore;

  /** Logger for outputting messages (such as errors) to the console */
  readonly #logger: Logger;

  /** The kernel's run queue */
  readonly #kernelQueue: KernelQueue;

  /** The kernel's router */
  readonly #kernelRouter: KernelRouter;

  /** Database holding the kernel's persistent state */
  readonly #kernelDatabase: KernelDatabase;

  /** Manages IO channel lifecycle (optional, requires factory injection) */
  readonly #ioManager: IOManager | undefined;

  /** The kernel facet, once provided. */
  #kernelFacet: KernelFacet | undefined;

  readonly #onRunLoopFailure: OnRunLoopFailure | undefined;

  /** Each kernel object host's `releaseAll`. */
  readonly #hostReleasers: (() => void)[] = [];

  #stopping: Promise<void> | undefined;

  /**
   * Construct a new kernel instance.
   *
   * @param platformServices - Service to do things the kernel worker can't.
   * @param kernelDatabase - Database holding the kernel's persistent state.
   * @param options - Options for the kernel constructor.
   * @param options.resetStorage - If true, the storage will be cleared.
   * @param options.logger - Optional logger for error and diagnostic output.
   * @param options.keySeed - Optional seed for libp2p key generation.
   * @param options.mnemonic - Optional BIP39 mnemonic for deriving the kernel identity.
   * @param options.ioListenerFactory - Optional factory for creating IO listeners.
   * @param options.allowedGlobalNames - Optional list of allowed global names for vat endowments.
   * @param options.onRunLoopFailure - Optional handler called if the run loop dies.
   * @param options.vatRelaunchTimeoutMs - How long a vat's start, at boot, on restart or in a launch, waits for its worker before the vat is terminated or the launch fails.
   * @param options.auditRefCounts - If true, verify every kref's reference
   * counts against the references the kernel actually holds at the end of each
   * crank, and throw on any mismatch. Intended for tests and debugging; the
   * audit walks the whole store.
   * @param options.kernelServices - Kernel services to register before the run
   * loop starts. One given as `makeService` is made with a host of its own,
   * from {@link Kernel.makeKernelObjectHost}.
   * @param options.accountability - Accountability options.
   */
  // oxlint-disable-next-line ocap/no-restricted-syntax
  private constructor(
    platformServices: PlatformServices,
    kernelDatabase: KernelDatabase,
    options: {
      resetStorage?: boolean;
      logger?: Logger;
      keySeed?: string | undefined;
      mnemonic?: string | undefined;
      ioListenerFactory?: IOListenerFactory;
      allowedGlobalNames?: AllowedGlobalName[];
      onRunLoopFailure?: OnRunLoopFailure;
      vatRelaunchTimeoutMs?: number;
      auditRefCounts?: boolean;
      kernelServices?: KernelServiceRegistration[];
      accountability?: AccountabilityOptions;
    } = {},
  ) {
    this.#platformServices = platformServices;
    this.#kernelDatabase = kernelDatabase;
    this.#onRunLoopFailure = options.onRunLoopFailure;
    this.#logger = options.logger ?? new Logger('ocap-kernel');
    this.#kernelStore = makeKernelStore(kernelDatabase, this.#logger);
    if (options.auditRefCounts) {
      this.#kernelStore.setRefCountAuditing(true);
    }
    if (options.accountability?.recordIntroductions === false) {
      this.#kernelStore.setIntroductionRecording(false);
    }
    // Checked before anything below touches the store, applied after any
    // reset, so that a store still past the cap is warned of at start.
    const retention = {
      ...DEFAULT_RETENTION,
      ...options.accountability?.retention,
    };
    assert(retention, AccountabilityRetentionStruct);
    if (!this.#kernelStore.isInitialized()) {
      this.#kernelStore.markInitialized();
    }
    this.#kernelStore.provideIncarnationId();

    if (options.resetStorage) {
      // If mnemonic is provided with resetStorage, also clear identity
      // to allow recovery with the new mnemonic
      this.#resetKernelState({ resetIdentity: Boolean(options.mnemonic) });
    }
    this.#kernelStore.setAccountabilityRetention(retention);

    // `stopVat`, not `terminateVat`: this runs inside a crank, and
    // `terminateVat` would wait for a crank that cannot start until it ends.
    this.#kernelQueue = new KernelQueue(
      this.#kernelStore,
      async (vatId, reason) =>
        await this.#vatManager.stopVat(vatId, true, reason),
    );

    this.#vatManager = new VatManager({
      platformServices,
      kernelStore: this.#kernelStore,
      kernelQueue: this.#kernelQueue,
      logger: this.#logger.subLogger({ tags: ['VatManager'] }),
      allowedGlobalNames: options.allowedGlobalNames,
      vatRelaunchTimeoutMs: options.vatRelaunchTimeoutMs,
    });

    this.#remoteManager = new RemoteManager({
      platformServices,
      kernelStore: this.#kernelStore,
      kernelQueue: this.#kernelQueue,
      logger: this.#logger.subLogger({ tags: ['RemoteManager'] }),
      keySeed: options.keySeed,
      mnemonic: options.mnemonic,
    });

    this.#ocapURLManager = new OcapURLManager({
      remoteManager: this.#remoteManager,
      kernelStore: this.#kernelStore,
      kernelQueue: this.#kernelQueue,
    });

    this.#signer = makeKernelSigner({
      kernelStore: this.#kernelStore,
      ensureIdentity: async () => this.#remoteManager.initIdentity(),
    });
    this.#partyVerifier = makePartyVerifier(
      options.accountability?.partySignatureVerifiers,
    );
    this.#attestations = makeAttestationKeeper({
      kernelStore: this.#kernelStore,
      kernelQueue: this.#kernelQueue,
      signer: this.#signer,
      partyVerifier: this.#partyVerifier,
    });
    this.#operator = options.accountability?.operator;

    this.#kernelServiceManager = new KernelServiceManager({
      kernelStore: this.#kernelStore,
      kernelQueue: this.#kernelQueue,
      logger: this.#logger.subLogger({ tags: ['KernelServiceManager'] }),
    });

    if (options.ioListenerFactory) {
      this.#ioManager = new IOManager({
        factory: options.ioListenerFactory,
        kernelQueue: this.#kernelQueue,
        registerService:
          this.#kernelServiceManager.registerKernelServiceObject.bind(
            this.#kernelServiceManager,
          ),
        unregisterService:
          this.#kernelServiceManager.unregisterKernelServiceObject.bind(
            this.#kernelServiceManager,
          ),
        registerAnonymous:
          this.#kernelServiceManager.registerAnonymousKernelObject.bind(
            this.#kernelServiceManager,
          ),
        releaseAnonymous:
          this.#kernelServiceManager.releaseAnonymousKernelObject.bind(
            this.#kernelServiceManager,
          ),
        logger: this.#logger.subLogger({ tags: ['IOManager'] }),
      });
    }

    this.#subclusterManager = new SubclusterManager({
      kernelStore: this.#kernelStore,
      kernelQueue: this.#kernelQueue,
      vatManager: this.#vatManager,
      getKernelService: (name) =>
        this.#kernelServiceManager.getKernelService(name),
      ...(this.#ioManager ? { ioManager: this.#ioManager } : {}),
      logger: this.#logger.subLogger({ tags: ['SubclusterManager'] }),
    });

    this.#kernelRouter = new KernelRouter({
      kernelStore: this.#kernelStore,
      kernelQueue: this.#kernelQueue,
      segmentIssuer: makeSegmentIssuer({
        kernelStore: this.#kernelStore,
        signer: this.#signer,
      }),
      getEndpoint: this.#getEndpoint.bind(this),
      invokeKernelService: this.#kernelServiceManager.invokeKernelService.bind(
        this.#kernelServiceManager,
      ),
      restartVat: this.#vatManager.performVatRestart.bind(this.#vatManager),
      terminateVat: this.#vatManager.performVatTermination.bind(
        this.#vatManager,
      ),
      applyIncarnationChange: this.#remoteManager.applyIncarnationChange.bind(
        this.#remoteManager,
      ),
      logger: this.#logger,
    });

    // Register OCAP URL services
    const { issuerService, redemptionService } =
      this.#ocapURLManager.getServices();
    this.#kernelServiceManager.registerKernelServiceObject(
      issuerService.name,
      issuerService.service,
    );
    this.#kernelServiceManager.registerKernelServiceObject(
      redemptionService.name,
      redemptionService.service,
    );
    this.#kernelServiceManager.registerKernelServiceObject(
      'accountability',
      makeAccountabilityService({
        kernelStore: this.#kernelStore,
        kernelQueue: this.#kernelQueue,
        signer: this.#signer,
      }),
      { withCaller: true },
    );
    for (const registration of options.kernelServices ?? []) {
      const service =
        'makeService' in registration
          ? registration.makeService(
              this.makeKernelObjectHost(registration.name),
            )
          : registration.service;
      this.#kernelServiceManager.registerKernelServiceObject(
        registration.name,
        service,
      );
    }

    harden(this);
  }

  /**
   * Create a new kernel instance.
   *
   * @param platformServices - Service to do things the kernel worker can't.
   * @param kernelDatabase - Database holding the kernel's persistent state.
   * @param options - Options for the kernel constructor.
   * @param options.resetStorage - If true, the storage will be cleared.
   * @param options.logger - Optional logger for error and diagnostic output.
   * @param options.keySeed - Optional seed for libp2p key generation.
   * @param options.mnemonic - Optional BIP39 mnemonic for deriving the kernel identity.
   * @param options.ioListenerFactory - Optional factory for creating IO listeners.
   * @param options.systemSubclusters - Optional array of system subcluster configurations.
   * @param options.allowedGlobalNames - Optional list of allowed global names for vat endowments. When set, only these names from the `VatSupervisor`'s configured endowments (see `createDefaultEndowments`) are available to vats.
   * @param options.onRunLoopFailure - Optional handler called if the run loop dies. The kernel must be restarted after that, so an embedder that outlives it (e.g. a daemon) should use this to terminate or restart.
   * @param options.vatRelaunchTimeoutMs - How long a vat's start, at boot, on restart or in a launch, waits for its worker before the vat is terminated or the launch fails, in milliseconds: more than 0 and at most 2^31 - 1. Defaults to 30 seconds.
   * @param options.auditRefCounts - If true, verify reference counts against
   * ground truth at the end of each crank and throw on any mismatch.
   * @param options.kernelServices - Kernel services to register before the run
   * loop starts. One given as `makeService` is made with a host of its own,
   * from {@link Kernel.makeKernelObjectHost}.
   * @param options.accountability - Accountability options: whether to
   * record introductions, the operator attestation to install, and how to
   * check parties' signatures.
   * @returns A promise for the new kernel instance.
   */
  static async make(
    platformServices: PlatformServices,
    kernelDatabase: KernelDatabase,
    options: {
      resetStorage?: boolean;
      logger?: Logger;
      keySeed?: string | undefined;
      mnemonic?: string | undefined;
      ioListenerFactory?: IOListenerFactory;
      systemSubclusters?: SystemSubclusterConfig[];
      allowedGlobalNames?: AllowedGlobalName[];
      onRunLoopFailure?: OnRunLoopFailure;
      vatRelaunchTimeoutMs?: number;
      auditRefCounts?: boolean;
      kernelServices?: KernelServiceRegistration[];
      accountability?: AccountabilityOptions;
    } = {},
  ): Promise<Kernel> {
    const kernel = new Kernel(platformServices, kernelDatabase, options);
    await kernel.#init(options.systemSubclusters);
    return kernel;
  }

  /**
   * Start the kernel running.
   *
   * @param systemSubclusterConfigs - Optional array of system subcluster configurations.
   */
  async #init(
    systemSubclusterConfigs?: SystemSubclusterConfig[],
  ): Promise<void> {
    const configs = systemSubclusterConfigs ?? [];

    // Set up the remote message handler
    this.#remoteManager.setMessageHandler(
      async (from: string, message: string) =>
        this.#remoteManager.handleRemoteMessage(from, message),
    );

    // Always provide the kernel facet, even when there are no system subcluster
    // configs. The run queue may contain messages targeting the kernel facet kref
    // from a previous incarnation's system subclusters. If the facet is not
    // registered, their results are rejected as unreachable.
    // Ideally, orphaned messages would be purged before the queue starts, but
    // the run queue has no selective removal capability.
    this.provideFacet();

    // Discard anonymous kernel objects from a previous incarnation. They
    // host things that cannot outlive the process — an accepted socket
    // connection, say — and unlike a named service there is no name to
    // re-register one under, so a survivor is unreachable but still pinned,
    // accumulating with every restart.
    //
    // This unpins; it does not by itself make a delivery to a survivor safe,
    // because the object outlives the sweep whenever a vat import or queued
    // message still references it. `invokeKernelService` is what makes that
    // case survivable, by rejecting the caller instead of throwing. Swept
    // before the queue starts regardless, so the unreachable objects are gone
    // before anything can address them.
    const abandoned =
      this.#kernelServiceManager.releaseAbandonedAnonymousKernelObjects();
    if (abandoned > 0) {
      this.#logger.info(
        `Released ${abandoned} anonymous kernel object(s) abandoned by a previous incarnation`,
      );
    }

    // Results held for callers of a previous incarnation, whose promises
    // died with it.
    this.#kernelQueue.releaseAbandonedResults();

    // Before the vats start, so a throw leaves no worker running, and before
    // the run loop, which may find a delivery to any remote already queued.
    this.#remoteManager.restoreRemotes();

    // Restore persisted system subclusters and delete ones that no
    // longer have a config, to ensure that orphaned vats aren't started
    this.#subclusterManager.initSystemSubclusters(configs);
    // Before the vats start, for a bootstrap vat lost before this boot, so the
    // other vats of its subcluster are not started only to be stopped; again
    // below, for one whose worker this boot could not start.
    await this.#subclusterManager.removeSystemSubclustersWithoutBootstrapVat();

    // Re-create IO channels for persisted subclusters whose configs
    // declare them. This must happen before `initializeAllVats` so
    // that re-incarnated vats find their IOService references live
    // when they make their first method call.
    await this.#subclusterManager.restorePersistedIOChannels();

    // Start all vats that were previously running before starting the queue
    // This ensures that any messages in the queue have their target vats ready
    try {
      await this.#vatManager.initializeAllVats();
      await this.#subclusterManager.removeSystemSubclustersWithoutBootstrapVat();
    } catch (error) {
      await this.#stopWorkersOfKernelThatDidNotStart();
      throw error;
    }

    // Start the kernel queue processing (non-blocking)
    // This runs for the entire lifetime of the kernel
    this.#kernelQueue
      .run(this.#kernelRouter.deliver.bind(this.#kernelRouter))
      .catch((error) => this.#handleRunLoopFailure(error));

    try {
      // The operator first: an attestation that does not check must refuse
      // the start before a launch has written anything to keep.
      if (this.#operator !== undefined) {
        await this.attest(this.#operator);
      }
      // Launch new system subclusters (requires queue to be running)
      await this.#subclusterManager.launchNewSystemSubclusters(configs);
    } catch (error) {
      // `make` does not return this kernel, so nothing else could end its loop.
      await this.#kernelQueue.endRunLoop();
      await this.#stopWorkersOfKernelThatDidNotStart();
      throw error;
    }
  }

  /**
   * Stop the vat workers of a kernel whose start failed. A failure here is
   * logged, so that the start's own error is the one thrown.
   */
  async #stopWorkersOfKernelThatDidNotStart(): Promise<void> {
    this.#vatManager.expectWorkersToStop();
    await this.#platformServices
      .terminateAll()
      .catch((stopError: unknown) =>
        this.#logger.error(
          'Failed to stop the vat workers of a kernel that did not start:',
          stopError,
        ),
      );
    await this.#ioManager?.closeAllListeners();
  }

  /**
   * Tell the embedder the kernel is finished, since it owns the decision to
   * exit or restart. Deliberately not re-thrown: an unhandled rejection would
   * take the process down without giving it that chance.
   *
   * @param failure - The error that killed the run loop, normalized by
   * `KernelQueue.run`, which reports this same object in `getStatus`.
   */
  #handleRunLoopFailure(failure: Error): void {
    this.#logger.error(
      'Run loop died; the kernel can no longer process messages and must be restarted:',
      failure,
    );
    // Called off a local, not off `this`: `this.#onRunLoopFailure(...)` is a
    // member call, so a non-arrow handler would receive the whole kernel as its
    // receiver. The handler's business here is one `Error`.
    const notify = this.#onRunLoopFailure;
    try {
      // `OnRunLoopFailure` returns void, but TypeScript admits an async
      // function there, whose rejection would become the very unhandled
      // rejection this method exists to avoid. Contain it either way.
      const handled = notify?.(failure) as unknown;
      if (typeof (handled as PromiseLike<void>)?.then === 'function') {
        Promise.resolve(handled).catch((handlerError: unknown) => {
          this.#logger.error(
            'Run loop failure handler rejected:',
            handlerError,
          );
        });
      }
    } catch (handlerError) {
      this.#logger.error('Run loop failure handler threw:', handlerError);
    }
  }

  /**
   * Provide the kernel facet, registering it as a kernel service if it is not
   * already one.
   *
   * @returns The kernel facet.
   */
  provideFacet(): KernelFacet {
    if (!this.#kernelServiceManager.getKernelService('kernelFacet')) {
      this.#kernelServiceManager.registerKernelServiceObject(
        'kernelFacet',
        makeKernelFacetService(this),
        { systemOnly: true, withCaller: true },
      );
    }
    this.#kernelFacet ??= makeKernelFacet(this);
    return this.#kernelFacet;
  }

  /**
   * Initialize the kernel's remote identity (peer ID, crypto keys, OCAP URL
   * operations) without starting network communications. This is sufficient
   * for issuing and redeeming local OCAP URLs in the daemon.
   *
   * @param options - Options for identity initialization.
   * @param options.mnemonic - BIP39 mnemonic for seed recovery.
   * @returns A promise that resolves when initialization is complete.
   */
  async initIdentity(options?: {
    mnemonic?: string | undefined;
  }): Promise<void> {
    await this.#remoteManager.initIdentity(options);
  }

  /**
   * Initialize the remote comms object.
   *
   * @param options - Options for remote communications initialization.
   * @returns A promise that resolves when initialization is complete.
   */
  async initRemoteComms(options?: RemoteCommsOptions): Promise<void> {
    await this.#remoteManager.initRemoteComms(options);
  }

  /**
   * Explicitly close a connection to a peer.
   * Marks the peer as intentionally closed to prevent automatic reconnection.
   *
   * @param peerId - The peer ID to close the connection for.
   */
  async closeConnection(peerId: string): Promise<void> {
    await this.#remoteManager.closeConnection(peerId);
  }

  /**
   * Manually reconnect to a peer after intentional close.
   * Clears the intentional close flag and initiates reconnection.
   *
   * @param peerId - The peer ID to reconnect to.
   * @param hints - Optional hints for reconnection.
   */
  async reconnectPeer(peerId: string, hints: string[] = []): Promise<void> {
    await this.#remoteManager.reconnectPeer(peerId, hints);
  }

  /**
   * Register location hints for a remote peer.
   * Hints are multiaddr strings that can be used to dial the peer directly.
   *
   * @param peerId - The peer ID to register hints for.
   * @param hints - The location hint multiaddr strings.
   */
  async registerLocationHints(peerId: string, hints: string[]): Promise<void> {
    await this.#remoteManager.registerLocationHints(peerId, hints);
  }

  /**
   * Send a message from the kernel to an object in a vat. Refused once `stop`
   * is called or the run loop has died.
   *
   * @param target - The object to which the message is directed.
   * @param method - The method to be invoked.
   * @param args - Message arguments.
   * @param options - What the host says about the act: the party it is done
   * for, and that party's signed intent, either of which has the delivery
   * recorded with the attribution on the record; and `trace`, to record what
   * the act goes on to cause.
   * @param from - Options bag.
   * @param from.sender - Who is recorded as sending it: the kernel, unless
   * a system vat is calling through the kernel facet.
   * @returns A promise for the CapData encoded result of the message
   * invocation. If it carries slots it also has a `kpid`, and the kernel keeps
   * the krefs in it alive until it is passed to `releaseResult`, or until the
   * kernel next starts.
   * @throws If the intent's signature does not check, before anything is
   * queued.
   */
  async queueMessage(
    target: KRef,
    method: string,
    args: unknown[],
    options?: QueueMessageOptions,
    from: { sender?: Sender } = {},
  ): Promise<QueueMessageResult> {
    let attribution: Attribution | undefined;
    let trace: QueueMessageOptions['trace'];
    if (options !== undefined) {
      // A copy is checked and recorded, so that what is recorded is what was
      // checked, whatever the host's own object does or becomes.
      const taken = harden(JSON.parse(JSON.stringify(options)) as unknown);
      assert(taken, QueueMessageOptionsStruct);
      const { trace: traceOptions, ...said } = taken;
      trace = traceOptions;
      if (
        said.intent !== undefined &&
        !(await this.#partyVerifier.verifyAttestation(said.intent))
      ) {
        throw Error(
          `the signature on the intent by ${said.intent.party} does not check`,
        );
      }
      if (said.onBehalfOf !== undefined || said.intent !== undefined) {
        attribution = harden(said);
      }
    }
    try {
      return await this.#kernelQueue.enqueueMessage(target, method, args, {
        ...from,
        attribution,
        trace,
      });
    } catch (rejection) {
      if (isCapData(rejection)) {
        throw kunser(rejection as CapData<KRef>);
      }
      throw rejection;
    }
  }

  /**
   * Give up the krefs in a `queueMessage` result, or in the `bootstrapResult`
   * of `launchSubcluster`. Anything else that holds them keeps them alive.
   *
   * @param result - The result. Releasing one the kernel holds nothing for
   * does nothing: one without a `kpid`, one already released, or one from
   * before the kernel last started. So does releasing once `stop` is
   * called or the run loop has died, since the next start releases every hold.
   * @param result.kpid - The result's `kpid`.
   */
  async releaseResult({ kpid }: { kpid?: KRef | undefined }): Promise<void> {
    if (kpid === undefined) {
      return;
    }
    let held;
    try {
      held = await this.#kernelQueue.releaseResultIfHeld(kpid);
    } catch (error) {
      const { state } = this.#kernelQueue.getRunLoopStatus();
      const stopping = this.#stopping !== undefined;
      const closed = stopping || state === 'stopped' || state === 'failed';
      if (isStoreFault(error) || !closed) {
        throw error;
      }
      this.#logger.debug(
        `releaseResult: run loop ${state === 'running' ? 'stopping' : state}, ${kpid} is left for the next start`,
      );
      return;
    }
    if (!held) {
      this.#logger.debug(`releaseResult: ${kpid} is not a held result`);
    }
  }

  /**
   * Read the kernel's accountability records, in the order written, in a
   * crank of its own.
   *
   * @param filter - Which records; all of them if omitted.
   * @returns The records.
   */
  async getAccountabilityRecords(
    filter?: AccountabilityRecordFilter,
  ): Promise<AccountabilityRecord[]> {
    const checked = takeAccountabilityRecordFilter(filter);
    return this.#kernelQueue.enqueueInbox(
      'read accountability records',
      async () =>
        attempt(() =>
          harden(this.#kernelStore.getAccountabilityRecords(checked)),
        ),
    );
  }

  /**
   * Read a page of the kernel's accountability records, in the order
   * written, signed by the kernel: as many as the filter's `limit`, or
   * `DEFAULT_EXPORT_PAGE_SIZE`, with the attestations the kernel holds on
   * the first page. A page that is not `complete` is followed by one
   * selected from after its last record and naming it as `previous`, so
   * that no process holds more than a page and the pages together are one
   * export. Read in a crank of its own, so a record an open crank may still
   * roll back is not read.
   *
   * @param filter - Which records; all of them if omitted.
   * @param options - Options bag.
   * @param options.previous - The signature of the page before, for a page
   * after the first.
   * @returns The signed page.
   */
  async exportAccountabilityRecords(
    filter: AccountabilityRecordFilter = {},
    { previous }: { previous?: string } = {},
  ): Promise<AccountabilityExport> {
    const checked = takeAccountabilityRecordFilter(filter);
    // One more is read, to tell a complete page from a full one.
    const limit = Math.min(
      checked.limit ?? DEFAULT_EXPORT_PAGE_SIZE,
      Number.MAX_SAFE_INTEGER - 1,
    );
    if (limit < 1) {
      throw new Error(`An export page holds at least one record, not ${limit}`);
    }
    const { incarnationId, ...payload } = await this.#kernelQueue.enqueueInbox(
      'export accountability records',
      async () =>
        attempt(() => {
          const records = this.#kernelStore.getAccountabilityRecords({
            ...checked,
            limit: limit + 1,
          });
          return {
            filter: { ...checked, limit },
            records: records.slice(0, limit),
            attestations:
              previous === undefined ? this.#kernelStore.getAttestations() : [],
            previous: previous ?? null,
            complete: records.length <= limit,
            incarnationId: this.#kernelStore.getIncarnationId(),
          };
        }),
    );
    return this.#signer.sign(payload, { incarnationId });
  }

  /**
   * Keep a party's attestation: an `operator` attestation, that the party
   * answers for a kernel, or an `implementer` attestation, that it answers
   * for a bundle. The party's signature is checked first. An operator
   * attestation for this kernel is countersigned with the kernel's key.
   *
   * @param attestation - The attestation.
   */
  async attest(attestation: StoredAttestation): Promise<void> {
    await this.#attestations.attest(attestation);
  }

  /**
   * Read the attestations the kernel holds.
   *
   * @param filter - Which attestations; all of them if omitted.
   * @returns The attestations.
   */
  async getAttestations(
    filter?: AttestationFilter,
  ): Promise<StoredAttestation[]> {
    return this.#attestations.getAttestations(filter);
  }

  /**
   * Get the content hash of the bundle a vat runs, as its worker reported
   * on loading it, for matching against an implementer attestation.
   *
   * @param vatId - The vat.
   * @returns The hash, or undefined if the vat has not reported one.
   */
  getVatBundleHash(vatId: VatId): string | undefined {
    return this.#kernelStore.getVatBundleHash(vatId);
  }

  /**
   * Delete accountability records, in a crank of its own. Nothing else
   * deletes them: collecting an object leaves its records, and so does
   * revoking it.
   *
   * @param filter - Which records; all of them if omitted.
   * @returns How many were deleted.
   */
  async pruneAccountabilityRecords(
    filter?: AccountabilityRecordFilter,
  ): Promise<number> {
    const checked = takeAccountabilityRecordFilter(filter);
    return this.#kernelQueue.enqueueInbox(
      'prune accountability records',
      async () =>
        attempt(() => this.#kernelStore.pruneAccountabilityRecords(checked)),
    );
  }

  /**
   * Issue an OCAP URL for a kernel reference.
   *
   * @param kref - The kref of the object to issue an OCAP URL for.
   * @returns A promise for the OCAP URL.
   */
  async issueOcapURL(kref: KRef): Promise<string> {
    return this.#ocapURLManager.issueOcapURL(kref);
  }

  /**
   * Redeem an OCAP URL to get the kernel reference it represents. A remote
   * URL's redemption is refused once `stop` is called or the run loop has died.
   *
   * @param url - The OCAP URL to redeem.
   * @returns A promise for the kref of the object referenced by the OCAP URL.
   */
  async redeemOcapURL(url: string): Promise<KRef> {
    return this.#ocapURLManager.redeemOcapURL(url);
  }

  /**
   * Register a kernel service object, in a crank of its own.
   *
   * @param name - The name of the service.
   * @param object - The service object to register.
   * @param options - Registration options.
   * @param options.systemOnly - Whether the service is only available to system
   * subclusters. Defaults to `false`.
   * @param options.withCaller - Whether to call each method with the calling
   * endpoint, as `{ caller }`, ahead of the arguments. Defaults to `false`.
   * @returns A promise for the registration details including the kref.
   */
  async registerKernelServiceObject(
    name: string,
    object: object,
    options?: { systemOnly?: boolean; withCaller?: boolean },
  ): Promise<KernelService> {
    return this.#kernelQueue.enqueueInbox(
      'register a kernel service',
      async () =>
        attempt(() =>
          this.#kernelServiceManager.registerKernelServiceObject(
            name,
            object,
            options,
          ),
        ),
    );
  }

  /**
   * Make a host through which a kernel service hands vats objects of its own
   * making, reachable only by reference: a session, say, or a stream reader.
   *
   * @param owner - What hosts the objects, for diagnostics: the service's name.
   * @returns The host.
   */
  makeKernelObjectHost(owner: string): KernelObjectHost {
    const { host, releaseAll } = makeKernelObjectHost({
      owner,
      kernelQueue: this.#kernelQueue,
      registerAnonymous:
        this.#kernelServiceManager.registerAnonymousKernelObject.bind(
          this.#kernelServiceManager,
        ),
      releaseAnonymous:
        this.#kernelServiceManager.releaseAnonymousKernelObject.bind(
          this.#kernelServiceManager,
        ),
    });
    this.#hostReleasers.push(releaseAll);
    return host;
  }

  /**
   * Release every object a kernel service's host still hosts, within the
   * caller's crank. After a wipe the store issues the same krefs again, and a
   * release left for later would take whatever object one then names.
   */
  #releaseHostedObjects(): void {
    for (const releaseAll of this.#hostReleasers) {
      releaseAll();
    }
  }

  /**
   * Launches a sub-cluster of vats. Refused once `stop` is called or the run
   * loop has died.
   *
   * @param config - Configuration object for sub-cluster.
   * @returns A promise for the subcluster ID and the (CapData encoded) result
   * of the bootstrap message.
   */
  async launchSubcluster(
    config: ClusterConfig,
  ): Promise<SubclusterLaunchResult> {
    return this.#subclusterManager.launchSubcluster(config);
  }

  /**
   * Terminates a named sub-cluster of vats, in a crank of its own. Refused
   * once `stop` is called or the run loop has died. A failure partway rolls
   * back its store writes and kills the run loop.
   *
   * @param subclusterId - The id of the subcluster to terminate.
   * @returns A promise that resolves once the crank has committed.
   */
  async terminateSubcluster(subclusterId: SubclusterId): Promise<void> {
    return this.#subclusterManager.terminateSubcluster(subclusterId);
  }

  /**
   * Retrieves a subcluster by its ID.
   *
   * @param subclusterId - The id of the subcluster.
   * @returns The subcluster, or undefined if not found.
   */
  getSubcluster(subclusterId: SubclusterId): Subcluster | undefined {
    return this.#subclusterManager.getSubcluster(subclusterId);
  }

  /**
   * Gets all subclusters.
   *
   * @returns An array of all subcluster records.
   */
  getSubclusters(): Subcluster[] {
    return this.#subclusterManager.getSubclusters();
  }

  /**
   * Get the bootstrap root kref of a system subcluster by name.
   *
   * @param name - The name of the system subcluster.
   * @returns The bootstrap root kref.
   * @throws If the system subcluster is not found.
   */
  getSystemSubclusterRoot(name: string): KRef {
    return this.#subclusterManager.getSystemSubclusterRoot(name);
  }

  /**
   * Convert a kref string to a slot value (presence).
   *
   * Use this to restore a presence from a stored kref string after restart.
   *
   * @param kref - The kref string to convert.
   * @param iface - The interface name for the slot value.
   * @returns The slot value that will become a presence when marshalled.
   */
  getPresence(kref: KRef, iface: string = 'Kernel Object'): SlotValue {
    return kslot(kref, iface);
  }

  /**
   * Checks if a vat belongs to a specific subcluster.
   *
   * @param vatId - The ID of the vat to check.
   * @param subclusterId - The ID of the subcluster to check membership against.
   * @returns True if the vat belongs to the specified subcluster, false otherwise.
   */
  isVatInSubcluster(vatId: VatId, subclusterId: SubclusterId): boolean {
    return this.#subclusterManager.isVatInSubcluster(vatId, subclusterId);
  }

  /**
   * Gets all vat IDs that belong to a specific subcluster.
   *
   * @param subclusterId - The ID of the subcluster to retrieve vat IDs from.
   * @returns An array of vat IDs belonging to the specified subcluster.
   */
  getSubclusterVats(subclusterId: SubclusterId): VatId[] {
    return this.#subclusterManager.getSubclusterVats(subclusterId);
  }

  /**
   * Restarts a vat. The run loop carries the restart out, so this waits behind
   * the run queue and rejects if the run loop dies, or once `stop` is called. A
   * vat whose relaunch fails is terminated.
   *
   * @param vatId - The ID of the vat to restart.
   * @returns A promise for the restarted vat handle.
   */
  async restartVat(vatId: VatId): Promise<VatHandle> {
    return this.#vatManager.restartVat(vatId);
  }

  /**
   * Terminate a vat with extreme prejudice. The run loop carries it out in a
   * crank of its own, so this waits behind the run queue, and rejects if the
   * run loop dies or the kernel is stopping, stopped, reset or has its storage
   * cleared first.
   *
   * @param vatId - The ID of the vat to terminate.
   * @param reason - The reason for the termination, if any. It must carry no
   *   slots.
   * @returns A promise that resolves when the vat has been terminated.
   */
  async terminateVat(vatId: VatId, reason?: CapData<KRef>): Promise<void> {
    return this.#vatManager.terminateVat(vatId, reason);
  }

  /**
   * Clear the database, in a crank of its own. A failure partway rolls back
   * its store writes and kills the run loop. Refused once `stop` is called or
   * the run loop has died.
   */
  async clearStorage(): Promise<void> {
    await this.#kernelQueue.enqueueInbox('clearStorage', () => {
      this.#releaseHostedObjects();
      this.#kernelStore.clear();
      // A cleared store is a new incarnation, named here in the same crank.
      this.#kernelStore.provideIncarnationId();
      return {
        value: undefined,
        afterCommit: async () =>
          this.#abandonQueuedWork(
            new Error('Kernel storage was cleared; queued work was abandoned'),
          ),
      };
    });
  }

  /**
   * Reject everyone waiting on queued work and drop it, for a kernel that has
   * wiped its store. Called once the wipe commits: one that rolls back leaves
   * the work for the next start, and its callers to hear the run loop died.
   *
   * @param abandoned - What to tell them.
   */
  #abandonQueuedWork(abandoned: Error): void {
    this.#kernelQueue.discardArrivals();
    this.#kernelQueue.abandonSubscriptions(abandoned);
    this.#remoteManager.releaseRestartHolds();
    this.#kernelQueue.discardInbox(abandoned);
    this.#vatManager.abandonQueuedWork(abandoned);
  }

  /**
   * Gets an endpoint by its ID.
   *
   * @param endpointId - The ID of the endpoint to retrieve.
   * @returns The endpoint handle for the given ID.
   * @throws If the endpoint ID is invalid (neither a vat ID nor a remote ID).
   */
  #getEndpoint(endpointId: EndpointId): EndpointHandle {
    if (isVatId(endpointId)) {
      return this.#vatManager.getVat(endpointId);
    }
    if (isRemoteId(endpointId)) {
      return this.#remoteManager.getRemote(endpointId);
    }
    // oxlint-disable-next-line typescript/restrict-template-expressions
    throw Error(`invalid endpoint ID ${endpointId}`);
  }

  /**
   * Gets a list of the IDs of all running vats.
   *
   * @returns An array of all running vat IDs.
   */
  getVatIds(): VatId[] {
    return this.#vatManager.getVatIds();
  }

  /**
   * Gets a list of information about all running vats.
   *
   * @returns An array of vat information records containing ID, config, and subcluster ID.
   */
  getVats(): {
    id: VatId;
    config: VatConfig;
    subclusterId: SubclusterId;
  }[] {
    return this.#vatManager.getVats();
  }

  /**
   * Revoke an exported object, in a crank of its own. Idempotent. Revoking
   * promises is not supported.
   *
   * @param kref - The KRef of the object to revoke.
   * @throws If the object is a promise.
   */
  async revoke(kref: KRef): Promise<void> {
    if (isPromiseRef(kref)) {
      throw Error(`cannot revoke promise ${kref}`);
    }
    await this.#kernelQueue.enqueueInbox('revoke an object', () => {
      this.#kernelStore.revoke(kref);
      return { value: undefined };
    });
  }

  /**
   * Check if an object is revoked.
   *
   * @param kref - The KRef of the object to check.
   * @returns True if the object is revoked, false otherwise.
   */
  isRevoked(kref: KRef): boolean {
    return this.#kernelStore.isRevoked(kref);
  }

  /**
   * Get the current kernel status: run loop health, the current cluster
   * configuration, and a list of all running vats.
   *
   * @returns A promise for the current kernel status containing run loop health,
   * vats, subclusters, and remote comms information.
   */
  async getStatus(): Promise<KernelStatus> {
    // A dead kernel must still be able to report that it's dead. `endCrank`
    // runs in a `finally` and settles its waiters even when it throws, so this
    // is belt-and-braces against a future crank that can't be waited out.
    if (this.#kernelQueue.getRunLoopStatus().state !== 'failed') {
      await this.#kernelQueue.waitForCrank();
    }
    // Read after the wait: an in-flight crank is exactly when the loop is most
    // likely to die, and a status sampled before it would report `running`.
    const runLoop = this.#kernelQueue.getRunLoopStatus();

    const status: KernelStatus = {
      runLoop,
      vats: this.getVats(),
      subclusters: this.#subclusterManager.getSubclusters(),
      accountability: {
        records: this.#kernelStore.getAccountabilityRecordCount(),
        ...this.#kernelStore.getAccountabilityRetention(),
      },
    };

    if (this.#remoteManager.isRemoteCommsInitialized()) {
      status.remoteComms = {
        state: 'connected',
        peerId: this.#remoteManager.getPeerId(),
        listenAddresses: this.#platformServices.getListenAddresses(),
      };
    } else if (this.#remoteManager.isIdentityInitialized()) {
      status.remoteComms = {
        state: 'identity-only',
        peerId: this.#remoteManager.getPeerId(),
      };
    } else {
      status.remoteComms = { state: 'disconnected' };
    }

    return status;
  }

  /**
   * Schedule a reap of the vats that match the filter, in a crank of its own.
   *
   * @param filter - A function that returns true if the vat should be reaped.
   */
  async reapVats(
    filter: (vatId: VatId) => boolean = () => true,
  ): Promise<void> {
    await this.#kernelQueue.enqueueInbox('reap vats', async () =>
      attempt(() => this.#vatManager.reapVats(filter)),
    );
  }

  /**
   * Schedule a reap of the remotes that match the filter, in a crank of its
   * own. This is for debugging and testing purposes only.
   *
   * @param filter - A function that returns true if the remote should be reaped.
   */
  async reapRemotes(
    filter: (remoteId: RemoteId) => boolean = () => true,
  ): Promise<void> {
    await this.#kernelQueue.enqueueInbox('reap remotes', async () =>
      attempt(() => this.#remoteManager.reapRemotes(filter)),
    );
  }

  /**
   * Pin a vat root, in a crank of its own.
   *
   * @param vatId - The ID of the vat whose root to pin.
   * @returns A promise for the KRef of the pinned vat root.
   */
  async pinVatRoot(vatId: VatId): Promise<KRef> {
    return this.#kernelQueue.enqueueInbox('pin a vat root', async () =>
      attempt(() => this.#vatManager.pinVatRoot(vatId)),
    );
  }

  /**
   * Unpin a vat root, in a crank of its own.
   *
   * @param vatId - The ID of the vat whose root to unpin.
   */
  async unpinVatRoot(vatId: VatId): Promise<void> {
    await this.#kernelQueue.enqueueInbox('unpin a vat root', async () =>
      attempt(() => this.#vatManager.unpinVatRoot(vatId)),
    );
  }

  /**
   * Ping a vat.
   *
   * @param vatId - The ID of the vat to ping.
   * @returns A promise that resolves to the ping result.
   */
  async pingVat(vatId: VatId): Promise<PingVatResult> {
    return this.#vatManager.pingVat(vatId);
  }

  /**
   * Reset the kernel state.
   *
   * Identity keys (`keySeed`, `peerId`, `ocapURLKey`) are preserved so the
   * kernel keeps the same network identity across the reset. The
   * `incarnationId` is deliberately *not* preserved: its whole purpose is
   * to signal to remote peers that local state has been wiped so they
   * clear any seq-dedup / c-list bookkeeping for this peer. Preserving it
   * across a state wipe defeats the peer-restart detection introduced in
   * #948.
   *
   * @param options - Options for the reset.
   * @param options.resetIdentity - If true, also clears identity keys
   *   (keySeed, peerId, ocapURLKey). Used when recovering from a
   *   mnemonic, which is regenerating identity from scratch.
   */
  #resetKernelState({
    resetIdentity = false,
  }: { resetIdentity?: boolean } = {}): void {
    if (resetIdentity) {
      // Full reset including identity - used when recovering from mnemonic
      this.#kernelStore.reset();
    } else {
      // Preserve identity keys so network address survives restart.
      // `incarnationId` is deliberately omitted: it must be regenerated
      // so remote peers can detect the state loss via the handshake.
      this.#kernelStore.reset({
        except: ['keySeed', 'peerId', 'ocapURLKey'],
      });
    }
    // Here, in the reset's own crank, rather than by whoever next signs.
    this.#kernelStore.provideIncarnationId();
  }

  /**
   * Stop all running vats and reset the kernel state, in a crank of its own.
   * This is for debugging purposes only.
   *
   * A failure partway rolls back its store writes and kills the run loop.
   * Refused once `stop` is called or the run loop has died: a kernel whose run
   * loop has died is restarted instead, with `resetStorage` to clear its state.
   */
  async reset(): Promise<void> {
    await this.#kernelQueue.enqueueInbox('reset', async () => {
      if (this.#ioManager) {
        await this.#ioManager.destroyAllChannels();
      }
      this.#releaseHostedObjects();
      await this.#vatManager.terminateAllVats();
      this.#subclusterManager.clearSystemSubclusters();
      this.#resetKernelState();
      return {
        value: undefined,
        afterCommit: async () =>
          this.#abandonQueuedWork(
            new Error('Kernel was reset; queued work was abandoned'),
          ),
      };
    });
  }

  /**
   * Terminate all vats and collect garbage, in a crank of its own.
   * This is for debugging purposes only.
   *
   * A failure partway rolls back its store writes and kills the run loop.
   * Refused once `stop` is called or the run loop has died.
   */
  async terminateAllVats(): Promise<void> {
    await this.#kernelQueue.enqueueInbox('terminateAllVats', async () => {
      await this.#vatManager.terminateAllVats();
      return { value: undefined };
    });
  }

  /**
   * Gracefully stop the kernel without deleting vats. Waits for the open crank
   * and for the inbox items queued before this, a `reset` or a `queueMessage`
   * say; if one never ends, neither does this, and the embedder has to end
   * the process. A later call settles as this one does.
   */
  async stop(): Promise<void> {
    this.#stopping ??= this.#stop();
    await this.#stopping;
  }

  /**
   * End the run loop, then let go of everything the kernel holds.
   */
  async #stop(): Promise<void> {
    await this.#kernelQueue.endRunLoop();
    try {
      // Not before the loop has ended: a vat lost in its last crank must still
      // fail the delivery waiting on it.
      this.#vatManager.expectWorkersToStop();
      try {
        this.#kernelStore.recordLastActiveTime();
      } catch (error) {
        this.#logger.error('could not record last active time', error);
      }
      this.#kernelQueue.discardArrivals();
      this.#kernelQueue.abandonSubscriptions(
        new Error(
          'Kernel was stopped before this message was answered; one still queued is delivered on its next start',
        ),
      );
      this.#vatManager.abandonQueuedWork(
        new Error(
          'Kernel was stopped before answering; terminations already queued still take effect on its next start, restarts do not',
        ),
      );
    } finally {
      await this.#tearDown();
    }
  }

  /**
   * Close the IO listeners, stop remote comms and the vat workers, and close
   * the database.
   */
  async #tearDown(): Promise<void> {
    // Each step runs even if an earlier one failed: a remote's timers left
    // armed would fire against the closed database, and a worker left running
    // would outlive the kernel.
    const failures: { step: string; error: unknown }[] = [];
    for (const [step, run] of [
      [
        'closing IO listeners',
        async () => this.#ioManager?.closeAllListeners(),
      ],
      ['stopRemoteComms', async () => this.#platformServices.stopRemoteComms()],
      ['remote cleanup', async () => this.#remoteManager.cleanup()],
      ['terminateAll', async () => this.#platformServices.terminateAll()],
      ['closing the database', async () => this.#kernelDatabase.close()],
    ] as const) {
      try {
        await run();
      } catch (error) {
        failures.push({ step, error });
      }
    }
    if (failures.length > 1) {
      throw new AggregateError(
        failures.map(({ error }) => error),
        `Kernel stop failed in ${failures.map(({ step }) => step).join(', ')}`,
      );
    }
    if (failures.length === 1) {
      throw failures[0]?.error;
    }
  }

  /**
   * Collect garbage, in a crank of its own.
   * This is for debugging purposes only.
   */
  async collectGarbage(): Promise<void> {
    await this.#kernelQueue.enqueueInbox('collect garbage', () => {
      this.#vatManager.collectGarbage();
      return { value: undefined };
    });
  }
}
harden(Kernel);
