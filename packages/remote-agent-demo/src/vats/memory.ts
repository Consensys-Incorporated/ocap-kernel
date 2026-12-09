import type { Baggage } from '@consensys/ocap-kernel';

export type Memory = {
  /**
   * @param key - What to recall.
   * @returns The value remembered under `key`, if any.
   */
  recall: <Value>(key: string) => Value | undefined;
  /**
   * Remember a value under `key`, replacing any before it.
   *
   * @param key - The key.
   * @param value - The value: data, or references to objects.
   */
  remember: (key: string, value: unknown) => void;
};

/**
 * What a vat keeps across a restart. A restarted vat runs `buildRootObject`
 * again but not `bootstrap`, so what `bootstrap` was given has to be kept in
 * the vat's baggage to outlive it.
 *
 * @param baggage - The vat's baggage.
 * @returns Its memory.
 */
export const makeMemory = (baggage: Baggage): Memory =>
  harden({
    recall: <Value>(key: string): Value | undefined =>
      baggage.has(key) ? (baggage.get(key) as Value) : undefined,
    remember: (key: string, value: unknown): void => {
      if (baggage.has(key)) {
        baggage.set(key, value);
      } else {
        baggage.init(key, value);
      }
    },
  });
