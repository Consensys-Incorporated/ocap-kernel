import type { VatSyscallObject } from '@agoric/swingset-liveslots';
import { describe, it, expect, vi } from 'vitest';

import { kser } from './liveslots/kernel-marshal.ts';
import { setUpRealKernel, watch } from '../test/real-kernel.ts';

describe('a syscall liveslots never makes, on a real kernel', () => {
  it.each([
    [
      'drops and retires its own root as an import',
      [
        ['dropImports', ['o+0']],
        ['retireImports', ['o+0']],
      ],
    ],
    [
      'sends to a promise and names it as the result',
      [['send', 'p+7', { methargs: kser(['answer', []]), result: 'p+7' }]],
    ],
  ] as [string, VatSyscallObject[]][])(
    'terminates a vat that %s',
    async (_name, syscalls) => {
      const harness = await setUpRealKernel();
      const outcome = watch(
        harness.kernel.queueMessage(harness.doomedRoot, 'syscall', [
          JSON.stringify(syscalls),
        ]),
      );
      await vi.waitFor(() => expect(harness.terminated).toStrictEqual(['v2']));

      await harness.kernel.queueMessage(harness.waiterRoot, 'answer', []);
      expect({
        outcome: outcome(),
        runLoop: (await harness.kernel.getStatus()).runLoop.state,
      }).toStrictEqual({
        outcome:
          '[KERNEL:VAT_FATAL:ILLEGAL_SYSCALL] Syscall translation error: prepare to die',
        runLoop: 'running',
      });
    },
  );
});
