import type { VatSyscallObject } from '@agoric/swingset-liveslots';
import { describe, it, expect, vi } from 'vitest';

import { kser, kslot } from './liveslots/kernel-marshal.ts';
import { makeKernelStore } from './store/index.ts';
import type { KRef } from './types.ts';
import { asVRef } from '../test/branded.ts';
import { setUpRealKernel, watch } from '../test/real-kernel.ts';

type Senders = {
  host: () => void;
  waiter: (syscalls: VatSyscallObject[]) => void;
  decider: (syscalls: VatSyscallObject[]) => void;
  imported: string;
};

// A send's result must be a promise the sender has not named before.
const RESULT = { first: 'p+8', second: 'p+9' };
const send = (
  target: string,
  method: keyof typeof RESULT,
): VatSyscallObject => [
  'send',
  target,
  { methargs: kser([method, []]), result: RESULT[method] },
];
const resolve: VatSyscallObject = [
  'resolve',
  [['p+5', false, { body: '#"$0"', slots: ['o+0'] }]],
];

describe('two sends to one promise, on a real kernel', () => {
  it.each<[string, (senders: Senders) => void]>([
    [
      'the host',
      ({ host, decider }) => {
        // Queued first, but delivered from the run queue, after the kernel
        // has written the host's `second`.
        decider([resolve]);
        host();
      },
    ],
    [
      'a vat that does not decide it',
      ({ waiter, decider, imported }) => {
        // The waiter sends `second` only when this is delivered, so it goes
        // ahead of the resolution.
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
      // None of these settles unless something fails: the fake vats answer
      // neither `syscall` nor `second`.
      const outcomes: (() => string)[] = [];
      const syscalls =
        (root: KRef) =>
        (calls: VatSyscallObject[]): void => {
          outcomes.push(
            watch(
              kernel.queueMessage(root, 'syscall', [JSON.stringify(calls)]),
            ),
          );
        };
      const decider = syscalls(doomedRoot);
      const waiter = syscalls(waiterRoot);
      // The decider exports `p+5` by naming it in a message to its own root.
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
          outcomes.push(watch(kernel.queueMessage(promise, 'second', [])));
        },
        waiter,
        decider,
        imported,
      });
      await vi.waitFor(() => expect(harness.received).toContain('v2:second'));

      expect({
        received: harness.received.filter((entry) =>
          /^v2:(first|second)$/u.test(entry),
        ),
        settled: outcomes
          .map((outcome) => outcome())
          .filter((outcome) => outcome !== 'pending'),
        violations: store.auditRefCounts(),
        runLoop: (await kernel.getStatus()).runLoop.state,
      }).toStrictEqual({
        received: ['v2:first', 'v2:second'],
        settled: [],
        violations: [],
        runLoop: 'running',
      });
    },
  );
});
