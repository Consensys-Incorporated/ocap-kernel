import type { VatOneResolution } from '@agoric/swingset-liveslots';
import type { CapData } from '@endo/marshal';
import { VatNotFoundError } from '@consensys/kernel-errors';
import { Logger } from '@consensys/logger';

import { KernelQueue } from './KernelQueue.ts';
import { kmethodName, makeKernelError } from './liveslots/kernel-marshal.ts';
import type { KernelStore } from './store/index.ts';
import { extractSingleRef } from './store/utils/extract-ref.ts';
import { parseRef } from './store/utils/parse-ref.ts';
import { isPromiseRef } from './store/utils/promise-ref.ts';
import { isStoreFault } from './store/utils/store-fault.ts';
import type {
  Cause,
  EndpointId,
  EndpointHandle,
  ERef,
  KRef,
  KernelMessage,
  RRef,
  RunLoopItem,
  RunQueueItemSend,
  RemoteEndpointHandle,
  RunQueueItemPeerIncarnation,
  RunQueueItemBringOutYourDead,
  RunQueueItemRemoteInbound,
  RunQueueItemNotify,
  RunQueueItemGCAction,
  CrankResult,
  GCRunQueueType,
  Sender,
  VatId,
} from './types.ts';
import type { Segment, SegmentIssuer } from './accountability/segments.ts';
import { nextHop, startTrace } from './accountability/trace.ts';
import { DEFAULT_HOP_LIMIT } from './accountability/types.ts';
import type { TraceContext, Trackers } from './accountability/types.ts';
import { isRemoteId, isVatId } from './types.ts';
import { assert, Fail } from './utils/assert.ts';
import { makeLostVatReason } from './vats/lost-vat-reason.ts';
import { capReasonText } from './vats/vat-limits.ts';

const GC_DELIVERY = {
  dropExports: 'deliverDropExports',
  retireExports: 'deliverRetireExports',
  retireImports: 'deliverRetireImports',
} as const satisfies {
  [Type in GCRunQueueType]: `deliver${Capitalize<Type>}` & keyof EndpointHandle;
};

type MessageRoute = {
  endpointId?: EndpointId | 'kernel';
  target: KRef;
} | null;

type KernelRouterOptions = {
  kernelStore: KernelStore;
  kernelQueue: KernelQueue;
  segmentIssuer: SegmentIssuer;
  getEndpoint: (endpointId: EndpointId) => EndpointHandle;
  invokeKernelService: (
    target: KRef,
    message: KernelMessage,
    provenance: { sender: Sender; cause: Cause; trace?: TraceContext },
  ) => CrankResult['afterCommit'];
  restartVat: (vatId: VatId) => Promise<CrankResult | undefined>;
  terminateVat: (
    vatId: VatId,
    reason?: CapData<KRef>,
  ) => Promise<CrankResult | undefined>;
  applyIncarnationChange: (item: RunQueueItemPeerIncarnation) => CrankResult;
  logger?: Logger;
};

/**
 * The KernelRouter is responsible for routing messages to the correct endpoint.
 *
 * This class is responsible for routing messages to the correct endpoint, including
 * sending messages, resolving promises, and dropping imports.
 */
export class KernelRouter {
  /** The kernel's store. */
  readonly #kernelStore: KernelStore;

  /** The kernel's queue. */
  readonly #kernelQueue: KernelQueue;

  /** Issues the segments a tracked object crosses to a peer with. */
  readonly #segmentIssuer: SegmentIssuer;

  /** A function that returns an endpoint handle for a given endpoint id. */
  readonly #getEndpoint: (endpointId: EndpointId) => EndpointHandle;

