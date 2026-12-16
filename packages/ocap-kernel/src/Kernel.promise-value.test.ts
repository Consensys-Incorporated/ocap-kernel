import { describe, it, expect, vi } from 'vitest';

import { kser } from './liveslots/kernel-marshal.ts';
import { makeKernelStore } from './store/index.ts';
import type { KRef } from './types.ts';
import { asVRef } from '../test/branded.ts';
import { setUpRealKernel, watch } from '../test/real-kernel.ts';

describe('a send to a fulfilled promise, on a real kernel', () => {
  it.each([
    ['another promise', '#"&0"'],
    // Marked as an object, over a slot that is a promise.
    ['a value that cannot be read', '#"$0"'],
  ])(
    'is rejected when the promise was fulfilled to %s',
    async (_name, body) => {
      const harness = await setUpRealKernel();
      harness.kernel
        .queueMessage(harness.doomedRoot, 'syscall', [
          JSON.stringify([
            ['resolve', [['p+5', false, kser('settled')]]],
            ['resolve', [['p+1', false, { body, slots: ['p+5'] }]]],
          ]),
        ])
        .catch(() => undefined);
      await vi.waitFor(() => expect(harness.received).toContain('v2:syscall'));
      const store = makeKernelStore(harness.kernelDatabase);
      const kpidOf = (vref: string): KRef =>
        store.erefToKref(harness.doomedId, asVRef(vref)) as KRef;

      const send = watch(
        harness.kernel.queueMessage(kpidOf('p+1'), 'answer', []),
      );
      // Queued behind the send, which has been routed once this is answered.
      await harness.kernel.queueMessage(harness.waiterRoot, 'answer', []);

      expect({
        secondPromise: store.getKernelPromise(kpidOf('p+5')).state,
        send: send(),
      }).toStrictEqual({
        secondPromise: 'fulfilled',
        send: '[KERNEL:BAD_PROMISE_RESOLUTION] Promise fulfilled but did not contain an object reference',
      });
    },
  );
});
