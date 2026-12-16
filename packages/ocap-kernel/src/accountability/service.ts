import type { AccountabilityRecordFilter } from '@consensys/kernel-store';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import { assert } from '@metamask/superstruct';

import {
  HISTORY_PAGE_LIMIT,
  HistoryOptionsStruct,
  TrackOptionsStruct,
} from './types.ts';
import type {
  AccountabilityRecord,
  AccountabilityRecordView,
  HistoryOptions,
  TrackOptions,
} from './types.ts';
import { viewRecords } from './view.ts';
import { attempt } from '../KernelQueue.ts';
import type { KernelQueue } from '../KernelQueue.ts';
import { krefOf } from '../liveslots/kernel-marshal.ts';
import type { SlotValue } from '../liveslots/kernel-marshal.ts';
import type { KernelStore } from '../store/index.ts';
import { isPromiseRef } from '../store/utils/promise-ref.ts';
import { isVatId } from '../types.ts';
import type { EndpointId, KRef, Sender } from '../types.ts';

/** Who is calling, as the kernel saw it, not as the caller says. */
export type Caller = { caller: Sender };

/**
 * The kernel service through which a holder of an object asks for a record of
 * what is done with it, and reads the record back. Its methods take the
 * caller first, supplied by the kernel; a vat calls them without it.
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
  track(caller: Caller, obj: SlotValue, options?: TrackOptions): Promise<void>;
  /** Withdraw this caller's tracking of an object. */
  untrack(caller: Caller, obj: SlotValue): Promise<void>;
  /**
   * Read the records about an object, as a vat reads them, a page at a time:
   * up to `limit` records after record `afterSeq`, `HISTORY_PAGE_LIMIT` at
   * most and by default. The owner sees every record; another holder sees
   * only its own chain of custody and the deliveries it sent.
   */
  history(
    caller: Caller,
    obj: SlotValue,
    options?: HistoryOptions,
  ): Promise<AccountabilityRecordView[]>;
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
 * @returns The service.
 */
export function makeAccountabilityService({
  kernelStore,
  kernelQueue,
}: {
  kernelStore: KernelStore;
  kernelQueue: KernelQueue;
}): AccountabilityService {
  const endpointExists = (endpointId: EndpointId | 'kernel'): boolean =>
    isVatId(endpointId)
      ? kernelStore.isVatActive(endpointId)
      : endpointId !== 'kernel' && kernelStore.isRemoteKnown(endpointId);

  return makeDefaultExo('accountabilityService', {
    async track(
      { caller }: Caller,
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

    async untrack({ caller }: Caller, obj: SlotValue): Promise<void> {
      const kref = objectKrefOf(obj);
      await kernelQueue.enqueueInbox('untrack an object', async () =>
        attempt(() => {
          kernelStore.untrackObject(kref, caller);
        }),
      );
    },

    async history(
      { caller }: Caller,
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
  });
}
