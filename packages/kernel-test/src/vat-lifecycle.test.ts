import { NodejsPlatformServices } from '@consensys/kernel-node-runtime';
import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import { waitUntilQuiescent } from '@consensys/kernel-utils';
import { makeKernelStore } from '@consensys/ocap-kernel';
import type { KRef, VatId } from '@consensys/ocap-kernel';
import { describe, expect, it, beforeEach, vi } from 'vitest';

import {
  extractTestLogs,
  getBundleSpec,
  makeKernel,
  makeTestLogger,
  runResume,
  runTestVats,
} from './utils.ts';

describe('Vat Lifecycle', { timeout: 30_000 }, () => {
  let logger: ReturnType<typeof makeTestLogger>;

  beforeEach(async () => {
    logger = makeTestLogger();
  });

  it('should clean up manually terminated vats', async () => {
    const kernelDatabase = await makeSQLKernelDatabase({
      dbFilename: ':memory:',
    });
    const kernel = await makeKernel(
      kernelDatabase,
      true,
      logger.logger.subLogger({ tags: ['test'] }),
    );
    const kernelStore = makeKernelStore(kernelDatabase);

    const subcluster = {
      bootstrap: 'main',
      vats: {
        main: {
          bundleSpec: getBundleSpec('logger-vat'),
          parameters: { name: 'CrashTestVat' },
        },
      },
    };

    await runTestVats(kernel, subcluster);
    await waitUntilQuiescent();

    const initialVats = kernel.getVats();
    const crasherVat = initialVats.find(
      ({ config }) => config.parameters?.name === 'CrashTestVat',
    );
    const crasherVatId = crasherVat?.id as VatId;
    expect(crasherVatId).toBeDefined();

    // Manually terminate the vat (simulating actual crash recovery)
    await kernel.terminateVat(crasherVatId);
    await waitUntilQuiescent();

    // Verify vat is cleaned up
    const finalVats = kernel.getVats();
    const activeCrasherVat = finalVats.find(({ id }) => id === crasherVatId);
    expect(activeCrasherVat).toBeUndefined();

    // Trigger garbage collection to clean up terminated vat objects
    await kernel.collectGarbage();
    await waitUntilQuiescent();

    // Verify kernel store cleanup - root object should be cleaned up after GC
    const rootObject = kernelStore.getRootObject(crasherVatId);
    expect(rootObject).toBeUndefined();
  });

  it('should handle messages to terminated vat objects gracefully', async () => {
    const kernelDatabase = await makeSQLKernelDatabase({
      dbFilename: ':memory:',
    });
    const kernel = await makeKernel(
      kernelDatabase,
      true,
      logger.logger.subLogger({ tags: ['test'] }),
    );
    const kernelStore = makeKernelStore(kernelDatabase);

    // Create two vats - one will be terminated, the other will try to send messages to it
    const subcluster = {
      bootstrap: 'main',
      vats: {
        main: {
          bundleSpec: getBundleSpec('persistence-counter-vat'),
          parameters: { name: 'CounterLiveVat' },
        },
        target: {
          bundleSpec: getBundleSpec('persistence-counter-vat'),
          parameters: { name: 'CounterDeadVat' },
        },
      },
    };

    expect(await runTestVats(kernel, subcluster)).toBe(
      'Counter initialized with count: 1',
    );
    await waitUntilQuiescent();

    const vats = kernel.getVats();
    const liveVat = vats.find(
      ({ config }) => config.parameters?.name === 'CounterLiveVat',
    );
    const deadVat = vats.find(
      ({ config }) => config.parameters?.name === 'CounterDeadVat',
    );

    const liveVatId = liveVat?.id as VatId;
    const deadVatId = deadVat?.id as VatId;
    expect(liveVatId).toBeDefined();
    expect(deadVatId).toBeDefined();

    const deadRootObject = kernelStore.getRootObject(deadVatId) as KRef;
    expect(await runResume(kernel, deadRootObject)).toBe(
      'Counter incremented to: 2',
    );
    await waitUntilQuiescent();
    const liveRootObject = kernelStore.getRootObject(liveVatId) as KRef;
    expect(await runResume(kernel, liveRootObject)).toBe(
      'Counter incremented to: 2',
    );
    await waitUntilQuiescent();

    // Terminate the target vat
    await kernel.terminateVat(deadVatId);
    await waitUntilQuiescent();

    // Verify that only the live target vat is still running
    const remainingVats = kernel.getVats();
    expect(remainingVats).toHaveLength(1);
    expect(remainingVats[0]?.id).toBe(liveVatId);

    // Try to send a message to the terminated vat's root object — rejects
    await expect(
      kernel.queueMessage(deadRootObject, 'resume', []),
    ).rejects.toThrow('[KERNEL:OBJECT_DELETED]');

    // Verify that messaging works as expected
    expect(await runResume(kernel, liveRootObject)).toBe(
      'Counter incremented to: 3',
    );

    // The target root object should be cleaned up after GC
    expect(kernelStore.getRootObject(deadVatId)).toBeUndefined();
  });

  it('restarts one vat twice through the run loop', async () => {
    const kernelDatabase = await makeSQLKernelDatabase({
      dbFilename: ':memory:',
    });
    const { logger: restartLogger, entries } = makeTestLogger();
    const kernel = await makeKernel(kernelDatabase, true, restartLogger);

    await kernel.launchSubcluster({
      bootstrap: 'alice',
      forceReset: true,
      vats: {
        alice: {
          bundleSpec: getBundleSpec('resume-vat'),
          parameters: { name: 'Alice' },
        },
        // `resume-vat`'s bootstrap introduces its peers to each other, so the
        // subcluster needs all three.
        bob: {
          bundleSpec: getBundleSpec('resume-vat'),
          parameters: { name: 'Bob' },
        },
        carol: {
          bundleSpec: getBundleSpec('resume-vat'),
          parameters: { name: 'Carol' },
        },
      },
    });
    await waitUntilQuiescent();

    // `start count` lives in the vat's baggage, so a restart that answered its
    // caller without replacing the worker would not move it.
    await kernel.restartVat('v1' as VatId);
    await kernel.restartVat('v1' as VatId);
    await waitUntilQuiescent(1000);

    expect(extractTestLogs(entries, 'v1')).toContain('Alice: start count: 3');
  });

  it('leaves no record of a terminated vat for the next boot to restore', async () => {
    const kernelDatabase = await makeSQLKernelDatabase({
      dbFilename: ':memory:',
    });
    const kernel = await makeKernel(
      kernelDatabase,
      true,
      logger.logger.subLogger({ tags: ['test'] }),
    );
    const kernelStore = makeKernelStore(kernelDatabase);

    await runTestVats(kernel, {
      bootstrap: 'main',
      vats: {
        main: {
          bundleSpec: getBundleSpec('logger-vat'),
          parameters: { name: 'DoomedVat' },
        },
      },
    });
    await waitUntilQuiescent();
    const vatId = kernel.getVats()[0]?.id as VatId;

    await kernel.terminateVat(vatId);
    await waitUntilQuiescent();
    await kernel.collectGarbage();
    await waitUntilQuiescent();

    expect(kernelStore.isVatActive(vatId)).toBe(false);
    expect([...kernelStore.getAllVatRecords()]).toStrictEqual([]);
  });

  it('retires a vat whose channel to its worker fails', async () => {
    const kernelDatabase = await makeSQLKernelDatabase({
      dbFilename: ':memory:',
    });
    const platformServices = new NodejsPlatformServices({
      logger: logger.logger.subLogger({ tags: ['vat-worker-manager'] }),
    });
    const kernel = await makeKernel(
      kernelDatabase,
      true,
      logger.logger.subLogger({ tags: ['test'] }),
      undefined,
      platformServices,
    );
    const kernelStore = makeKernelStore(kernelDatabase);

    await runTestVats(kernel, {
      bootstrap: 'main',
      vats: {
        main: {
          bundleSpec: getBundleSpec('logger-vat'),
          parameters: { name: 'DoomedVat' },
        },
      },
    });
    await waitUntilQuiescent();
    const vatId = kernel.getVats()[0]?.id as VatId;

    // A live worker sending a frame the kernel cannot read.
    platformServices.workers.get(vatId)?.worker.emit('message', NaN);
    await waitUntilQuiescent();
    await kernel.collectGarbage();
    await waitUntilQuiescent();

    expect(kernel.getVats()).toStrictEqual([]);
    expect(kernelStore.isVatActive(vatId)).toBe(false);
    expect([...kernelStore.getAllVatRecords()]).toStrictEqual([]);
  });

  it('retires a vat whose worker dies, and keeps serving the rest', async () => {
    const kernelDatabase = await makeSQLKernelDatabase({
      dbFilename: ':memory:',
    });
    const platformServices = new NodejsPlatformServices({
      logger: logger.logger.subLogger({ tags: ['vat-worker-manager'] }),
    });
    const kernel = await makeKernel(
      kernelDatabase,
      true,
      logger.logger.subLogger({ tags: ['test'] }),
      undefined,
      platformServices,
    );
    const kernelStore = makeKernelStore(kernelDatabase);

    await runTestVats(kernel, {
      bootstrap: 'main',
      vats: {
        main: {
          bundleSpec: getBundleSpec('persistence-counter-vat'),
          parameters: { name: 'Doomed' },
        },
        survivor: {
          bundleSpec: getBundleSpec('persistence-counter-vat'),
          parameters: { name: 'Survivor' },
        },
      },
    });
    await waitUntilQuiescent();
    const vats = kernel.getVats();
    const doomedId = vats.find(
      ({ config }) => config.parameters?.name === 'Doomed',
    )?.id as VatId;
    const survivorId = vats.find(
      ({ config }) => config.parameters?.name === 'Survivor',
    )?.id as VatId;
    expect(doomedId).toBeDefined();
    const survivorRoot = kernelStore.getRootObject(survivorId) as KRef;

    // The thread alone, so only the `exit` listener can fail the channel.
    await platformServices.workers.get(doomedId)?.worker.terminate();

    await vi.waitFor(
      () => {
        expect(kernel.getVatIds()).not.toContain(doomedId);
        expect(kernelStore.isVatActive(doomedId)).toBe(false);
      },
      { timeout: 5_000 },
    );
    expect(await runResume(kernel, survivorRoot)).toBe(
      'Counter incremented to: 2',
    );
  });
});
