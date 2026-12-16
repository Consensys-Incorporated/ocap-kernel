import type {
  AccountabilityRecordFilter,
  AccountabilityRecordRow,
} from '@consensys/kernel-store';
import { assert } from '@metamask/superstruct';

import {
  adjustTrackedCount,
  getBaseMethods,
  hasTrackedObjects as hasTrackedObjectsIn,
} from './base.ts';
import { getPinMethods } from './pinned.ts';
import { AccountabilityRecordFilterStruct } from '../../accountability/types.ts';
import type {
  AccountabilityRecord,
  AccountabilityRecordInput,
  AccountabilityRetention,
  Attribution,
  ConveyanceRecord,
  DeliveryRecord,
  DistributiveOmit,
  ExerciseRecord,
  IncorporationRecord,
  IntroductionRecord,
  ResolutionRecord,
  StoredAttestation,
  TraceContext,
  TrackOptions,
  Trackers,
  Witness,
} from '../../accountability/types.ts';
import { AccountabilityRetentionStruct } from '../../accountability/types.ts';
import type { Segment } from '../../accountability/segments.ts';
import type { EndpointId, KRef, KernelMessage, Sender } from '../../types.ts';
import type { StoreContext } from '../types.ts';

const ATTESTATION_BASE = 'attestation.';
const SEGMENT_BASE = 'segment.';

type TraceFields = { traceId: string; hop: number; hopLimit: number };

