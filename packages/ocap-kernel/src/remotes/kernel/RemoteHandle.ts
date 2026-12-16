import type { VatOneResolution } from '@agoric/swingset-liveslots';
import type { CapData } from '@endo/marshal';
import { makePromiseKit } from '@endo/promise-kit';
import {
  isTerminalSendError,
  PeerRestartedError,
} from '@consensys/kernel-errors';
import { Logger } from '@consensys/logger';
import { is } from '@metamask/superstruct';

import { verifySegments } from '../../accountability/segments.ts';
import type { Segment } from '../../accountability/segments.ts';
import { TraceContextStruct } from '../../accountability/types.ts';
import type { TraceContext } from '../../accountability/types.ts';
import {
  performDropImports,
  performRetireImports,
  performExportCleanup,
} from '../../garbage-collection/gc-handlers.ts';
import type { KernelQueue } from '../../KernelQueue.ts';
import type { KernelStore } from '../../store/index.ts';
import type {
  RemoteId,
  ERef,
  KRef,
  RemoteEndpointHandle,
  EndpointMessage,
  KernelOneResolution,
  CrankResult,
  DeliveryEnvelope,
  NotifyEnvelope,
} from '../../types.ts';
import { insistERef, isRRef } from '../../types.ts';
import type { RemoteComms } from '../types.ts';

/** How long to wait for ACK before retransmitting (ms). */
const ACK_TIMEOUT_MS = 10_000;

/** How long to wait before sending a standalone ACK if no outgoing traffic (ms). */
const DELAYED_ACK_MS = 50;

/** Maximum retransmission attempts before giving up. */
const MAX_RETRIES = 3;

/** Unacknowledged messages at which a send or a URL redemption is refused. */
const MAX_PENDING_MESSAGES = 200;

type RemoteHandleConstructorProps = {
  remoteId: RemoteId;
  peerId: string;
  kernelStore: KernelStore;
  kernelQueue: KernelQueue;
  remoteComms?: RemoteComms | undefined;
  locationHints?: string[] | undefined;
  logger?: Logger | undefined;
  onGiveUp?: ((peerId: string) => void) | undefined;
  ackTimeoutMs?: number | undefined;
};

type MessageDelivery = ['message', ERef, EndpointMessage];
type NotifyDelivery = ['notify', VatOneResolution[]];
type DropExportsDelivery = ['dropExports', ERef[]];
type RetireExportsDelivery = ['retireExports', ERef[]];
type RetireImportsDelivery = ['retireImports', ERef[]];
type BringOutYourDeadDelivery = ['bringOutYourDead'];

type DeliveryParams =
  | MessageDelivery
  | NotifyDelivery
  | DropExportsDelivery
  | RetireExportsDelivery
  | RetireImportsDelivery
  | BringOutYourDeadDelivery;

type Delivery = {
  method: 'deliver';
  params: DeliveryParams;
  /** The trace the delivery is on, if any; a peer that has no use for it ignores it. */
  trace?: TraceContext;
  /**
   * The chain of custody of each tracked object the delivery carries to the
   * peer for the first time, by the object's ref in the peer's frame.
   */
  segments?: Record<ERef, Segment[]>;
};

type RedeemURLRequest = {
  method: 'redeemURL';
  params: [string, string];
};

type RedeemURLReply = {
  method: 'redeemURLReply';
  params: [boolean, string, string];
};

export type RemoteMessageBase = Delivery | RedeemURLRequest | RedeemURLReply;

type DeferredRedeemURLRequest =
  | { type: 'redeemURL'; replyKey: string; ref: ERef }
  | { type: 'redeemURL'; replyKey: string; error: string };

type DeferredRedeemURLReply =
  | { type: 'redeemURLReply'; replyKey: string; ref: KRef }
  | { type: 'redeemURLReply'; replyKey: string; error: string };

type DeferredCompletion = DeferredRedeemURLRequest | DeferredRedeemURLReply;

/** An outgoing message written to the store but not yet sent. */
type PersistedCommand = {
  seq: number;
  messageString: string;
  wasEmpty: boolean;
};

/** The span of outgoing sequence numbers awaiting acknowledgement. */
type SeqWindow = {
  startSeq: number;
  nextSendSeq: number;
};

/**
 * Whether a sequence window holds anything.
 *
 * @param window - The window to measure.
 * @returns True if it holds at least one unacknowledged message.
 */
function hasPending(window: SeqWindow): boolean {
  return window.nextSendSeq > 0 && window.startSeq <= window.nextSendSeq;
}

/**
 * How many messages a sequence window holds.
 *
 * @param window - The window to measure.
 * @returns The count of unacknowledged messages.
 */
function countPending(window: SeqWindow): number {
  return hasPending(window) ? window.nextSendSeq - window.startSeq + 1 : 0;
}

/**
 * Whether a send failed because the peer restarted. Not a reason to give up:
 * the crank that records the restart empties this remote's queue and rejects
 * its promises as `PEER_RESTARTED`, and a give-up would abandon the queue and
 * reject the redemptions outside that crank. Unless a restart holds the
 * remote, the ACK timer stays armed, so a restart the kernel never learns of
 * still ends in a give-up.
 *
 * @param error - What the send threw.
 * @returns True if the peer restarted.
 */
function isPeerRestart(error: unknown): boolean {
  return error instanceof Error && error.name === PeerRestartedError.name;
}

type RemoteCommand = {
  seq: number;
  ack?: number;
} & RemoteMessageBase;

type NotifyBatch = {
  batch: VatOneResolution[];
  trace: TraceContext | undefined;
  segments: Record<ERef, Segment[]> | undefined;
};

/**
 * Split a notify's resolutions into runs on one trace and hop each, in
 * order, since a peer takes a command's trace for every resolution the
 * command carries. Each object's segments go with the first run that
 * carries the object.
 *
 * @param resolutions - The resolutions.
 * @param traces - The trace each settled promise on one is on, by eref.
 * @param segments - The segments of each object carried for the first time,
 * by eref.
 * @returns The runs, with the trace each is on; one empty run for no
 * resolutions.
 */
function batchByTrace(
  resolutions: VatOneResolution[],
  traces: Record<ERef, TraceContext>,
  segments: Record<ERef, Segment[]>,
): NotifyBatch[] {
  const batches: NotifyBatch[] = [];
  const unsent = new Map(Object.entries(segments));
  for (const resolution of resolutions) {
    const [rpid, , data] = resolution;
    const trace = traces[rpid as ERef];
    const last = batches.at(-1);
    const batch =
      last !== undefined &&
      last.trace?.id === trace?.id &&
      last.trace?.hop === trace?.hop
        ? last
        : { batch: [], trace, segments: undefined };
    if (batch !== last) {
      batches.push(batch);
    }
    batch.batch.push(resolution);
    for (const slot of (data as CapData<ERef>).slots) {
      const carried = unsent.get(slot);
      if (carried !== undefined) {
        unsent.delete(slot);
        batch.segments = { ...batch.segments, [slot]: carried };
      }
    }
  }
  return batches.length === 0
    ? [{ batch: [], trace: undefined, segments: undefined }]
    : batches;
}

/**
 * Handles communication with a remote kernel endpoint over the network.
 */
export class RemoteHandle implements RemoteEndpointHandle {
  /** The ID of the remote connection this is the RemoteHandle for. */
  readonly remoteId: RemoteId;

  /** The peer ID of the remote kernel this is connected to. */
  readonly #peerId: string;

  /** Storage holding the kernel's persistent state. */
  readonly #kernelStore: KernelStore;

  /** The kernel's queue */
  readonly #kernelQueue: KernelQueue;

  /**
   * Connectivity to the network. A handle restored at boot has none until
   * {@link attachTransport}, and until then sends nothing and arms no ACK
   * timer, so it never gives up on the peer.
   */
  #remoteComms: RemoteComms | undefined;

  /** Possible contact points for reaching the remote peer. */
  readonly #locationHints: string[];

  /** Flag that location hints need to be sent to remote comms object. */
  #needsHinting: boolean = true;

  /**
   * Flag indicating the current BOYD was triggered by an incoming remote
   * request. When set, deliverBringOutYourDead will skip sending BOYD back
   * to the remote, preventing infinite ping-pong.
   */
  #remoteGcRequested: boolean = false;

  /** Pending URL redemption requests that have not yet been responded to. */
  readonly #pendingRedemptions: Map<
    string,
    [(ref: KRef) => void, (problem: string | Error) => void]
  > = new Map();

  /** Generation counter for keys to match URL redemption replies to requests. */
  #redemptionCounter: number = 1;

