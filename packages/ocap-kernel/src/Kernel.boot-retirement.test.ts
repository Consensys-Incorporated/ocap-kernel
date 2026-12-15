import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, onTestFinished, vi } from 'vitest';

import { Kernel } from './Kernel.ts';
import { makeKernelStore } from './store/index.ts';
import { failWrites, setUpRealKernel } from '../test/real-kernel.ts';

describe('a vat whose worker will not start at boot, on a real kernel', () => {
  it.each([
    // The promise's state is written, then its value.
    {
      write: 'an early write of its retirement',
      failing: (kpid?: string) => `${kpid}.value`,
    },
    // After the promise is rejected and the vat marked terminated.
    {
      write: 'a late write of its retirement',
      failing: () => 'vatToSubclusterMap',
    },
  ])('is retired by the next boot when $write fails', async ({ failing }) => {
    const directory = await mkdtemp(join(tmpdir(), 'boot-retirement-'));
    onTestFinished(async () => rm(directory, { recursive: true, force: true }));
    const dbFilename = join(directory, 'kernel.db');
    const harness = await setUpRealKernel({ dbFilename });
    const { platformServices, logger, doomedId } = harness;
    // Never answered, so the doomed vat is left deciding the result.
    harness.kernel
      .queueMessage(harness.doomedRoot, 'hold', [])
      .catch(() => undefined);
    await vi.waitFor(() => expect(harness.received).toContain('v2:hold'));
    const [kpid] = [
      ...makeKernelStore(harness.kernelDatabase).getPromisesByDecider(doomedId),
    ];
    await harness.kernel.stop();

    const launch = vi.mocked(platformServices.launch);
    const launchWorker = launch.getMockImplementation() as typeof launch;
    launch.mockImplementation(async (vatId, ...rest) => {
      if (vatId === doomedId) {
        throw new Error('bundle not found');
      }
      return launchWorker(vatId, ...rest);
    });

    const fullDatabase = await makeSQLKernelDatabase({ dbFilename });
    failWrites(fullDatabase, (key) => key === failing(kpid));
    const fullBoot = await Kernel.make(platformServices, fullDatabase, {
      logger,
    }).catch((error: Error) => error.message);
    const stateAfterFullBoot = fullDatabase.kernelKVStore.get(`${kpid}.state`);
    fullDatabase.close();

    const kernelDatabase = await makeSQLKernelDatabase({ dbFilename });
    const kernel = await Kernel.make(platformServices, kernelDatabase, {
      logger,
    });
    onTestFinished(async () => kernel.stop());

    expect({
      fullBoot,
      stateAfterFullBoot,
      vats: makeKernelStore(kernelDatabase).getVatIDs(),
    }).toStrictEqual({
      fullBoot: 'database or disk is full',
      stateAfterFullBoot: 'unresolved',
      vats: [harness.waiterId],
    });
  });
});
