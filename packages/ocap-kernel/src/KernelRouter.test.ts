import type { CapData } from '@endo/marshal';
import { VatNotFoundError } from '@consensys/kernel-errors';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Mock, MockInstance } from 'vitest';

import type { Segment, SegmentIssuer } from './accountability/segments.ts';
import type { TraceContext } from './accountability/types.ts';
import { KernelQueue } from './KernelQueue.ts';
import { KernelRouter } from './KernelRouter.ts';
import { kser, kslot, makeKernelError } from './liveslots/kernel-marshal.ts';
import type { KernelStore } from './store/index.ts';
import type {
  KernelMessage,
  RunQueueItem,
  RunQueueItemSend,
  RunQueueItemNotify,
  RunQueueItemGCAction,
  RunQueueItemBringOutYourDead,
  RunQueueItemRemoteInbound,
  RunQueueItemPeerIncarnation,
  EndpointId,
  GCRunQueueType,
  CrankResult,
  EndpointHandle,
  RemoteId,
  Cause,
  Sender,
  VatId,
  KRef,
} from './types.ts';
import { asKRef, asRemoteId, asVatId } from '../test/branded.ts';
import { makeStoreFault } from '../test/storage.ts';

const v1 = asVatId('v1');

describe('KernelRouter', () => {
  // Mock dependencies
  let kernelStore: KernelStore;
  let kernelQueue: KernelQueue;
  let getEndpoint: (endpointId: EndpointId) => EndpointHandle;
  let endpointHandle: EndpointHandle;
  let kernelRouter: KernelRouter;
  let segmentIssuer: { issue: Mock<SegmentIssuer['issue']> };
  let mockInvokeKernelService: Mock<
    (
      target: KRef,
      message: KernelMessage,
      provenance: { sender: Sender; cause: Cause; trace?: TraceContext },
    ) => CrankResult['afterCommit']
  >;
  let mockRestartVat: Mock<(vatId: VatId) => Promise<CrankResult | undefined>>;
  let mockTerminateVat: Mock<
    (vatId: VatId, reason?: CapData<KRef>) => Promise<CrankResult | undefined>
  >;
  let mockApplyIncarnationChange: Mock<
    (item: RunQueueItemPeerIncarnation) => CrankResult
  >;

  beforeEach(() => {
    // Mock EndpointHandle with more detailed return values
    const mockCrankResult: CrankResult = { didDelivery: v1 };

    endpointHandle = {
      deliverMessage: vi.fn().mockResolvedValue(mockCrankResult),
      deliverNotify: vi.fn().mockResolvedValue(mockCrankResult),
      deliverDropExports: vi.fn().mockResolvedValue(mockCrankResult),
      deliverRetireExports: vi.fn().mockResolvedValue(mockCrankResult),
      deliverRetireImports: vi.fn().mockResolvedValue(mockCrankResult),
      deliverBringOutYourDead: vi.fn().mockResolvedValue(mockCrankResult),
    } as unknown as EndpointHandle;

    // Mock getEndpoint function
    getEndpoint = vi.fn().mockReturnValue(endpointHandle);

    // Mock KernelStore
    kernelStore = {
      getOwner: vi.fn(),
      isRevoked: vi.fn(),
      // Unresolved is the default so that reading a promise's state is never
      // a `TypeError` in a test that does not care about it.
      getKernelPromise: vi.fn().mockReturnValue({ state: 'unresolved' }),
      decrementRefCount: vi.fn(),
      setPromiseDecider: vi.fn(),
      translateRefKtoE: vi.fn(
        (_endpointId: string, kref: string) => `translated-${kref}`,
      ) as unknown as MockInstance,
      translateMessageKtoE: vi.fn(
        (_endpointId: string, message: KernelMessage) => message,
      ) as unknown as MockInstance,
      enqueuePromiseMessage: vi.fn(),
      erefToKref: vi.fn() as unknown as MockInstance,
      krefToEref: vi.fn() as unknown as MockInstance,
      getKpidsToRetire: vi.fn().mockReturnValue([]),
      getCrankNumber: vi.fn().mockReturnValue(1),
      translateCapDataKtoE: vi.fn(),
      krefsToErefs: vi.fn((_endpointId: string, krefs: string[]) =>
        krefs.map((kref: string) => `translated-${kref}`),
      ) as unknown as MockInstance,
      invertRRef: vi.fn((rref: string) =>
        rref.replace(/[+-]/u, (sign) => (sign === '+' ? '-' : '+')),
      ) as unknown as MockInstance,
      clearReachableFlag: vi.fn(),
      deleteCListEntry: vi.fn(),
      isVatTerminated: vi.fn().mockReturnValue(false),
      isVatActive: vi.fn().mockReturnValue(true),
      orphanKernelObject: vi.fn(),
      forgetKref: vi.fn(),
      createCrankSavepoint: vi.fn(),
      setCurrentDelivery: vi.fn(),
      isTracked: vi.fn().mockReturnValue(false),
      getTrackers: vi.fn().mockReturnValue({}),
      recordDelivery: vi.fn(),
      recordConveyance: vi.fn(),
      recordResolution: vi.fn(),
    } as unknown as KernelStore;

    // Mock KernelQueue
    kernelQueue = {
      resolvePromises: vi.fn(),
    } as unknown as KernelQueue;
    segmentIssuer = { issue: vi.fn(async () => []) };

    mockInvokeKernelService = vi.fn();
    mockRestartVat = vi.fn(async () => undefined);
    mockTerminateVat = vi.fn(async () => undefined);
    mockApplyIncarnationChange = vi.fn(() => ({}));

    // Create the router to test
    kernelRouter = new KernelRouter({
      segmentIssuer,
      kernelStore,
      kernelQueue,
      getEndpoint,
      invokeKernelService: mockInvokeKernelService,
      restartVat: mockRestartVat,
      terminateVat: mockTerminateVat,
      applyIncarnationChange: mockApplyIncarnationChange,
    });
  });

  describe('deliver', () => {
    describe('send', () => {
      it('delivers a send message to a vat with an object target and returns crank results', async () => {
        // Setup the kernel store to return an owner for the target
        const endpointId = v1;
        const target = asKRef('ko123');
        (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
          endpointId,
        );

        // Create a mock crank result that the vat will return
        const mockCrankResult: CrankResult = {
          didDelivery: endpointId,
          abort: false,
        };
        (
          endpointHandle.deliverMessage as unknown as MockInstance
        ).mockResolvedValueOnce(mockCrankResult);

        // Create a send message
        const message: KernelMessage = {
          methargs: {
            body: 'method args',
            slots: [asKRef('ko1'), asKRef('ko2')],
          },
          result: asKRef('kp1'),
        };
        const sendItem: RunQueueItemSend = {
          type: 'send',
          target,
          message,
          sender: v1,
          cause: 1,
        };

        const result = await kernelRouter.deliver(sendItem);

        // Verify the message was delivered to the vat and results returned
        expect(getEndpoint).toHaveBeenCalledWith(endpointId);
        expect(endpointHandle.deliverMessage).toHaveBeenCalledWith(
          `translated-${target}`,
          message,
          {},
        );
        expect(result).toStrictEqual(mockCrankResult);
        expect(kernelStore.decrementRefCount).toHaveBeenCalledWith(
          'ko1',
          'deliver|send|slot',
        );
        expect(kernelStore.decrementRefCount).toHaveBeenCalledWith(
          'ko2',
          'deliver|send|slot',
        );
        expect(kernelStore.decrementRefCount).toHaveBeenCalledWith(
          target,
          'deliver|send|target',
        );
        expect(kernelStore.decrementRefCount).toHaveBeenCalledWith(
          'kp1',
          'deliver|send|result',
        );
      });

      it('tells the translators who sent the message', async () => {
        (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
          v1,
        );
        await kernelRouter.deliver({
          type: 'send',
          target: asKRef('ko123'),
          message: { methargs: { body: 'method args', slots: [] } },
          sender: asVatId('v2'),
          cause: 3,
        });
        expect(kernelStore.setCurrentDelivery).toHaveBeenCalledWith({
          via: 'message',
          sender: 'v2',
        });
      });

      it('records a delivery to a tracked object and the conveyance of each tracked reference it carries', async () => {
        const target = asKRef('ko123');
        (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
          v1,
        );
        (kernelStore.getTrackers as unknown as MockInstance).mockReturnValue({
          v1: {},
        });
        (kernelStore.isTracked as unknown as MockInstance).mockImplementation(
          (kref: KRef) => kref === 'ko2',
        );
        const message: KernelMessage = {
          methargs: kser([
            'poke',
            [kslot(asKRef('ko1')), kslot(asKRef('ko2')), kslot(asKRef('ko2'))],
          ]),
          result: asKRef('kp1'),
        };
        await kernelRouter.deliver({
          type: 'send',
          target,
          message,
          sender: asVatId('v2'),
          cause: 3,
        });
        expect(kernelStore.recordDelivery).toHaveBeenCalledWith({
          target,
          targetEndpoint: v1,
          sender: 'v2',
          cause: 3,
          method: 'poke',
          message,
          recordArgs: false,
        });
        // Once per distinct slot before the delivery, and once per tracked
        // slot after it.
        expect(kernelStore.isTracked).toHaveBeenCalledTimes(3);
        expect(kernelStore.recordConveyance).toHaveBeenCalledTimes(1);
        expect(kernelStore.recordConveyance).toHaveBeenCalledWith({
          kref: 'ko2',
          sender: 'v2',
          to: v1,
          via: 'message',
          carrier: target,
        });
      });

      it('records no conveyance of a reference untracked during the delivery', async () => {
        const target = asKRef('ko123');
        (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
          v1,
        );
        let tracked = true;
        (kernelStore.isTracked as unknown as MockInstance).mockImplementation(
          (kref: KRef) => kref === 'ko2' && tracked,
        );
        (
          endpointHandle.deliverMessage as unknown as MockInstance
        ).mockImplementationOnce(async () => {
          tracked = false;
          return { didDelivery: v1 };
        });
        await kernelRouter.deliver({
          type: 'send',
          target,
          message: {
            methargs: kser(['poke', [kslot(asKRef('ko2'))]]),
            result: null,
          },
          sender: asVatId('v2'),
          cause: 3,
        });
        expect(kernelStore.recordConveyance).not.toHaveBeenCalled();
      });

      it.each([
        ['has not held before', undefined, true],
        ['already holds', 'ro+2', false],
      ])(
        'sends a remote the segments for a tracked object it %s',
        async (_what, held, sent) => {
          const remote = asRemoteId('r1');
          const target = asKRef('ko123');
          const tracked = asKRef('ko2');
          const segment = { payload: 'segment' } as unknown as Segment;
          (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
            remote,
          );
          (kernelStore.isTracked as unknown as MockInstance).mockImplementation(
            (kref: KRef) => kref === tracked,
          );
          (kernelStore.krefToEref as unknown as MockInstance).mockReturnValue(
            held,
          );
          segmentIssuer.issue.mockResolvedValue([segment]);
          const message: KernelMessage = {
            methargs: kser(['poke', [kslot(tracked), kslot(tracked)]]),
            result: null,
          };
          await kernelRouter.deliver({
            type: 'send',
            target,
            message,
            sender: asVatId('v2'),
            cause: 3,
          });
          expect(segmentIssuer.issue.mock.calls).toStrictEqual(
            sent
              ? [
                  [
                    {
                      kref: tracked,
                      ref: `translated-${tracked}`,
                      holder: 'v2',
                    },
                  ],
                ]
              : [],
          );
          expect(endpointHandle.deliverMessage).toHaveBeenCalledWith(
            `translated-${target}`,
            message,
            sent ? { segments: { [`translated-${tracked}`]: [segment] } } : {},
          );
        },
      );

      it('sends a vat no segments', async () => {
        const target = asKRef('ko123');
        const tracked = asKRef('ko2');
        (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
          v1,
        );
        (kernelStore.isTracked as unknown as MockInstance).mockImplementation(
          (kref: KRef) => kref === tracked,
        );
        await kernelRouter.deliver({
          type: 'send',
          target,
          message: { methargs: kser(['poke', [kslot(tracked)]]), result: null },
          sender: asVatId('v2'),
          cause: 3,
        });
        expect(segmentIssuer.issue).not.toHaveBeenCalled();
        expect(endpointHandle.deliverMessage).toHaveBeenCalledWith(
          `translated-${target}`,
          expect.any(Object),
          {},
        );
      });

      it('starts a trace at an object whose tracker asked for one, as long as the longest asked', async () => {
        const target = asKRef('ko123');
        (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
          v1,
        );
        (kernelStore.getTrackers as unknown as MockInstance).mockReturnValue({
          v1: { trace: { hopLimit: 5 } },
          v2: { trace: { hopLimit: 3 } },
          v3: { recordArgs: true },
        });
        const message: KernelMessage = {
          methargs: kser(['poke', []]),
          result: null,
        };
        await kernelRouter.deliver({
          type: 'send',
          target,
          message,
          sender: asVatId('v2'),
          cause: 3,
        });
        const trace = { id: expect.any(String), hop: 0, hopLimit: 5 };
        expect(kernelStore.setCurrentDelivery).toHaveBeenCalledWith({
          via: 'message',
          sender: 'v2',
          trace,
        });
        expect(kernelStore.recordDelivery).toHaveBeenCalledWith(
          expect.objectContaining({ target, trace, recordArgs: true }),
        );
        expect(endpointHandle.deliverMessage).toHaveBeenCalledWith(
          `translated-${target}`,
          message,
          { trace },
        );
      });

      it('keeps the trace a send arrives on at an object whose tracker asked for one', async () => {
        const target = asKRef('ko123');
        const trace = { id: 't', hop: 2, hopLimit: 8 };
        (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
          v1,
        );
        (kernelStore.getTrackers as unknown as MockInstance).mockReturnValue({
          v1: { trace: {} },
        });
        await kernelRouter.deliver({
          type: 'send',
          target,
          message: { methargs: kser(['poke', []]), result: null },
          sender: asVatId('v2'),
          cause: 3,
          trace,
        });
        expect(kernelStore.setCurrentDelivery).toHaveBeenCalledWith({
          via: 'message',
          sender: 'v2',
          trace,
        });
      });

      it('records a traced delivery to an untracked object, and hands the trace on', async () => {
        const target = asKRef('ko123');
        const trace = { id: 't', hop: 2, hopLimit: 8 };
        (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
          v1,
        );
        const message: KernelMessage = {
          methargs: kser(['poke', [kslot(asKRef('ko2'))]]),
          result: null,
        };
        await kernelRouter.deliver({
          type: 'send',
          target,
          message,
          sender: asVatId('v2'),
          cause: 3,
          trace,
        });
        expect(kernelStore.setCurrentDelivery).toHaveBeenCalledWith({
          via: 'message',
          sender: 'v2',
          trace,
        });
        expect(kernelStore.recordDelivery).toHaveBeenCalledWith(
          expect.objectContaining({ target, trace }),
        );
        expect(endpointHandle.deliverMessage).toHaveBeenCalledWith(
          `translated-${target}`,
          message,
          { trace },
        );
      });

      it('records nothing for a message to an untracked object carrying no tracked reference', async () => {
        (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
          v1,
        );
        await kernelRouter.deliver({
          type: 'send',
          target: asKRef('ko123'),
          message: {
            methargs: { body: 'method args', slots: [asKRef('ko1')] },
          },
          sender: v1,
          cause: 1,
        });
        expect(kernelStore.recordDelivery).not.toHaveBeenCalled();
        expect(kernelStore.recordConveyance).not.toHaveBeenCalled();
      });

      it('records a delivery the host attributed to a party, to an untracked object', async () => {
        (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
          v1,
        );
        const message: KernelMessage = {
          methargs: kser(['poke', []]),
          result: null,
        };
        const attribution = { onBehalfOf: 'ed25519:00' };
        await kernelRouter.deliver({
          type: 'send',
          target: asKRef('ko123'),
          message,
          sender: 'kernel',
          cause: 'async',
          attribution,
        });
        expect(kernelStore.recordDelivery).toHaveBeenCalledWith({
          target: 'ko123',
          targetEndpoint: v1,
          sender: 'kernel',
          cause: 'async',
          method: 'poke',
          message,
          attribution,
          recordArgs: false,
        });
      });

      it("passes the sender, cause and trace to a kernel service and returns its call as the crank's afterCommit", async () => {
        const target = asKRef('ko123');
        const trace = { id: 't', hop: 2, hopLimit: 8 };
        const afterCommit = async (): Promise<void> => undefined;
        mockInvokeKernelService.mockReturnValueOnce(afterCommit);
        (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
          'kernel',
        );
        const message: KernelMessage = {
          methargs: { body: 'method args', slots: [] },
          result: null,
        };
        const result = await kernelRouter.deliver({
          type: 'send',
          target,
          message,
          sender: asVatId('v2'),
          cause: 3,
          trace,
        });
        expect(mockInvokeKernelService).toHaveBeenCalledExactlyOnceWith(
          target,
          message,
          { sender: 'v2', cause: 3, trace },
        );
        expect(result).toStrictEqual({ didDelivery: 'kernel', afterCommit });
      });

      it('splats a message when target is revoked and returns undefined', async () => {
        // Setup the kernel store to return a revoked owner for the target
        (kernelStore.isRevoked as unknown as MockInstance).mockReturnValueOnce(
          true,
        );

        // Create a send message
        const target = asKRef('ko123');
        const message: KernelMessage = {
          methargs: {
            body: 'method args',
            slots: [asKRef('ko1'), asKRef('ko2')],
          },
          result: asKRef('kp1'),
        };
        const sendItem: RunQueueItemSend = {
          type: 'send',
          target,
          message,
          sender: v1,
          cause: 1,
          trace: { id: 't', hop: 1, hopLimit: 8 },
        };
        const result = await kernelRouter.deliver(sendItem);

        // Verify the message was not delivered to any vat and resources were cleaned up
        expect(getEndpoint).not.toHaveBeenCalled();
        expect(endpointHandle.deliverMessage).not.toHaveBeenCalled();
        expect(result).toBeUndefined();

        // Verify refcounts were decremented
        expect(kernelStore.decrementRefCount).toHaveBeenCalledWith(
          target,
          'deliver|splat|target',
        );
        expect(kernelStore.decrementRefCount).toHaveBeenCalledWith(
          'ko1',
          'deliver|splat|slot',
        );
        expect(kernelStore.decrementRefCount).toHaveBeenCalledWith(
          'ko2',
          'deliver|splat|slot',
        );
        expect(kernelStore.decrementRefCount).toHaveBeenCalledWith(
          'kp1',
          'deliver|splat|result',
        );
        // Rejected on the send's trace, one hop on.
        expect(kernelQueue.resolvePromises).toHaveBeenCalledWith(
          undefined,
          expect.arrayContaining([
            expect.arrayContaining([
              'kp1',
              true,
              expect.objectContaining({
                body: expect.stringContaining('[KERNEL:OBJECT_REVOKED]'),
                slots: [],
              }),
            ]),
          ]),
          { trace: { id: 't', hop: 2, hopLimit: 8 } },
        );
      });

      it('splats a message when target has no owner and returns undefined', async () => {
        // Setup the kernel store to return no owner for the target
        (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
          null,
        );

        // Create a send message
        const target = asKRef('ko123');
        const message: KernelMessage = {
          methargs: {
            body: 'method args',
            slots: [asKRef('ko1'), asKRef('ko2')],
          },
          result: asKRef('kp1'),
        };
        const sendItem: RunQueueItemSend = {
          type: 'send',
          target,
          message,
          sender: v1,
          cause: 1,
        };
        const result = await kernelRouter.deliver(sendItem);

        // Verify the message was not delivered to any vat and resources were cleaned up
        expect(getEndpoint).not.toHaveBeenCalled();
        expect(endpointHandle.deliverMessage).not.toHaveBeenCalled();
        expect(result).toBeUndefined();

        // Verify refcounts were decremented
        expect(kernelStore.decrementRefCount).toHaveBeenCalledWith(
          target,
          'deliver|splat|target',
        );
        expect(kernelStore.decrementRefCount).toHaveBeenCalledWith(
          'ko1',
          'deliver|splat|slot',
        );
        expect(kernelStore.decrementRefCount).toHaveBeenCalledWith(
          'ko2',
          'deliver|splat|slot',
        );
        expect(kernelStore.decrementRefCount).toHaveBeenCalledWith(
          'kp1',
          'deliver|splat|result',
        );
        // Verify the promise was rejected with OBJECT_DELETED
        expect(kernelQueue.resolvePromises).toHaveBeenCalledWith(
          undefined,
          expect.arrayContaining([
            expect.arrayContaining([
              'kp1',
              true,
              expect.objectContaining({
                body: expect.stringContaining('[KERNEL:OBJECT_DELETED]'),
                slots: [],
              }),
            ]),
          ]),
          { trace: null },
        );
      });

      it('enqueues a message on an unresolved promise and returns undefined', async () => {
        // Setup a promise reference and unresolved promise in the kernel store
        const target = asKRef('kp123');
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValueOnce({
          state: 'unresolved',
          value: { body: JSON.stringify({ status: 'unresolved' }), slots: [] },
        });
        // Create a send message
        const message: KernelMessage = {
          methargs: { body: 'method args', slots: [] },
          result: null,
        };
        const sendItem: RunQueueItemSend = {
          type: 'send',
          target,
          message,
          sender: v1,
          cause: 1,
        };
        const result = await kernelRouter.deliver(sendItem);

        // Verify the message was enqueued on the promise
        expect(kernelStore.enqueuePromiseMessage).toHaveBeenCalledWith(target, {
          message,
          sender: v1,
          cause: 1,
        });
        // Verify no vat interaction occurred
        expect(getEndpoint).not.toHaveBeenCalled();
        expect(endpointHandle.deliverMessage).not.toHaveBeenCalled();
        expect(result).toBeUndefined();

        expect(kernelStore.decrementRefCount).toHaveBeenCalledWith(
          target,
          'requeue|target',
        );
      });

      it('queues a traced message on a promise with its trace', async () => {
        const target = asKRef('kp1');
        const trace = { id: 't', hop: 2, hopLimit: 8 };
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValueOnce({ state: 'unresolved' });
        const message: KernelMessage = {
          methargs: { body: '', slots: [] },
        };
        await kernelRouter.deliver({
          type: 'send',
          target,
          message,
          sender: v1,
          cause: 1,
          trace,
        });
        expect(kernelStore.enqueuePromiseMessage).toHaveBeenCalledWith(target, {
          message,
          sender: v1,
          cause: 1,
          trace,
        });
      });

      it('queues an attributed message on a promise with its attribution', async () => {
        const target = asKRef('kp123');
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValueOnce({ state: 'unresolved' });
        const message: KernelMessage = {
          methargs: { body: 'method args', slots: [] },
          result: null,
        };
        const attribution = { onBehalfOf: 'ed25519:00' };
        await kernelRouter.deliver({
          type: 'send',
          target,
          message,
          sender: 'kernel',
          cause: 'async',
          attribution,
        });
        expect(kernelStore.enqueuePromiseMessage).toHaveBeenCalledWith(target, {
          message,
          sender: 'kernel',
          cause: 'async',
          attribution,
        });
      });

      it('hands over every reference a requeued message carries', async () => {
        const target = asKRef('kp123');
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValueOnce({ state: 'unresolved' });
        const message: KernelMessage = {
          methargs: {
            body: 'method args',
            slots: [asKRef('ko1'), asKRef('ko2')],
          },
          result: asKRef('kp9'),
        };
        await kernelRouter.deliver({
          type: 'send',
          target,
          message,
          sender: v1,
          cause: 1,
        });

        expect(kernelStore.enqueuePromiseMessage).toHaveBeenCalledWith(target, {
          message,
          sender: v1,
          cause: 1,
        });
        expect(
          (kernelStore.decrementRefCount as unknown as MockInstance).mock.calls,
        ).toStrictEqual([
          [target, 'requeue|target'],
          ['kp9', 'requeue|result'],
          ['ko1', 'requeue|slot'],
          ['ko2', 'requeue|slot'],
        ]);
      });

      it('charges the queued target, not the object a fulfilled promise routes to', async () => {
        // The one delivery where the two differ: the message was queued against
        // the promise, so the promise is what `enqueueSend` charged, while the
        // object it fulfilled to is held by the resolution instead.
        const target = asKRef('kp123');
        const routedTarget = asKRef('ko99');
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValueOnce({
          state: 'fulfilled',
          value: kser(kslot(routedTarget)),
        });
        (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
          'v1',
        );
        const message: KernelMessage = {
          methargs: { body: 'method args', slots: [] },
          result: null,
        };

        await kernelRouter.deliver({
          type: 'send',
          target,
          message,
          sender: v1,
          cause: 1,
        });

        expect(endpointHandle.deliverMessage).toHaveBeenCalledWith(
          `translated-${routedTarget}`,
          message,
          {},
        );
        expect(
          (kernelStore.decrementRefCount as unknown as MockInstance).mock.calls,
        ).toStrictEqual([[target, 'deliver|send|target']]);
      });

      it.each([
        [
          'a non-object',
          { body: JSON.stringify({ value: 'not an object' }), slots: [] },
        ],
        ['another promise', kser(kslot(asKRef('kp7')))],
        ['a value that cannot be read', { body: '#"$0"', slots: ['kp7'] }],
      ])('splats message when promise resolves to %s', async (_name, value) => {
        const promiseId = asKRef('kp123');

        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValueOnce({ state: 'fulfilled', value });

        // Create a send message to the promise
        const message: KernelMessage = {
          methargs: { body: 'method args', slots: [] },
          result: asKRef('kp2'),
        };
        const sendItem: RunQueueItemSend = {
          type: 'send',
          target: promiseId,
          message,
          sender: v1,
          cause: 1,
        };

        const result = await kernelRouter.deliver(sendItem);

        // Message should be splatted, not delivered
        expect(getEndpoint).not.toHaveBeenCalled();
        expect(endpointHandle.deliverMessage).not.toHaveBeenCalled();
        expect(result).toBeUndefined();

        // Verify the result promise was rejected with BAD_PROMISE_RESOLUTION
        expect(kernelQueue.resolvePromises).toHaveBeenCalledWith(
          undefined,
          expect.arrayContaining([
            expect.arrayContaining([
              'kp2',
              true,
              expect.objectContaining({
                body: expect.stringContaining(
                  '[KERNEL:BAD_PROMISE_RESOLUTION]',
                ),
              }),
            ]),
          ]),
          { trace: null },
        );
      });

      it('splats message when promise is rejected', async () => {
        // Setup a rejected promise
        const promiseId = asKRef('kp123');
        const rejection = {
          body: JSON.stringify({ error: 'rejection reason' }),
          slots: [],
        };

        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValueOnce({
          state: 'rejected',
          value: rejection,
          resolver: asVatId('v2'),
        });

        // Create a send message to the promise
        const message: KernelMessage = {
          methargs: { body: 'method args', slots: [] },
          result: asKRef('kp2'),
        };
        const sendItem: RunQueueItemSend = {
          type: 'send',
          target: promiseId,
          message,
          sender: v1,
          cause: 1,
        };

        const result = await kernelRouter.deliver(sendItem);

        // Message should be splatted, not delivered
        expect(getEndpoint).not.toHaveBeenCalled();
        expect(endpointHandle.deliverMessage).not.toHaveBeenCalled();
        expect(result).toBeUndefined();

        // Rejected with the same reason, in the name of whoever rejected it.
        expect(kernelQueue.resolvePromises).toHaveBeenCalledWith(
          undefined,
          expect.arrayContaining([
            expect.arrayContaining(['kp2', true, rejection]),
          ]),
          { trace: null, resolver: 'v2' },
        );
      });

      it('splats message with ENDPOINT_UNREACHABLE when endpoint vanishes', async () => {
        const endpointId = v1;
        const target = asKRef('ko123');
        (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
          endpointId,
        );
        // getEndpoint throws (endpoint gone)
        (getEndpoint as unknown as MockInstance).mockImplementationOnce(() => {
          throw new Error('vat not found');
        });
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValueOnce({ decider: endpointId });

        const message: KernelMessage = {
          methargs: { body: 'method args', slots: [] },
          result: asKRef('kp1'),
        };
        const sendItem: RunQueueItemSend = {
          type: 'send',
          target,
          message,
          sender: v1,
          cause: 1,
        };

        const result = await kernelRouter.deliver(sendItem);

        expect(result).toBeUndefined();
        expect(kernelQueue.resolvePromises).toHaveBeenCalledWith(
          endpointId,
          expect.arrayContaining([
            expect.arrayContaining([
              'kp1',
              true,
              expect.objectContaining({
                body: expect.stringContaining('[KERNEL:ENDPOINT_UNREACHABLE]'),
              }),
            ]),
          ]),
          { trace: null },
        );
      });

      it.each([
        ['a short error', 'queue full', 'queue full'],
        [
          'an error over 10,000 characters',
          'x'.repeat(10_005),
          `${'x'.repeat(10_000)}… (5 more characters)`,
        ],
      ])(
        "rejects with DELIVERY_FAILED when a remote's deliverMessage throws %s",
        async (_what, thrown, detail) => {
          const endpointId = asRemoteId('r1');
          const target = asKRef('ko123');
          (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
            endpointId,
          );
          (kernelStore.isTracked as unknown as MockInstance).mockReturnValue(
            true,
          );
          (
            endpointHandle.deliverMessage as unknown as MockInstance
          ).mockRejectedValueOnce(new Error(thrown));
          const message: KernelMessage = {
            methargs: { body: 'method args', slots: [] },
            result: asKRef('kp1'),
          };
          const sendItem: RunQueueItemSend = {
            type: 'send',
            target,
            message,
            sender: endpointId,
            cause: 1,
          };

          await kernelRouter.deliver(sendItem);

          expect(kernelQueue.resolvePromises).toHaveBeenCalledWith(
            endpointId,
            [['kp1', true, makeKernelError('DELIVERY_FAILED', detail)]],
            { trace: null },
          );
          expect(kernelStore.recordDelivery).not.toHaveBeenCalled();
          expect(kernelStore.recordConveyance).not.toHaveBeenCalled();
        },
      );

      it('forgets the first exports of a failed delivery, for the next send to carry their segments', async () => {
        const remote = asRemoteId('r1');
        const tracked = asKRef('ko2');
        const held = asKRef('ko3');
        (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
          remote,
        );
        (kernelStore.isTracked as unknown as MockInstance).mockReturnValue(
          true,
        );
        (kernelStore.krefToEref as unknown as MockInstance).mockImplementation(
          (_endpointId: EndpointId, kref: KRef) =>
            kref === held ? 'ro+3' : undefined,
        );
        (
          endpointHandle.deliverMessage as unknown as MockInstance
        ).mockRejectedValueOnce(new Error('pending queue at capacity'));

        await kernelRouter.deliver({
          type: 'send',
          target: asKRef('ko123'),
          message: {
            methargs: kser(['poke', [kslot(tracked), kslot(held)]]),
            result: null,
          },
          sender: asVatId('v2'),
          cause: 1,
        });

        expect(kernelStore.forgetKref).toHaveBeenCalledExactlyOnceWith(
          remote,
          tracked,
        );
      });

      it.each([
        {
          what: "a vat's failure",
          owner: v1,
          failure: new Error('kernel bug'),
        },
        {
          what: "a remote's store fault",
          owner: asRemoteId('r1'),
          failure: makeStoreFault(),
        },
      ])(
        'throws $what, for the run loop to roll back',
        async ({ owner, failure }) => {
          (kernelStore.getOwner as unknown as MockInstance).mockReturnValueOnce(
            owner,
          );
          (
            endpointHandle.deliverMessage as unknown as MockInstance
          ).mockRejectedValueOnce(failure);

          await expect(
            kernelRouter.deliver({
              type: 'send',
              target: asKRef('ko123'),
              sender: owner,
              cause: 1,
              message: {
                methargs: { body: 'method args', slots: [] },
                result: asKRef('kp1'),
              },
            }),
          ).rejects.toBe(failure);
          expect(kernelQueue.resolvePromises).not.toHaveBeenCalled();
        },
      );
    });

    describe('notify', () => {
      it('delivers a notify to a vat and returns crank results', async () => {
        const endpointId = v1;
        const kpid = asKRef('kp123');
        const notifyItem: RunQueueItemNotify = {
          type: 'notify',
          endpointId,
          kpid,
        };

        // Mock a resolved promise
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValueOnce({
          state: 'fulfilled',
          value: {
            body: JSON.stringify({ value: 'resolved value' }),
            slots: [],
          },
        });

        // Mock that this promise is in the vat's clist
        (kernelStore.krefToEref as unknown as MockInstance).mockReturnValueOnce(
          'p+123',
        );

        // Mock that there's a promise to retire
        (
          kernelStore.getKpidsToRetire as unknown as MockInstance
        ).mockReturnValueOnce([kpid]);

        // Mock the getKernelPromise for the target promise
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValueOnce({
          state: 'fulfilled',
          value: {
            body: JSON.stringify({ value: 'target promise value' }),
            slots: [],
          },
        });

        // Mock crank results
        const mockCrankResult: CrankResult = { didDelivery: endpointId };
        (
          endpointHandle.deliverNotify as unknown as MockInstance
        ).mockResolvedValueOnce(mockCrankResult);

        // Deliver the notify
        const result = await kernelRouter.deliver(notifyItem);

        // Verify the notification was delivered to the vat
        expect(getEndpoint).toHaveBeenCalledWith(endpointId);
        expect(endpointHandle.deliverNotify).toHaveBeenCalledWith(
          expect.any(Array),
          {},
        );
        expect(kernelStore.decrementRefCount).toHaveBeenCalledWith(
          kpid,
          'deliver|notify',
        );
        expect(result).toStrictEqual(mockCrankResult);
      });

      it('tells the translators who settled each promise, and records the conveyance of a tracked reference', async () => {
        const kpid = asKRef('kp123');
        const tracked = asKRef('ko7');
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValue({
          state: 'fulfilled',
          value: { body: '#"$0"', slots: [tracked, tracked] },
          resolver: asVatId('v2'),
        });
        (kernelStore.krefToEref as unknown as MockInstance).mockReturnValueOnce(
          'p+123',
        );
        (
          kernelStore.getKpidsToRetire as unknown as MockInstance
        ).mockReturnValueOnce([kpid]);
        (kernelStore.isTracked as unknown as MockInstance).mockImplementation(
          (kref: KRef) => kref === tracked,
        );

        await kernelRouter.deliver({ type: 'notify', endpointId: v1, kpid });

        expect(kernelStore.setCurrentDelivery).toHaveBeenCalledWith({
          via: 'notify',
          sender: 'v2',
        });
        // Once before the delivery, once at the record.
        expect(kernelStore.isTracked).toHaveBeenCalledTimes(2);
        expect(kernelStore.recordConveyance).toHaveBeenCalledTimes(1);
        expect(kernelStore.recordConveyance).toHaveBeenCalledWith({
          kref: tracked,
          sender: 'v2',
          to: v1,
          via: 'notify',
          carrier: kpid,
        });
      });

      it('sends a remote the segments for a tracked object a resolution carries to it for the first time', async () => {
        const remote = asRemoteId('r1');
        const kpid = asKRef('kp123');
        const tracked = asKRef('ko7');
        const segment = { payload: 'segment' } as unknown as Segment;
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValue({
          state: 'fulfilled',
          value: { body: '#"$0"', slots: [tracked] },
          resolver: asVatId('v2'),
        });
        (kernelStore.krefToEref as unknown as MockInstance).mockReturnValueOnce(
          'rp+123',
        );
        (
          kernelStore.getKpidsToRetire as unknown as MockInstance
        ).mockReturnValueOnce([kpid]);
        (kernelStore.isTracked as unknown as MockInstance).mockImplementation(
          (kref: KRef) => kref === tracked,
        );
        segmentIssuer.issue.mockResolvedValue([segment]);

        await kernelRouter.deliver({
          type: 'notify',
          endpointId: remote,
          kpid,
        });

        expect(segmentIssuer.issue).toHaveBeenCalledExactlyOnceWith({
          kref: tracked,
          ref: `translated-${tracked}`,
          holder: 'v2',
        });
        expect(endpointHandle.deliverNotify).toHaveBeenCalledWith(
          expect.any(Array),
          { segments: { [`translated-${tracked}`]: [segment] } },
        );
      });

      it('records a resolution on a trace, and hands the trace on', async () => {
        const kpid = asKRef('kp123');
        const tracked = asKRef('ko7');
        const trace = { id: 't', hop: 3, hopLimit: 8 };
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValue({
          state: 'rejected',
          value: { body: '#"$0"', slots: [tracked, tracked] },
          resolver: asVatId('v2'),
          trace,
        });
        (kernelStore.krefToEref as unknown as MockInstance).mockReturnValueOnce(
          'p+123',
        );
        (
          kernelStore.getKpidsToRetire as unknown as MockInstance
        ).mockReturnValueOnce([kpid]);
        (kernelStore.isTracked as unknown as MockInstance).mockImplementation(
          (kref: KRef) => kref === tracked,
        );

        await kernelRouter.deliver({ type: 'notify', endpointId: v1, kpid });

        expect(kernelStore.setCurrentDelivery).toHaveBeenLastCalledWith({
          via: 'notify',
          sender: 'v2',
          trace,
        });
        expect(kernelStore.recordResolution).toHaveBeenCalledWith({
          kpid,
          endpoint: v1,
          sender: 'v2',
          rejected: true,
          slots: [tracked],
          trace,
        });
        expect(kernelStore.recordConveyance).toHaveBeenCalledWith(
          expect.objectContaining({ kref: tracked, via: 'notify', trace }),
        );
        expect(endpointHandle.deliverNotify).toHaveBeenCalledWith(
          expect.any(Array),
          { traces: { [`translated-${kpid}`]: trace } },
        );
      });

      it('writes the records of a notify to a vat before the vat is delivered to', async () => {
        const kpid = asKRef('kp123');
        const tracked = asKRef('ko7');
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValue({
          state: 'fulfilled',
          value: { body: '#"$0"', slots: [tracked] },
          resolver: asVatId('v2'),
          trace: { id: 't', hop: 3, hopLimit: 8 },
        });
        (kernelStore.krefToEref as unknown as MockInstance).mockReturnValueOnce(
          'p+123',
        );
        (
          kernelStore.getKpidsToRetire as unknown as MockInstance
        ).mockReturnValueOnce([kpid]);
        (kernelStore.isTracked as unknown as MockInstance).mockImplementation(
          (kref: KRef) => kref === tracked,
        );

        await kernelRouter.deliver({ type: 'notify', endpointId: v1, kpid });

        const order = (mock: unknown): number =>
          (mock as MockInstance).mock.invocationCallOrder[0] ?? Infinity;
        expect(order(kernelStore.recordResolution)).toBeLessThan(
          order(endpointHandle.deliverNotify),
        );
        expect(order(kernelStore.recordConveyance)).toBeLessThan(
          order(endpointHandle.deliverNotify),
        );
      });

      it('records nothing of a notify a remote fails to take', async () => {
        const kpid = asKRef('kp123');
        const tracked = asKRef('ko7');
        const trace = { id: 't', hop: 3, hopLimit: 8 };
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValue({
          state: 'fulfilled',
          value: { body: '#"$0"', slots: [tracked] },
          resolver: asVatId('v2'),
          trace,
        });
        (kernelStore.krefToEref as unknown as MockInstance).mockReturnValueOnce(
          'p+123',
        );
        (
          kernelStore.getKpidsToRetire as unknown as MockInstance
        ).mockReturnValueOnce([kpid]);
        (kernelStore.isTracked as unknown as MockInstance).mockImplementation(
          (kref: KRef) => kref === tracked,
        );
        (
          endpointHandle.deliverNotify as unknown as MockInstance
        ).mockRejectedValueOnce(new Error('send queue full'));

        const result = await kernelRouter.deliver({
          type: 'notify',
          endpointId: asRemoteId('r1'),
          kpid,
        });

        expect(result).toStrictEqual({ didDelivery: 'r1' });
        expect(kernelStore.recordResolution).not.toHaveBeenCalled();
        expect(kernelStore.recordConveyance).not.toHaveBeenCalled();
      });

      it('records each settled promise in a batch on its own trace, and hands the endpoint the first', async () => {
        const kpid = asKRef('kp123');
        const other = asKRef('kp124');
        const traces = {
          [kpid]: { id: 't', hop: 3, hopLimit: 8 },
          [other]: { id: 'u', hop: 1, hopLimit: 8 },
        };
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockImplementation((which: KRef) => ({
          state: 'fulfilled',
          value: { body: '1', slots: [] },
          resolver: asVatId('v2'),
          trace: traces[which],
        }));
        (kernelStore.krefToEref as unknown as MockInstance).mockReturnValueOnce(
          'p+123',
        );
        (
          kernelStore.getKpidsToRetire as unknown as MockInstance
        ).mockReturnValueOnce([kpid, other]);

        await kernelRouter.deliver({ type: 'notify', endpointId: v1, kpid });

        expect(kernelStore.recordResolution).toHaveBeenCalledTimes(2);
        expect(kernelStore.recordResolution).toHaveBeenCalledWith(
          expect.objectContaining({ kpid: other, trace: traces[other] }),
        );
        expect(kernelStore.setCurrentDelivery).toHaveBeenLastCalledWith({
          via: 'notify',
          sender: 'v2',
          trace: traces[kpid],
        });
        expect(endpointHandle.deliverNotify).toHaveBeenCalledWith(
          expect.any(Array),
          {
            traces: {
              [`translated-${kpid}`]: traces[kpid],
              [`translated-${other}`]: traces[other],
            },
          },
        );
      });

      it('names the kernel as the sender of a notify for a promise with no resolver', async () => {
        const kpid = asKRef('kp123');
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValue({
          state: 'fulfilled',
          value: { body: '#"$0"', slots: [asKRef('ko7')] },
        });
        (kernelStore.krefToEref as unknown as MockInstance).mockReturnValueOnce(
          'p+123',
        );
        (
          kernelStore.getKpidsToRetire as unknown as MockInstance
        ).mockReturnValueOnce([kpid]);

        await kernelRouter.deliver({ type: 'notify', endpointId: v1, kpid });

        expect(kernelStore.setCurrentDelivery).toHaveBeenCalledWith({
          via: 'notify',
          sender: 'kernel',
        });
        expect(kernelStore.recordConveyance).not.toHaveBeenCalled();
      });

      it('returns didDelivery when promise is not in vat clist', async () => {
        const endpointId = v1;
        const kpid = asKRef('kp123');
        const notifyItem: RunQueueItemNotify = {
          type: 'notify',
          endpointId,
          kpid,
        };

        // Mock a resolved promise
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValueOnce({
          state: 'fulfilled',
          value: {
            body: JSON.stringify({ value: 'resolved value' }),
            slots: [],
          },
        });

        // Mock that this promise is NOT in the vat's clist
        (kernelStore.krefToEref as unknown as MockInstance).mockReturnValueOnce(
          null,
        );

        // Deliver the notify
        const result = await kernelRouter.deliver(notifyItem);

        // Verify no notification was delivered to the vat
        expect(endpointHandle.deliverNotify).not.toHaveBeenCalled();
        expect(result).toStrictEqual({ didDelivery: endpointId });
        // The notification's own reference is released on the way out, not
        // stranded by the early return.
        expect(
          (kernelStore.decrementRefCount as unknown as MockInstance).mock.calls,
        ).toStrictEqual([[kpid, 'deliver|notify']]);
      });

      it('returns didDelivery when no kpids to retire', async () => {
        const endpointId = v1;
        const kpid = asKRef('kp123');
        const notifyItem: RunQueueItemNotify = {
          type: 'notify',
          endpointId,
          kpid,
        };

        // Mock a resolved promise
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValueOnce({
          state: 'fulfilled',
          value: {
            body: JSON.stringify({ value: 'resolved value' }),
            slots: [],
          },
        });

        // Mock that this promise is in the vat's clist
        (kernelStore.krefToEref as unknown as MockInstance).mockReturnValueOnce(
          'p+123',
        );

        // Mock that there are no promises to retire
        (
          kernelStore.getKpidsToRetire as unknown as MockInstance
        ).mockReturnValueOnce([]);

        // Deliver the notify
        const result = await kernelRouter.deliver(notifyItem);

        // Verify no notification was delivered to the vat
        expect(endpointHandle.deliverNotify).not.toHaveBeenCalled();
        expect(result).toStrictEqual({ didDelivery: endpointId });
        expect(
          (kernelStore.decrementRefCount as unknown as MockInstance).mock.calls,
        ).toStrictEqual([[kpid, 'deliver|notify']]);
      });

      it('releases only the notified promise when others are retired with it', async () => {
        const endpointId = v1;
        const kpid = asKRef('kp123');
        const alsoRetired = 'kp456';
        const resolved = {
          state: 'fulfilled',
          value: { body: JSON.stringify({ value: 'resolved' }), slots: [] },
        };
        (kernelStore.getKernelPromise as unknown as MockInstance)
          .mockReturnValueOnce(resolved)
          .mockReturnValue(resolved);
        (kernelStore.krefToEref as unknown as MockInstance).mockReturnValueOnce(
          'p+123',
        );
        (
          kernelStore.getKpidsToRetire as unknown as MockInstance
        ).mockReturnValueOnce([kpid, alsoRetired]);

        await kernelRouter.deliver({ type: 'notify', endpointId, kpid });

        // Only `enqueueNotify` charges a notification, and only for its own
        // kpid, so the promises settled alongside it are nobody's to release.
        expect(
          (kernelStore.decrementRefCount as unknown as MockInstance).mock.calls,
        ).toStrictEqual([[kpid, 'deliver|notify']]);
      });

      it('throws if notification is for an unresolved promise', async () => {
        const endpointId = v1;
        const kpid = asKRef('kp123');
        const notifyItem: RunQueueItemNotify = {
          type: 'notify',
          endpointId,
          kpid,
        };

        // Mock an unresolved promise with no value
        (
          kernelStore.getKernelPromise as unknown as MockInstance
        ).mockReturnValueOnce({
          state: 'unresolved',
          value: null,
        });

        // Deliver the notify should throw with the expected error message
        await expect(kernelRouter.deliver(notifyItem)).rejects.toThrow(
          'no value for promise kp123',
        );
      });
    });

    describe('gc actions', () => {
      it.each([
        ['dropExports', 'deliverDropExports'],
        ['retireExports', 'deliverRetireExports'],
        ['retireImports', 'deliverRetireImports'],
      ])(
        'delivers %s to a vat and returns crank results',
        async (actionType, deliverMethod) => {
          const endpointId = v1;
          const krefs = ['ko1', 'ko2'].map(asKRef);
          const gcAction: RunQueueItemGCAction = {
            type: actionType as GCRunQueueType,
            endpointId,
            krefs,
          };

          // Mock crank results
          const mockCrankResult: CrankResult = { didDelivery: endpointId };
          (
            endpointHandle[
              deliverMethod as keyof EndpointHandle
            ] as unknown as MockInstance
          ).mockResolvedValueOnce(mockCrankResult);

          // Deliver the GC action
          const result = await kernelRouter.deliver(gcAction);

          // Verify the action was delivered to the vat
          expect(getEndpoint).toHaveBeenCalledWith(endpointId);
          expect(
            endpointHandle[deliverMethod as keyof EndpointHandle],
          ).toHaveBeenCalledWith(krefs.map((kref) => `translated-${kref}`));
          expect(result).toStrictEqual(mockCrankResult);
        },
      );

      it.each([
        {
          type: 'dropExports',
          deliverMethod: 'deliverDropExports',
          deleted: [],
        },
        {
          type: 'retireExports',
          deliverMethod: 'deliverRetireExports',
          deleted: [
            ['r1', 'ko1', 'ro-1'],
            ['r1', 'ko2', 'ro+2'],
          ],
        },
        {
          type: 'retireImports',
          deliverMethod: 'deliverRetireImports',
          deleted: [
            ['r1', 'ko1', 'ro-1'],
            ['r1', 'ko2', 'ro+2'],
          ],
        },
      ] as const)(
        'names the refs of a $type to a remote in its frame and tears its c-list down by its own',
        async ({ type, deliverMethod, deleted }) => {
          (
            kernelStore.krefsToErefs as unknown as MockInstance
          ).mockReturnValueOnce(['ro-1', 'ro+2']);

          await kernelRouter.deliver({
            type,
            endpointId: asRemoteId('r1'),
            krefs: [asKRef('ko1'), asKRef('ko2')],
          });

          expect({
            delivered: (
              endpointHandle[deliverMethod] as unknown as MockInstance
            ).mock.calls,
            deleted: (kernelStore.deleteCListEntry as unknown as MockInstance)
              .mock.calls,
          }).toStrictEqual({ delivered: [[['ro+1', 'ro-2']]], deleted });
        },
      );

      it('clears the reachable flag when delivering dropExports', async () => {
        await kernelRouter.deliver({
          type: 'dropExports',
          endpointId: v1,
          krefs: [asKRef('ko1'), asKRef('ko2')],
        });

        expect(
          (kernelStore.clearReachableFlag as unknown as MockInstance).mock
            .calls,
        ).toStrictEqual([
          ['v1', 'ko1'],
          ['v1', 'ko2'],
        ]);
        expect(kernelStore.deleteCListEntry).not.toHaveBeenCalled();
      });

      it.each(['retireExports', 'retireImports'] as const)(
        'tears down the c-list entry when delivering %s',
        async (actionType) => {
          await kernelRouter.deliver({
            type: actionType,
            endpointId: v1,
            krefs: [asKRef('ko1'), asKRef('ko2')],
          });

          expect(
            (kernelStore.deleteCListEntry as unknown as MockInstance).mock
              .calls,
          ).toStrictEqual([
            ['v1', 'ko1', 'translated-ko1'],
            ['v1', 'ko2', 'translated-ko2'],
          ]);
        },
      );

      it('orphans the object when delivering retireExports', async () => {
        await kernelRouter.deliver({
          type: 'retireExports',
          endpointId: v1,
          krefs: [asKRef('ko1'), asKRef('ko2')],
        });

        expect(
          (kernelStore.orphanKernelObject as unknown as MockInstance).mock
            .calls,
        ).toStrictEqual([
          ['ko1', 'v1'],
          ['ko2', 'v1'],
        ]);
      });

      it.each(['dropExports', 'retireImports'] as const)(
        'leaves the owner mapping alone when delivering %s',
        async (actionType) => {
          await kernelRouter.deliver({
            type: actionType,
            endpointId: v1,
            krefs: [asKRef('ko1'), asKRef('ko2')],
          });

          expect(kernelStore.orphanKernelObject).not.toHaveBeenCalled();
        },
      );
    });

    describe('bringOutYourDead', () => {
      it('delivers bringOutYourDead to a vat and returns crank results', async () => {
        const endpointId = v1;
        const bringOutYourDeadItem: RunQueueItemBringOutYourDead = {
          type: 'bringOutYourDead',
          endpointId,
        };

        // Mock crank results
        const mockCrankResult: CrankResult = { didDelivery: endpointId };
        (
          endpointHandle.deliverBringOutYourDead as unknown as MockInstance
        ).mockResolvedValueOnce(mockCrankResult);

        // Deliver the bringOutYourDead action
        const result = await kernelRouter.deliver(bringOutYourDeadItem);

        // Verify the action was delivered to the endpoint
        expect(getEndpoint).toHaveBeenCalledWith(endpointId);
        expect(endpointHandle.deliverBringOutYourDead).toHaveBeenCalled();
        expect(result).toStrictEqual(mockCrankResult);
      });
    });

    describe('remoteInbound', () => {
      const remoteId = 'r1' as RemoteId;

      /**
       * An inbound message from the peer `peer1`.
       *
       * @param message - The message, as it arrived.
       * @returns The run loop item.
       */
      const inbound = (message = '{"seq":1}'): RunQueueItemRemoteInbound => ({
        type: 'remoteInbound',
        remoteId,
        peerId: 'peer1',
        seq: 1,
        message,
      });

      /**
       * Have `getEndpoint` return a remote for a peer.
       *
       * @param options - Options bag.
       * @param options.deliverInbound - Its `deliverInbound`.
       * @param options.peerId - The peer it is the remote for.
       */
      const routeToRemote = ({
        deliverInbound,
        peerId = 'peer1',
      }: {
        deliverInbound: MockInstance;
        peerId?: string;
      }): void => {
        vi.mocked(getEndpoint).mockReturnValue({
          ...endpointHandle,
          peerId,
          deliverInbound,
        } as unknown as EndpointHandle);
      };

      it('takes delivery of an inbound message on the remote it names', async () => {
        const mockCrankResult: CrankResult = { didDelivery: remoteId };
        const deliverInbound = vi.fn().mockResolvedValue(mockCrankResult);
        routeToRemote({ deliverInbound });

        const result = await kernelRouter.deliver(inbound());

        expect(getEndpoint).toHaveBeenCalledWith(remoteId);
        expect(kernelStore.setCurrentDelivery).toHaveBeenCalledWith({
          via: 'ocap-url',
        });
        expect(deliverInbound).toHaveBeenCalledWith('{"seq":1}');
        expect(result).toStrictEqual(mockCrankResult);
      });

      it('drops a message for a remote that is gone', async () => {
        vi.mocked(getEndpoint).mockImplementation(() => {
          throw Error(`unknown remote ${remoteId}`);
        });

        const result = await kernelRouter.deliver(inbound());

        expect(result).toStrictEqual({ didDelivery: remoteId });
      });

      it('drops a message held under a remote ID that has gone to another peer', async () => {
        const deliverInbound = vi.fn();
        routeToRemote({ deliverInbound, peerId: 'peer2' });

        const result = await kernelRouter.deliver(inbound());

        expect(deliverInbound).not.toHaveBeenCalled();
        expect(result).toStrictEqual({ didDelivery: remoteId });
      });

      it('discards a message it cannot deliver rather than dying of it', async () => {
        const deliverInbound = vi
          .fn()
          .mockRejectedValue(Error('unknown remote message type bogus'));
        routeToRemote({ deliverInbound });

        const result = await kernelRouter.deliver(
          inbound('{"seq":1,"method":"bogus"}'),
        );

        expect(result).toStrictEqual({ didDelivery: remoteId, abort: true });
      });
    });

    /**
     * A notify whose promise is resolved and still in the endpoint's c-list,
     * so delivery is reached rather than short-circuited.
     *
     * @param endpointId - The endpoint the notify is addressed to.
     * @returns The notify item to deliver.
     */
    const makeLiveNotify = (endpointId: EndpointId): RunQueueItemNotify => {
      const kpid = asKRef('kp123');
      (kernelStore.getKernelPromise as unknown as MockInstance).mockReturnValue(
        {
          state: 'fulfilled',
          value: { body: JSON.stringify({ value: 'v' }), slots: [] },
        },
      );
      (kernelStore.krefToEref as unknown as MockInstance).mockReturnValue(
        'p+123',
      );
      (kernelStore.getKpidsToRetire as unknown as MockInstance).mockReturnValue(
        [kpid],
      );
      return { type: 'notify', endpointId, kpid };
    };

    describe('a vat that has ended', () => {
      const endpointId = asVatId('v2');

      beforeEach(() => {
        (getEndpoint as unknown as MockInstance).mockImplementation(
          (requested: EndpointId) => {
            if (requested === endpointId) {
              throw new VatNotFoundError(requested);
            }
            return endpointHandle;
          },
        );
        (
          kernelStore.isVatTerminated as unknown as MockInstance
        ).mockReturnValue(true);
      });

      it.each([
        [
          'notify',
          (): RunQueueItem => makeLiveNotify(endpointId),
          'deliverNotify',
        ],
        [
          'dropExports',
          (): RunQueueItem => ({
            type: 'dropExports',
            endpointId,
            krefs: [asKRef('ko1')],
          }),
          'deliverDropExports',
        ],
        [
          'bringOutYourDead',
          (): RunQueueItem => ({ type: 'bringOutYourDead', endpointId }),
          'deliverBringOutYourDead',
        ],
      ] as const)(
        'skips a %s addressed to it instead of throwing out of the crank',
        async (_what, makeItem, deliverMethod) => {
          const result = await kernelRouter.deliver(makeItem());

          expect(result).toStrictEqual({ didDelivery: endpointId });
          expect(endpointHandle[deliverMethod]).not.toHaveBeenCalled();
        },
      );

      it.each([
        {
          type: 'dropExports',
          cleared: [[endpointId, 'ko1']],
          deleted: [],
          orphaned: [],
        },
        {
          type: 'retireExports',
          cleared: [],
          deleted: [[endpointId, 'ko1', 'translated-ko1']],
          orphaned: [['ko1', endpointId]],
        },
        {
          type: 'retireImports',
          cleared: [],
          deleted: [[endpointId, 'ko1', 'translated-ko1']],
          orphaned: [],
        },
      ] as const)(
        "still does the kernel's half of a skipped $type",
        async ({ type, cleared, deleted, orphaned }) => {
          await kernelRouter.deliver({
            type,
            endpointId,
            krefs: [asKRef('ko1')],
          });

          expect({
            cleared: (kernelStore.clearReachableFlag as unknown as MockInstance)
              .mock.calls,
            deleted: (kernelStore.deleteCListEntry as unknown as MockInstance)
              .mock.calls,
            orphaned: (
              kernelStore.orphanKernelObject as unknown as MockInstance
            ).mock.calls,
          }).toStrictEqual({ cleared, deleted, orphaned });
        },
      );

      it.each(['dropExports', 'retireExports', 'retireImports'] as const)(
        'skips a %s to a vat cleaned up whole without touching its c-list',
        async (type) => {
          (
            kernelStore.isVatTerminated as unknown as MockInstance
          ).mockReturnValue(false);

          const result = await kernelRouter.deliver({
            type,
            endpointId,
            krefs: [asKRef('ko1')],
          });

          expect(result).toStrictEqual({ didDelivery: endpointId });
          expect(kernelStore.krefsToErefs).not.toHaveBeenCalled();
          expect(kernelStore.clearReachableFlag).not.toHaveBeenCalled();
          expect(kernelStore.deleteCListEntry).not.toHaveBeenCalled();
          expect(kernelStore.orphanKernelObject).not.toHaveBeenCalled();
        },
      );

      it('releases the skipped notify’s own reference', async () => {
        const item = makeLiveNotify(endpointId);

        await kernelRouter.deliver(item);

        expect(kernelStore.decrementRefCount).toHaveBeenCalledWith(
          item.kpid,
          'deliver|notify',
        );
      });

      it('allocates nothing in the c-list of a vat it is skipping', async () => {
        await kernelRouter.deliver(makeLiveNotify(endpointId));

        expect(kernelStore.translateRefKtoE).not.toHaveBeenCalled();
        expect(kernelStore.translateCapDataKtoE).not.toHaveBeenCalled();
      });

      it('throws for an endpoint id that is neither a vat nor a remote', async () => {
        (getEndpoint as unknown as MockInstance).mockImplementation(
          (requested: EndpointId) => {
            throw new Error(`invalid endpoint ID ${requested}`);
          },
        );

        await expect(
          kernelRouter.deliver({
            type: 'bringOutYourDead',
            endpointId: 'bogus' as EndpointId,
          }),
        ).rejects.toThrow('invalid endpoint ID bogus');
      });

      it('still delivers to endpoints that are running', async () => {
        const result = await kernelRouter.deliver({
          type: 'bringOutYourDead',
          endpointId: v1,
        });

        expect(endpointHandle.deliverBringOutYourDead).toHaveBeenCalled();
        expect(result).toStrictEqual({ didDelivery: 'v1' });
      });
    });

    describe('a remote with no handle', () => {
      const remoteId = 'r1' as EndpointId;

      beforeEach(() => {
        (getEndpoint as unknown as MockInstance).mockImplementation(() => {
          throw new Error(`Remote not found: ${remoteId}`);
        });
      });

      it('lets a reap addressed to it go', async () => {
        const result = await kernelRouter.deliver({
          type: 'bringOutYourDead',
          endpointId: remoteId,
        });

        expect(result).toStrictEqual({ didDelivery: remoteId });
      });

      it('keeps a notify addressed to it loud', async () => {
        await expect(
          kernelRouter.deliver(makeLiveNotify(remoteId)),
        ).rejects.toThrow('Remote not found');
      });

      it.each(['dropExports', 'retireExports', 'retireImports'] as const)(
        'keeps a %s addressed to it loud',
        async (type) => {
          await expect(
            kernelRouter.deliver({
              type,
              endpointId: remoteId,
              krefs: [asKRef('ko1')],
            }),
          ).rejects.toThrow('Remote not found');
        },
      );
    });

    describe('a notify, GC action or reap its endpoint throws on', () => {
      const items = [
        [
          'notify',
          'deliverNotify',
          (endpointId: EndpointId): RunQueueItem => makeLiveNotify(endpointId),
        ],
        [
          'retireImports',
          'deliverRetireImports',
          (endpointId: EndpointId): RunQueueItem => ({
            type: 'retireImports',
            endpointId,
            krefs: [asKRef('ko1')],
          }),
        ],
        [
          'bringOutYourDead',
          'deliverBringOutYourDead',
          (endpointId: EndpointId): RunQueueItem => ({
            type: 'bringOutYourDead',
            endpointId,
          }),
        ],
      ] as const;

      it.each(items)(
        'drops a %s a remote throws on',
        async (_what, deliverMethod, makeItem) => {
          const endpointId = asRemoteId('r1');
          (
            endpointHandle[deliverMethod] as unknown as MockInstance
          ).mockRejectedValueOnce(new RangeError('Invalid string length'));

          expect(
            await kernelRouter.deliver(makeItem(endpointId)),
          ).toStrictEqual({ didDelivery: endpointId });
        },
      );

      it.each([
        { what: "a vat's failure", endpointId: v1, failure: new Error('bug') },
        {
          what: "a remote's store fault",
          endpointId: asRemoteId('r1'),
          failure: makeStoreFault(),
        },
      ])(
        'throws $what, for the run loop to roll back',
        async ({ endpointId, failure }) => {
          (
            endpointHandle.deliverRetireImports as unknown as MockInstance
          ).mockRejectedValueOnce(failure);

          await expect(
            kernelRouter.deliver({
              type: 'retireImports',
              endpointId,
              krefs: [asKRef('ko1')],
            }),
          ).rejects.toBe(failure);
        },
      );
    });

    describe('a vat lost while a delivery is in flight', () => {
      const endpointId = 'v2' as EndpointId;

      it.each([
        [
          'send',
          'deliverMessage' as const,
          (): RunQueueItem => {
            (
              kernelStore.getOwner as unknown as MockInstance
            ).mockReturnValueOnce(endpointId);
            return {
              type: 'send',
              target: asKRef('ko123'),
              message: {
                methargs: { body: 'method args', slots: [] },
                result: asKRef('kp1'),
              },
              sender: v1,
              cause: 1,
            };
          },
        ],
        [
          'notify',
          'deliverNotify' as const,
          (): RunQueueItem => makeLiveNotify(endpointId),
        ],
        [
          'dropExports',
          'deliverDropExports' as const,
          (): RunQueueItem => ({
            type: 'dropExports' as GCRunQueueType,
            endpointId,
            krefs: [asKRef('ko1')],
          }),
        ],
        [
          'bringOutYourDead',
          'deliverBringOutYourDead' as const,
          (): RunQueueItem => ({ type: 'bringOutYourDead', endpointId }),
        ],
      ])(
        'rolls back a %s whose vat dies under it, and terminates the vat',
        async (_what, deliverMethod, makeItem) => {
          (
            endpointHandle[deliverMethod] as unknown as MockInstance
          ).mockImplementationOnce(async () => {
            (getEndpoint as unknown as MockInstance).mockImplementation(
              (requested: EndpointId) => {
                throw new VatNotFoundError(requested as VatId);
              },
            );
            throw new Error('Unexpected stream read error.', {
              cause: new Error('Worker v2 exited with code 1'),
            });
          });

          expect(await kernelRouter.deliver(makeItem())).toStrictEqual({
            didDelivery: endpointId,
            abort: true,
            terminate: {
              vatId: endpointId,
              reject: true,
              info: makeKernelError(
                'VAT_TERMINATED',
                'Vat v2 lost its channel: Worker v2 exited with code 1',
              ),
            },
          });
          expect(kernelQueue.resolvePromises).not.toHaveBeenCalled();
        },
      );

      it('commits a delivery to a vat the kernel retired during it', async () => {
        (
          endpointHandle.deliverBringOutYourDead as unknown as MockInstance
        ).mockImplementationOnce(async () => {
          (getEndpoint as unknown as MockInstance).mockImplementation(
            (requested: EndpointId) => {
              throw new VatNotFoundError(requested as VatId);
            },
          );
          (kernelStore.isVatActive as unknown as MockInstance).mockReturnValue(
            false,
          );
          throw new Error('Unexpected stream read error.');
        });

        expect(
          await kernelRouter.deliver({ type: 'bringOutYourDead', endpointId }),
        ).toStrictEqual({ didDelivery: endpointId });
      });

      it('still throws when the vat is running', async () => {
        (
          endpointHandle.deliverBringOutYourDead as unknown as MockInstance
        ).mockRejectedValueOnce(new Error('kernel fault'));

        await expect(
          kernelRouter.deliver({ type: 'bringOutYourDead', endpointId }),
        ).rejects.toThrow('kernel fault');
      });

      it('still throws a store fault in a delivery whose vat dies under it', async () => {
        const storeFault = makeStoreFault();
        (
          endpointHandle.deliverBringOutYourDead as unknown as MockInstance
        ).mockImplementationOnce(async () => {
          (getEndpoint as unknown as MockInstance).mockImplementation(
            (requested: EndpointId) => {
              throw new VatNotFoundError(requested as VatId);
            },
          );
          throw storeFault;
        });

        await expect(
          kernelRouter.deliver({ type: 'bringOutYourDead', endpointId }),
        ).rejects.toBe(storeFault);
      });

      it('still throws when looking the vat up fails for another reason', async () => {
        (
          endpointHandle.deliverBringOutYourDead as unknown as MockInstance
        ).mockImplementationOnce(async () => {
          (getEndpoint as unknown as MockInstance).mockImplementation(() => {
            throw new Error('store fault');
          });
          throw new Error('Unexpected stream read error.');
        });

        await expect(
          kernelRouter.deliver({ type: 'bringOutYourDead', endpointId }),
        ).rejects.toThrow('store fault');
      });

      it('does not terminate a remote whose delivery throws', async () => {
        (
          endpointHandle.deliverNotify as unknown as MockInstance
        ).mockImplementationOnce(async () => {
          (getEndpoint as unknown as MockInstance).mockImplementation(
            (requested: EndpointId) => {
              throw new VatNotFoundError(requested as VatId);
            },
          );
          throw new Error('transport failed');
        });

        expect(
          await kernelRouter.deliver(makeLiveNotify('r1' as EndpointId)),
        ).toStrictEqual({ didDelivery: 'r1' });
      });
    });

    it('throws on unknown run queue item type', async () => {
      // @ts-expect-error - deliberately using an invalid type
      const invalidItem: RunQueueItem = { type: 'invalid' };
      await expect(kernelRouter.deliver(invalidItem)).rejects.toThrow(
        'unsupported or unknown run queue item type',
      );
    });

    describe('restartVat', () => {
      it('hands a queued restart request to the vat manager', async () => {
        const crankResult = { abort: true };
        mockRestartVat.mockResolvedValueOnce(crankResult);

        const result = await kernelRouter.deliver({
          type: 'restartVat',
          vatId: v1,
        });

        expect(mockRestartVat).toHaveBeenCalledWith('v1');
        expect(result).toBe(crankResult);
      });
    });

    describe('terminateVat', () => {
      it('hands a queued termination request to the vat manager', async () => {
        const reason = kser('because');
        const crankResult = { afterCommit: async () => undefined };
        mockTerminateVat.mockResolvedValueOnce(crankResult);

        const result = await kernelRouter.deliver({
          type: 'terminateVat',
          vatId: v1,
          reason,
        });

        expect(mockTerminateVat).toHaveBeenCalledWith('v1', reason);
        expect(result).toBe(crankResult);
      });

      it('passes no reason on when the request carried none', async () => {
        await kernelRouter.deliver({
          type: 'terminateVat',
          vatId: v1,
        });

        expect(mockTerminateVat).toHaveBeenCalledWith('v1', undefined);
      });
    });

    describe('peerIncarnation', () => {
      it('hands a queued incarnation change to the remote manager', async () => {
        const item: RunQueueItemPeerIncarnation = {
          type: 'peerIncarnation',
          peerId: 'peer-1',
          incarnation: 'incarnation-B',
          restart: true,
        };
        const crankResult = { afterCommit: async () => undefined };
        mockApplyIncarnationChange.mockReturnValueOnce(crankResult);

        const result = await kernelRouter.deliver(item);

        expect(mockApplyIncarnationChange).toHaveBeenCalledWith(item);
        expect(result).toBe(crankResult);
      });

      it('lets a failure to record the change reach the run loop', async () => {
        const failure = new Error('refcount underflow');
        mockApplyIncarnationChange.mockImplementationOnce(() => {
          throw failure;
        });

        await expect(
          kernelRouter.deliver({
            type: 'peerIncarnation',
            peerId: 'peer-1',
            incarnation: 'incarnation-B',
            restart: true,
          }),
        ).rejects.toThrow(failure);
      });
    });
  });
});
