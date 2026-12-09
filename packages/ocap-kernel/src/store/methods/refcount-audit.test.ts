import type { KernelDatabase, KVStore } from '@consensys/kernel-store';
import { describe, it, expect, beforeEach } from 'vitest';

import { asVatId, asVRef } from '../../../test/branded.ts';
import { makeMapKernelDatabase } from '../../../test/storage.ts';
import type { KRef, VatConfig, VatId } from '../../types.ts';
import { makeKernelStore } from '../index.ts';
import type { CrankBufferItem } from '../types.ts';

const v1 = asVatId('v1');

describe('reference count audit', () => {
  let kernelDatabase: KernelDatabase;
  let kernelStore: ReturnType<typeof makeKernelStore>;

  /**
   * The raw KV store, for writing rows the store's own methods never would.
   * Read through a function because the cases below are built before
   * `beforeEach` has made a database.
   *
   * @returns The KV store the running test is using.
   */
  const kv = (): KVStore => kernelDatabase.kernelKVStore;

  /**
   * Corrupt a row by overwriting it with a value the store would not produce.
   *
   * @param value - The raw value to write.
   * @returns A function that writes it at a given key.
   */
  const setValue =
    (value: string) =>
    (key: string): void => {
      kv().set(key, value);
    };

  /**
   * Register and initialize an endpoint so it can hold c-list entries.
   *
   * @param vatIds - The vats to bring into existence.
   */
  function givenVats(...vatIds: VatId[]): void {
    for (const vatId of vatIds) {
      kernelStore.setVatConfig(vatId, { sourceSpec: 'x' } as VatConfig);
      kernelStore.initEndpoint(vatId);
    }
  }

  beforeEach(() => {
    kernelDatabase = makeMapKernelDatabase();
    kernelStore = makeKernelStore(kernelDatabase);
    kernelStore.markInitialized();
    givenVats(v1, asVatId('v2'), asVatId('v3'));
  });

  describe('auditRefCounts', () => {
    it('finds nothing wrong in an empty store', () => {
      expect(kernelStore.auditRefCounts()).toStrictEqual([]);
    });

    it.each([
      {
        what: 'an export',
        act: (kref: KRef) => kref,
      },
      {
        what: 'an export plus one importer',
        act: (kref: KRef) => {
          kernelStore.translateRefKtoE(asVatId('v2'), kref, true);
          return kref;
        },
      },
      {
        what: 'an export plus two importers',
        act: (kref: KRef) => {
          kernelStore.translateRefKtoE(asVatId('v2'), kref, true);
          kernelStore.translateRefKtoE(asVatId('v3'), kref, true);
          return kref;
        },
      },
      {
        what: 'a dropped import',
        act: (kref: KRef) => {
          kernelStore.translateRefKtoE(asVatId('v2'), kref, true);
          kernelStore.clearReachableFlag(asVatId('v2'), kref);
          return kref;
        },
      },
      {
        what: 'a retired import',
        act: (kref: KRef) => {
          kernelStore.translateRefKtoE(asVatId('v2'), kref, true);
          kernelStore.clearReachableFlag(asVatId('v2'), kref);
          kernelStore.forgetKref(asVatId('v2'), kref);
          return kref;
        },
      },
      {
        what: 'a pin',
        act: (kref: KRef) => {
          kernelStore.pinObject(kref);
          return kref;
        },
      },
      {
        what: 'a queued message',
        act: (kref: KRef) => {
          kernelStore.enqueueRun({
            type: 'send',
            target: kref,
            message: { methargs: { body: '#[]', slots: [kref] }, result: null },
            sender: v1,
            cause: 1,
          });
          kernelStore.incrementRefCount(kref, 'queue|target');
          kernelStore.incrementRefCount(kref, 'queue|slot');
          return kref;
        },
      },
    ])('holds for $what', ({ act }) => {
      act(kernelStore.exportFromEndpoint(v1, asVRef('o+1')));

      expect(kernelStore.auditRefCounts()).toStrictEqual([]);
    });

    it('credits a promise-queue entry written before provenance was kept', () => {
      const koid = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      const kpid = kernelStore.exportFromEndpoint(v1, asVRef('p+1'));
      const message = {
        methargs: { body: '#[]', slots: [koid] },
        result: null,
      };
      kernelStore.enqueuePromiseMessage(kpid, {
        message,
        sender: v1,
        cause: 1,
      });
      const key = kv().getNextKey(`queue.${kpid}.`) as string;
      expect(key).toMatch(/^queue\.kp\d+\.\d+$/u);
      kv().set(key, JSON.stringify(message));

      expect(kernelStore.auditRefCounts()).toStrictEqual([]);
    });

    it('holds for an unsettled promise with importers', () => {
      const kpid = kernelStore.exportFromEndpoint(v1, asVRef('p+1'));
      kernelStore.translateRefKtoE(asVatId('v2'), kpid, true);

      expect(kernelStore.auditRefCounts()).toStrictEqual([]);
      expect(kernelStore.getRefCount(kpid)).toBe(3);
    });

    it('holds for a settled promise whose value carries a slot', () => {
      const koid = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      const kpid = kernelStore.exportFromEndpoint(v1, asVRef('p+1'));
      kernelStore.incrementRefCount(koid, 'resolve|slot');
      kernelStore.resolveKernelPromise({
        kpid,
        rejected: false,
        value: { body: '#"$0"', slots: [koid] },
        resolver: v1,
      });

      expect(kernelStore.auditRefCounts()).toStrictEqual([]);
    });

    // `gc.ts` and `getKpidsToRetire` both tolerate a settled promise whose
    // value cannot be read, so the audit has to: the slot's holder is gone,
    // which is drift to report, not a reason to take the whole sweep down. A
    // `slots` that parses but is not an array is the dangerous one — iterating
    // a string would credit krefs that were never there, and a wrong audit is
    // worse than a loud one.
    it.each([
      {
        what: 'no value row at all',
        corrupt: (key: string) => kv().delete(key),
      },
      { what: 'a value that is not JSON', corrupt: setValue('{') },
      { what: 'a value of null', corrupt: setValue('null') },
      { what: 'a value that is not an object', corrupt: setValue('"gone"') },
      {
        what: 'an object carrying no slots',
        corrupt: setValue('{"body":"#null"}'),
      },
      {
        what: 'a slots that is a string',
        corrupt: setValue('{"body":"#null","slots":"ko1"}'),
      },
    ])(
      'reports a settled promise with $what rather than throwing',
      ({ corrupt }) => {
        const koid = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
        const kpid = kernelStore.exportFromEndpoint(v1, asVRef('p+1'));
        kernelStore.incrementRefCount(koid, 'resolve|slot');
        kernelStore.resolveKernelPromise({
          kpid,
          rejected: false,
          value: { body: '#"$0"', slots: [koid] },
          resolver: v1,
        });

        corrupt(`${kpid}.value`);

        expect(kernelStore.auditRefCounts()).toStrictEqual([
          {
            kref: koid,
            stored: '1,1',
            expected: '0,0',
            holders: [],
          },
        ]);
      },
    );

    it('reports counts that are too low', () => {
      const kref = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      kernelStore.translateRefKtoE(asVatId('v2'), kref, true);
      kernelStore.setObjectRefCount(kref, { reachable: 0, recognizable: 0 });

      expect(kernelStore.auditRefCounts()).toStrictEqual([
        {
          kref,
          stored: '0,0',
          expected: '1,1',
          holders: ['v2 c-list import o-1'],
        },
      ]);
    });

    it('reports counts that are too high even though nothing underflowed', () => {
      const kref = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      kernelStore.setObjectRefCount(kref, { reachable: 1, recognizable: 1 });

      expect(kernelStore.auditRefCounts()).toStrictEqual([
        { kref, stored: '1,1', expected: '0,0', holders: [] },
      ]);
    });

    it('reports a reference to a kref that has been deleted', () => {
      const kref = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      kernelStore.translateRefKtoE(asVatId('v2'), kref, true);
      kernelStore.deleteKernelObject(kref);

      expect(kernelStore.auditRefCounts()).toStrictEqual([
        {
          kref,
          stored: '(deleted)',
          expected: '1,1',
          holders: ['v2 c-list import o-1'],
        },
      ]);
    });

    it.each([
      { what: 'more reachable than recognizable', row: '3,1' },
      { what: 'not a pair of numbers', row: 'NaN,0' },
      { what: 'a promise count on an object', row: '1' },
    ])('reports a row that is $what', ({ row }) => {
      const kref = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      kernelStore.translateRefKtoE(asVatId('v2'), kref, true);
      // Written past the store's own guards, as a store drifted by an earlier
      // kernel would arrive: `getObjectRefCount` throws on all three, so
      // reading the row through it would take the whole sweep down with the
      // one violation it exists to report.
      kernelDatabase.kernelKVStore.set(`${kref}.refCount`, row);

      expect(kernelStore.auditRefCounts()).toStrictEqual([
        {
          kref,
          stored: row,
          expected: '1,1',
          holders: ['v2 c-list import o-1'],
        },
      ]);
    });

    it('does not mistake an owner for a referrer', () => {
      const kref = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));

      expect(kernelStore.getObjectRefCount(kref)).toStrictEqual({
        reachable: 0,
        recognizable: 0,
      });
      expect(kernelStore.auditRefCounts()).toStrictEqual([]);
    });
  });

  describe('the crank buffer', () => {
    it.each([
      {
        what: 'a send',
        buffer: (kref: KRef) => {
          kernelStore.incrementRefCount(kref, 'queue|target');
          kernelStore.bufferCrankOutput({
            type: 'send',
            target: kref,
            message: { methargs: { body: '', slots: [] }, result: null },
          } as unknown as CrankBufferItem);
        },
      },
      {
        what: 'a send carrying a slot',
        buffer: (kref: KRef) => {
          kernelStore.incrementRefCount(kref, 'queue|target');
          kernelStore.incrementRefCount(kref, 'queue|slot');
          kernelStore.bufferCrankOutput({
            type: 'send',
            target: kref,
            message: { methargs: { body: '', slots: [kref] }, result: null },
          } as unknown as CrankBufferItem);
        },
      },
      {
        what: 'a send carrying a result promise',
        buffer: (kref: KRef) => {
          const [kpid] = kernelStore.initKernelPromise();
          kernelStore.incrementRefCount(kref, 'queue|target');
          kernelStore.incrementRefCount(kpid, 'queue|result');
          kernelStore.bufferCrankOutput({
            type: 'send',
            target: kref,
            message: { methargs: { body: '', slots: [] }, result: kpid },
          } as unknown as CrankBufferItem);
        },
      },
      {
        what: 'every item, not just the first',
        buffer: (kref: KRef) => {
          for (const tag of ['first', 'second']) {
            kernelStore.incrementRefCount(kref, `queue|target|${tag}`);
            kernelStore.bufferCrankOutput({
              type: 'send',
              target: kref,
              message: { methargs: { body: '', slots: [] }, result: null },
            } as unknown as CrankBufferItem);
          }
        },
      },
    ])('credits $what that has not been flushed yet', ({ buffer }) => {
      const kref = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      kernelStore.translateRefKtoE(asVatId('v2'), kref, true);

      buffer(kref);

      expect(kernelStore.auditRefCounts()).toStrictEqual([]);
    });

    it('credits a buffered notify', () => {
      const [kpid] = kernelStore.initKernelPromise();
      kernelStore.incrementRefCount(kpid, 'notify');
      kernelStore.bufferCrankOutput({
        type: 'notify',
        endpointId: 'v1',
        kpid,
      } as unknown as CrankBufferItem);

      expect(kernelStore.auditRefCounts()).toStrictEqual([]);
    });

    it('still reports a count no buffered item accounts for', () => {
      const kref = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      kernelStore.translateRefKtoE(asVatId('v2'), kref, true);
      kernelStore.incrementRefCount(kref, 'queue|target');
      kernelStore.bufferCrankOutput({
        type: 'send',
        target: kref,
        message: { methargs: { body: '', slots: [] }, result: null },
      } as unknown as CrankBufferItem);
      kernelStore.incrementRefCount(kref, 'nobody holds this');

      expect(kernelStore.auditRefCounts()).toStrictEqual([
        {
          kref,
          stored: '3,3',
          expected: '2,2',
          holders: ['v2 c-list import o-1', 'crank buffer #0 send target'],
        },
      ]);
    });
  });

  describe('assertRefCountsIfAuditing', () => {
    it('does nothing while auditing is off', () => {
      const kref = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      kernelStore.setObjectRefCount(kref, { reachable: 9, recognizable: 9 });

      expect(() => kernelStore.assertRefCountsIfAuditing()).not.toThrow();
    });

    it('throws with the offending krefs once auditing is on', () => {
      const kref = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      kernelStore.setObjectRefCount(kref, { reachable: 9, recognizable: 9 });
      kernelStore.setRefCountAuditing(true);

      expect(() => kernelStore.assertRefCountsIfAuditing()).toThrow(
        `${kref}: stored 9,9, expected 0,0`,
      );
    });

    it('stays quiet when the counts agree', () => {
      kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      kernelStore.setRefCountAuditing(true);

      expect(() => kernelStore.assertRefCountsIfAuditing()).not.toThrow();
    });
  });

  describe('recomputeRefCounts', () => {
    it('rebuilds counts written under the old accounting', () => {
      const kref = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      kernelStore.translateRefKtoE(asVatId('v2'), kref, true);
      kernelStore.translateRefKtoE(asVatId('v3'), kref, true);
      // As the pre-fix kernel would have left it: born (1,1), with neither
      // importer's c-list entry taking a reference. Two importers is the
      // smallest topology where that disagrees with the truth — with one, the
      // phantom baseline happens to come out to the right number.
      kernelStore.setObjectRefCount(kref, { reachable: 1, recognizable: 1 });

      const { corrected, unfixable } = kernelStore.recomputeRefCounts();

      expect(corrected).toStrictEqual([
        {
          kref,
          stored: '1,1',
          expected: '2,2',
          holders: ['v2 c-list import o-1', 'v3 c-list import o-1'],
        },
      ]);
      expect(unfixable).toStrictEqual([]);
      expect(kernelStore.getObjectRefCount(kref)).toStrictEqual({
        reachable: 2,
        recognizable: 2,
      });
      expect(kernelStore.auditRefCounts()).toStrictEqual([]);
    });

    it('reports references it cannot repair', () => {
      const kref = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      kernelStore.translateRefKtoE(asVatId('v2'), kref, true);
      kernelStore.deleteKernelObject(kref);

      const { corrected, unfixable } = kernelStore.recomputeRefCounts();

      expect(corrected).toStrictEqual([]);
      expect(unfixable).toHaveLength(1);
      expect(unfixable[0]?.kref).toBe(kref);
    });

    it('queues krefs it zeroes for collection', () => {
      const kref = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      kernelStore.setObjectRefCount(kref, { reachable: 1, recognizable: 1 });

      kernelStore.recomputeRefCounts();
      kernelStore.collectGarbage();

      expect([...kernelStore.getGCActions()]).toStrictEqual([
        `v1 dropExport ${kref}`,
        `v1 retireExport ${kref}`,
      ]);
    });
  });

  describe('formatRefCountViolations', () => {
    it('names the holders behind a mismatch', () => {
      const kref = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      kernelStore.translateRefKtoE(asVatId('v2'), kref, true);
      kernelStore.setObjectRefCount(kref, { reachable: 0, recognizable: 0 });

      expect(
        kernelStore.formatRefCountViolations(kernelStore.auditRefCounts()),
      ).toBe(
        `${kref}: stored 0,0, expected 1,1 (held by: v2 c-list import o-1)`,
      );
    });

    it('says so when a mismatch has no holders at all', () => {
      const kref = kernelStore.exportFromEndpoint(v1, asVRef('o+1'));
      kernelStore.setObjectRefCount(kref, { reachable: 1, recognizable: 1 });

      expect(
        kernelStore.formatRefCountViolations(kernelStore.auditRefCounts()),
      ).toBe(`${kref}: stored 1,1, expected 0,0 (held by: nothing)`);
    });
  });
});