  /** Crank result object to reuse (since it's always the same). */
  readonly #myCrankResult: CrankResult;

  /** Logger for diagnostic output. */
  readonly #logger: Logger;

  // --- Sequence/ACK tracking state ---

  /**
   * Next sequence number to assign to outgoing messages. A copy of the store's
   * counter that lags it until {@link #putOnTheWire} catches it up.
   */
  #nextSendSeq: number = 0;

  /** Highest sequence number received from remote (for piggyback ACK). */
  #highestReceivedSeq: number = 0;

  /** Sequence number of first message in pending queue. */
  #startSeq: number = 0;

  /**
   * Messages written down but not yet handed to the transport. A delivery waits
   * here for its crank to commit, and anything numbered above it waits with it.
   */
  readonly #awaitingTransmit: Map<number, PersistedCommand> = new Map();

  /**
   * Highest sequence number this incarnation has handed to the transport. A
   * restart leaves it at the start of the pending queue, not its end: nothing
   * inherited has been handed over here.
   */
  #lastTransmittedSeq: number = 0;

  /**
   * The sends already on their way, which the next one waits behind.
   *
   * `sendRemoteMessage` reaches the wire by more than one route: the call that
   * finds no channel dials and shakes hands, while one arriving a moment later
   * finds that channel registered and writes straight away, overtaking it. Two
   * sends left to run concurrently therefore arrive in either order, and the
   * peer buffers no gaps — which would undo the ordering
   * {@link #flushTransmitQueue} exists to impose, most readily just after a
   * restart, when the queue is long and the channel is cold.
   */
  #outboundChain: Promise<void> = Promise.resolve();

  /**
   * Which run of the pending queue the sends on {@link #outboundChain} belong
   * to. A peer restart and a give-up each retire the whole queue, and a send
   * still waiting its turn behind a slow one must not write afterwards. The
   * sequence number cannot say as much by itself: a restart numbers from 1
   * again, so the number a stale send carries may by then belong to a real
   * message of the incarnation that replaced it.
   */
  #outboundQueueId: number = 0;

  /**
   * Set while a restart of the peer waits for the crank that records it.
   * Everything this handle would send meanwhile belongs to the incarnation
   * that has ended, and a handshake that finishes after the commit would let
   * it through to the one that replaced it.
   */
  #heldForRestart: boolean = false;

  /** Retry count for pending messages (reset on ACK). */
  #retryCount: number = 0;

  /** Timer handle for ACK timeout (retransmission). */
  #ackTimeoutHandle: ReturnType<typeof setTimeout> | undefined;

  /** Timer handle for delayed ACK (standalone ACK when no outgoing traffic). */
  #delayedAckHandle: ReturnType<typeof setTimeout> | undefined;

  /**
   * A give-up waits for its crank, which abandons every message written down
   * by then, so none of them goes on the wire meanwhile.
   */
  #givingUp: boolean = false;

  /** Whether the crank that writes acknowledgements down is already queued. */
  #ackWriteQueued: boolean = false;

  /** Callback invoked when we give up on this remote (for promise rejection). */
  readonly #onGiveUp: ((peerId: string) => void) | undefined;

  /** How long to wait for ACK before retransmitting (ms). Defaults to ACK_TIMEOUT_MS. */
  #ackTimeoutMs: number;

  /**
   * Construct a new RemoteHandle instance.
   *
   * @param params - Named constructor parameters.
   * @param params.remoteId - Our remote ID.
   * @param params.peerId - The libp2p peer ID for the remote end.
   * @param params.kernelStore - The kernel's persistent state store.
   * @param params.kernelQueue - The kernel's queue.
   * @param params.remoteComms - Remote comms object to access the network, if
   * it is up yet.
   * @param params.locationHints - Possible contact points to reach the other end.
   * @param params.logger - Optional logger for diagnostic output.
   * @param params.onGiveUp - Optional callback when we give up on this remote,
   * called inside the crank that gives up.
   * @param params.ackTimeoutMs - Optional ACK timeout in ms. Defaults to ACK_TIMEOUT_MS.
   */
  // oxlint-disable-next-line ocap/no-restricted-syntax
  private constructor({
    remoteId,
    peerId,
    kernelStore,
    kernelQueue,
    remoteComms,
    locationHints,
    logger,
    onGiveUp,
    ackTimeoutMs,
  }: RemoteHandleConstructorProps) {
    this.remoteId = remoteId;
    this.#peerId = peerId;
    this.#kernelStore = kernelStore;
    this.#kernelQueue = kernelQueue;
    this.#remoteComms = remoteComms;
    this.#locationHints = locationHints ?? [];
    this.#myCrankResult = { didDelivery: remoteId };
    this.#logger = logger ?? new Logger(`RemoteHandle:${peerId.slice(0, 8)}`);
    this.#onGiveUp = onGiveUp;
    this.#ackTimeoutMs = ackTimeoutMs ?? ACK_TIMEOUT_MS;
  }

  /**
   * Construct a new RemoteHandle instance.
   *
   * @param params - Named constructor parameters.
   * @param params.remoteId - Our remote ID.
   * @param params.peerId - The libp2p peer ID for the remote end.
   * @param params.kernelStore - The kernel's persistent state store.
   * @param params.kernelQueue - The kernel's queue.
   * @param params.remoteComms - Remote comms object to access the network, if
   * it is up yet.
   * @param params.logger - Optional logger for error and diagnostic output.
   * @param params.onGiveUp - Optional callback invoked when we give up on this remote.
   *
   * @returns the new RemoteHandle instance.
   */
  static make(params: RemoteHandleConstructorProps): RemoteHandle {
    const remote = new RemoteHandle(params);
    remote.#restorePersistedState();
    return remote;
  }

  /**
   * The peer ID of the remote kernel this is connected to.
   *
   * @returns The peer ID.
   */
  get peerId(): string {
    return this.#peerId;
  }

