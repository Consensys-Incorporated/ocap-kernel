import type { AccountabilityRecordFilter } from '@consensys/kernel-store';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import { assert } from '@metamask/superstruct';

import { buildChain } from './chain.ts';
import type { Chain } from './chain.ts';
import type { KernelSigner, Signed } from './signing.ts';
import { traceOfDelivery } from './trace.ts';
import {
  HISTORY_PAGE_LIMIT,
  HistoryOptionsStruct,
  TrackOptionsStruct,
} from './types.ts';
import type {
  AccountabilityRecord,
  AccountabilityRecordView,
  DeliveryRecord,
  HistoryOptions,
  TraceContext,
  TrackOptions,
} from './types.ts';
import { viewRecords } from './view.ts';
import { attempt } from '../KernelQueue.ts';
import type { KernelQueue } from '../KernelQueue.ts';
import { krefOf } from '../liveslots/kernel-marshal.ts';
import type { SlotValue } from '../liveslots/kernel-marshal.ts';
import type { KernelStore } from '../store/index.ts';
import { isPromiseRef } from '../store/utils/promise-ref.ts';
import { isEndpointId, isVatId } from '../types.ts';
import type { Cause, EndpointId, KRef, Sender } from '../types.ts';

/**
 * Who is calling and from which delivery, as the kernel saw it, not as the
 * caller says.
 */
export type CallContext = {
  caller: Sender;
  /** The crank the call was issued in, or `'async'` if it was issued outside one. */
  cause: Cause;
};

/**
 * The kernel's signed statement that a delivery happened, for the vat that
 * handled it to hand to whoever needs proof.
 */
export type Receipt = Signed<{ kind: 'receipt'; delivery: DeliveryRecord }>;

/**
 * The kernel service through which a holder of an object asks for a record of
 * what is done with it, and reads the record back. Its methods take the call
 * context first, supplied by the kernel; a vat calls them without it.
 *
 * The caller's identity is for the record, not for deciding who may do what.
 * Nothing here changes who may send what to whom.
 */
export type AccountabilityService = {
  /**
   * Start recording every message delivered to an object and every time it is
   * carried to an endpoint, in this kernel. Any holder may ask, though only
   * the owner may ask for the arguments; the object stays tracked until every
   * holder that asked has untracked it, or it is collected.
   */
  track(
    context: CallContext,
    obj: SlotValue,
    options?: TrackOptions,
  ): Promise<void>;
  /** Withdraw this caller's tracking of an object. */
  untrack(context: CallContext, obj: SlotValue): Promise<void>;
  /**
   * Read the records about an object, as a vat reads them, a page at a time:
   * up to `limit` records after record `afterSeq`, `HISTORY_PAGE_LIMIT` at
   * most and by default. The owner sees every record; another holder sees
   * only its own chain of custody and the deliveries it sent.
   */
  history(
    context: CallContext,
    obj: SlotValue,
    options?: HistoryOptions,
  ): Promise<AccountabilityRecordView[]>;
  /**
   * The caller's chain of custody for an object, back to its owner, each
   * holder resolved to the parties answerable for it.
   */
  chain(context: CallContext, obj: SlotValue): Promise<Chain>;
  /**
   * The records of a trace the caller took part in, in the order written and
   * as a vat reads them; none for a trace it did not.
   */
  trace(
    context: CallContext,
    traceId: string,
  ): Promise<AccountabilityRecordView[]>;
  /**
   * A signed receipt for the delivery the caller is handling. The kernel
   * knows which from the call's cause, so there is nothing to pass.
   *
   * @throws If the call was made outside a delivery, or the delivery left no
   * record, which it does unless its target was tracked or the host
   * attributed it.
   */
  receipt(context: CallContext): Promise<Receipt>;
  /**
   * Record, on the caller's word, that a method of an object of its was
   * invoked, as the `accountable` wrapper reports. The record names the
   * delivery the caller reported it from, and is on its trace.
   *
   * @throws If the object is not the caller's.
   */
  exercise(context: CallContext, obj: SlotValue, method: string): Promise<void>;
  /**
   * Record, on the caller's word, that it handed an object to another, as
   * the `convey` helper reports. The record names the delivery the caller
   * reported it from, and is on its trace.
   */
  convey(context: CallContext, obj: SlotValue, to: SlotValue): Promise<void>;
};

/**
 * Get the kref of an object a vat passed as an argument.
 *
 * @param obj - The argument.
 * @returns The kref.
 */
