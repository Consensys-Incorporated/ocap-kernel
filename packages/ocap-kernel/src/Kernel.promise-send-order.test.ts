import { describe, it, expect, vi } from 'vitest';

import { kslot } from './liveslots/kernel-marshal.ts';
import { makeKernelStore } from './store/index.ts';
import type { KRef } from './types.ts';
import { asVRef } from '../test/branded.ts';
import { setUpRealKernel } from '../test/real-kernel.ts';

type Senders = {
  host: () => void;
  waiter: (syscalls: unknown[]) => void;
  decider: (syscalls: unknown[]) => void;
  imported: string;
};

// A send names a promise of the sender's that is new to the kernel.
const RESULT = { first: 'p+8', second: 'p+9' };
const send = (target: string, method: keyof typeof RESULT): unknown => [
  'send',
  target,
  {
    methargs: { body: `#["${method}",[]]`, slots: [] },
    result: RESULT[method],
  },
];
const resolve = [
  'resolve',
  [['p+5', false, { body: '#"$0"', slots: ['o+0'] }]],
];

describe('two sends to one promise, on a real kernel', () => {
  it.each<[string, (senders: Senders) => void]>([
    [
      'the host',
      ({ host, decider }) => {
        // Queued first: the host's `second` is written before this is
        // delivered.
        decider([resolve]);
        host();
      },
    ],
    [
      'another vat',
      ({ waiter, decider, imported }) => {
        // The waiter sends `second` when its delivery runs, so that has to
        // run before the resolution's.
        waiter([send(imported, 'second')]);
        decider([resolve]);
      },
    ],
    [
      'its decider, in the crank that resolves it',
      ({ decider }) => decider([send('p+5', 'second'), resolve]),
    ],
  ])(
    'arrive in the order sent when the promise resolves after both, the second sent by %s',
    async (_sender, sendSecond) => {
      const harness = await setUpRealKernel();
      const { kernel, doomedRoot, waiterRoot } = harness;
      const store = makeKernelStore(harness.kernelDatabase);
      const syscalls =
        (root: KRef) =>
        (calls: unknown[]): void => {
          kernel
            .queueMessage(root, 'syscall', [JSON.stringify(calls)])
            .catch(() => undefined);
        };
      const decider = syscalls(doomedRoot);
      const waiter = syscalls(waiterRoot);
      // The doomed vat exports `p+5` by naming it in a message to its own root.
      decider([
        [
          'send',
          'o+0',
          {
            methargs: { body: '#["exported",["&0"]]', slots: ['p+5'] },
            result: 'p+6',
          },
        ],
      ]);
      await vi.waitFor(() => expect(harness.received).toContain('v2:exported'));
      const promise = store.erefToKref(harness.doomedId, asVRef('p+5')) as KRef;

      await kernel.queueMessage(waiterRoot, 'answer', [kslot(promise)]);
      const imported = store.krefToEref(harness.waiterId, promise) as string;
      waiter([send(imported, 'first')]);
      // Answered after the crank in which the waiter sent `first`.
      await kernel.queueMessage(waiterRoot, 'answer', []);

      sendSecond({
        host: () => {
          kernel.queueMessage(promise, 'second', []).catch(() => undefined);
        },
        waiter,
        decider,
        imported,
      });
      await vi.waitFor(() => expect(harness.received).toContain('v2:second'));

      expect(
        harness.received.filter((entry) => /^v2:(first|second)$/u.test(entry)),
      ).toStrictEqual(['v2:first', 'v2:second']);
    },
  );
});