  /**
   * The transport, for the paths that only run once there is one.
   *
   * @returns The remote comms object.
   */
  get #transport(): RemoteComms {
    if (this.#remoteComms === undefined) {
      throw Error(`${this.remoteId} has no transport`);
    }
    return this.#remoteComms;
  }

  /**
   * Give a handle restored at boot the transport `initRemoteComms` brought up,
   * and send what has been queued for the peer.
   *
   * @param options - Options bag.
   * @param options.remoteComms - Remote comms object to access the network.
   * @param options.ackTimeoutMs - Optional ACK timeout in ms. Defaults to
   * ACK_TIMEOUT_MS.
   */
  attachTransport({
    remoteComms,
    ackTimeoutMs,
  }: {
    remoteComms: RemoteComms;
    ackTimeoutMs?: number | undefined;
  }): void {
    this.#remoteComms = remoteComms;
    this.#ackTimeoutMs = ackTimeoutMs ?? ACK_TIMEOUT_MS;
    this.#startAckTimeout();
    this.#flushTransmitQueue();
  }

  /**
   * Restore persisted state from storage on startup.
   */
  #restorePersistedState(): void {
    const seqState = this.#kernelStore.getRemoteSeqState(this.remoteId);

    if (!seqState) {
      // No persisted seq state. Check for crash during first message enqueue:
      // Message may have been written but no seq state persisted yet.
      // First message always has seq 1 (since #nextSendSeq starts at 0, +1 = 1)
      if (this.#kernelStore.getPendingMessage(this.remoteId, 1)) {
        // Found orphan message - recover by setting up state
        this.#startSeq = 1;
        this.#nextSendSeq = 1;
        this.#kernelStore.setRemoteStartSeq(this.remoteId, 1);
        this.#kernelStore.setRemoteNextSendSeq(this.remoteId, 1);
        this.#logger.log(
          `${this.#peerId.slice(0, 8)}:: recovered orphan message at seq 1 from crash during first enqueue`,
        );
        this.#startAckTimeout();
      }
      return;
    }

    // Restore sequence state
    this.#highestReceivedSeq = seqState.highestReceivedSeq;
    this.#startSeq = seqState.startSeq;
    this.#nextSendSeq = seqState.nextSendSeq;

    // Check for crash during enqueue: message written but nextSendSeq not updated
    if (
      this.#kernelStore.getPendingMessage(this.remoteId, this.#nextSendSeq + 1)
    ) {
      this.#nextSendSeq += 1;
      this.#kernelStore.setRemoteNextSendSeq(this.remoteId, this.#nextSendSeq);
    }

    // The queue begins unsent: a crank can commit a message and the kernel die
    // before `afterCommit` hands it over, so the peer may never have seen any
    // of it. {@link #flushTransmitQueue} sends it ahead of whatever is
    // numbered next. Clamped because a store can hold a seq state whose
    // counters are both zero, and a watermark of -1 puts a sequence number
    // nothing can ever have at the head of the queue.
    this.#lastTransmittedSeq = Math.max(this.#startSeq - 1, 0);

    // Clean up orphan messages (seq < startSeq) left behind by crashes during ACK
    const orphansDeleted = this.#kernelStore.cleanupOrphanMessages(
      this.remoteId,
      this.#startSeq,
    );
    if (orphansDeleted > 0) {
      this.#logger.log(
        `${this.#peerId.slice(0, 8)}:: cleaned up ${orphansDeleted} orphan message(s) during recovery`,
      );
    }

    // If we have pending messages after recovery, start ACK timeout for retransmission
    if (this.#hasPendingMessages()) {
      this.#logger.log(
        `${this.#peerId.slice(0, 8)}:: restored ${this.#getPendingCount()} pending messages from persistence`,
      );
      this.#startAckTimeout();
    }
  }

  // --- Sequence/ACK management methods ---

  /**
   * Check if there are pending messages awaiting ACK.
   *
   * @returns True if there are pending messages.
   */
  #hasPendingMessages(): boolean {
    return hasPending(this.#seqWindow);
  }

  /**
   * Get the number of pending messages awaiting ACK.
   *
   * @returns The count of pending messages.
   */
  #getPendingCount(): number {
    return countPending(this.#seqWindow);
  }

  /**
   * The sequence window as this handle holds it in memory.
   *
   * @returns The in-memory window.
   */
  get #seqWindow(): SeqWindow {
    return { startSeq: this.#startSeq, nextSendSeq: this.#nextSendSeq };
  }

  /**
   * The sequence window as the store holds it, which is the one a crank
   * rollback restores.
   *
   * @returns The persisted window.
   */
  get #storedSeqWindow(): SeqWindow {
    const stored = this.#kernelStore.getRemoteSeqState(this.remoteId);
    return {
      startSeq: stored?.startSeq ?? 0,
      nextSendSeq: stored?.nextSendSeq ?? 0,
    };
  }

  /**
   * The window the next outgoing message is numbered from: the store's, which
   * a crank rollback restores, unless memory has gone further. Memory is ahead
   * only where a rollback took back a message the peer already had, and the
   * peer's view is the one that cannot be revised, so that number is never
   * handed out a second time.
   *
   * @returns The window to number from.
   */
  get #sendWindow(): SeqWindow {
    const stored = this.#storedSeqWindow;
    return this.#nextSendSeq > stored.nextSendSeq ? this.#seqWindow : stored;
  }

  /**
   * Get the current ACK value (highest received sequence number).
   *
   * @returns The ACK value, or undefined if no messages received yet.
   */
  #getAckValue(): number | undefined {
    return this.#highestReceivedSeq > 0 ? this.#highestReceivedSeq : undefined;
  }

  /**
   * Process an incoming ACK (cumulative - acknowledges all messages up to ackSeq).
   * Moves memory only: the crank open when an ACK arrives is not its own.
   *
   * Measures the queue from memory, unlike {@link #rejectAllPending}, and must
   * keep doing so: memory stops at what has actually been sent, so a peer
   * cannot retire a message still awaiting its crank's commit, which
   * {@link #flushTransmitQueue} would then step over rather than send.
   *
   * @param ackSeq - The highest sequence number being acknowledged.
   */
  #handleAck(ackSeq: number): void {
    const originalStartSeq = this.#startSeq;

    while (this.#startSeq <= ackSeq && this.#hasPendingMessages()) {
      this.#logger.log(
        `${this.#peerId.slice(0, 8)}:: message ${this.#startSeq} acknowledged`,
      );
      this.#startSeq += 1;
    }

    if (this.#startSeq !== originalStartSeq) {
      // Reset retry count when messages are acknowledged
      this.#retryCount = 0;
      this.#queueAckWrite();
    }

    // Restart or clear ACK timeout based on remaining pending messages
    this.#startAckTimeout();
  }

  /**
   * Write what the peer has acknowledged in a crank of its own, one for
   * however many ACKs arrive before it runs. A kernel that is stopping
   * refuses it, and the next start resends messages the peer drops as
   * duplicates.
   */
  #queueAckWrite(): void {
    if (this.#ackWriteQueued) {
      return;
    }
    this.#ackWriteQueued = true;
    this.#kernelQueue
      .enqueueInbox('record an acknowledgement', () => {
        this.#ackWriteQueued = false;
        this.#persistAcknowledged();
        return { value: undefined };
      })
      .catch((error: unknown) => {
        this.#ackWriteQueued = false;
        this.#logger.log(
          `${this.#peerId.slice(0, 8)}:: did not record an acknowledgement:`,
          error,
        );
      });
  }

  /**
   * Bring the store's queue up to what memory knows the peer has
   * acknowledged, from inside a crank. It catches up from the store's start
   * rather than memory's, since a crank that rolls back restores the store's.
   */
  #persistAcknowledged(): void {
    const stored = this.#storedSeqWindow;
    if (!hasPending(stored) || stored.startSeq >= this.#startSeq) {
      return;
    }
    // Crash-safe dequeue: persist updated startSeq first, then delete messages
    // On crash recovery, orphan entries (seq < startSeq) will be cleaned lazily
    this.#kernelStore.setRemoteStartSeq(this.remoteId, this.#startSeq);
    // Memory's start passes the store's end where a rollback took back a
    // message the peer went on to acknowledge. Moved with it, as
    // `#rejectAllPending` moves both, or after a restart the next message is
    // numbered below the start and is never sent.
    if (stored.nextSendSeq < this.#startSeq - 1) {
      this.#kernelStore.setRemoteNextSendSeq(this.remoteId, this.#startSeq - 1);
    }
    const lastAcked = Math.min(this.#startSeq - 1, stored.nextSendSeq);
    for (let seq = stored.startSeq; seq <= lastAcked; seq += 1) {
      this.#kernelStore.deletePendingMessage(this.remoteId, seq);
    }
  }

  /**
   * Start or restart the ACK timeout. If there are pending messages and a
   * transport to send them on, starts a timer. Otherwise clears any existing
   * timer.
   */
  #startAckTimeout(): void {
    this.#clearAckTimeout();
    if (this.#hasPendingMessages() && this.#remoteComms !== undefined) {
      this.#ackTimeoutHandle = setTimeout(() => {
        this.#handleAckTimeout();
      }, this.#ackTimeoutMs);
    }
  }

  /**
   * Clear the ACK timeout timer.
   */
  #clearAckTimeout(): void {
    // Tested against `undefined` rather than for truthiness, to agree with
    // {@link #putOnTheWire}, where the same field decides whether to arm one.
    if (this.#ackTimeoutHandle !== undefined) {
      clearTimeout(this.#ackTimeoutHandle);
      this.#ackTimeoutHandle = undefined;
    }
  }

  /**
   * Handle ACK timeout - either retransmit or give up.
   */
  #handleAckTimeout(): void {
    this.#ackTimeoutHandle = undefined;
    if (!this.#hasPendingMessages() || this.#heldForRestart) {
      return;
    }

    if (this.#retryCount >= MAX_RETRIES) {
      this.#logger.log(
        `${this.#peerId.slice(0, 8)}:: gave up after ${MAX_RETRIES} retries, rejecting ${this.#getPendingCount()} pending messages`,
      );
      this.giveUp(`not acknowledged after ${MAX_RETRIES} retries`);
      return;
    }

    // Retransmit
    this.#retryCount += 1;
    this.#logger.log(
      `${this.#peerId.slice(0, 8)}:: retransmitting ${this.#getPendingCount()} pending messages (attempt ${this.#retryCount + 1})`,
    );
    this.#retransmitPending().catch((error) => {
      // Terminal errors propagate up to here; the loop already aborted, so
      // we don't re-arm the timer (no point retrying against a permanently
      // unreachable peer). The inner handler has given up on the peer.
      this.#logger.error(
        `${this.#peerId.slice(0, 8)}:: retransmission aborted:`,
        error,
      );
    });
  }

  /**
   * Retransmit all pending messages.
   *
   * Awaits each send, so a peer restart the first one runs into stops the
   * rest. Were they to run concurrently, one that found the channel the first
   * had just registered would bypass the outbound handshake's stale-delivery
   * guard and write a pre-restart payload on it. {@link #outboundChain} keeps
   * them apart from a flush running at the same time, for the same reason.
   *
   * Terminal errors (intentional close, network stopped) abort the loop
   * instead of being logged-and-skipped: continuing would just rebuild the
   * queue against a known-unreachable peer and produce identical failures on
   * every retry until MAX_RETRIES is hit.
   */
  async #retransmitPending(): Promise<void> {
    for (let seq = this.#startSeq; seq <= this.#nextSendSeq; seq += 1) {
      const messageString = this.#kernelStore.getPendingMessage(
        this.remoteId,
        seq,
      );
      if (!messageString) {
        continue;
      }
      try {
        await this.#sendInOrder(seq, messageString);
      } catch (error) {
        if (isPeerRestart(error)) {
          break;
        }
        if (isTerminalSendError(error)) {
          this.#logger.log(
            `${this.#peerId.slice(0, 8)}:: aborting retransmit (${(error as Error).message})`,
          );
          this.giveUp((error as Error).message);
          throw error;
        }
        this.#logger.error(
          `${this.#peerId.slice(0, 8)}:: error retransmitting seq=${seq}:`,
          error,
        );
      }
    }
    this.#startAckTimeout();
  }

  /**
   * Hand a message to the transport once everything already on its way has
   * gone, so that the order this handle sends in is the order the peer sees.
   *
   * Waiting puts time between the decision to send and the send, so a message
   * whose queue was retired in between is let go of rather than written.
   *
   * Bounded: every send times out, so a peer that stops reading holds the
   * queue up only for as long as its own write takes to fail, and the failure
   * then empties the queue rather than lengthening it.
   *
   * @param seq - The message's sequence number.
   * @param messageString - The message, as it goes on the wire.
   * @returns A promise for this send alone; the caller handles its failure.
   */
  async #sendInOrder(seq: number, messageString: string): Promise<void> {
    const queue = this.#outboundQueueId;
    const sent = this.#outboundChain.then(async () => {
      if (
        queue !== this.#outboundQueueId ||
        this.#heldForRestart ||
        this.#givingUp
      ) {
        this.#logger.log(
          `${this.#peerId.slice(0, 8)}:: message ${seq} retired before it reached the wire`,
        );
        return undefined;
      }
      return this.#transport.sendRemoteMessage(this.#peerId, messageString);
    });
    // The chain keeps going whatever this send does, or one failure would
    // strand every message behind it. Each caller answers for its own.
    this.#outboundChain = sent.then(
      () => undefined,
      () => undefined,
    );
    return sent;
  }

  /**
   * Discard all pending messages due to delivery failure. Safe no-op when the
   * queue is already empty, rather than writing a `startSeq` over kv state a
   * prior cleanup has reset.
   *
   * Measures the queue from {@link #sendWindow}, as
   * {@link #persistRemoteCommand} numbers from it.
   *
   * @param reason - The reason for failure.
   */
  #rejectAllPending(reason: string): void {
    // Ahead of the early return, where the cost of being wrong is one-sided: a
    // generation too many lets go of a send the peer has acknowledged anyway,
    // one too few puts an abandoned message on the wire.
    this.#outboundQueueId += 1;

    const window = this.#sendWindow;
    const pendingCount = countPending(window);
    if (pendingCount === 0) {
      return;
    }
    for (let i = 0; i < pendingCount; i += 1) {
      this.#logger.warn(
        `Message ${window.startSeq + i} delivery failed: ${reason}`,
      );
    }
    // Both ends of the window move, in memory and in the store, so no later
    // message is numbered below the one this abandons: a queue whose start has
    // outrun its end reads as empty to whatever numbers the next message, and
    // that message is then taken for one already retired.
    this.#startSeq = window.nextSendSeq + 1;
    this.#nextSendSeq = window.nextSendSeq;
    this.#kernelStore.setRemoteNextSendSeq(this.remoteId, window.nextSendSeq);
    this.#kernelStore.setRemoteStartSeq(this.remoteId, this.#startSeq);
    this.#retryCount = 0;
  }

  /**
   * Start the delayed ACK timer. When it fires, a standalone ACK will be sent
   * if no outgoing message has piggybacked the ACK.
   */
  #startDelayedAck(): void {
    this.#clearDelayedAck();
    const ackValue = this.#getAckValue();
    if (ackValue === undefined) {
      return;
    }
    this.#delayedAckHandle = setTimeout(() => {
      this.#delayedAckHandle = undefined;
      this.#sendStandaloneAck();
    }, DELAYED_ACK_MS);
  }

  /**
   * Clear the delayed ACK timer.
   */
  #clearDelayedAck(): void {
    if (this.#delayedAckHandle) {
      clearTimeout(this.#delayedAckHandle);
      this.#delayedAckHandle = undefined;
    }
  }

  /**
   * Send a standalone ACK message (no payload, just acknowledges received messages).
   */
  #sendStandaloneAck(): void {
    const ackValue = this.#getAckValue();
    const remoteComms = this.#remoteComms;
    if (
      ackValue === undefined ||
      this.#heldForRestart ||
      remoteComms === undefined
    ) {
      return;
    }
    const ackMessage = JSON.stringify({ ack: ackValue });
    this.#logger.log(
      `${this.#peerId.slice(0, 8)}:: sending standalone ACK ${ackValue}`,
    );
    remoteComms.sendRemoteMessage(this.#peerId, ackMessage).catch((error) => {
      this.#logger.error('Error sending standalone ACK:', error);
    });
  }

  // --- Message sending ---

  /**
   * Hand a delivery to the peer, as the outcome of the crank making it. The
   * message is written down now, inside that crank's transaction, and sent once
   * it commits: a crank that goes on to fail must not leave the peer holding a
   * message the kernel has rolled back and will never account for again.
   *
   * The in-memory counters read one message behind the store between those two
   * steps, and the run loop awaits in between. What may run in between is
   * another message taking a later number, which {@link #flushTransmitQueue}
   * holds back until this one has gone.
   *
   * @param messageBase - The delivery to make.
   * @param options - Options bag.
   * @param options.exemptFromCapacityLimit - Whether the pending queue's
   * capacity limit does not apply. A notify and a GC delivery are exempt:
   * neither has a sender to tell of a refusal, and the peer is owed both.
   * @returns This handle's crank result, carrying the send.
   */
  #deliverToPeer(
    messageBase: Delivery,
    {
      exemptFromCapacityLimit = false,
    }: { exemptFromCapacityLimit?: boolean } = {},
  ): CrankResult {
    const persisted = this.#persistRemoteCommand(messageBase, {
      exemptFromCapacityLimit,
    });
    return {
      ...this.#myCrankResult,
      afterCommit: async () => this.#transmitRemoteCommand(persisted),
    };
  }

  /**
   * Write an outgoing message down and send it in one step.
   *
   * Still the path for a request that awaits the peer's reply, which cannot
   * wait for a commit to go out. Those remain exposed to the rollback a
   * delivery no longer is; see {@link #deliverToPeer}. Its message may still go
   * out after a delivery whose crank has yet to commit, which costs nothing:
   * the caller awaits the peer's reply, not the send.
   *
   * @param messageBase - The message, before its sequence number and ack.
   */
  async #sendRemoteCommand(
    messageBase: Delivery | RedeemURLRequest | RedeemURLReply,
  ): Promise<void> {
    this.#transmitRemoteCommand(this.#persistRemoteCommand(messageBase));
  }

  /**
   * Write an outgoing message to the store, so that a crash between here and
   * the peer's acknowledgement does not lose it. Separate from transmitting it
   * because a message prepared inside a crank must be persisted in that
   * crank's transaction, while sending it has to wait for the commit.
   *
   * Numbers the message from {@link #sendWindow} and leaves the in-memory
   * counters alone: a rollback takes these writes back but not RAM, and an
   * aborted crank that had moved them would leave the handle counting a
   * message the store no longer has — the next delivery would find the queue
   * non-empty and arm no ACK timeout, so a message that really did go out
   * would never be retransmitted. {@link #putOnTheWire} moves them, once the
   * number is one the peer has.
   *
   * @param messageBase - The message, before its sequence number and ack.
   * @param options - Options bag.
   * @param options.exemptFromCapacityLimit - Whether the pending queue's
   * capacity limit does not apply.
   * @param options.ack - The receipt to piggyback, when this crank is recording
   * one the handle has not caught up to yet.
   * @returns What transmitting it needs.
   */
  #persistRemoteCommand(
    messageBase: Delivery | RedeemURLRequest | RedeemURLReply,
    {
      exemptFromCapacityLimit = false,
      ack = this.#getAckValue(),
    }: { exemptFromCapacityLimit?: boolean; ack?: number | undefined } = {},
  ): PersistedCommand {
    this.#persistAcknowledged();
    const window = this.#sendWindow;

    // Check queue capacity before consuming any resources (seq number, ACK timer).
    if (
      !exemptFromCapacityLimit &&
      countPending(window) >= MAX_PENDING_MESSAGES
    ) {
      throw Error(
        `Message rejected: pending queue at capacity (${MAX_PENDING_MESSAGES})`,
      );
    }

    const wasEmpty = !hasPending(window);

    // Build full message with seq and optional piggyback ack
    const seq = window.nextSendSeq + 1;
    const remoteCommand: RemoteCommand =
      ack === undefined
        ? { seq, ...messageBase }
        : { seq, ack, ...messageBase };
    const messageString = JSON.stringify(remoteCommand);

    // Crash-safe enqueue order:
    // 1. Persist message first
    // 2. If first message, persist startSeq (so recovery knows where queue begins)
    // 3. Persist nextSendSeq last (recovery can repair this by scanning)
    this.#kernelStore.setPendingMessage(this.remoteId, seq, messageString);

    // Keyed on the store's own window, not the one the number came from: a
    // rollback can leave memory holding a sequence the store no longer has,
    // making this the first message of the store's queue though not of
    // memory's. Miss it and the store keeps a `startSeq` of 0, which a restart
    // reads as a queue beginning before its own first message.
    if (!hasPending(this.#storedSeqWindow)) {
      this.#kernelStore.setRemoteStartSeq(this.remoteId, seq);
    }

    this.#kernelStore.setRemoteNextSendSeq(this.remoteId, seq);

    return { seq, messageString, wasEmpty };
  }

  /**
   * Offer a message {@link #persistRemoteCommand} has already written down to
   * the transport. Writes no kernel state itself, so it is safe after the crank
   * has committed. A terminal failure asks for a give-up, which writes in a
   * crank of its own.
   *
   * The message goes on the wire only once every lower sequence number has,
   * which {@link #flushTransmitQueue} decides.
   *
   * @param persisted - What that call returned.
   */
  #transmitRemoteCommand(persisted: PersistedCommand): void {
    this.#awaitingTransmit.set(persisted.seq, persisted);
    this.#flushTransmitQueue();
  }

  /**
   * Hand over every message whose predecessors have gone, in sequence order.
   *
   * The peer drops anything at or below the highest sequence number it has
   * seen and buffers no gaps, so a message that overtakes an earlier one
   * destroys it: the earlier one is discarded as a duplicate on arrival and a
   * cumulative ACK then retires both. A delivery is handed over a commit later
   * than it is numbered, and a request that cannot wait for that commit is
   * numbered from the store meanwhile, so the two do overtake. So does a
   * restart, whose inherited queue would otherwise wait for the ACK timeout,
   * behind whatever the kernel sends first.
   */
  #flushTransmitQueue(): void {
    if (this.#remoteComms === undefined) {
      return;
    }
    for (;;) {
      const next = this.#lastTransmittedSeq + 1;

      // Retired — acknowledged, or abandoned by a give-up — so the peer is owed
      // nothing at this number and nothing will take it. Stop here and the
      // queue behind it never moves again.
      if (next < this.#startSeq) {
        if (this.#awaitingTransmit.delete(next)) {
          this.#logger.log(
            `${this.#peerId.slice(0, 8)}:: message ${next} abandoned before it was sent`,
          );
        }
        this.#lastTransmittedSeq = next;
        continue;
      }

      // An unheld number belongs either to a crank still to commit, which
      // `afterCommit` will bring here, or to one a restart inherited, which is
      // owed to the peer now. `#nextSendSeq` tells them apart: a crank's number
      // is above it, being what the message was numbered from. A give-up can
      // raise it over one, but raises the queue's start with it, so the
      // step-over above has taken that number already.
      const held = this.#awaitingTransmit.get(next);
      if (!held && next > this.#nextSendSeq) {
        return;
      }
      this.#awaitingTransmit.delete(next);

      const messageString = this.#kernelStore.getPendingMessage(
        this.remoteId,
        next,
      );
      if (messageString === undefined) {
        // A held message rolled back between its persist and its turn, so the
        // peer is not owed it. The number goes back to the store to be handed
        // out again, and the message that takes it will arrive here and be sent
        // in its place — so the watermark must not move past it.
        if (held) {
          return;
        }
        // A number the store has already issued, so nothing will ever take it:
        // a rolled-back mid-crank send leaves one behind, the next message
        // being numbered from memory, which the rollback did not reach.
        // Waiting on it would wedge the queue for the life of the incarnation.
        this.#logger.log(
          `${this.#peerId.slice(0, 8)}:: nothing to send at seq ${next}, moving on`,
        );
        this.#lastTransmittedSeq = next;
        continue;
      }

      this.#lastTransmittedSeq = next;
      // An inherited message was already in a queue and is already counted by
      // `#nextSendSeq`, so neither of the counters `#putOnTheWire` keeps
      // should move for it.
      this.#putOnTheWire({
        seq: next,
        messageString,
        wasEmpty: held?.wasEmpty ?? false,
      });
    }
  }

  /**
   * Hand one message to the transport, its turn in sequence order having come.
   *
   * @param persisted - The message to send.
   */
  #putOnTheWire(persisted: PersistedCommand): void {
    const { seq, messageString, wasEmpty } = persisted;

    if (wasEmpty) {
      this.#startSeq = seq;
    }
    if (seq > this.#nextSendSeq) {
      this.#nextSendSeq = seq;
    }

    if (this.#needsHinting) {
      // Hints are registered lazily because (a) transmitting to the platform
      // services process has to be done asynchronously, which is very painful
      // to do at construction time, and (b) after a kernel restart (when we
      // might have a lot of known peers with hint information) connection
      // re-establishment will also be lazy, with a reasonable chance of never
      // even happening if we never talk to a particular peer again. Instead, we
      // wait until we know a given peer needs to be communicated with before
      // bothering to send its hint info.
      //
      // Fire-and-forget: Don't await this call to avoid RPC deadlock when
      // this method is called inside an RPC handler (e.g., during remoteDeliver).
      this.#transport
        .registerLocationHints(this.#peerId, this.#locationHints)
        .catch((error) => {
          this.#logger.error('Error registering location hints:', error);
        });
      this.#needsHinting = false;
    }

    // Clear delayed ACK timer - we're piggybacking the ACK on this message
    this.#clearDelayedAck();

    // Keyed on the timer rather than on this being the queue's first message,
    // so a queue left untimed — by a give-up asked for between this
    // message's persist and its send — gets one rather than waiting on a timer
    // no later send will arm.
    if (this.#ackTimeoutHandle === undefined) {
      this.#startAckTimeout();
    }

    // Send the message (non-blocking - don't wait for ACK).
    //
    // Terminal verdicts from the transport (intentional close, network
    // stopped) mean the message we just persisted will never be delivered
    // as-is: give up on the peer rather than letting the message linger
    // until ACK timeout × MAX_RETRIES.
    this.#sendInOrder(seq, messageString).catch((error) => {
      if (isPeerRestart(error)) {
        return;
      }
      if (isTerminalSendError(error)) {
        this.giveUp((error as Error).message);
        return;
      }
      this.#logger.error(
        `${this.#peerId.slice(0, 8)}:: error sending remote message seq=${seq}:`,
        error,
      );
    });
  }

  /**
   * Send a 'message' delivery to the remote.
   *
   * @param target - The ref of the object to which the message is addressed.
   * @param message - The message to deliver.
   * @param envelope - What travels with it.
   * @param envelope.trace - The trace it is on, if any.
   * @param envelope.segments - The segments of each object it carries to
   * the peer for the first time.
   * @returns the crank result.
   */
  async deliverMessage(
    target: ERef,
    message: EndpointMessage,
    { trace, segments }: DeliveryEnvelope = {},
  ): Promise<CrankResult> {
    return this.#deliverToPeer({
      method: 'deliver',
      params: ['message', target, message],
      ...(trace === undefined ? {} : { trace }),
      ...(segments === undefined ? {} : { segments }),
    });
  }

  /**
   * Send a 'notify' delivery to the remote.
   *
   * @param resolutions - One or more promise resolutions to deliver.
   * @param envelope - What travels with them.
   * @param envelope.traces - The trace each settled promise on one is on.
   * @param envelope.segments - The segments of each object they carry to
   * the peer for the first time.
   * @returns the crank result.
   */
  async deliverNotify(
    resolutions: VatOneResolution[],
    { traces = {}, segments = {} }: NotifyEnvelope = {},
  ): Promise<CrankResult> {
    const persisted = batchByTrace(resolutions, traces, segments).map(
      ({ batch, trace, segments: carried }) =>
        this.#persistRemoteCommand(
          {
            method: 'deliver',
            params: ['notify', batch],
            ...(trace === undefined ? {} : { trace }),
            ...(carried === undefined ? {} : { segments: carried }),
          },
          { exemptFromCapacityLimit: true },
        ),
    );
    return {
      ...this.#myCrankResult,
      afterCommit: async () => {
        for (const command of persisted) {
          this.#transmitRemoteCommand(command);
        }
      },
    };
  }

  /**
   * Send a 'dropExports' delivery to the remote.
   *
   * @param erefs - The refs of the exports to be dropped.
   * @returns the crank result.
   */
  async deliverDropExports(erefs: ERef[]): Promise<CrankResult> {
    return this.#deliverToPeer(
      { method: 'deliver', params: ['dropExports', erefs] },
      { exemptFromCapacityLimit: true },
    );
  }

  /**
   * Send a 'retireExports' delivery to the remote.
   *
   * @param erefs - The refs of the exports to be retired.
   * @returns the crank result.
   */
  async deliverRetireExports(erefs: ERef[]): Promise<CrankResult> {
    return this.#deliverToPeer(
      { method: 'deliver', params: ['retireExports', erefs] },
      { exemptFromCapacityLimit: true },
    );
  }

  /**
   * Send a 'retireImports' delivery to the remote.
   *
   * @param erefs - The refs of the imports to be retired.
   * @returns the crank result.
   */
  async deliverRetireImports(erefs: ERef[]): Promise<CrankResult> {
    return this.#deliverToPeer(
      { method: 'deliver', params: ['retireImports', erefs] },
      { exemptFromCapacityLimit: true },
    );
  }

  /**
   * Send a 'bringOutYourDead' delivery to the remote, requesting it to run
   * its garbage collection cycle. If the current BOYD was triggered by an
   * incoming remote request, skip sending to prevent infinite ping-pong.
   *
   * @returns the crank result.
   */
  async deliverBringOutYourDead(): Promise<CrankResult> {
    if (this.#remoteGcRequested) {
      this.#remoteGcRequested = false;
      return this.#myCrankResult;
    }
    // A reap is a hint, so a full queue skips it. Measured as
    // `#persistRemoteCommand` measures.
    this.#persistAcknowledged();
    if (countPending(this.#sendWindow) >= MAX_PENDING_MESSAGES) {
      this.#logger.log(
        `${this.#peerId.slice(0, 8)}:: bringOutYourDead skipped: pending queue at capacity`,
      );
      return this.#myCrankResult;
    }
    return this.#deliverToPeer({
      method: 'deliver',
      params: ['bringOutYourDead'],
    });
  }

  // Warning: The handling of the GC deliveries ('dropExports', 'retireExports',
  // and 'dropImports') is very confusing.
  //
  // For example, in the context of this RemoteHandle, 'dropExports' means the
  // RemoteHandle at the other end of the network was delivered a 'dropExports'
  // by *its* kernel, telling it that references which that RemoteHandle had
  // been exporting to its kernel are no longer referenced by that kernel. But
  // exports from the remote end to its kernel are imports from the local kernel
  // into this RemoteHandle (which is to say, this end had to import them from
  // the local kernel here in order to have them so they could be exported at
  // the other end). This in turn means that receiving a 'dropExports' message
  // over the network tells this RemoteHandle to stop importing the indicated
  // references. A vat in these circumstances would use a 'dropImports' syscall
  // to accomplish this, and we use the same code that underpins the
  // 'dropImports' syscall to do that job here.  But it's definitely confusing
  // that we use 'dropImports' code to implement 'dropExports'. Analogous
  // reasoning applies to the other GC deliveries:
  //
  //      DELIVERY | "SYSCALL"
  // --------------+--------------
  //   dropExports | dropImports
  // retireExports | retireImports
  // retireImports | retireExports

  /**
   * Handle a 'dropExports' delivery from the remote end.
   *
   * @param erefs - The refs of the exports to be dropped.
   */
  #dropExports(erefs: ERef[]): void {
    const krefs = this.#knownKrefs('dropExports', erefs);
    performDropImports(krefs, this.remoteId, this.#kernelStore);
  }

  /**
   * Look up the krefs of the objects a GC delivery names. It can name an rref
   * the receiver has already let go of, as when a `retireImports` and a
   * `retireExports` cross on the wire, so one with no c-list entry is skipped
   * rather than minted. The c-list can't tell that from an rref it never had,
   * hence the warning.
   *
   * @param method - The GC delivery.
   * @param erefs - The rrefs it names.
   * @returns The krefs of those still in the c-list.
   */
  #knownKrefs(
    method: 'dropExports' | 'retireExports' | 'retireImports',
    erefs: ERef[],
  ): KRef[] {
    // The peer's exports are `ro+N` here, and ours to it `ro-N`.
    const prefix = method === 'retireImports' ? 'ro+' : 'ro-';
    return erefs.flatMap((ref) => {
      if (!isRRef(ref) || !ref.startsWith(prefix)) {
        throw Error(`${method} names ${String(ref)}, which is not ${prefix}N`);
      }
      const kref = this.#kernelStore.erefToKref(this.remoteId, ref);
      if (kref === undefined) {
        this.#logger.warn(
          `${this.#peerId.slice(0, 8)}:: ${method} names ${ref}, which is not in the c-list; skipped`,
        );
        return [];
      }
      return [kref];
    });
  }

  /**
   * Handle a 'retireExports' delivery from the remote end.
   *
   * @param erefs - The refs of the exports to be retired.
   */
  #retireExports(erefs: ERef[]): void {
    const krefs = this.#knownKrefs('retireExports', erefs);
    performRetireImports(krefs, this.remoteId, this.#kernelStore);
  }

  /**
   * Handle a 'retireImports' delivery from the remote end.
   *
   * @param erefs - The refs of the imports to be retired.
   */
  #retireImports(erefs: ERef[]): void {
    const krefs = this.#knownKrefs('retireImports', erefs);
    performExportCleanup(krefs, true, this.remoteId, this.#kernelStore);
  }

  /**
   * The trace a delivery from the peer carries on: the one it names, if well
   * formed and either new to this kernel or one that reached the peer from
   * here. A peer that learned a trace id some other way cannot graft onto
   * the trace.
   *
   * @param trace - The trace the peer named, if any.
   * @returns The trace to carry on, or null.
   */
  #continuedTrace(trace: unknown): TraceContext | null {
    if (!is(trace, TraceContextStruct)) {
      return null;
    }
    const recorded = (involving?: RemoteId): boolean =>
      this.#kernelStore.getAccountabilityRecords({
        trace: trace.id,
        limit: 1,
        ...(involving === undefined ? {} : { involving }),
      }).length > 0;
    return !recorded() || recorded(this.remoteId) ? trace : null;
  }

  /**
   * Keep the segments the peer sent with the objects a delivery carries,
   * as far as they check. Only an object of the peer's own can come with
   * segments, and only the delivery's own slots are looked at, so the peer
   * cannot have this kernel check more than the delivery carries.
   *
   * @param slots - The delivery's slots, already translated.
   * @param segments - What the peer sent, keyed by slot, if anything.
   */
  async #keepSegments(slots: ERef[], segments: unknown): Promise<void> {
    if (typeof segments !== 'object' || segments === null) {
      return;
    }
    for (const ref of new Set(slots)) {
      if (!Object.hasOwn(segments, ref)) {
        continue;
      }
      const kref = this.#kernelStore.erefToKref(this.remoteId, ref);
      if (
        kref === undefined ||
        this.#kernelStore.getOwner(kref) !== this.remoteId
      ) {
        continue;
      }
      const verified = await verifySegments({
        segments: (segments as Record<string, unknown>)[ref],
        peerId: this.#peerId,
        ref,
      });
      if (verified.length > 0) {
        this.#kernelStore.setSegments(kref, verified);
      }
    }
  }

  /**
   * Handle a delivery from the remote end.
   *
   * @param params - the delivery params, which vary based on the kind of delivery.
   * @param trace - The trace the peer says the delivery is on, if any.
   * @param segments - The segments the peer sent with it, if any.
   */
  async #handleRemoteDeliver(
    params: DeliveryParams,
    trace: unknown,
    segments: unknown,
  ): Promise<void> {
    const [method] = params;
    // The peer's hop count stands: the delivery is the same hop here.
    const carried = this.#continuedTrace(trace);
    switch (method) {
      case 'message': {
        const [, target, message] = params;
        const kTarget = this.#kernelStore.translateRefEtoK(
          this.remoteId,
          target,
        );
        const kMessage = this.#kernelStore.translateMessageEtoK(
          this.remoteId,
          message,
        );
        await this.#keepSegments(message.methargs.slots, segments);
        this.#kernelQueue.enqueueSend(kTarget, kMessage, {
          sender: this.remoteId,
          trace: carried,
        });
        break;
      }
      case 'notify': {
        const [, resolutions] = params;
        const slots: ERef[] = [];
        const kResolutions: KernelOneResolution[] = resolutions.map(
          (resolution) => {
            const [rpid, rejected, data] = resolution;
            insistERef(rpid);
            slots.push(...(data as CapData<ERef>).slots);
            return [
              this.#kernelStore.translateRefEtoK(this.remoteId, rpid),
              rejected,
              this.#kernelStore.translateCapDataEtoK(
                this.remoteId,
                data as CapData<ERef>,
              ),
            ];
          },
        );
        await this.#keepSegments(slots, segments);
        // Buffered for the crank's flush, so a host caller hears nothing an
        // abort takes back.
        this.#kernelQueue.resolvePromises(this.remoteId, kResolutions, {
          immediate: false,
          trace: carried,
        });
        break;
      }
      case 'dropExports': {
        const [, erefs] = params;
        this.#dropExports(erefs);
        break;
      }
      case 'retireExports': {
        const [, erefs] = params;
        this.#retireExports(erefs);
        break;
      }
      case 'retireImports': {
        const [, erefs] = params;
        this.#retireImports(erefs);
        break;
      }
      case 'bringOutYourDead': {
        this.#kernelStore.scheduleReap(this.remoteId);
        break;
      }
      default:
        // oxlint-disable-next-line typescript/restrict-template-expressions
        throw Error(`unknown remote delivery method ${method}`);
    }
  }

  /**
   * Prepare to handle an incoming redeemURL message. Validates and translates
   * but does not send the reply. Returns data needed to complete after commit.
   *
   * @param url - The ocap URL attempting to be redeemed.
   * @param replyKey - A sender-provided tag to send with the reply.
   * @returns Data needed to complete the operation after commit.
   */
  async #handleRedeemURLRequest(
    url: string,
    replyKey: string,
  ): Promise<DeferredRedeemURLRequest> {
    assert.typeof(replyKey, 'string');
    let kref: KRef;
    try {
      kref = await this.#transport.redeemLocalOcapURL(url);
    } catch (error) {
      return {
        type: 'redeemURL',
        replyKey,
        error: `${(error as Error).message}`,
      };
    }
    const ref = this.#kernelStore.translateRefKtoE(this.remoteId, kref, true);
    if (this.#kernelStore.isTracked(kref)) {
      this.#kernelStore.recordConveyance({
        kref,
        sender: null,
        to: this.remoteId,
        via: 'ocap-url',
        carrier: null,
      });
    }
    return { type: 'redeemURL', replyKey, ref };
  }

  /**
   * Write the reply to a redeemURL request to the store, ready to send.
   *
   * @param data - What handling the request worked out.
   * @param ack - The sequence number of the request being replied to.
   * @returns The persisted reply, for {@link #transmitRemoteCommand}.
   */
  #persistRedeemURLReply(
    data: DeferredRedeemURLRequest,
    ack: number,
  ): PersistedCommand {
    const success = 'ref' in data;
    const value = success ? data.ref : data.error;
    return this.#persistRemoteCommand(
      {
        method: 'redeemURLReply',
        params: [success, data.replyKey, value],
      },
      { exemptFromCapacityLimit: true, ack },
    );
  }

  /**
   * Prepare to handle an incoming redeemURLReply message. Validates and
   * translates but does not modify in-memory state. Returns data needed to
   * complete after commit.
   *
   * @param success - Whether the redemption was successful.
   * @param replyKey - The reply key for matching to pending redemption.
   * @param result - Either the kref (on success) or error message (on failure).
   * @returns Data needed to complete the operation after commit.
   */
  #handleRedeemURLReply(
    success: boolean,
    replyKey: string,
    result: string,
  ): DeferredRedeemURLReply {
    if (!this.#pendingRedemptions.has(replyKey)) {
      throw Error(`unknown URL redemption reply key ${replyKey}`);
    }
    if (success) {
      insistERef(result);
      const ref = this.#kernelStore.translateRefEtoK(this.remoteId, result);
      return { type: 'redeemURLReply', replyKey, ref };
    }
    return { type: 'redeemURLReply', replyKey, error: result };
  }

  /**
   * Complete handling of an incoming redeemURLReply message by resolving the
   * pending promise.
   *
   * @param data - The data from #handleRedeemURLReply.
   */
  #completeHandleRedeemURLReply(data: DeferredRedeemURLReply): void {
    const handlers = this.#pendingRedemptions.get(data.replyKey);
    // handlers should exist since we validated in prepare, but check for safety
    if (handlers) {
      this.#pendingRedemptions.delete(data.replyKey);
      const [resolve, reject] = handlers;
      if ('ref' in data) {
        resolve(data.ref);
      } else {
        reject(data.error);
      }
    }
  }

  /**
   * Take a message off the wire from this peer.
   *
   * An acknowledgement moves memory and seq validation happens here, on
   * arrival, since they must not wait for a crank. The message itself is
   * processed in {@link deliverInbound}, in a crank of its own.
   *
   * @param message - The message, as it arrived.
   */
  receiveFromPeer(message: string): void {
    const parsed = JSON.parse(message);

    // Handle standalone ACK message (no seq, no method - just ack)
    if (parsed.ack !== undefined && parsed.seq === undefined) {
      this.#handleAck(parsed.ack);
      return;
    }

    const { seq, ack } = parsed as RemoteCommand;

    // Handle piggyback ACK if present (ACK processing is idempotent). It
    // gets a crank of its own too: the one that takes the message may abort,
    // and a duplicate gets none.
    if (ack !== undefined) {
      this.#handleAck(ack);
    }

    // Start delayed ACK timer - will send standalone ACK if no outgoing
    // traffic. Ahead of everything below, including the duplicate check the
    // crank makes: a retransmission is the peer telling us it never got our
    // acknowledgement, and it has to provoke another one.
    this.#startDelayedAck();

    // Validate seq value. Here rather than in the crank, which would not refuse
    // it: a seq that is not a number fails every comparison, so it passes the
    // duplicate check and is then recorded as the highest received, and no
    // later message from this peer is ever taken for a duplicate again.
    if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1) {
      throw Error(`invalid message seq: ${seq}`);
    }

    if (
      !this.#kernelQueue.acceptRemoteInbound({
        remoteId: this.remoteId,
        peerId: this.#peerId,
        seq,
        message,
        highestReceivedSeq: this.#highestReceivedSeq,
      })
    ) {
      this.#logger.warn(
        `${this.#peerId.slice(0, 8)}:: refused message seq=${seq}: too many already waiting their turn`,
      );
    }
  }

  /**
   * Take delivery of a message from the peer, in a crank of its own.
   *
   * @param message - The message, as it arrived.
   * @returns The crank outcome, carrying the work that follows the commit.
   */
  async deliverInbound(message: string): Promise<CrankResult> {
    const command = JSON.parse(message) as RemoteCommand;

    if (command.seq <= this.#highestReceivedSeq) {
      this.#persistAcknowledged();
      this.#logger.log(
        `${this.#peerId.slice(0, 8)}:: ignoring duplicate message seq=${command.seq} (highestReceived=${this.#highestReceivedSeq})`,
      );
      return { didDelivery: this.remoteId };
    }

    const afterCommit = await this.#receiveInbound(command);
    return { didDelivery: this.remoteId, afterCommit };
  }

  /**
   * Carry out an inbound message's writes. Everything here belongs to the
   * crank's one transaction: the message is processed and its sequence number
   * recorded together, or neither happens, which is what makes delivery
   * exactly-once across a crash.
   *
   * @param command - The parsed message.
   * @returns The work to run once those writes are durable: in-memory state,
   * and sending the reply this has already written down.
   */
  async #receiveInbound(command: RemoteCommand): Promise<() => Promise<void>> {
    const { seq, method, params } = command;
    let deferredCompletion: DeferredCompletion | undefined;

    switch (method) {
      case 'deliver':
        await this.#handleRemoteDeliver(
          params,
          command.trace,
          command.segments,
        );
        break;
      case 'redeemURL':
        deferredCompletion = await this.#handleRedeemURLRequest(...params);
        break;
      case 'redeemURLReply':
        deferredCompletion = this.#handleRedeemURLReply(...params);
        break;
      default:
        // oxlint-disable-next-line typescript/restrict-template-expressions
        throw Error(`unknown remote message type ${method}`);
    }

    this.#kernelStore.setRemoteHighestReceivedSeq(this.remoteId, seq);
    this.#persistAcknowledged();

    const reply =
      deferredCompletion?.type === 'redeemURL'
        ? this.#persistRedeemURLReply(deferredCompletion, seq)
        : undefined;

    return async () => {
      // Updating in-memory seq state after commit ensures any ACK piggybacked
      // on outgoing messages doesn't acknowledge uncommitted message receipts.
      this.#highestReceivedSeq = seq;

      // Set ping-pong prevention flag after commit so it's only visible once
      // the BOYD delivery is durably recorded.
      if (method === 'deliver' && params[0] === 'bringOutYourDead') {
        this.#remoteGcRequested = true;
      }

      if (reply) {
        this.#transmitRemoteCommand(reply);
      } else if (deferredCompletion?.type === 'redeemURLReply') {
        this.#completeHandleRedeemURLReply(deferredCompletion);
      }

      // Armed again for this receipt: the timer set on arrival may have fired
      // with the one before, or been cleared by transmitting.
      this.#startDelayedAck();
    };
  }

  /**
   * Obtain a reference to an object designated by an ocap URL.
   *
   * @param url - The ocap URL to be redeemed.
   *
   * @returns a promise for the kref of the object designated by `url`.
   */
  async redeemOcapURL(url: string): Promise<KRef> {
    // Written down now, it would outlast the rejection the restart gives it
    // and reach the incarnation that replaced the peer's.
    if (this.#heldForRestart) {
      throw Error('Remote peer restarted');
    }
    const replyKey = `${this.#redemptionCounter}`;
    this.#redemptionCounter += 1;
    const { promise, resolve, reject } = makePromiseKit<KRef>();
    this.#pendingRedemptions.set(replyKey, [resolve, reject]);

    // Set up timeout handling with AbortSignal.
    // Use (MAX_RETRIES + 1)× ACK timeout as the redemption deadline: enough
    // time for the full ACK retry cycle (initial + retransmissions) to complete.
    const redemptionTimeoutMs = this.#ackTimeoutMs * (MAX_RETRIES + 1);
    const timeoutSignal = AbortSignal.timeout(redemptionTimeoutMs);
    let abortHandler: (() => void) | undefined;
    const timeoutPromise = new Promise<never>((_resolve, _reject) => {
      abortHandler = () => {
        // Clean up from pending redemptions map
        if (this.#pendingRedemptions.has(replyKey)) {
          this.#pendingRedemptions.delete(replyKey);
        }
        _reject(
          new Error(`URL redemption timed out after ${redemptionTimeoutMs}ms`),
        );
      };
      timeoutSignal.addEventListener('abort', abortHandler);
    });

    try {
      await this.#sendRemoteCommand({
        method: 'redeemURL',
        params: [url, replyKey],
      });
      // Wait for reply with timeout protection
      return await Promise.race([promise, timeoutPromise]);
    } catch (error) {
      // Clean up and remove from map if still pending
      if (this.#pendingRedemptions.has(replyKey)) {
        this.#pendingRedemptions.delete(replyKey);
      }
      throw error;
    } finally {
      // Clean up event listener to prevent unhandled rejection if operation
      // completes before timeout
      if (abortHandler) {
        timeoutSignal.removeEventListener('abort', abortHandler);
      }
    }
  }

  /**
   * Reject all pending URL redemptions with the given error message.
   * Called when we give up on this remote connection.
   *
   * @param errorMessage - The error message to reject with.
   */
  rejectPendingRedemptions(errorMessage: string): void {
    const error = Error(errorMessage);
    for (const [, [, reject]] of this.#pendingRedemptions) {
      reject(error);
    }
    this.#pendingRedemptions.clear();
  }

  /**
   * Give up on this remote: stop retransmitting and reject its URL
   * redemptions now, then, in a crank of its own, discard its pending messages
   * and call `onGiveUp`. The ACK timer, a terminal send error and the
   * transport all arrive here outside the run loop, where a store write would
   * join whatever crank is open.
   *
   * @param reason - Human-readable reason for giving up.
   */
  giveUp(reason: string): void {
    this.#clearAckTimeout();
    this.rejectPendingRedemptions(reason);
    if (this.#givingUp) {
      return;
    }
    this.#givingUp = true;
    this.#kernelQueue
      .enqueueInbox('give up on a remote', () => {
        this.#givingUp = false;
        this.#persistAcknowledged();
        this.#rejectAllPending(reason);
        // Again, for a redemption asked for while the give-up waited.
        this.rejectPendingRedemptions(reason);
        this.#onGiveUp?.(this.#peerId);
        return { value: undefined };
      })
      .catch((error: unknown) => {
        this.#givingUp = false;
        // Refused by a kernel that is stopping, or reported by the run loop
        // if the crank killed it.
        this.#logger.log(
          `${this.#peerId.slice(0, 8)}:: did not give up on the peer:`,
          error,
        );
      });
  }

  /**
   * Clean up resources held by this RemoteHandle.
   * Clears all timers and rejects pending promises to prevent resource leaks
   * and allow garbage collection. Called by RemoteManager during cleanup.
   */
  cleanup(): void {
    this.#clearAckTimeout();
    this.#clearDelayedAck();
    this.rejectPendingRedemptions('Remote connection cleanup');
  }

  /**
   * Tear down the session with the incarnation that has ended, for the crank
   * that records the peer's restart. The send counters are reset here too,
   * rather than after the commit with the rest: until they agree with the
   * store, anything that writes the send window writes the old one back.
   * Resetting them is not undone if the crank rolls back, which costs nothing:
   * that crank never rolls back without the run loop dying.
   *
   * Pairs with {@link finalizePeerRestart}, which the caller MUST invoke
   * exactly once after the crank commits.
   */
  persistPeerRestart(): void {
    this.#logger.log(
      `${this.#peerId.slice(0, 8)}:: handling peer restart, resetting state`,
    );
    this.#kernelStore.clearRemoteSeqState(this.remoteId);
    this.#kernelStore.forgetEndpointImports(this.remoteId);
    const pendingCount = this.#getPendingCount();
    if (pendingCount > 0) {
      this.#logger.log(
        `${this.#peerId.slice(0, 8)}:: discarding ${pendingCount} pending messages due to peer restart`,
      );
    }
    this.#resetSendState();
  }

  /**
   * Run {@link persistPeerRestart} and {@link finalizePeerRestart} back to
   * back, for tests: the kernel splits them around the commit of the crank
   * that records the restart.
   */
  handlePeerRestart(): void {
    this.persistPeerRestart();
    this.finalizePeerRestart();
  }

  /**
   * Send nothing to the peer until {@link finalizePeerRestart} or
   * {@link releaseRestartHold}, letting go of the sends already waiting their
   * turn. The ACK timer is cleared, and does nothing while held: it could only
   * give up, which would abandon the queue and reject the redemptions outside
   * the crank that handles the restart, or in a kernel whose run loop has died.
   */
  holdForRestart(): void {
    this.#heldForRestart = true;
    this.#outboundQueueId += 1;
    this.#clearAckTimeout();
  }

  /**
   * Start the session over if a restart holds it, for a kernel that discarded
   * the waiting change along with its store. Released as it stands, this
   * handle would take the first messages of the incarnation that replaced the
   * peer's for repeats of the old one's. Pending redemptions are left to their
   * timeouts, as for a remote no restart holds.
   */
  releaseRestartHold(): void {
    if (this.#heldForRestart) {
      this.#resetSendState();
      this.#highestReceivedSeq = 0;
      this.#endHold();
    }
  }

  /**
   * Apply the rest of a peer restart once the crank that ran
   * {@link persistPeerRestart} has committed.
   */
  finalizePeerRestart(): void {
    // Here, not in the crank with the send counters: until the commit, the
    // handshake keeps the new incarnation's channel closed, so what arrives was
    // read off the old one and is judged against its session.
    this.#highestReceivedSeq = 0;
    this.rejectPendingRedemptions('Remote peer restarted');
    this.#endHold();
  }

  /**
   * Let go of what the session with the old incarnation left in memory, and
   * send again.
   */
  #endHold(): void {
    this.#clearAckTimeout();
    this.#clearDelayedAck();
    this.#retryCount = 0;
    this.#outboundQueueId += 1;
    this.#heldForRestart = false;
    this.#remoteGcRequested = false;
  }

  /**
   * Forget the send sequence numbers of a session the store no longer holds.
   */
  #resetSendState(): void {
    this.#nextSendSeq = 0;
    this.#startSeq = 0;
    this.#lastTransmittedSeq = 0;
    this.#awaitingTransmit.clear();
  }
}
