import type { KernelDatabase } from '@consensys/kernel-store';
import { expect, describe, it, vi, beforeEach } from 'vitest';

import { getCrankMethods } from './crank.ts';
import { asKRef } from '../../../test/branded.ts';
import type { KRef } from '../../types.ts';
import type { Savepoint, StoreContext, StoredValue } from '../types.ts';

/**
 * @param name - The savepoint's name.
 * @param maybeFreeKrefs - The collection candidates it snapshots.
 * @returns A savepoint as `createCrankSavepoint` records it.
 */
function makeSavepoint(name: string, maybeFreeKrefs: KRef[] = []): Savepoint {
  return { name, maybeFreeKrefs: new Set(maybeFreeKrefs) };
}

describe('crank methods', () => {
  let context: StoreContext;
  let kdb: KernelDatabase;
  let crankMethods: ReturnType<typeof getCrankMethods>;
  let mockCrankBuffer: unknown[];

  beforeEach(() => {
    mockCrankBuffer = [];
    const counter = (initial: string): StoredValue => {
      let value = initial;
      return {
        get: () => value,
        set: (newValue: string) => {
          value = newValue;
        },
        delete: vi.fn(),
      };
    };
    context = {
      inCrank: false,
      crankNumber: counter('0'),
      nextVatId: counter('1'),
      nextSubclusterId: counter('1'),
      nextObjectId: counter('1'),
      nextPromiseId: counter('1'),
      nextRemoteId: counter('1'),
      savepoints: [],
      crankBuffer: mockCrankBuffer,
      maybeFreeKrefs: new Set(),
      refreshRunQueue: vi.fn(),
      refreshCachedValues: vi.fn(),
    } as unknown as StoreContext;

    kdb = {
      createSavepoint: vi.fn(),
      rollbackSavepoint: vi.fn(),
      releaseSavepoint: vi.fn(),
    } as unknown as KernelDatabase;

    crankMethods = getCrankMethods(context, kdb);
  });

  describe('setCurrentDelivery', () => {
    it('refuses outside a crank', () => {
      expect(() =>
        crankMethods.setCurrentDelivery({ via: 'ocap-url' }),
      ).toThrow('setCurrentDelivery outside of crank');
    });

    it('holds the context until the crank ends', () => {
      crankMethods.startCrank();
      crankMethods.setCurrentDelivery({ via: 'message', sender: 'kernel' });
      expect(crankMethods.getCurrentDelivery()).toStrictEqual({
        via: 'message',
        sender: 'kernel',
      });
      crankMethods.endCrank();
      expect(crankMethods.getCurrentDelivery()).toBeUndefined();
    });
  });

  describe('startCrank', () => {
    it('should set inCrank to true and create a settlement promise', () => {
      crankMethods.startCrank();
      expect(context.inCrank).toBe(true);
      expect(typeof context.resolveCrank).toBe('function');
      expect(typeof (context.crankSettled as Promise<unknown>)?.then).toBe(
        'function',
      );
    });

    it('should throw when already in a crank', () => {
      context.inCrank = true;
      expect(() => crankMethods.startCrank()).toThrow(
        'startCrank while already in a crank',
      );
    });

    it('numbers cranks from 1 as each takes its item, keeping the number between cranks', () => {
      expect(crankMethods.getCrankNumber()).toBe(0);
      crankMethods.startCrank();
      expect(crankMethods.getCrankNumber()).toBe(0);
      expect(crankMethods.incrementCrankNumber()).toBe(1);
      expect(crankMethods.getCrankNumber()).toBe(1);
      crankMethods.endCrank();
      expect(crankMethods.getCrankNumber()).toBe(1);
      crankMethods.startCrank();
      expect(crankMethods.incrementCrankNumber()).toBe(2);
    });

    it('leaves a crank that takes no item unnumbered', () => {
      crankMethods.startCrank();
      crankMethods.endCrank();
      expect(crankMethods.getCrankNumber()).toBe(0);
    });
  });

  describe('createCrankSavepoint', () => {
    it('should create a savepoint when in a crank', () => {
      context.inCrank = true;
      crankMethods.createCrankSavepoint('test');

      expect(context.savepoints).toStrictEqual([makeSavepoint('test')]);
      expect(kdb.createSavepoint).toHaveBeenCalledWith('t0');
    });

    it('should create multiple savepoints sequentially', () => {
      context.inCrank = true;
      crankMethods.createCrankSavepoint('first');
      crankMethods.createCrankSavepoint('second');

      expect(context.savepoints).toStrictEqual([
        makeSavepoint('first'),
        makeSavepoint('second'),
      ]);
      expect(kdb.createSavepoint).toHaveBeenCalledWith('t0');
      expect(kdb.createSavepoint).toHaveBeenCalledWith('t1');
    });

    it('does not record a savepoint the database refused', () => {
      context.inCrank = true;
      vi.mocked(kdb.createSavepoint).mockImplementationOnce(() => {
        throw new Error('database is gone');
      });

      expect(() => crankMethods.createCrankSavepoint('start')).toThrow(
        'database is gone',
      );

      expect(context.savepoints).toStrictEqual([]);
      // Otherwise `endCrank` releases a savepoint that never existed, and that
      // error replaces whatever really went wrong.
      crankMethods.endCrank();
      expect(kdb.releaseSavepoint).not.toHaveBeenCalled();
    });

    it('should throw when not in a crank', () => {
      expect(() => crankMethods.createCrankSavepoint('test')).toThrow(
        'createCrankSavepoint outside of crank',
      );
    });
  });

  describe('rollbackCrank', () => {
    it('forgets the savepoint even if the database rollback fails', () => {
      context.inCrank = true;
      context.savepoints = [makeSavepoint('start')];
      vi.mocked(kdb.rollbackSavepoint).mockImplementationOnce(() => {
        throw new Error('database is gone');
      });

      expect(() => crankMethods.rollbackCrank('start')).toThrow(
        'database is gone',
      );

      // Still listed, `endCrank` would release it — committing the crank this
      // rollback was abandoning.
      expect(context.savepoints).toStrictEqual([]);
      crankMethods.endCrank();
      expect(kdb.releaseSavepoint).not.toHaveBeenCalled();
    });

    it('should rollback to specified savepoint', () => {
      context.inCrank = true;
      context.savepoints = [
        makeSavepoint('first'),
        makeSavepoint('second'),
        makeSavepoint('third'),
      ];

      crankMethods.rollbackCrank('second');

      expect(kdb.rollbackSavepoint).toHaveBeenCalledWith('t1');
      expect(context.savepoints).toStrictEqual([makeSavepoint('first')]);
    });

    it('should throw when savepoint does not exist', () => {
      context.inCrank = true;
      context.savepoints = [makeSavepoint('first'), makeSavepoint('second')];

      expect(() => crankMethods.rollbackCrank('nonexistent')).toThrow(
        'no such savepoint as ""nonexistent""',
      );
    });

    it('should throw when not in a crank', () => {
      expect(() => crankMethods.rollbackCrank('test')).toThrow(
        'rollbackCrank outside of crank',
      );
    });

    it('reuses ordinals after rollback', () => {
      context.inCrank = true;
      crankMethods.createCrankSavepoint('a');
      crankMethods.createCrankSavepoint('b');
      crankMethods.createCrankSavepoint('c');
      crankMethods.rollbackCrank('b');
      crankMethods.createCrankSavepoint('b2');
      expect(kdb.createSavepoint).toHaveBeenLastCalledWith('t1');
      expect(context.savepoints).toStrictEqual([
        makeSavepoint('a'),
        makeSavepoint('b2'),
      ]);
    });

    it("restores the named savepoint's candidates, not an outer one's", () => {
      context.inCrank = true;
      context.maybeFreeKrefs = new Set([asKRef('ko1')]);
      crankMethods.createCrankSavepoint('outer');
      context.maybeFreeKrefs.add(asKRef('ko2'));
      crankMethods.createCrankSavepoint('inner');
      context.maybeFreeKrefs.add(asKRef('ko3'));

      crankMethods.rollbackCrank('inner');

      expect([...context.maybeFreeKrefs]).toStrictEqual(['ko1', 'ko2']);
    });

    it('goes back to the outermost savepoint when the rollback fails', () => {
      context.inCrank = true;
      crankMethods.createCrankSavepoint('outer');
      context.maybeFreeKrefs.add(asKRef('ko1'));
      crankMethods.createCrankSavepoint('inner');
      context.maybeFreeKrefs.add(asKRef('ko2'));
      vi.mocked(kdb.rollbackSavepoint).mockImplementationOnce(() => {
        throw new Error('database is gone');
      });

      expect(() => crankMethods.rollbackCrank('inner')).toThrow(
        'database is gone',
      );

      // A failed rollback discards the whole transaction, so the database is
      // back past `t0` and nothing either savepoint covered survives.
      expect([...context.maybeFreeKrefs]).toStrictEqual([]);
      expect(context.savepoints).toStrictEqual([]);
      expect(context.refreshCachedValues).toHaveBeenCalled();
    });

    it('rethrows a revert that fails after a successful rollback', () => {
      context.inCrank = true;
      crankMethods.createCrankSavepoint('start');
      vi.mocked(context.refreshCachedValues).mockImplementationOnce(() => {
        throw new Error('caches are gone');
      });

      expect(() => crankMethods.rollbackCrank('start')).toThrow(
        'caches are gone',
      );
    });

    it('keeps the rollback failure as the cause when the revert fails too', () => {
      context.inCrank = true;
      crankMethods.createCrankSavepoint('start');
      vi.mocked(kdb.rollbackSavepoint).mockImplementationOnce(() => {
        throw new Error('database is gone');
      });
      vi.mocked(context.refreshCachedValues).mockImplementationOnce(() => {
        throw new Error('caches are gone');
      });

      let thrown: Error | undefined;
      try {
        crankMethods.rollbackCrank('start');
      } catch (error) {
        thrown = error as Error;
      }

      expect(thrown?.message).toContain('caches are gone');
      expect((thrown?.cause as Error | undefined)?.message).toBe(
        'database is gone',
      );
    });

    it('clears the crank buffer', () => {
      context.inCrank = true;
      context.savepoints = [makeSavepoint('start')];
      mockCrankBuffer.push({ type: 'send' }, { type: 'notify' });

      crankMethods.rollbackCrank('start');

      expect(mockCrankBuffer).toHaveLength(0);
    });
  });

  describe('endCrank', () => {
    it('should set inCrank to false and resolve the settlement promise', async () => {
      crankMethods.startCrank();
      const resolveSpy = vi.fn();
      context.resolveCrank = resolveSpy as unknown as () => void;
      crankMethods.endCrank();
      expect(resolveSpy).toHaveBeenCalledTimes(1);
      expect(context.inCrank).toBe(false);
      expect(context.resolveCrank).toBeUndefined();
    });

    it('should release savepoints if they exist', () => {
      context.inCrank = true;
      context.savepoints = [makeSavepoint('test')];
      crankMethods.endCrank();
      expect(kdb.releaseSavepoint).toHaveBeenCalledWith('t0');
      expect(context.savepoints).toStrictEqual([]);
    });

    it('should not call releaseSavepoint if no savepoints exist', () => {
      context.inCrank = true;
      crankMethods.endCrank();
      expect(kdb.releaseSavepoint).not.toHaveBeenCalled();
    });

    it('should throw when not in a crank', () => {
      expect(() => crankMethods.endCrank()).toThrow(
        'endCrank outside of crank',
      );
    });

    it('throws on double endCrank', () => {
      context.inCrank = true;
      crankMethods.endCrank();
      expect(() => crankMethods.endCrank()).toThrow(
        'endCrank outside of crank',
      );
    });

    it('settles the crank even if releasing savepoints fails', async () => {
      crankMethods.startCrank();
      context.savepoints = [makeSavepoint('test')];
      const waiter = crankMethods.waitForCrank();
      vi.mocked(kdb.releaseSavepoint).mockImplementationOnce(() => {
        throw new Error('database is gone');
      });
      expect(() => crankMethods.endCrank()).toThrow('database is gone');
      expect(context.inCrank).toBe(false);
      expect(context.resolveCrank).toBeUndefined();
      expect(await waiter).toBeUndefined();
    });

    it('goes back to the outermost savepoint when the release fails', () => {
      context.inCrank = true;
      context.maybeFreeKrefs.add(asKRef('ko1'));
      crankMethods.createCrankSavepoint('crank');
      context.maybeFreeKrefs.add(asKRef('ko2'));
      crankMethods.createCrankSavepoint('delivery');
      vi.mocked(kdb.releaseSavepoint).mockImplementationOnce(() => {
        throw new Error('database is gone');
      });

      expect(() => crankMethods.endCrank()).toThrow('database is gone');

      expect([...context.maybeFreeKrefs]).toStrictEqual(['ko1']);
      expect(context.savepoints).toStrictEqual([]);
      expect(context.refreshCachedValues).toHaveBeenCalled();
      expect(context.refreshRunQueue).toHaveBeenCalled();
    });

    it('keeps the release failure as the cause when the revert fails too', () => {
      context.inCrank = true;
      crankMethods.createCrankSavepoint('crank');
      vi.mocked(kdb.releaseSavepoint).mockImplementationOnce(() => {
        throw new Error('database is gone');
      });
      vi.mocked(context.refreshCachedValues).mockImplementationOnce(() => {
        throw new Error('caches are gone');
      });

      expect(() => crankMethods.endCrank()).toThrow(
        expect.objectContaining({
          message: expect.stringContaining('caches are gone'),
          cause: expect.objectContaining({ message: 'database is gone' }),
        }),
      );
      expect(context.savepoints).toStrictEqual([]);
    });
  });

  describe('writeAtomically', () => {
    it('commits what it wrote and returns the result', () => {
      const result = crankMethods.writeAtomically(() => context.inCrank);

      expect({
        result,
        inCrank: context.inCrank,
        created: vi.mocked(kdb.createSavepoint).mock.calls,
        released: vi.mocked(kdb.releaseSavepoint).mock.calls,
        rolledBack: vi.mocked(kdb.rollbackSavepoint).mock.calls,
      }).toStrictEqual({
        result: true,
        inCrank: false,
        created: [['t0']],
        released: [['t0']],
        rolledBack: [],
      });
    });

    it('rolls back and rethrows when the write throws', () => {
      expect(() =>
        crankMethods.writeAtomically(() => {
          throw new Error('boom');
        }),
      ).toThrow('boom');

      expect({
        inCrank: context.inCrank,
        rolledBack: vi.mocked(kdb.rollbackSavepoint).mock.calls,
        released: vi.mocked(kdb.releaseSavepoint).mock.calls,
      }).toStrictEqual({ inCrank: false, rolledBack: [['t0']], released: [] });
    });

    it('does not start inside a crank', () => {
      crankMethods.startCrank();

      expect(() => crankMethods.writeAtomically(() => undefined)).toThrow(
        'startCrank while already in a crank',
      );
    });
  });

  describe('waitForCrank', () => {
    it('should resolve immediately when not in a crank', async () => {
      context.inCrank = false;
      expect(await crankMethods.waitForCrank()).toBeUndefined();
    });

    it('should wait until crank is finished', async () => {
      crankMethods.startCrank();
      const waiter = crankMethods.waitForCrank();
      let done = false;
      waiter.then(() => (done = true)).catch(console.error);
      await Promise.resolve();
      expect(done).toBe(false);
      crankMethods.endCrank();
      await new Promise((resolve) => setTimeout(resolve, 1));
      expect(done).toBe(true);
      await waiter;
    });

    it('should handle multiple wait calls', async () => {
      crankMethods.startCrank();
      const p1 = crankMethods.waitForCrank();
      const p2 = crankMethods.waitForCrank();
      const p3 = crankMethods.waitForCrank();
      crankMethods.endCrank();
      await Promise.all([p1, p2, p3]);
      expect(context.inCrank).toBe(false);
    });

    it('creates a fresh settlement promise for each crank', async () => {
      crankMethods.startCrank();
      const first = crankMethods.waitForCrank();
      crankMethods.endCrank();
      await first;
      crankMethods.startCrank();
      const second = crankMethods.waitForCrank();
      expect(second).not.toBe(first);
      crankMethods.endCrank();
    });
  });

  describe('isInCrank', () => {
    it('returns false when not in a crank', () => {
      expect(crankMethods.isInCrank()).toBe(false);
    });

    it('returns true during a crank', () => {
      crankMethods.startCrank();
      expect(crankMethods.isInCrank()).toBe(true);
      crankMethods.endCrank();
      expect(crankMethods.isInCrank()).toBe(false);
    });
  });
});
