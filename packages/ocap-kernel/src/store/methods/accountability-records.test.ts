import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import type { Logger } from '@consensys/logger';
import { describe, it, expect, beforeEach, vi } from 'vitest';

import { kser } from '../../liveslots/kernel-marshal.ts';
import type { Segment } from '../../accountability/segments.ts';
import type { ConveyanceRecord } from '../../accountability/types.ts';
import type { KRef } from '../../types.ts';
import { asKRef, asRemoteId, asVatId, asVRef } from '../../../test/branded.ts';
import { makeMapKernelDatabase } from '../../../test/storage.ts';
import { makeKernelStore } from '../index.ts';
import { isStoreFault } from '../utils/store-fault.ts';

const v1 = asVatId('v1');
const v2 = asVatId('v2');
const r0 = asRemoteId('r0');

describe('accountability record methods', () => {
  let kdb: ReturnType<typeof makeMapKernelDatabase>;
  let kernelStore: ReturnType<typeof makeKernelStore>;
  let ko1: KRef;

  beforeEach(() => {
    kdb = makeMapKernelDatabase();
    kernelStore = makeKernelStore(kdb);
    ko1 = kernelStore.initKernelObject(v1);
  });

  describe('tracking', () => {
    it('tracks an object for each holder that asks, until the last untracks it', () => {
      expect(kernelStore.isTracked(ko1)).toBe(false);
      kernelStore.trackObject(ko1, v1, { recordArgs: true });
      kernelStore.trackObject(ko1, v2);
      expect(kernelStore.isTracked(ko1)).toBe(true);
      expect(kernelStore.getTrackers(ko1)).toStrictEqual({
        v1: { recordArgs: true },
        v2: {},
      });
      expect(kernelStore.untrackObject(ko1, v1)).toBe(true);
      expect(kernelStore.isTracked(ko1)).toBe(true);
      expect(kernelStore.untrackObject(ko1, v2)).toBe(true);
      expect(kernelStore.isTracked(ko1)).toBe(false);
      expect(kernelStore.getTrackers(ko1)).toStrictEqual({});
    });

    it('pins the object once, for as long as anyone tracks it', () => {
      kernelStore.trackObject(ko1, v1);
      kernelStore.trackObject(ko1, v2);
      expect(kernelStore.getPinCount(ko1)).toBe(1);
      kernelStore.untrackObject(ko1, v1);
      expect(kernelStore.getPinCount(ko1)).toBe(1);
      kernelStore.untrackObject(ko1, v2);
      expect(kernelStore.getPinCount(ko1)).toBe(0);
    });

    it('reports an untrack by a holder that was not tracking', () => {
      kernelStore.trackObject(ko1, v1);
      expect(kernelStore.untrackObject(ko1, v2)).toBe(false);
      expect(kernelStore.isTracked(ko1)).toBe(true);
    });

    it('replaces what a holder asked for when it tracks again', () => {
      kernelStore.trackObject(ko1, v1, { recordArgs: true });
      kernelStore.trackObject(ko1, v1);
      expect(kernelStore.getTrackers(ko1)).toStrictEqual({ v1: {} });
    });

    it('forgets the trackers of a deleted object', () => {
      kernelStore.trackObject(ko1, v1);
      kernelStore.deleteKernelObject(ko1);
      expect(kernelStore.isTracked(ko1)).toBe(false);
      expect(kernelStore.hasTrackedObjects()).toBe(false);
      expect(kdb.kernelKVStore.get(`tracker.${v1}.${ko1}`)).toBeUndefined();
    });

    it('counts the objects tracked, not the trackers', () => {
      const ko2 = kernelStore.initKernelObject(v1);
      kernelStore.trackObject(ko1, v1);
      kernelStore.trackObject(ko1, v2);
      kernelStore.trackObject(ko2, v2);
      expect(kernelStore.hasTrackedObjects()).toBe(true);
      kernelStore.untrackObject(ko1, v1);
      kernelStore.untrackObject(ko1, v2);
      expect(kernelStore.hasTrackedObjects()).toBe(true);
      kernelStore.untrackObject(ko2, v2);
      expect(kernelStore.hasTrackedObjects()).toBe(false);
    });

    it('looks nothing up while nothing is tracked', () => {
      const reads = vi.spyOn(kdb.kernelKVStore, 'get');
      const trackedReads = () =>
        reads.mock.calls.filter(([key]) => key.startsWith('tracked.')).length;
      expect(kernelStore.isTracked(ko1)).toBe(false);
      expect(kernelStore.getTrackers(ko1)).toStrictEqual({});
      kernelStore.deleteKernelObject(kernelStore.initKernelObject(v1));
      expect(trackedReads()).toBe(0);
      kernelStore.trackObject(ko1, v1);
      expect(kernelStore.isTracked(ko1)).toBe(true);
      expect(trackedReads()).toBeGreaterThan(0);
    });

    it('forgets the tracking of a crank that rolls back', async () => {
      const sqlStore = makeKernelStore(
        await makeSQLKernelDatabase({ dbFilename: ':memory:' }),
      );
      const kref = sqlStore.initKernelObject(v1);
      sqlStore.startCrank();
      sqlStore.createCrankSavepoint('crank');
      sqlStore.trackObject(kref, v2);
      expect(sqlStore.hasTrackedObjects()).toBe(true);
      sqlStore.rollbackCrank('crank');
      sqlStore.endCrank();
      expect([
        sqlStore.hasTrackedObjects(),
        sqlStore.isTracked(kref),
      ]).toStrictEqual([false, false]);
    });

    it('untracks everything a deleted endpoint tracked, and nothing else', () => {
      const ko2 = kernelStore.initKernelObject(v1);
      const ko3 = kernelStore.initKernelObject(v1);
      kernelStore.trackObject(ko1, v2);
      kernelStore.trackObject(ko2, v2);
      kernelStore.trackObject(ko2, r0);
      kernelStore.trackObject(ko3, r0);

      kernelStore.deleteEndpoint(v2);

      expect(kernelStore.getTrackers(ko1)).toStrictEqual({});
      expect(kernelStore.getPinCount(ko1)).toBe(0);
      expect(kernelStore.getTrackers(ko2)).toStrictEqual({ r0: {} });
      expect(kernelStore.getPinCount(ko2)).toBe(1);
      expect(kernelStore.getTrackers(ko3)).toStrictEqual({ r0: {} });
      expect(kernelStore.hasTrackedObjects()).toBe(true);
    });

    it('untracks the exports of a vat being cleaned up', () => {
      kernelStore.addCListEntry(v1, ko1, asVRef('o+1'));
      kernelStore.trackObject(ko1, v1);
      kernelStore.trackObject(ko1, v2);
      kernelStore.markVatAsTerminated(v1);

      kernelStore.cleanupTerminatedVat(v1);

      expect(kernelStore.isTracked(ko1)).toBe(false);
      expect(kernelStore.getPinCount(ko1)).toBe(0);
    });
  });

  describe('recordIntroduction', () => {
    it.each([
      [
        'a message',
        { via: 'message', sender: v2 },
        { sender: 'v2', via: 'message' },
      ],
      [
        'a notify',
        { via: 'notify', sender: 'kernel' },
        { sender: 'kernel', via: 'notify' },
      ],
      [
        'an ocap URL redemption',
        { via: 'ocap-url' },
        { sender: null, via: 'ocap-url' },
      ],
      ['no delivery context', undefined, { sender: null, via: 'unknown' }],
    ] as const)(
      'records an acquisition carried by %s',
      (_what, context, expected) => {
        kernelStore.startCrank();
        kernelStore.incrementCrankNumber();
        kernelStore.setCurrentDelivery(context);
        kernelStore.recordIntroduction({ kref: ko1, endpoint: r0 });
        expect(kernelStore.getAccountabilityRecords()).toStrictEqual([
          {
            seq: 1,
            kind: 'introduction',
            witness: 'kernel',
            crankNumber: 1,
            kref: ko1,
            endpoint: r0,
            ...expected,
          },
        ]);
      },
    );
  });

  describe('recordDelivery', () => {
    const message = {
      methargs: kser(['doIt', ['x']]),
      result: asKRef('kp3'),
    };

    it('records the message without its arguments', () => {
      kernelStore.trackObject(ko1, v1);
      kernelStore.recordDelivery({
        target: ko1,
        targetEndpoint: v1,
        sender: v2,
        cause: 4,
        method: 'doIt',
        recordArgs: false,
        message: {
          ...message,
          methargs: { ...message.methargs, slots: [ko1, ko1] },
        },
      });
      expect(kernelStore.getAccountabilityRecords()).toStrictEqual([
        {
          seq: 1,
          kind: 'delivery',
          witness: 'kernel',
          crankNumber: 0,
          target: ko1,
          targetEndpoint: v1,
          sender: v2,
          cause: 4,
          method: 'doIt',
          slots: [ko1],
          result: 'kp3',
          wallClock: expect.any(Number),
        },
      ]);
    });

    it('keeps what the host said about an attributed send', () => {
      const intent = {
        kind: 'intent' as const,
        subject: ko1,
        party: 'ed25519:00',
        payload: { method: 'doIt' },
        signature: '00',
      };
      kernelStore.recordDelivery({
        target: ko1,
        targetEndpoint: v1,
        sender: 'kernel',
        cause: 'async',
        method: 'doIt',
        recordArgs: false,
        message: { methargs: message.methargs },
        attribution: { onBehalfOf: 'ed25519:00', intent },
      });
      expect(kernelStore.getAccountabilityRecords()[0]).toStrictEqual(
        expect.objectContaining({ onBehalfOf: 'ed25519:00', intent }),
      );
    });

    it.each([
      { recordArgs: true, asked: false },
      { recordArgs: false, asked: true },
    ])(
      'keeps the arguments as told, recordArgs $recordArgs, not as a tracker asked',
      ({ recordArgs, asked }) => {
        kernelStore.trackObject(ko1, v2, { recordArgs: asked });
        kernelStore.recordDelivery({
          target: ko1,
          targetEndpoint: v1,
          sender: v2,
          cause: 'async',
          method: 'doIt',
          recordArgs,
          message: { methargs: message.methargs },
        });
        const records = kernelStore.getAccountabilityRecords();
        expect(records.map((record) => 'args' in record)).toStrictEqual([
          recordArgs,
        ]);
        expect(records[0]).toStrictEqual(
          expect.objectContaining({
            result: null,
            ...(recordArgs ? { args: message.methargs } : {}),
          }),
        );
      },
    );
  });

  describe('attestations', () => {
    const attestation = (subject: string, signature: string) => ({
      kind: 'implementer' as const,
      subject,
      party: 'ed25519:00',
      payload: null,
      signature,
    });

    it('keeps each attestation once, and reads them back by kind and subject', () => {
      kernelStore.addAttestation(attestation('sha256:00', 'a'));
      kernelStore.addAttestation(attestation('sha256:00', 'a'));
      kernelStore.addAttestation(attestation('sha256:00', 'b'));
      kernelStore.addAttestation(attestation('sha256:01', 'c'));
      kernelStore.addAttestation({
        ...attestation('peer', 'd'),
        kind: 'operator',
        countersignature: {
          signer: 'peer',
          incarnationId: 'i',
          signature: 'e',
        },
      });
      const signatures = (
        filter?: Parameters<typeof kernelStore.getAttestations>[0],
      ) =>
        kernelStore.getAttestations(filter).map(({ signature }) => signature);
      expect(signatures()).toStrictEqual(['a', 'b', 'c', 'd']);
      expect(signatures({ kind: 'implementer' })).toStrictEqual([
        'a',
        'b',
        'c',
      ]);
      expect(
        signatures({ kind: 'implementer', subject: 'sha256:01' }),
      ).toStrictEqual(['c']);
      expect(signatures({ subject: 'peer' })).toStrictEqual(['d']);
      expect(
        kernelStore.getAttestations({ kind: 'operator' })[0],
      ).toHaveProperty('countersignature');
    });
  });

  it('keeps the segments an object came with, the latest only', () => {
    const segment = (signer: string) =>
      ({
        payload: {
          kind: 'segment',
          ref: 'ro+1',
          kref: 'ko9',
          owner: 'v9',
          hops: [],
        },
        signer,
        incarnationId: 'inc',
        signature: 'sig',
      }) as unknown as Segment;
    expect(kernelStore.getSegments(asKRef('ko1'))).toStrictEqual([]);
    kernelStore.setSegments(asKRef('ko1'), [segment('a'), segment('b')]);
    kernelStore.setSegments(asKRef('ko1'), [segment('c')]);
    expect(kernelStore.getSegments(asKRef('ko1'))).toStrictEqual([
      segment('c'),
    ]);
    expect(kernelStore.getSegments(asKRef('ko2'))).toStrictEqual([]);
  });

  it('stamps a delivery and a conveyance with the trace they are on, and reads them back by it', () => {
    const trace = { id: 'trace-1', hop: 2, hopLimit: 8 };
    kernelStore.recordDelivery({
      target: ko1,
      targetEndpoint: v1,
      sender: v2,
      cause: 4,
      method: 'doIt',
      recordArgs: false,
      message: { methargs: { body: '', slots: [] } },
      trace,
    });
    kernelStore.recordConveyance({
      kref: ko1,
      sender: v2,
      to: v1,
      via: 'message',
      carrier: ko1,
      trace,
    });
    kernelStore.recordConveyance({
      kref: ko1,
      sender: v2,
      to: v1,
      via: 'message',
      carrier: ko1,
    });
    expect(
      kernelStore
        .getAccountabilityRecords({ trace: 'trace-1' })
        .map((record) => {
          const { seq, kind, traceId, hop } = record as ConveyanceRecord;
          return [seq, kind, traceId, hop];
        }),
    ).toStrictEqual([
      [1, 'delivery', 'trace-1', 2],
      [2, 'conveyance', 'trace-1', 2],
    ]);
  });

  it('records a resolution on a trace', () => {
    kernelStore.recordResolution({
      kpid: asKRef('kp3'),
      endpoint: v1,
      sender: v2,
      rejected: false,
      slots: [ko1],
      trace: { id: 'trace-1', hop: 1, hopLimit: 8 },
    });
    expect(
      kernelStore.getAccountabilityRecords({ trace: 'trace-1' }),
    ).toStrictEqual([
      {
        seq: 1,
        kind: 'resolution',
        witness: 'kernel',
        crankNumber: 0,
        traceId: 'trace-1',
        hop: 1,
        hopLimit: 8,
        kpid: 'kp3',
        endpoint: v1,
        sender: v2,
        rejected: false,
        slots: [ko1],
      },
    ]);
  });

  it.each([
    ['a notify', { sender: v1, via: 'notify', carrier: asKRef('kp2') }],
    [
      'an ocap URL redemption',
      { sender: null, via: 'ocap-url', carrier: null },
    ],
  ] as const)('records a conveyance by %s', (_what, how) => {
    kernelStore.recordConveyance({ kref: ko1, to: r0, ...how });
    expect(kernelStore.getAccountabilityRecords({ kref: ko1 })).toStrictEqual([
      {
        seq: 1,
        kind: 'conveyance',
        witness: 'kernel',
        crankNumber: 0,
        kref: ko1,
        to: r0,
        ...how,
      },
    ]);
  });

  describe('getAccountabilityRecords and pruneAccountabilityRecords', () => {
    beforeEach(() => {
      kernelStore.recordConveyance({
        kref: ko1,
        sender: v1,
        to: v2,
        via: 'message',
        carrier: ko1,
      });
      kernelStore.recordConveyance({
        kref: ko1,
        sender: v2,
        to: r0,
        via: 'message',
        carrier: ko1,
      });
    });

    it('reads the records a filter selects', () => {
      expect(
        kernelStore
          .getAccountabilityRecords({ involving: v2 })
          .map((record) => record.seq),
      ).toStrictEqual([1, 2]);
      expect(
        kernelStore
          .getAccountabilityRecords({ endpoint: r0 })
          .map((record) => record.seq),
      ).toStrictEqual([2]);
    });

    it('deletes the records a filter selects and nothing else', () => {
      expect(kernelStore.pruneAccountabilityRecords({ endpoint: v2 })).toBe(1);
      expect(
        kernelStore.getAccountabilityRecords().map((record) => record.seq),
      ).toStrictEqual([2]);
    });

    it.each([
      'getAccountabilityRecords',
      'pruneAccountabilityRecords',
    ] as const)(
      '%s refuses a bad filter as a plain error, not a store fault',
      (method) => {
        let error: unknown;
        try {
          kernelStore[method]({ limit: -1 });
        } catch (thrown) {
          error = thrown;
        }
        expect(error).toBeInstanceOf(Error);
        expect(isStoreFault(error)).toBe(false);
      },
    );
  });

  describe('retention', () => {
    const introduce = (howMany: number): void => {
      for (let i = 0; i < howMany; i++) {
        kernelStore.recordIntroduction({ kref: ko1, endpoint: v2 });
      }
    };

    it('keeps a million records and warns by default', () => {
      expect(kernelStore.getAccountabilityRetention()).toStrictEqual({
        maxRecords: 1_000_000,
        onFull: 'warn',
      });
    });

    it('counts the records as they are written and pruned', () => {
      expect(kernelStore.getAccountabilityRecordCount()).toBe(0);
      introduce(3);
      expect(kernelStore.getAccountabilityRecordCount()).toBe(3);
      kernelStore.pruneAccountabilityRecords({ limit: 2 });
      expect(kernelStore.getAccountabilityRecordCount()).toBe(1);
    });

    it.each([
      ['as each record passes it', 0, 4, [3, 4]],
      ['all at once, when the cap is lowered under them', 5, 1, [5, 6]],
    ])(
      'deletes the oldest past the cap when told to prune, %s',
      (_how, before, after, kept) => {
        introduce(before);
        kernelStore.setAccountabilityRetention({
          maxRecords: 2,
          onFull: 'prune',
        });
        introduce(after);
        expect(
          kernelStore.getAccountabilityRecords().map((record) => record.seq),
        ).toStrictEqual(kept);
        expect(kernelStore.getAccountabilityRecordCount()).toBe(2);
      },
    );

    it('refuses a retention it cannot keep', () => {
      expect(() =>
        kernelStore.setAccountabilityRetention({
          maxRecords: 0,
          onFull: 'prune',
        }),
      ).toThrow(/maxRecords/u);
    });

    describe('warning', () => {
      let warn: ReturnType<typeof vi.fn>;

      beforeEach(() => {
        warn = vi.fn();
        const logger = { warn, subLogger: () => logger } as unknown as Logger;
        kernelStore = makeKernelStore(kdb, logger);
        ko1 = kernelStore.initKernelObject(v1);
      });

      it('warns as the cap is passed, and again once a prune brings the count back under it', () => {
        kernelStore.setAccountabilityRetention({
          maxRecords: 2,
          onFull: 'warn',
        });
        introduce(4);
        expect(kernelStore.getAccountabilityRecordCount()).toBe(4);
        expect(warn).toHaveBeenCalledOnce();
        expect(warn.mock.calls[0]?.[0]).toMatch(/retention cap of 2/u);
        kernelStore.pruneAccountabilityRecords({ limit: 3 });
        introduce(2);
        expect(warn).toHaveBeenCalledTimes(2);
      });

      it('warns when a cap is set under the records it already holds', () => {
        introduce(3);
        kernelStore.setAccountabilityRetention({
          maxRecords: 2,
          onFull: 'warn',
        });
        expect(warn).toHaveBeenCalledOnce();
        introduce(1);
        expect(warn).toHaveBeenCalledOnce();
      });
    });

    it.each(['reset', 'clear'] as const)(
      'starts the count over when the store is %s',
      (how) => {
        introduce(3);
        kernelStore[how]();
        expect(kernelStore.getAccountabilityRecordCount()).toBe(0);
        expect(kernelStore.getAccountabilityRecords()).toStrictEqual([]);
      },
    );

    it('counts no lower than nothing, for a table that predates the count', () => {
      kdb.accountabilityRecords.append({
        kind: 'introduction',
        witness: 'kernel',
        crank: 0,
        kref: ko1,
        endpoint: v2,
        sender: null,
        trace: null,
        data: '{}',
      });
      expect(kernelStore.pruneAccountabilityRecords()).toBe(1);
      expect(kernelStore.getAccountabilityRecordCount()).toBe(0);
    });

    it('restores the count when a crank rolls back', async () => {
      const sqlStore = makeKernelStore(
        await makeSQLKernelDatabase({ dbFilename: ':memory:' }),
      );
      const kref = sqlStore.initKernelObject(v1);
      sqlStore.startCrank();
      sqlStore.createCrankSavepoint('crank');
      sqlStore.recordIntroduction({ kref, endpoint: v2 });
      expect(sqlStore.getAccountabilityRecordCount()).toBe(1);
      sqlStore.rollbackCrank('crank');
      sqlStore.endCrank();
      expect(sqlStore.getAccountabilityRecordCount()).toBe(0);
      expect(sqlStore.getAccountabilityRecords()).toStrictEqual([]);
    });
  });
});