function objectKrefOf(obj: SlotValue): KRef {
  let kref: KRef;
  try {
    kref = krefOf(obj);
  } catch {
    throw Error('Argument must be a remotable');
  }
  if (isPromiseRef(kref)) {
    throw Error('Argument must be an object, not a promise');
  }
  return kref;
}

/**
 * Make the accountability kernel service.
 *
 * Each method does its reading or writing in a crank of its own: a method is
 * invoked in a turn of its own, during or after the crank that delivered the
 * call, and a write made into that crank would be lost with it if it aborted.
 *
 * @param options - Options bag.
 * @param options.kernelStore - The kernel's store.
 * @param options.kernelQueue - The kernel's run queue.
 * @param options.signer - The kernel's signer.
 * @returns The service.
 */
export function makeAccountabilityService({
  kernelStore,
  kernelQueue,
  signer,
}: {
  kernelStore: KernelStore;
  kernelQueue: KernelQueue;
  signer: KernelSigner;
}): AccountabilityService {
  const endpointExists = (endpointId: EndpointId | 'kernel'): boolean =>
    isVatId(endpointId)
      ? kernelStore.isVatActive(endpointId)
      : endpointId !== 'kernel' && kernelStore.isRemoteKnown(endpointId);

  /**
   * A record as a trace shows it to an endpoint: a delivery's recorded
   * arguments are what other holders said to the object, which the owner
   * alone is entitled to hear.
   *
   * @param record - The record.
   * @param caller - Who is reading the trace.
   * @returns The record, without the arguments unless the caller owns the
   * target.
   */
  const withoutArgsUnlessOwner = (
    record: AccountabilityRecord,
    caller: Sender,
  ): AccountabilityRecord => {
    if (record.kind !== 'delivery' || !('args' in record)) {
      return record;
    }
    const { args: _args, ...rest } = record;
    // The endpoint delivered to, not the owner now: the object may be gone.
    return record.targetEndpoint === caller ? record : rest;
  };

  return makeDefaultExo('accountabilityService', {
    async track(
      { caller }: CallContext,
      obj: SlotValue,
      options: TrackOptions = {},
    ): Promise<void> {
      const kref = objectKrefOf(obj);
      assert(options, TrackOptionsStruct);
      await kernelQueue.enqueueInbox('track an object', async () =>
        attempt(() => {
          // A deleted endpoint's tracking went with it; a send it left queued
          // must not write more, which nothing would withdraw.
          if (!endpointExists(caller)) {
            throw Error(`${caller} no longer exists`);
          }
          // An orphaned object's tracking went with its owner, and a pin put
          // on it now, nothing would withdraw.
          const owner = kernelStore.getOwner(kref);
          if (owner === undefined) {
            throw Error(`${kref} no longer has an owner`);
          }
          if (options.recordArgs && owner !== caller) {
            throw Error(`only the owner of ${kref} may record its arguments`);
          }
          kernelStore.trackObject(kref, caller, options);
        }),
      );
    },

    async untrack({ caller }: CallContext, obj: SlotValue): Promise<void> {
      const kref = objectKrefOf(obj);
      await kernelQueue.enqueueInbox('untrack an object', async () =>
        attempt(() => {
          kernelStore.untrackObject(kref, caller);
        }),
      );
    },

    async history(
      { caller }: CallContext,
      obj: SlotValue,
      options: HistoryOptions = {},
    ): Promise<AccountabilityRecordView[]> {
      const kref = objectKrefOf(obj);
      assert(options, HistoryOptionsStruct);
      const { limit = HISTORY_PAGE_LIMIT } = options;
      const pageAfter = (
        afterSeq: number | undefined,
        want: number,
      ): AccountabilityRecordFilter => ({
        kref,
        limit: want,
        ...(afterSeq === undefined ? {} : { afterSeq }),
      });
      return kernelQueue.enqueueInbox("read an object's history", async () =>
        attempt(() => {
          if (kernelStore.getOwner(kref) === caller) {
            return harden(
              viewRecords(
                kernelStore,
                kernelStore.getAccountabilityRecords(
                  pageAfter(options.afterSeq, limit),
                ),
              ),
            );
          }
          // An introduction is written on a first acquisition only, so one
          // the caller conveyed would tell it whether the receiver already
          // held the object. Those are dropped after the read, so a page is
          // filled from as many reads as that takes.
          const page: AccountabilityRecord[] = [];
          let { afterSeq } = options;
          let want = limit;
          do {
            const read = kernelStore.getAccountabilityRecords({
              ...pageAfter(afterSeq, want),
              involving: caller,
            });
            page.push(
              ...read.filter(
                (record) =>
                  record.kind !== 'introduction' || record.endpoint === caller,
              ),
            );
            if (read.length < want) {
              break;
            }
            afterSeq = read.at(-1)?.seq;
            want = limit - page.length;
          } while (want > 0);
          return harden(viewRecords(kernelStore, page));
        }),
      );
    },

    async chain({ caller }: CallContext, obj: SlotValue): Promise<Chain> {
      const kref = objectKrefOf(obj);
      return kernelQueue.enqueueInbox('read a chain of custody', async () =>
        attempt(() =>
          harden(
            buildChain({
              kernelStore,
              kref,
              holder: caller,
              peerId: kernelStore.getRemoteIdentityValue('peerId'),
            }),
          ),
        ),
      );
    },

    async trace(
      { caller }: CallContext,
      traceId: string,
    ): Promise<AccountabilityRecordView[]> {
      if (typeof traceId !== 'string') {
        throw Error('Argument must be a trace ID');
      }
      return kernelQueue.enqueueInbox('read a trace', async () =>
        attempt(() =>
          harden(
            viewRecords(
              kernelStore,
              kernelStore.getAccountabilityRecords({
                trace: traceId,
                involving: caller,
                limit: 1,
              }).length === 0
                ? []
                : kernelStore
                    .getAccountabilityRecords({ trace: traceId })
                    .map((record) => withoutArgsUnlessOwner(record, caller)),
            ),
          ),
        ),
      );
    },

    async receipt({ caller, cause }: CallContext): Promise<Receipt> {
      if (typeof cause !== 'number') {
        throw Error('the call was made outside a delivery');
      }
      const { records, incarnationId } = await kernelQueue.enqueueInbox(
        'read a delivery record',
        async () =>
          attempt(() => ({
            records: kernelStore.getAccountabilityRecords({
              kind: 'delivery',
              witness: 'kernel',
              endpoint: caller,
              crank: cause,
            }) as DeliveryRecord[],
            incarnationId: kernelStore.getIncarnationId(),
          })),
      );
      const [delivery] = records;
      if (delivery === undefined) {
        throw Error(
          `no record of the delivery to ${caller} in crank ${cause}; its target was not tracked and the host did not attribute it`,
        );
      }
      return signer.sign({ kind: 'receipt', delivery }, { incarnationId });
    },

    async exercise(
      { caller, cause }: CallContext,
      obj: SlotValue,
      method: string,
    ): Promise<void> {
      const kref = objectKrefOf(obj);
      if (typeof method !== 'string') {
        throw Error('Argument must be a method name');
      }
      if (!isVatId(caller) || kernelStore.getOwner(kref) !== caller) {
        throw Error(`${kref} is not the caller's to report exercised`);
      }
      await kernelQueue.enqueueInbox('record an exercise', async () =>
        attempt(() =>
          kernelStore.recordExercise({
            kref,
            endpoint: caller,
            method,
            cause,
            trace: traceOfReport(caller, cause),
          }),
        ),
      );
    },

    async convey(
      { caller, cause }: CallContext,
      obj: SlotValue,
      to: SlotValue,
    ): Promise<void> {
      const kref = objectKrefOf(obj);
      const carrier = objectKrefOf(to);
      if (!isVatId(caller)) {
        throw Error('only a vat declares a conveyance');
      }
      await kernelQueue.enqueueInbox('record a conveyance', async () =>
        attempt(() =>
          kernelStore.recordDeclaredConveyance({
            kref,
            sender: caller,
            to: kernelStore.getOwner(carrier) ?? 'kernel',
            carrier,
            cause,
            trace: traceOfReport(caller, cause),
          }),
        ),
      );
    },
  });

  /**
   * The trace of the delivery a vat reports from, or from a callback
   * scheduled in, if the delivery was traced.
   *
   * @param caller - The vat.
   * @param cause - The call's cause.
   * @returns The trace, if any.
   */
  function traceOfReport(
    caller: Sender,
    cause: Cause,
  ): TraceContext | undefined {
    const crank = typeof cause === 'object' ? cause.crankNumber : cause;
    return typeof crank === 'number' && isEndpointId(caller)
      ? traceOfDelivery({ kernelStore, endpoint: caller, crank })
      : undefined;
  }
}