/**
 * Create an accountability records store object that provides functionality
 * for the kernel's accountability records and the set of tracked objects.
 *
 * @param ctx - The store context.
 * @returns An accountability records store object.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function getAccountabilityRecordMethods(ctx: StoreContext) {
  const { getTrackedKey, getTrackerPrefix, getTrackerKey, getPrefixedKeys } =
    getBaseMethods(ctx.kv);
  const { pinObject, unpinObject } = getPinMethods(ctx);

  /**
   * Check whether anyone tracks anything.
   *
   * @returns True if something is tracked.
   */
  function hasTrackedObjects(): boolean {
    return hasTrackedObjectsIn(ctx);
  }

  /**
   * Get who tracks an object.
   *
   * @param kref - The object.
   * @returns The trackers, keyed by endpoint, with what each asked for.
   */
  function getTrackers(kref: KRef): Trackers {
    if (!hasTrackedObjects()) {
      return {};
    }
    const raw = ctx.kv.get(getTrackedKey(kref));
    return raw === undefined ? {} : (JSON.parse(raw) as Trackers);
  }

  /**
   * Check whether anyone tracks an object.
   *
   * @param kref - The object.
   * @returns True if it is tracked.
   */
  function isTracked(kref: KRef): boolean {
    return hasTrackedObjects() && ctx.kv.get(getTrackedKey(kref)) !== undefined;
  }

  /**
   * Start recording what is done with an object, on behalf of one of its
   * holders. A holder tracking it again replaces what it asked for.
   *
   * Tracking pins the object. The owner's own export counts for nothing, so
   * an object only its owner holds is collected, and its next export gets a
   * new kref, under which it is not tracked. The pin lasts no longer than the
   * trackers and the owner: a deleted endpoint's tracking goes with it, and
   * an orphaned object's with its owner.
   *
   * @param kref - The object.
   * @param tracker - The holder.
   * @param options - What to record.
   */
  function trackObject(
    kref: KRef,
    tracker: Sender,
    options: TrackOptions = {},
  ): void {
    const trackers = getTrackers(kref);
    if (Object.keys(trackers).length === 0) {
      pinObject(kref);
      adjustTrackedCount(ctx, 1);
    }
    trackers[tracker] = options;
    ctx.kv.set(getTrackedKey(kref), JSON.stringify(trackers));
    ctx.kv.set(getTrackerKey(tracker, kref), '1');
  }

  /**
   * Stop recording what is done with an object on behalf of one of its
   * holders. The object stays tracked while any other holder tracks it.
   *
   * @param kref - The object.
   * @param tracker - The holder.
   * @returns True if the holder was tracking it.
   */
  function untrackObject(kref: KRef, tracker: Sender): boolean {
    const trackers = getTrackers(kref);
    if (!(tracker in trackers)) {
      return false;
    }
    delete trackers[tracker];
    ctx.kv.delete(getTrackerKey(tracker, kref));
    if (Object.keys(trackers).length === 0) {
      ctx.kv.delete(getTrackedKey(kref));
      unpinObject(kref);
      adjustTrackedCount(ctx, -1);
    } else {
      ctx.kv.set(getTrackedKey(kref), JSON.stringify(trackers));
    }
    return true;
  }

  /**
   * Stop tracking an object on behalf of everyone, when its owner is being
   * cleaned up. The records stay.
   *
   * @param kref - The object.
   */
  function untrackAll(kref: KRef): void {
    for (const tracker of Object.keys(getTrackers(kref))) {
      untrackObject(kref, tracker as Sender);
    }
  }

  /**
   * Stop tracking everything an endpoint tracks, when it is being deleted.
   *
   * @param endpoint - The endpoint.
   */
  function untrackEndpoint(endpoint: EndpointId): void {
    const prefix = getTrackerPrefix(endpoint);
    // Snapshot the keys: untracking deletes them while they are walked.
    for (const key of [...getPrefixedKeys(prefix)]) {
      untrackObject(key.slice(prefix.length) as KRef, endpoint);
    }
  }

  /**
   * How many records the table holds.
   *
   * @returns The count.
   */
  function getAccountabilityRecordCount(): number {
    return Number(ctx.accountabilityRecordCount.get() ?? '0');
  }

  /**
   * Note a change in how many records the table holds.
   *
   * @param delta - How many were added, or deleted if negative.
   */
  function adjustRecordCount(delta: number): void {
    // A table that predates the counter is uncounted, so a prune of it can
    // delete more than the count holds.
    const count = Math.max(0, getAccountabilityRecordCount() + delta);
    ctx.accountabilityRecordCount.set(`${count}`);
  }

  /**
   * Warn that the records exceed the retention cap.
   */
  function warnOfCap(): void {
    ctx.logger?.warn(
      `Accountability records exceed the retention cap of ${ctx.accountabilityRetention.maxRecords}; prune them, raise accountability.retention.maxRecords, or set accountability.retention.onFull to 'prune'`,
    );
  }

  /**
   * Keep the records within the retention cap, once one more has been
   * written: delete the oldest past it, or warn as the cap is passed. The
   * crossing is the warning, so a crossing that rolls back warns again when
   * it commits, and no flag outlives the crank.
   */
  function enforceRetention(): void {
    const { maxRecords, onFull } = ctx.accountabilityRetention;
    const excess = getAccountabilityRecordCount() - maxRecords;
    if (excess <= 0) {
      return;
    }
    if (onFull === 'prune') {
      adjustRecordCount(-ctx.accountabilityRecords.delete({ limit: excess }));
    } else if (excess === 1) {
      warnOfCap();
    }
  }

  /**
   * Write a record, stamped with the current crank and its witness.
   *
   * @param input - The record.
   * @param witness - Who vouches for it; the kernel unless said.
   * @returns Its sequence number.
   */
  function appendAccountabilityRecord(
    input: AccountabilityRecordInput,
    witness: Witness = 'kernel',
  ): number {
    let kref: KRef;
    let endpoint: string;
    if (input.kind === 'delivery') {
      [kref, endpoint] = [input.target, input.targetEndpoint];
    } else if (input.kind === 'conveyance') {
      [kref, endpoint] = [input.kref, input.to];
    } else if (input.kind === 'resolution') {
      [kref, endpoint] = [input.kpid, input.endpoint];
    } else {
      [kref, endpoint] = [input.kref, input.endpoint];
    }
    const crankNumber = Number(ctx.crankNumber.get());
    const seq = ctx.accountabilityRecords.append({
      kind: input.kind,
      witness,
      crank: crankNumber,
      kref,
      endpoint,
      sender: 'sender' in input ? input.sender : null,
      trace: 'traceId' in input ? (input.traceId ?? null) : null,
      data: JSON.stringify({ ...input, witness, crankNumber }),
    });
    adjustRecordCount(1);
    enforceRetention();
    return seq;
  }

  /**
   * Record an endpoint's first acquisition of an object, as carried by the
   * crank in progress.
   *
   * @param options - Options bag.
   * @param options.kref - The object.
   * @param options.endpoint - The endpoint acquiring it.
   */
  function recordIntroduction({
    kref,
    endpoint,
  }: {
    kref: KRef;
    endpoint: EndpointId;
  }): void {
    const delivery = ctx.currentDelivery;
    const record: AccountabilityRecordInput<IntroductionRecord> =
      delivery === undefined || delivery.via === 'ocap-url'
        ? {
            kind: 'introduction',
            kref,
            endpoint,
            sender: null,
            via: delivery?.via ?? 'unknown',
          }
        : {
            kind: 'introduction',
            kref,
            endpoint,
            sender: delivery.sender,
            via: delivery.via,
          };
    appendAccountabilityRecord(record);
  }

  /**
   * The trace fields of a record on a trace.
   *
   * @param trace - The trace, if any.
   * @returns The fields, or none.
   */
  function traced(trace: TraceContext): TraceFields;
  function traced(
    trace: TraceContext | undefined,
  ): TraceFields | Record<string, never>;
  // eslint-disable-next-line ocap/require-jsdoc
  function traced(
    trace: TraceContext | undefined,
  ): TraceFields | Record<string, never> {
    return trace === undefined
      ? {}
      : { traceId: trace.id, hop: trace.hop, hopLimit: trace.hopLimit };
  }

  /**
   * Record a message delivered to a tracked object, one the host attributed
   * to a party, or one on a trace. The arguments are kept if any tracker
   * asked for them.
   *
   * @param options - Options bag.
   * @param options.target - The object.
   * @param options.targetEndpoint - The endpoint it was delivered to.
   * @param options.sender - Who sent the message.
   * @param options.cause - The crank the message was issued in.
   * @param options.method - The method invoked.
   * @param options.message - The message.
   * @param options.attribution - What the host said about the act, if anything.
   * @param options.trace - The trace the message carried, if any.
   * @param options.recordArgs - Whether to keep the arguments.
   */
  function recordDelivery({
    target,
    targetEndpoint,
    sender,
    cause,
    method,
    message,
    attribution,
    trace,
    recordArgs,
  }: Pick<DeliveryRecord, 'target' | 'targetEndpoint' | 'sender' | 'cause'> & {
    method: string;
    message: KernelMessage;
    attribution?: Attribution | undefined;
    trace?: TraceContext | undefined;
    recordArgs: boolean;
  }): void {
    appendAccountabilityRecord({
      kind: 'delivery',
      ...traced(trace),
      target,
      targetEndpoint,
      sender,
      cause,
      method,
      slots: [...new Set(message.methargs.slots)],
      result: message.result ?? null,
      ...(recordArgs ? { args: message.methargs } : {}),
      wallClock: Date.now(),
      ...(attribution?.onBehalfOf === undefined
        ? {}
        : { onBehalfOf: attribution.onBehalfOf }),
      ...(attribution?.intent === undefined
        ? {}
        : { intent: attribution.intent }),
    });
  }

  /**
   * Record a tracked object carried to an endpoint.
   *
   * @param conveyance - The conveyance.
   * @param conveyance.trace - The trace it rode on, if any.
   */
  function recordConveyance({
    trace,
    ...conveyance
  }: DistributiveOmit<
    AccountabilityRecordInput<ConveyanceRecord>,
    'kind' | 'traceId' | 'hop'
  > & { trace?: TraceContext | undefined }): void {
    appendAccountabilityRecord({
      kind: 'conveyance',
      ...traced(trace),
      ...conveyance,
    });
  }

  /**
   * Record an endpoint being told of a settled promise, on a trace.
   *
   * @param resolution - The resolution.
   * @param resolution.trace - Its trace.
   */
  function recordResolution({
    trace,
    ...resolution
  }: Omit<
    AccountabilityRecordInput<ResolutionRecord>,
    'kind' | 'traceId' | 'hop' | 'hopLimit'
  > & { trace: TraceContext }): void {
    appendAccountabilityRecord({
      kind: 'resolution',
      ...traced(trace),
      ...resolution,
    });
  }

  /**
   * Record a tracked object newly written into the state of a vat's durable
   * object, as liveslots serialized it.
   *
   * @param incorporation - The incorporation.
   */
  function recordIncorporation(
    incorporation: Omit<AccountabilityRecordInput<IncorporationRecord>, 'kind'>,
  ): void {
    appendAccountabilityRecord(
      { kind: 'incorporation', ...incorporation },
      'liveslots',
    );
  }

  /**
   * Record a method invoked on an object of a vat's, on the vat's word.
   *
   * @param exercise - The exercise.
   * @param exercise.trace - The trace of the delivery it was reported from, if any.
   */
  function recordExercise({
    trace,
    ...exercise
  }: Omit<
    AccountabilityRecordInput<ExerciseRecord>,
    'kind' | 'traceId' | 'hop' | 'hopLimit'
  > & { trace?: TraceContext | undefined }): void {
    appendAccountabilityRecord(
      { kind: 'exercise', ...traced(trace), ...exercise },
      'vat',
    );
  }

  /**
   * Record a hand-off of an object to another, on the word of the vat that
   * declares it.
   *
   * @param conveyance - The conveyance.
   * @param conveyance.trace - The trace of the delivery it was declared in, if any.
   */
  function recordDeclaredConveyance({
    trace,
    ...conveyance
  }: Omit<
    Exclude<AccountabilityRecordInput<ConveyanceRecord>, { via: 'ocap-url' }>,
    'kind' | 'via' | 'traceId' | 'hop' | 'hopLimit'
  > & { trace?: TraceContext | undefined }): void {
    appendAccountabilityRecord(
      { kind: 'conveyance', via: 'declared', ...traced(trace), ...conveyance },
      'vat',
    );
  }

  /**
   * Read records, in the order written.
   *
   * @param filter - Which records; all of them if omitted.
   * @returns The records.
   */
  function getAccountabilityRecords(
    filter: AccountabilityRecordFilter = {},
  ): AccountabilityRecord[] {
    // Checked here, so that a bad filter is a refusal, not a store fault.
    assert(filter, AccountabilityRecordFilterStruct);
    return ctx.accountabilityRecords
      .query(filter)
      .map((row: AccountabilityRecordRow): AccountabilityRecord => ({
        ...(JSON.parse(row.data) as AccountabilityRecord),
        seq: row.seq,
      }));
  }

  /**
   * Delete records. Nothing else does.
   *
   * @param filter - Which records; all of them if omitted.
   * @returns How many were deleted.
   */
  function pruneAccountabilityRecords(
    filter: AccountabilityRecordFilter = {},
  ): number {
    assert(filter, AccountabilityRecordFilterStruct);
    const deleted = ctx.accountabilityRecords.delete(filter);
    adjustRecordCount(-deleted);
    return deleted;
  }

  /**
   * Set how many records to keep, and what to do past that. Records already
   * past a cap set to warn are warned of now; past one set to prune, they go
   * with the next record written.
   *
   * @param retention - The retention.
   */
  function setAccountabilityRetention(
    retention: AccountabilityRetention,
  ): void {
    assert(retention, AccountabilityRetentionStruct);
    ctx.accountabilityRetention = retention;
    if (
      retention.onFull === 'warn' &&
      getAccountabilityRecordCount() > retention.maxRecords
    ) {
      warnOfCap();
    }
  }

  /**
   * Get how many records are kept, and what is done past that.
   *
   * @returns The retention.
   */
  function getAccountabilityRetention(): AccountabilityRetention {
    return ctx.accountabilityRetention;
  }

  /**
   * Turn the recording of introductions on or off.
   *
   * @param enabled - Whether to record them.
   */
  function setIntroductionRecording(enabled: boolean): void {
    ctx.recordIntroductions = enabled;
  }

  /**
   * Keep an attestation. One the kernel already holds, by its signature, is
   * not kept twice.
   *
   * @param attestation - The attestation.
   */
  function addAttestation(attestation: StoredAttestation): void {
    const key = `${ATTESTATION_BASE}${attestation.kind}.${attestation.subject}`;
    const held = getAttestations({
      kind: attestation.kind,
      subject: attestation.subject,
    });
    if (held.some(({ signature }) => signature === attestation.signature)) {
      return;
    }
    ctx.kv.set(key, JSON.stringify([...held, attestation]));
  }

  /**
   * Read attestations.
   *
   * @param filter - Which attestations; all of them if omitted.
   * @param filter.kind - Of this kind.
   * @param filter.subject - About this subject.
   * @returns The attestations.
   */
  function getAttestations({
    kind,
    subject,
  }: {
    kind?: StoredAttestation['kind'];
    subject?: string;
  } = {}): StoredAttestation[] {
    const parse = (key: string): StoredAttestation[] => {
      const raw = ctx.kv.get(key);
      return raw === undefined ? [] : (JSON.parse(raw) as StoredAttestation[]);
    };
    if (kind !== undefined && subject !== undefined) {
      return parse(`${ATTESTATION_BASE}${kind}.${subject}`);
    }
    const prefix =
      kind === undefined ? ATTESTATION_BASE : `${ATTESTATION_BASE}${kind}.`;
    return [...getPrefixedKeys(prefix)]
      .flatMap(parse)
      .filter(
        (attestation) =>
          subject === undefined || attestation.subject === subject,
      );
  }

  /**
   * Keep the segments an object came with from the peer that owns it,
   * replacing any it came with before.
   *
   * @param kref - The object.
   * @param segments - The segments, as verified.
   */
  function setSegments(kref: KRef, segments: Segment[]): void {
    ctx.kv.set(`${SEGMENT_BASE}${kref}`, JSON.stringify(segments));
  }

  /**
   * Read the segments an object came with.
   *
   * @param kref - The object.
   * @returns The segments, from the peer's own back to the origin's; none
   * for an object that came with none, or did not come from a peer.
   */
  function getSegments(kref: KRef): Segment[] {
    const raw = ctx.kv.get(`${SEGMENT_BASE}${kref}`);
    return raw === undefined ? [] : (JSON.parse(raw) as Segment[]);
  }

  return {
    getTrackers,
    hasTrackedObjects,
    isTracked,
    trackObject,
    untrackObject,
    untrackAll,
    untrackEndpoint,
    recordIntroduction,
    recordDelivery,
    recordConveyance,
    recordResolution,
    recordIncorporation,
    recordExercise,
    recordDeclaredConveyance,
    getAccountabilityRecords,
    getAccountabilityRecordCount,
    getAccountabilityRetention,
    pruneAccountabilityRecords,
    setAccountabilityRetention,
    setIntroductionRecording,
    addAttestation,
    getAttestations,
    setSegments,
    getSegments,
  };
}
