import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import { waitUntilQuiescent } from '@consensys/kernel-utils';
import { describe, it, expect } from 'vitest';

import { KernelQueue } from './KernelQueue.ts';
import { KernelRouter } from './KernelRouter.ts';
import { kser } from './liveslots/kernel-marshal.ts';
import { RemoteHandle } from './remotes/kernel/RemoteHandle.ts';
import { makeKernelStore } from './store/index.ts';
import { asRRef, asRemoteId, asVatId } from '../test/branded.ts';

const v1 = asVatId('v1');
const r1 = asRemoteId('r1');

describe('a notify for a remote whose send queue is full', () => {
  it('joins the queue, and the run loop carries on', async () => {
    const kernelStore = makeKernelStore(
      await makeSQLKernelDatabase({ dbFilename: ':memory:' }),
    );
    kernelStore.initEndpoint(v1);
    kernelStore.initEndpoint(r1);
    for (let seq = 1; seq <= 200; seq += 1) {
      kernelStore.setPendingMessage(r1, seq, JSON.stringify({ seq }));
    }
    kernelStore.setRemoteStartSeq(r1, 1);
    kernelStore.setRemoteNextSendSeq(r1, 200);
    const [kpid] = kernelStore.initKernelPromise();
    kernelStore.setPromiseDecider(kpid, v1);
    kernelStore.addPromiseSubscriber(r1, kpid);
    kernelStore.addCListEntry(r1, kpid, asRRef('rp-1'));

    const kernelQueue = new KernelQueue(kernelStore, async () => undefined);
    const remote = RemoteHandle.make({
      remoteId: r1,
      peerId: 'peer-1',
      kernelStore,
      kernelQueue,
    });
    const kernelRouter = new KernelRouter({
      kernelStore,
      kernelQueue,
      getEndpoint: () => remote,
      invokeKernelService: () => undefined,
      segmentIssuer: { issue: async () => [] },
      restartVat: async () => undefined,
      terminateVat: async () => undefined,
      applyIncarnationChange: () => ({}),
    });
    // Full as the handle measures it, whose cap is private.
    await expect(
      remote.deliverMessage(asRRef('ro+1'), {
        methargs: { body: '["m",[]]', slots: [] },
      }),
    ).rejects.toThrow('pending queue at capacity');
    const running = kernelQueue.run(kernelRouter.deliver.bind(kernelRouter));
    kernelQueue.resolvePromises(v1, [[kpid, false, kser('done')]]);
    await waitUntilQuiescent();
    const status = kernelQueue.getRunLoopStatus();
    await kernelQueue.endRunLoop();
    await running;

    expect({
      status,
      runQueueLength: kernelStore.runQueueLength(),
      queued: JSON.parse(kernelStore.getPendingMessage(r1, 201) ?? '{}').params,
    }).toStrictEqual({
      status: { state: 'running' },
      runQueueLength: 0,
      queued: ['notify', [['rp+1', false, kser('done')]]],
    });
  });
});