  /**
   * Takes delivery of a message to a kernel service, returning the call to
   * make once the crank commits, or undefined if it refused the message.
   */
  readonly #invokeKernelService: (
    target: KRef,
    message: KernelMessage,
    provenance: { sender: Sender; cause: Cause; trace?: TraceContext },
  ) => CrankResult['afterCommit'];

  /**
   * A function that replaces a vat's worker, for the crank that carries out a
   * queued restart request.
   */
  readonly #restartVat: (vatId: VatId) => Promise<CrankResult | undefined>;

  /**
   * A function that ends a vat, for the crank that carries out a queued
   * termination request.
   */
  readonly #terminateVat: (
    vatId: VatId,
    reason?: CapData<KRef>,
  ) => Promise<CrankResult | undefined>;

  /**
   * A function that records a peer's incarnation change. Synchronous: an
   * await between taking the change and recording it would let a handshake
   * find the incarnation neither waiting nor recorded, and queue it again.
   */
  readonly #applyIncarnationChange: (
    item: RunQueueItemPeerIncarnation,
  ) => CrankResult;

  /** The logger, if any. */
  readonly #logger: Logger | undefined;

  /**
   * Construct a new KernelRouter.
   *
   * @param options - Options bag.
   * @param options.kernelStore - The kernel's store.
   * @param options.kernelQueue - The kernel's queue.
   * @param options.segmentIssuer - The issuer of the segments a tracked
   * object crosses to a peer with.
   * @param options.getEndpoint - A function that returns an endpoint handle for a given endpoint id.
   * @param options.invokeKernelService - A function that takes delivery of a message to a kernel service.
   * @param options.restartVat - A function that replaces a vat's worker.
   * @param options.terminateVat - A function that ends a vat.
   * @param options.applyIncarnationChange - A function that records a peer's incarnation change.
   * @param options.logger - The logger. If not provided, no logging will be done.
   */
  constructor({
    kernelStore,
    kernelQueue,
    segmentIssuer,
    getEndpoint,
    invokeKernelService,
    restartVat,
    terminateVat,
    applyIncarnationChange,
    logger,
  }: KernelRouterOptions) {
    this.#kernelStore = kernelStore;
    this.#kernelQueue = kernelQueue;
    this.#segmentIssuer = segmentIssuer;
    this.#getEndpoint = getEndpoint;
    this.#invokeKernelService = invokeKernelService;
    this.#restartVat = restartVat;
    this.#terminateVat = terminateVat;
    this.#applyIncarnationChange = applyIncarnationChange;
    this.#logger = logger;
  }

  /**
   * Log a delivery event, tagged with the crank it happened in.
   *
   * @param message - What happened.
   */
  #logCrank(message: string): void {
    this.#logger?.log(
      `@@@@ crank ${this.#kernelStore.getCrankNumber()} ${message}`,
    );
  }

  /**
   * Deliver a run queue item to its target.
   *
   * If the item being delivered is message whose target is a promise, it is
   * delivered based on the kernel's model of the promise's state:
   * - unresolved: it is put onto the queue that the kernel maintains for that promise
   * - fulfilled: it is forwarded to the object the promise was fulfilled to;
   *   if that is anything else, the result promise of the message is rejected
   * - rejected: the result promise of the message is in turn rejected according
   *   to the kernel's model of the promise's rejection value
   *
   * If the item being delivered is a notification, the kernel's model of the
   * state of the promise being notified is updated, and any queue items
   * enqueued for that promise are placed onto the run queue. The notification
   * is also forwarded to all of the promise's registered subscribers.
   *
   * @param item - The message/notification to deliver.
   * @returns The crank outcome.
   */
  async deliver(item: RunLoopItem): Promise<CrankResult | undefined> {
    switch (item.type) {
      case 'send':
        return await this.#deliverSend(item);
      case 'notify':
        return await this.#deliverNotify(item);
      case 'dropExports':
      case 'retireExports':
      case 'retireImports':
        return await this.#deliverGCAction(item);
      case 'bringOutYourDead':
        return await this.#deliverBringOutYourDead(item);
      case 'remoteInbound':
        return await this.#deliverRemoteInbound(item);
      case 'restartVat':
        return await this.#restartVat(item.vatId);
      case 'terminateVat':
        return await this.#terminateVat(item.vatId, item.reason);
      case 'peerIncarnation':
        return this.#applyIncarnationChange(item);
      default:
        // @ts-expect-error Runtime does not respect "never".
        Fail`unsupported or unknown run queue item type ${item.type}`;
    }
    return undefined;
  }

  /**
   * Determine a message's destination route based on the target type and
   * state. In the most general case, this route consists of an endpointId and a
   * destination object reference.
   *
   * There are three possible outcomes:
   * - splat: message should be dropped (with optional error resolution),
   *   indicated by a null return value
   * - send: message should be delivered to a specific object at a specific endpoint
   * - requeue: message should be put back on the run queue for later delivery
   *   (for unresolved promises), indicated by absence of a target endpoint in the
   *   return value
   *
   * @param item - The message to route.
   * @returns the route for the message.
   */
  #routeMessage(item: RunQueueItemSend): MessageRoute {
    const { target, message } = item;

    const routeAsSplat = (
      error?: CapData<KRef>,
      resolver?: Sender,
    ): MessageRoute => {
      if (message.result && error) {
        // Undefined: a queued send's result has no decider, and rolling back
        // a delivery un-names the (now-terminated) target vat.
        const promise = this.#kernelStore.getKernelPromise(message.result);
        this.#kernelQueue.resolvePromises(
          promise?.decider,
          [[message.result, true, error]],
          // Named here, as the delivery has not begun and the crank may still
          // carry the trace of the one before.
          {
            trace: nextHop(item.trace) ?? null,
            ...(resolver === undefined ? {} : { resolver }),
          },
        );
      }
      return null;
    };
    const routeAsSend = (targetObject: KRef): MessageRoute => {
      if (this.#kernelStore.isRevoked(targetObject)) {
        return routeAsSplat(
          makeKernelError('OBJECT_REVOKED', 'Target object has been revoked'),
        );
      }
      const endpointId = this.#kernelStore.getOwner(targetObject);
      if (!endpointId) {
        return routeAsSplat(
          makeKernelError(
            'OBJECT_DELETED',
            'Target object has no owner; it may have been deleted',
          ),
        );
      }
      return { endpointId, target: targetObject };
    };
    const routeAsRequeue = (targetObject: KRef): MessageRoute => {
      return { target: targetObject };
    };

    if (isPromiseRef(target)) {
      const promise = this.#kernelStore.getKernelPromise(target);
      switch (promise.state) {
        case 'fulfilled': {
          if (promise.value) {
            let targetObject: KRef | null;
            try {
              targetObject = extractSingleRef(promise.value);
            } catch (error) {
              // Whoever fulfilled the promise wrote its value; thrown from
              // here, this would stop the kernel.
              this.#logger?.warn(`Cannot read the value of ${target}:`, error);
              targetObject = null;
            }
            // Not followed to another promise, as in SwingSet: queued there,
            // the send could wait on its own result, or sit on a settled
            // promise's queue, which nothing drains.
            if (targetObject && !isPromiseRef(targetObject)) {
              return routeAsSend(targetObject);
            }
          }
          return routeAsSplat(
            makeKernelError(
              'BAD_PROMISE_RESOLUTION',
              'Promise fulfilled but did not contain an object reference',
            ),
          );
        }
        case 'rejected':
          // The rejection is the resolver's, carried on to the send's result.
          return routeAsSplat(promise.value, promise.resolver);
        case 'unresolved':
          return routeAsRequeue(target);
        default:
          throw Fail`unknown promise state ${promise.state}`;
      }
    } else {
      return routeAsSend(target);
    }
  }

  /**
   * Reject a message's result promise, unless it is already settled.
   *
   * A failed delivery may have settled the result first. Resolving a settled
   * promise is a `Fail`, thrown from inside the catch that is handling the
   * failure.
   *
   * @param endpointId - The endpoint that was to have decided it.
   * @param kpid - The result promise.
   * @param failure - Why the message could not be delivered.
   * @param trace - The trace to reject it on, or none.
   */
  #rejectResultIfPending(
    endpointId: EndpointId,
    kpid: KRef,
    failure: CapData<KRef>,
    trace: TraceContext | null,
  ): void {
    const { state } = this.#kernelStore.getKernelPromise(kpid);
    if (state !== 'unresolved') {
      // The caller gets the endpoint's answer, not the delivery's failure, and
      // the `error` above is the only other trace of either.
      this.#logger?.error(
        `Result ${kpid} of the failed delivery to ${endpointId} is already ${state}; leaving it alone`,
      );
      return;
    }
    this.#kernelQueue.resolvePromises(endpointId, [[kpid, true, failure]], {
      trace,
    });
  }

  /**
   * Deliver a 'send' run queue item.
   *
   * @param item - The send item to deliver.
   * @returns The crank outcome.
   */
  async #deliverSend(item: RunQueueItemSend): Promise<CrankResult | undefined> {
    const route = this.#routeMessage(item);
    let crankResult: CrankResult | undefined;

    // Message went splat
    if (!route) {
      this.#kernelStore.decrementRefCount(item.target, 'deliver|splat|target');
      if (item.message.result) {
        this.#kernelStore.decrementRefCount(
          item.message.result,
          'deliver|splat|result',
        );
      }
      for (const slot of item.message.methargs.slots) {
        this.#kernelStore.decrementRefCount(slot, 'deliver|splat|slot');
      }
      this.#logCrank(
        `message went splat ${item.target}<-${JSON.stringify(item.message)}`,
      );
      return crankResult;
    }

    const { endpointId, target } = route;
    const { message, sender, cause } = item;
    this.#logCrank(
      `deliver ${endpointId} send ${target}<-${JSON.stringify(message)} from ${sender}, cause ${JSON.stringify(cause)}`,
    );
    if (endpointId) {
      const trackers = this.#kernelStore.getTrackers(target);
      const trace = item.trace ?? this.#traceAskedFor(trackers);
      this.#kernelStore.setCurrentDelivery({
        via: 'message',
        sender,
        ...(trace === undefined ? {} : { trace }),
      });
      const isKernelServiceMessage = endpointId === 'kernel';
      let endpoint: EndpointHandle | null = null;
      if (!isKernelServiceMessage) {
        try {
          endpoint = this.#getEndpoint(endpointId);
        } catch {
          // TODO: Narrow this catch to the expected error type (e.g.,
          // VatNotFoundError) so that unexpected errors are not silently
          // swallowed and deliverable messages are not incorrectly discarded.
          // Endpoint vanished (e.g., vat terminated but ownership entries not
          // yet cleaned up). Treat the same as a splat.
          if (message.result) {
            const promise = this.#kernelStore.getKernelPromise(message.result);
            this.#kernelQueue.resolvePromises(
              promise.decider,
              [
                [
                  message.result,
                  true,
                  makeKernelError(
                    'ENDPOINT_UNREACHABLE',
                    'Target endpoint is unreachable (terminated or disconnected)',
                  ),
                ],
              ],
              // The send's own trace, not one this delivery was to start: a
              // delivery that did not happen leaves no record to head it.
              { trace: nextHop(item.trace) ?? null },
            );
            this.#kernelStore.decrementRefCount(
              message.result,
              'deliver|splat|result',
            );
          }
          this.#kernelStore.decrementRefCount(
            item.target,
            'deliver|splat|target',
          );
          for (const slot of message.methargs.slots) {
            this.#kernelStore.decrementRefCount(slot, 'deliver|splat|slot');
          }
          this.#logCrank(
            `message went splat (endpoint gone) ${target}<-${JSON.stringify(message)}`,
          );
          return crankResult;
        }
      }
      if (endpoint || isKernelServiceMessage) {
        if (message.result) {
          this.#kernelStore.setPromiseDecider(message.result, endpointId);
          this.#kernelStore.decrementRefCount(
            message.result,
            'deliver|send|result',
          );
        }
      }
      const trackedSlots = this.#trackedAmong(message.methargs.slots);
      if (endpoint) {
        // endpoint is only set when !isKernelServiceMessage, so endpointId
        // is narrowed to EndpointId here (TS can't infer this).
        const eid = endpointId as EndpointId;
        const firstExports = this.#firstExports(eid, trackedSlots);
        const endpointTarget = this.#kernelStore.translateRefKtoE(
          eid,
          target,
          false,
        );
        const endpointMessage = this.#kernelStore.translateMessageKtoE(
          eid,
          message,
        );
        const segments = await this.#segmentsFor(eid, firstExports, sender);
        try {
          crankResult = await this.#deliverUnlessLost(eid, async () =>
            endpoint.deliverMessage(endpointTarget, endpointMessage, {
              ...(trace === undefined ? {} : { trace }),
              ...(segments === undefined ? {} : { segments }),
            }),
          );
          this.#recordSend(item, target, eid, {
            trace,
            trackers,
            trackedSlots,
          });
        } catch (error) {
          // A peer must not be able to stop the kernel. A vat's worker
          // failures are crank results by the time they get here, so what a
          // vat's delivery throws is the kernel's.
          if (!isRemoteId(eid) || isStoreFault(error)) {
            throw error;
          }
          this.#logger?.error(`Delivery to ${endpointId} failed:`, error);
          if (message.result) {
            const detail =
              error instanceof Error ? error.message : String(error);
            this.#rejectResultIfPending(
              eid,
              message.result,
              makeKernelError('DELIVERY_FAILED', capReasonText(detail)),
              nextHop(item.trace) ?? null,
            );
          }
          // The crank commits, so the references the translation gave the
          // peer would otherwise make its next send of these no first export.
          for (const kref of firstExports) {
            this.#kernelStore.forgetKref(eid, kref);
          }
        }
      } else if (isKernelServiceMessage) {
        this.#recordSend(item, target, endpointId, {
          trace,
          trackers,
          trackedSlots,
        });
        crankResult = this.#deliverKernelServiceMessage(target, message, {
          sender,
          cause,
          ...(trace === undefined ? {} : { trace }),
        });
      } else {
        Fail`no owner for kernel object ${target}`;
      }
      // `item.target`, not the routed `target`: a message aimed at a promise
      // is charged against the promise, and routing may have resolved it to a
      // different object.
      this.#kernelStore.decrementRefCount(item.target, 'deliver|send|target');
      for (const slot of message.methargs.slots) {
        this.#kernelStore.decrementRefCount(slot, 'deliver|send|slot');
      }
    } else {
      // The references move from this run queue item to the promise's queue
      // entry. New holder first, so nothing transiently looks unreferenced.
      this.#kernelStore.enqueuePromiseMessage(target, {
        message,
        sender,
        cause,
        ...(item.attribution === undefined
          ? {}
          : { attribution: item.attribution }),
        ...(item.trace === undefined ? {} : { trace: item.trace }),
      });
      this.#kernelStore.decrementRefCount(item.target, 'requeue|target');
      if (message.result) {
        this.#kernelStore.decrementRefCount(message.result, 'requeue|result');
      }
      for (const slot of message.methargs.slots) {
        this.#kernelStore.decrementRefCount(slot, 'requeue|slot');
      }
    }

    return crankResult;
  }

  /**
   * The trace a delivery to an object starts, if a tracker of the object
   * asked for one: as long as the longest asked for.
   *
   * @param trackers - The object's trackers.
   * @returns The trace, or undefined if nobody asked.
   */
  #traceAskedFor(trackers: Trackers): TraceContext | undefined {
    const limits = Object.values(trackers)
      .filter((options) => options.trace !== undefined)
      .map((options) => options.trace?.hopLimit ?? DEFAULT_HOP_LIMIT);
    return limits.length === 0
      ? undefined
      : startTrace({ hopLimit: Math.max(...limits) });
  }

  /**
   * Record what a send does with tracked objects: a delivery, if its target is
   * tracked, the host attributed the send to a party, or it is on a trace;
   * and a conveyance of each tracked reference it carries. Written once the
   * delivery is made, inside the crank's savepoint: a delivery that is rolled
   * back takes its records with it, and one a remote fails, which the crank
   * survives, leaves none.
   *
   * @param item - The send.
   * @param target - The object it is delivered to, which may not be the one
   * it was aimed at if that was a promise.
   * @param endpointId - The endpoint the object belongs to.
   * @param options - Options bag.
   * @param options.trace - The trace the delivery is on, if any.
   * @param options.trackers - Who tracks the object, if anyone.
   * @param options.trackedSlots - The tracked references it carries.
   */
  #recordSend(
    item: RunQueueItemSend,
    target: KRef,
    endpointId: EndpointId | 'kernel',
    {
      trace,
      trackers,
      trackedSlots,
    }: {
      trace: TraceContext | undefined;
      trackers: Trackers;
      trackedSlots: KRef[];
    },
  ): void {
    const { message, sender, cause, attribution } = item;
    const asks = Object.values(trackers);
    if (attribution !== undefined || trace !== undefined || asks.length > 0) {
      this.#kernelStore.recordDelivery({
        target,
        targetEndpoint: endpointId,
        sender,
        cause,
        method: kmethodName(message.methargs),
        message,
        attribution,
        trace,
        recordArgs: asks.some((ask) => ask.recordArgs),
      });
    }
    this.#recordConveyances({
      tracked: trackedSlots,
      sender,
      to: endpointId,
      via: 'message',
      carrier: target,
      trace,
    });
  }

  /**
   * The tracked objects among some slots, each once.
   *
   * @param slots - The slots, repeats included.
   * @returns The tracked ones.
   */
  #trackedAmong(slots: KRef[]): KRef[] {
    return [...new Set(slots)].filter((slot) =>
      this.#kernelStore.isTracked(slot),
    );
  }

  /**
   * Record the conveyance of each tracked reference a delivery carries.
   *
   * @param options - Options bag.
   * @param options.tracked - The tracked references among its slots, each once.
   * @param options.sender - Who sent them.
   * @param options.to - Who receives them.
   * @param options.via - What carries them.
   * @param options.carrier - The target or promise carrying them.
   * @param options.trace - The trace the delivery is on, if any.
   */
  #recordConveyances({
    tracked,
    sender,
    to,
    via,
    carrier,
    trace,
  }: {
    tracked: KRef[];
    sender: Sender;
    to: EndpointId | 'kernel';
    via: 'message' | 'notify';
    carrier: KRef;
    trace: TraceContext | undefined;
  }): void {
    // Asked again: a syscall in the delivery can have untracked one since.
    for (const slot of tracked.filter((kref) =>
      this.#kernelStore.isTracked(kref),
    )) {
      this.#kernelStore.recordConveyance({
        kref: slot,
        sender,
        to,
        via,
        carrier,
        trace,
      });
    }
  }

  /**
   * Which of some tracked objects a remote is about to hold for the first
   * time. Asked before they are translated, which is what gives the remote
   * its reference to them.
   *
   * @param endpointId - The endpoint they are going to.
   * @param tracked - The tracked objects.
   * @returns Those the remote has no reference to; none for a vat.
   */
  #firstExports(endpointId: EndpointId, tracked: KRef[]): KRef[] {
    return isRemoteId(endpointId)
      ? tracked.filter(
          (kref) =>
            this.#kernelStore.krefToEref(endpointId, kref) === undefined,
        )
      : [];
  }

  /**
   * The segments to send with the objects a remote is about to hold for the
   * first time, by the reference each is going under.
   *
   * @param endpointId - The remote.
   * @param firstExports - The objects, already translated for it.
   * @param holder - The endpoint sending them.
   * @returns The segments, or undefined if there are none to send.
   */
  async #segmentsFor(
    endpointId: EndpointId,
    firstExports: KRef[],
    holder: Sender,
  ): Promise<Record<ERef, Segment[]> | undefined> {
    if (firstExports.length === 0) {
      return undefined;
    }
    const segments: Record<ERef, Segment[]> = {};
    for (const kref of firstExports) {
      const ref = this.#kernelStore.translateRefKtoE(endpointId, kref, false);
      segments[ref] = await this.#segmentIssuer.issue({ kref, ref, holder });
    }
    return segments;
  }

  /**
   * Delivers a message to a kernel service object.
   *
   * @param target - The kernel reference of the target service object.
   * @param message - The message to deliver to the service.
   * @param provenance - Who sent it, and from which crank.
   * @returns The crank result, whose `afterCommit` calls the service.
   */
  #deliverKernelServiceMessage(
    target: KRef,
    message: KernelMessage,
    provenance: { sender: Sender; cause: Cause; trace?: TraceContext },
  ): CrankResult {
    const afterCommit = this.#invokeKernelService(target, message, provenance);
    return { didDelivery: 'kernel', ...(afterCommit && { afterCommit }) };
  }

  /**
   * Look up an endpoint for a delivery that has nobody to report to — a notify,
   * a GC action, a reap.
   *
   * An endpoint can be named by persisted state without being live. A
   * terminated vat's c-lists outlive it until `cleanupTerminatedVat` reaches
   * them, one vat per crank, and a reap scheduled for it outlives even that.
   * Throwing here escapes the crank and kills the run loop, and the rollback
   * puts the item back, so the next boot dies on it too.
   *
   * @param endpointId - The endpoint the item is addressed to.
   * @param what - What was being delivered, for the log.
   * @param options - Options bag.
   * @param options.discardable - Whether the delivery loses nothing by being
   * dropped, and so may skip a remote with no handle.
   * @returns The endpoint's handle, or undefined if it is not running.
   */
  #lookupEndpoint(
    endpointId: EndpointId,
    what: string,
    { discardable = false }: { discardable?: boolean } = {},
  ): EndpointHandle | undefined {
    try {
      return this.#getEndpoint(endpointId);
    } catch (error) {
      // A restart and a termination each happen inside a crank of their own,
      // so no crank sees a vat between workers. A vat with no handle has
      // ended, is waiting on the termination its channel's loss queued, or was
      // stranded by a retirement that did not complete.
      //
      // Every remote the store has holds a handle from boot, so one without is
      // missing its record, and only a delivery with nothing to lose may skip
      // it.
      const skippable =
        error instanceof VatNotFoundError ||
        (discardable && isRemoteId(endpointId));
      if (!skippable) {
        throw error;
      }
      // Above the per-delivery trace channel: a delivery dropped on the floor
      // is the only trace of an endpoint that has quietly stopped listening.
      this.#logger?.warn(
        `Skipped ${what} for ${endpointId}, which is not running:`,
        error,
      );
      return undefined;
    }
  }

  /**
   * Deliver a 'notify' run queue item.
   *
   * @param item - The notify item to deliver.
   * @returns The crank outcome.
   */
  async #deliverNotify(item: RunQueueItemNotify): Promise<CrankResult> {
    const { endpointId, kpid } = item;
    const { context, isPromise } = parseRef(kpid);
    assert(
      context === 'kernel' && isPromise,
      `${kpid} is not a kernel promise`,
    );
    this.#logCrank(`deliver ${endpointId} notify ${endpointId} ${kpid}`);
    const promise = this.#kernelStore.getKernelPromise(kpid);
    const { state, value } = promise;
    assert(value, `no value for promise ${kpid}`);
    if (state === 'unresolved') {
      Fail`notification on unresolved promise ${kpid}`;
    }
    // Release the queued notification's reference up front, so the paths that
    // decide there is nothing to deliver don't leak it.
    this.#kernelStore.decrementRefCount(kpid, 'deliver|notify');
    if (!this.#kernelStore.krefToEref(endpointId, kpid)) {
      // no c-list entry, already done
      return { didDelivery: endpointId };
    }
    const targets = this.#kernelStore.getKpidsToRetire(kpid, value);
    if (targets.length === 0) {
      // no kpids to retire, already done
      return { didDelivery: endpointId };
    }
    // Before the translations below, which import if needed: minting c-list
    // entries for an endpoint that will never be told writes rows only that
    // endpoint could release.
    const endpoint = this.#lookupEndpoint(endpointId, `notify of ${kpid}`);
    if (!endpoint) {
      return { didDelivery: endpointId };
    }
    const resolutions: VatOneResolution[] = [];
    const traces: Record<ERef, TraceContext> = {};
    let segments: Record<ERef, Segment[]> | undefined;
    // The trace the endpoint's response inherits, where a batch carries
    // several: the first.
    let trace: TraceContext | undefined;
    let sender: Sender = 'kernel';
    // Written once the notify is delivered: a remote's failure, which the
    // crank survives, leaves no record of a notification it never took.
    const records: (() => void)[] = [];
    for (const toResolve of targets) {
      const tPromise = this.#kernelStore.getKernelPromise(toResolve);
      if (tPromise.state === 'unresolved') {
        Fail`target promise ${toResolve} is unresolved`;
      }
      if (!tPromise.value) {
        throw Fail`target promise ${toResolve} has no value`;
      }
      // Per promise: a notify can carry several, each settled by someone.
      sender = tPromise.resolver ?? 'kernel';
      trace ??= tPromise.trace;
      this.#kernelStore.setCurrentDelivery({
        via: 'notify',
        sender,
        ...(tPromise.trace === undefined ? {} : { trace: tPromise.trace }),
      });
      const resolvedBy = sender;
      const settled = tPromise.value;
      const trackedSlots = this.#trackedAmong(settled.slots);
      records.push(() => {
        if (tPromise.trace !== undefined) {
          this.#kernelStore.recordResolution({
            kpid: toResolve,
            endpoint: endpointId,
            sender: resolvedBy,
            rejected: tPromise.state === 'rejected',
            slots: [...new Set(settled.slots)],
            trace: tPromise.trace,
          });
        }
        this.#recordConveyances({
          tracked: trackedSlots,
          sender: resolvedBy,
          to: endpointId,
          via: 'notify',
          carrier: toResolve,
          trace: tPromise.trace,
        });
      });
      const firstExports = this.#firstExports(endpointId, trackedSlots);
      const eref = this.#kernelStore.translateRefKtoE(
        endpointId,
        toResolve,
        true,
      );
      if (tPromise.trace !== undefined) {
        traces[eref] = tPromise.trace;
      }
      resolutions.push([
        eref,
        tPromise.state === 'rejected',
        this.#kernelStore.translateCapDataKtoE(endpointId, tPromise.value),
      ]);
      const issued = await this.#segmentsFor(endpointId, firstExports, sender);
      if (issued !== undefined) {
        segments = { ...segments, ...issued };
      }
    }
    this.#kernelStore.setCurrentDelivery({
      via: 'notify',
      sender,
      ...(trace === undefined ? {} : { trace }),
    });
    // TODO(#1006 follow-up): SwingSet also tears down the c-list entry for each
    // promise in the batch here, since the endpoint can never refer to a
    // settled promise by that eref again. Left alone for now because the
    // debug UI discovers exported ocap URLs by scanning these entries.
    return await this.#deliverOrDrop({
      endpointId,
      what: `notify of ${kpid}`,
      deliver: async () => {
        // A vat's syscalls during the notify can write records, which must
        // follow the notify's own; a failed delivery to a vat rolls them all
        // back. A remote writes none, and one it fails to take leaves none.
        const recordFirst = isVatId(endpointId);
        const write = (): void => {
          for (const record of records) {
            record();
          }
        };
        if (recordFirst) {
          write();
        }
        const result = await endpoint.deliverNotify(resolutions, {
          ...(Object.keys(traces).length === 0 ? {} : { traces }),
          ...(segments === undefined ? {} : { segments }),
        });
        if (!recordFirst) {
          write();
        }
        return result;
      },
    });
  }

  /**
   * Deliver a Garbage Collection action run queue item.
   *
   * @param item - The dropExports | retireExports | retireImports item to deliver.
   * @returns The crank outcome.
   */
  async #deliverGCAction(item: RunQueueItemGCAction): Promise<CrankResult> {
    const { type, endpointId, krefs } = item;
    this.#logCrank(`deliver ${endpointId} ${type} ${JSON.stringify(krefs)}`);
    const endpoint = this.#lookupEndpoint(endpointId, type);
    // Only a skipped vat gets here without a handle. One the store does not
    // call terminated has been cleaned up whole, possibly by
    // `nextTerminatedVatCleanup` earlier in this crank, or is still persisted.
    // That one keeps its c-list as the vat last saw it, since a restart would
    // bring up an incarnation still holding those erefs.
    if (!endpoint && !this.#kernelStore.isVatTerminated(endpointId as VatId)) {
      return { didDelivery: endpointId };
    }
    const erefs = this.#kernelStore.krefsToErefs(endpointId, krefs);
    // Telling an endpoint to let go is also the kernel letting go. Otherwise a
    // dropped export stays flagged reachable, so the same action gets derived
    // again, and retired entries outlive the objects they name. For a terminated
    // vat that is skipped, this does now what `cleanupTerminatedVat` would do
    // later.
    krefs.forEach((kref, index) => {
      if (type === 'dropExports') {
        this.#kernelStore.clearReachableFlag(endpointId, kref);
      } else {
        this.#kernelStore.deleteCListEntry(
          endpointId,
          kref,
          erefs[index] as ERef,
        );
        if (type === 'retireExports') {
          // Retiring an export is the owner giving up the last name it has for
          // the object.
          this.#kernelStore.orphanKernelObject(kref, endpointId);
        }
      }
    });
    if (!endpoint) {
      return { didDelivery: endpointId };
    }
    // A remote reads an rref in its own frame, so flip it as `translateRefKtoE`
    // does for every other delivery.
    const delivered = isRemoteId(endpointId)
      ? erefs.map((eref) => this.#kernelStore.invertRRef(eref as RRef))
      : erefs;
    return await this.#deliverOrDrop({
      endpointId,
      what: type,
      deliver: async () => endpoint[GC_DELIVERY[type]](delivered),
    });
  }

  /**
   * Take delivery of a message from a remote peer, in a crank of its own.
   *
   * The remote can be gone by the time its turn comes: the message was
   * accepted while it was live and the queue outlives it. Throwing here would
   * escape the crank and kill the run loop, so the message is dropped, except
   * on a store fault.
   *
   * @param item - The inbound message.
   * @returns The crank outcome.
   */
  async #deliverRemoteInbound(
    item: RunQueueItemRemoteInbound,
  ): Promise<CrankResult> {
    const { remoteId, peerId, seq, message } = item;
    const remote = this.#lookupEndpoint(remoteId, 'an inbound message', {
      discardable: true,
    }) as RemoteEndpointHandle | undefined;
    if (!remote) {
      return { didDelivery: remoteId };
    }
    // The remote ID has gone to another peer since, as after a reset (#1208).
    // Delivered, the message would be read against that peer's c-list and
    // answered to it.
    if (remote.peerId !== peerId) {
      this.#logger?.warn(
        `Dropped inbound message seq=${seq} from peer ${peerId}: ${remoteId} is now another peer's`,
      );
      return { didDelivery: remoteId };
    }
    this.#kernelStore.setCurrentDelivery({ via: 'ocap-url' });
    try {
      return await remote.deliverInbound(message);
    } catch (error) {
      // What a peer sends can fail here: an unknown method, a reference that
      // does not resolve, a reply to a redemption that has timed out. None of
      // it is the kernel's to die of, but a store fault is.
      if (isStoreFault(error)) {
        throw error;
      }
      this.#logger?.error(
        `Discarded inbound message seq=${seq} from ${remoteId}, which could not be delivered:`,
        error,
      );
      return { didDelivery: remoteId, abort: true };
    }
  }

  /**
   * Deliver a 'bringOutYourDead' run queue item.
   *
   * @param item - The bringOutYourDead item to deliver.
   * @returns The crank outcome.
   */
  async #deliverBringOutYourDead(
    item: RunQueueItemBringOutYourDead,
  ): Promise<CrankResult | undefined> {
    const { endpointId } = item;
    this.#logCrank(`deliver ${endpointId} bringOutYourDead`);
    const endpoint = this.#lookupEndpoint(endpointId, 'bringOutYourDead', {
      // A reap is a hint, so dropping one loses nothing.
      discardable: true,
    });
    if (!endpoint) {
      return { didDelivery: endpointId };
    }
    return await this.#deliverOrDrop({
      endpointId,
      what: 'bringOutYourDead',
      deliver: async () => endpoint.deliverBringOutYourDead(),
    });
  }

  /**
   * Make a delivery that has nobody to report to, and drop one a remote's
   * handle throws on, unless it is a store fault.
   *
   * @param options - Options bag.
   * @param options.endpointId - The endpoint the delivery is addressed to.
   * @param options.what - What is being delivered, for the log.
   * @param options.deliver - Makes the delivery.
   * @returns The crank outcome.
   */
  async #deliverOrDrop({
    endpointId,
    what,
    deliver,
  }: {
    endpointId: EndpointId;
    what: string;
    deliver: () => Promise<CrankResult>;
  }): Promise<CrankResult> {
    try {
      return await this.#deliverUnlessLost(endpointId, deliver);
    } catch (error) {
      if (!isRemoteId(endpointId) || isStoreFault(error)) {
        throw error;
      }
      this.#logger?.error(
        `Dropped ${what} for ${endpointId}, which could not be delivered:`,
        error,
      );
      return harden({ didDelivery: endpointId });
    }
  }

  /**
   * Make a delivery, and if its vat is lost while it is in flight, roll the
   * delivery back and terminate the vat in the same crank. After the rollback
   * nothing the vat did in the delivery takes effect, and a kernel caller
   * awaiting the result of the message it was handling is told why the vat
   * ended.
   *
   * A vat retired during the delivery is the exception: the crank commits,
   * with whatever the vat sent before it was retired.
   *
   * @param endpointId - The endpoint the delivery is addressed to.
   * @param deliver - Makes the delivery.
   * @returns The crank outcome.
   */
  async #deliverUnlessLost(
    endpointId: EndpointId,
    deliver: () => Promise<CrankResult>,
  ): Promise<CrankResult> {
    try {
      return await deliver();
    } catch (error) {
      // A vat whose channel dies mid-delivery has its pending commands
      // rejected and its handle taken in one step, so a vat with no handle by
      // now is what tells that apart from a kernel fault.
      if (
        isStoreFault(error) ||
        !isVatId(endpointId) ||
        this.#isVatRunning(endpointId)
      ) {
        throw error;
      }
      if (!this.#kernelStore.isVatActive(endpointId)) {
        // Defensive: nothing outside the run loop retires a vat mid-delivery,
        // but a rollback here would undo such a retirement.
        return harden({ didDelivery: endpointId });
      }
      this.#logger?.warn(
        `Rolled back a delivery to ${endpointId}, which was lost during it:`,
        error,
      );
      return harden({
        didDelivery: endpointId,
        abort: true,
        terminate: {
          vatId: endpointId,
          reject: true,
          info: makeLostVatReason(
            endpointId,
            error instanceof Error ? error : new Error(String(error)),
          ),
        },
      });
    }
  }

  /**
   * Whether a vat still has a handle.
   *
   * @param vatId - The vat.
   * @returns False if the vat has none.
   */
  #isVatRunning(vatId: VatId): boolean {
    try {
      this.#getEndpoint(vatId);
      return true;
    } catch (error) {
      if (error instanceof VatNotFoundError) {
        return false;
      }
      throw error;
    }
  }
}
