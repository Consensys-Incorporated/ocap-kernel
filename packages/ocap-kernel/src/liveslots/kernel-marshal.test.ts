import { passStyleOf } from '@endo/marshal';
import {
  isKernelError,
  getKernelErrorCode,
  isFatalKernelError,
} from '@consensys/kernel-errors';
import { describe, it, expect } from 'vitest';

import {
  kslot,
  krefOf,
  kser,
  kunser,
  kmethodName,
  makeKernelError,
  makeFatalKernelError,
} from './kernel-marshal.ts';
import type { SlotValue } from './kernel-marshal.ts';
import { asKRef } from '../../test/branded.ts';

describe('kernel-marshal', () => {
  describe('kslot', () => {
    it('creates promise standin for promise refs', () => {
      const standin = kslot(asKRef('kp1'));
      expect(passStyleOf(standin)).toBe('promise');
      expect(krefOf(standin)).toBe('kp1');
    });

    it('creates remotable standin for object refs', () => {
      const ref = asKRef('ko1');
      const iface = 'TestInterface';
      const standin = kslot(ref, iface);

      expect(passStyleOf(standin)).toBe('remotable');
      expect(krefOf(standin)).toBe(ref);
      expect((standin as SlotValue & { iface(): string }).iface()).toBe(iface);
    });

    it('strips Alleged: prefix from interface', () => {
      const ref = asKRef('ko1');
      const iface = 'Alleged: TestInterface';
      const standin = kslot(ref, iface);

      expect((standin as SlotValue & { iface(): string }).iface()).toBe(
        'TestInterface',
      );
    });
  });

  describe('krefOf', () => {
    it('extracts kref from promise standin', () => {
      const ref = asKRef('kp1');
      const standin = kslot(ref);
      expect(krefOf(standin)).toBe(ref);
    });

    it('extracts kref from remotable standin', () => {
      const ref = asKRef('ko1');
      const standin = kslot(ref);
      expect(krefOf(standin)).toBe(ref);
    });

    it('throws for invalid input', () => {
      expect(() => krefOf(harden({}) as SlotValue)).toThrow(
        'krefOf requires a promise or remotable',
      );
      expect(() => krefOf(null as unknown as SlotValue)).toThrow(
        'krefOf requires a promise or remotable',
      );
    });
  });

  describe('kser/kunser', () => {
    it('serializes and deserializes primitive values', () => {
      const values = [
        42,
        'hello',
        true,
        null,
        undefined,
        ['array', 123],
        { key: 'value' },
      ];

      for (const value of values) {
        const serialized = kser(value);
        const deserialized = kunser(serialized);
        expect(deserialized).toStrictEqual(value);
      }
    });

    it('serializes and deserializes objects with krefs', () => {
      const ko1 = kslot(asKRef('ko1'), 'TestInterface');
      const kp1 = kslot(asKRef('kp1'));

      const value = {
        obj: ko1,
        promise: kp1,
        data: 'test',
      };

      const serialized = kser(value);
      expect(serialized).toHaveProperty('body');
      expect(serialized).toHaveProperty('slots');

      const deserialized = kunser(serialized) as {
        obj: SlotValue;
        promise: SlotValue;
        data: string;
      };
      expect(deserialized).toHaveProperty('obj');
      expect(deserialized).toHaveProperty('promise');
      expect(deserialized).toHaveProperty('data', 'test');

      expect(krefOf(deserialized.obj)).toBe('ko1');
      expect(krefOf(deserialized.promise)).toBe('kp1');
    });

    it('preserves pass-style of serialized values', () => {
      const ko1 = kslot(asKRef('ko1'), 'TestInterface');
      const kp1 = kslot(asKRef('kp1'));

      const serialized = kser({ obj: ko1, promise: kp1 });
      const deserialized = kunser(serialized) as {
        obj: SlotValue;
        promise: SlotValue;
      };

      expect(passStyleOf(deserialized.obj)).toBe('remotable');
      expect(passStyleOf(deserialized.promise)).toBe('promise');
    });
  });

  describe('kmethodName', () => {
    it.each([
      ['poke', 'poke'],
      ['@at', '@at'],
      ['!bang', '!bang'],
      ['#hash', '#hash'],
      [Symbol.for('sym'), 'Symbol(sym)'],
      [Symbol.asyncIterator, 'Symbol(Symbol.asyncIterator)'],
    ])('names the method of %s', (method, name) => {
      expect(kmethodName(kser([method, [1, 'x']]))).toBe(name);
    });

    it('names the method of a body without the smallcaps prefix', () => {
      expect(kmethodName({ body: '["transfer",[]]', slots: [] })).toBe(
        'transfer',
      );
    });

    it.each([
      ['truncated', '#["poke",[1'],
      ['not a method', '#[1,[]]'],
    ])('answers ? for a body it cannot read: %s', (_what, body) => {
      expect(kmethodName({ body, slots: [] })).toBe('?');
    });
  });

  describe('makeKernelError', () => {
    it('serializes an expected kernel error with the correct format', () => {
      const serialized = makeKernelError('OBJECT_DELETED', 'Target deleted');
      const deserialized = kunser(serialized);

      expect(deserialized).toBeInstanceOf(Error);
      expect((deserialized as Error).message).toBe(
        '[KERNEL:OBJECT_DELETED] Target deleted',
      );
    });

    it('round-trips through kernel-errors detection utilities', () => {
      const serialized = makeKernelError(
        'CONNECTION_LOST',
        'Remote connection lost',
      );
      const deserialized = kunser(serialized) as Error;

      expect(isKernelError(deserialized)).toBe(true);
      expect(getKernelErrorCode(deserialized)).toBe('CONNECTION_LOST');
      expect(isFatalKernelError(deserialized)).toBe(false);
    });
  });

  describe('makeFatalKernelError', () => {
    it('serializes a fatal kernel error with the VAT_FATAL infix', () => {
      const serialized = makeFatalKernelError('ILLEGAL_SYSCALL', 'Bad syscall');
      const deserialized = kunser(serialized);

      expect(deserialized).toBeInstanceOf(Error);
      expect((deserialized as Error).message).toBe(
        '[KERNEL:VAT_FATAL:ILLEGAL_SYSCALL] Bad syscall',
      );
    });

    it('round-trips through kernel-errors detection utilities', () => {
      const serialized = makeFatalKernelError(
        'INTERNAL_ERROR',
        'Something broke',
      );
      const deserialized = kunser(serialized) as Error;

      expect(isKernelError(deserialized)).toBe(true);
      expect(getKernelErrorCode(deserialized)).toBe('INTERNAL_ERROR');
      expect(isFatalKernelError(deserialized)).toBe(true);
    });
  });
});
