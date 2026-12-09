import { makeLiveSlots } from '@agoric/swingset-liveslots';
import type { VatDeliveryObject } from '@agoric/swingset-liveslots';
import type { PlatformFactory } from '@consensys/kernel-platforms';
import { delay, isJsonRpcMessage, toHex } from '@consensys/kernel-utils';
import type { JsonRpcMessage } from '@consensys/kernel-utils';
import { Logger } from '@consensys/logger';
import { rpcErrors } from '@metamask/rpc-errors';
import { TestDuplexStream } from '@ocap/repo-tools/test-utils/streams';
import { describe, it, expect, vi } from 'vitest';

import type { VatEndowments } from './endowments.ts';
import { VatSupervisor } from './VatSupervisor.ts';
import type { FetchBlob } from './VatSupervisor.ts';
import type { VatId } from '../types.ts';

vi.mock('./syscall.ts', () => ({
  makeSupervisorSyscall: vi.fn(() => ({
    vatstoreGet: vi.fn(),
    vatstoreSet: vi.fn(),
  })),
}));

vi.mock('@agoric/swingset-liveslots', () => ({
  makeLiveSlots: vi.fn(() => ({
    dispatch: vi.fn(),
    makeVat: vi.fn(),
  })),
}));

const makeVatEndowments = (
  globals: Record<string, unknown>,
  teardown: () => Promise<void> = async () => undefined,
): VatEndowments => ({
  globals: harden({ ...globals }),
  teardown,
});

const makeVatSupervisor = async ({
  dispatch,
  logger,
  vatPowers,
  makePlatform,
  platformOptions,
  makeAllowedGlobals,
  fetchBlob,
  onEnd,
}: {
  dispatch?: (input: unknown) => void | Promise<void>;
  logger?: Logger;
  vatPowers?: Record<string, unknown>;
  makePlatform?: PlatformFactory;
  platformOptions?: Record<string, unknown>;
  makeAllowedGlobals?: (options: { logger: Logger }) => VatEndowments;
  fetchBlob?: FetchBlob;
  onEnd?: () => void;
} = {}): Promise<{
  supervisor: VatSupervisor;
  stream: TestDuplexStream<JsonRpcMessage, JsonRpcMessage>;
}> => {
  const kernelStream = await TestDuplexStream.make<
    JsonRpcMessage,
    JsonRpcMessage
  >(dispatch ?? (() => undefined), {
    validateInput: isJsonRpcMessage,
    onEnd,
  });

  // Provide a default makePlatform if none is specified
  const defaultMakePlatform: PlatformFactory = vi.fn().mockResolvedValue({});

  return {
    supervisor: new VatSupervisor({
      id: 'test-id' as VatId,
      kernelStream,
      logger: logger ?? new Logger(),
      vatPowers: vatPowers ?? {},
      makePlatform: makePlatform ?? defaultMakePlatform,
      platformOptions: platformOptions ?? {},
      ...(makeAllowedGlobals && { makeAllowedGlobals }),
      ...(fetchBlob && { fetchBlob }),
    }),
    stream: kernelStream,
  };
};

describe('VatSupervisor', () => {
  describe('init', () => {
    it('initializes the VatSupervisor correctly', async () => {
      const { supervisor } = await makeVatSupervisor();
      expect(supervisor).toBeInstanceOf(VatSupervisor);
      expect(supervisor.id).toBe('test-id');
    });

    it('throws if the stream throws', async () => {
      const logger = {
        error: vi.fn(),
        subLogger: vi.fn(() => logger),
      } as unknown as Logger;
      const { supervisor, stream } = await makeVatSupervisor({ logger });
      await stream.receiveInput(NaN);
      await delay(10);
      expect(logger.error).toHaveBeenCalledWith(
        `Unexpected read error from VatSupervisor "${supervisor.id}"`,
        expect.any(Error),
      );
    });
  });

  describe('handleMessage', () => {
    it('responds with an error for unknown methods', async () => {
      const dispatch = vi.fn();
      const { stream } = await makeVatSupervisor({ dispatch });

      await stream.receiveInput({
        id: 'v0:0',
        method: 'bogus',
        params: [],
        jsonrpc: '2.0',
      });
      await delay(10);

      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'v0:0',
          error: expect.objectContaining({
            code: rpcErrors.methodNotFound().code,
          }),
        }),
      );
    });

    it('handles "ping" requests', async () => {
      const dispatch = vi.fn();
      const { stream } = await makeVatSupervisor({ dispatch });

      await stream.receiveInput({
        id: 'v0:0',
        method: 'ping',
        params: [],
        jsonrpc: '2.0',
      });
      await delay(10);

      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'v0:0',
          result: 'pong',
        }),
      );
    });
  });

  describe('terminate', () => {
    it('terminates correctly', async () => {
      const { supervisor, stream } = await makeVatSupervisor();

      await supervisor.terminate();
      expect(await stream.next()).toStrictEqual({
        done: true,
        value: undefined,
      });
    });

    it('calls the endowments teardown before closing the stream', async () => {
      // The stream is hardened, so we can't vi.spyOn(stream, 'end'). Instead,
      // observe the stream's onEnd callback, which fires as part of stream.end().
      const teardown = vi.fn().mockResolvedValue(undefined);
      const onEnd = vi.fn();
      const { supervisor } = await makeVatSupervisor({
        makeAllowedGlobals: () => makeVatEndowments({}, teardown),
        onEnd,
      });

      await supervisor.terminate();

      expect(teardown).toHaveBeenCalledTimes(1);
      expect(onEnd).toHaveBeenCalledTimes(1);
      expect(teardown.mock.invocationCallOrder[0]).toBeLessThan(
        onEnd.mock.invocationCallOrder[0] as number,
      );
    });

    it('closes the stream and logs when teardown rejects', async () => {
      const logger = {
        error: vi.fn(),
        subLogger: vi.fn(() => logger),
      } as unknown as Logger;
      const teardownError = new Error('boom');
      const { supervisor, stream } = await makeVatSupervisor({
        logger,
        makeAllowedGlobals: () =>
          makeVatEndowments({}, async () => {
            throw teardownError;
          }),
      });

      await supervisor.terminate();

      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('Endowment teardown failed'),
        teardownError,
      );
      expect(await stream.next()).toStrictEqual({
        done: true,
        value: undefined,
      });
    });

    it('is safe to call twice and runs teardown only once', async () => {
      const teardown = vi.fn().mockResolvedValue(undefined);
      const { supervisor } = await makeVatSupervisor({
        makeAllowedGlobals: () => makeVatEndowments({}, teardown),
      });

      await supervisor.terminate();
      expect(await supervisor.terminate()).toBeUndefined();
      expect(teardown).toHaveBeenCalledTimes(1);
    });

    it('logs each sub-error when teardown rejects with an AggregateError', async () => {
      const logger = {
        error: vi.fn(),
        subLogger: vi.fn(() => logger),
      } as unknown as Logger;
      const subErrorA = new Error('timer teardown failed');
      const subErrorB = new Error('network teardown failed');
      const { supervisor, stream } = await makeVatSupervisor({
        logger,
        makeAllowedGlobals: () =>
          makeVatEndowments({}, async () => {
            throw new AggregateError(
              [subErrorA, subErrorB],
              'Endowment teardown failed (2/2)',
            );
          }),
      });

      await supervisor.terminate();

      expect(logger.error).toHaveBeenCalledTimes(2);
      expect(logger.error).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining('Endowment teardown failed'),
        subErrorA,
      );
      expect(logger.error).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('Endowment teardown failed'),
        subErrorB,
      );
      expect(await stream.next()).toStrictEqual({
        done: true,
        value: undefined,
      });
    });
  });

  describe('initVat', () => {
    it('replies with the content hash of the bundle it loaded', async () => {
      const dispatch = vi.fn();
      const bundle =
        '{"moduleFormat":"iife","code":"var __vatExports__ = {};"}';
      const mockFetchBlob: FetchBlob = vi.fn().mockResolvedValue({
        ok: true,
        text: vi.fn().mockResolvedValue(bundle),
      });
      const { stream } = await makeVatSupervisor({
        dispatch,
        fetchBlob: mockFetchBlob,
      });
      await stream.receiveInput({
        id: 'test-init',
        method: 'initVat',
        params: { vatConfig: { bundleSpec: 'test.bundle' }, state: [] },
        jsonrpc: '2.0',
      });
      await delay(50);

      const digest = await globalThis.crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(bundle),
      );
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'test-init',
          result: [
            expect.anything(),
            null,
            `sha256:${toHex(new Uint8Array(digest))}`,
          ],
        }),
      );
    });
  });

  describe('platform configuration', () => {
    it('accepts makePlatform and platformOptions parameters', async () => {
      const makePlatform = vi.fn().mockResolvedValue({});
      const platformOptions = { fs: { root: ['tmp'] } };

      const { supervisor } = await makeVatSupervisor({
        makePlatform,
        platformOptions,
      });

      expect(supervisor).toBeInstanceOf(VatSupervisor);
      expect(supervisor.id).toBe('test-id');
    });

    it('provides default platformOptions when not specified', async () => {
      const makePlatform = vi.fn().mockResolvedValue({});

      const { supervisor } = await makeVatSupervisor({
        makePlatform,
        // platformOptions omitted
      });

      expect(supervisor).toBeInstanceOf(VatSupervisor);
    });
  });

  describe('makeAllowedGlobals configuration', () => {
    it('invokes the factory exactly once at construction', async () => {
      const factory = vi.fn(() =>
        makeVatEndowments({ CustomGlobal: 'custom-value' }),
      );
      const { supervisor } = await makeVatSupervisor({
        makeAllowedGlobals: factory,
      });
      expect(supervisor).toBeInstanceOf(VatSupervisor);
      expect(factory).toHaveBeenCalledTimes(1);
    });

    const endowmentsFetch = vi.fn(async () =>
      Promise.resolve(new Response('body')),
    ) as unknown as typeof fetch;
    const suppliedFetch = (() => undefined) as unknown as typeof fetch;
    const fsOptions = { makeReadFile: () => undefined };

    it.each([
      {
        name: "builds http on the endowments' fetch",
        fetch: endowmentsFetch,
        platformOptions: {},
        expected: { http: { fetch: expect.any(Function) } },
      },
      {
        name: 'builds http on a fetch platformOptions supply',
        fetch: endowmentsFetch,
        platformOptions: { http: { fetch: suppliedFetch } },
        expected: { http: { fetch: suppliedFetch } },
      },
      {
        name: 'keeps the other platformOptions',
        fetch: endowmentsFetch,
        platformOptions: { fs: fsOptions },
        expected: { fs: fsOptions, http: { fetch: expect.any(Function) } },
      },
      {
        name: 'passes platformOptions through when the endowments have no fetch',
        fetch: undefined,
        platformOptions: { fs: fsOptions },
        expected: { fs: fsOptions },
      },
    ])('$name', async ({ fetch: vatFetch, platformOptions, expected }) => {
      const mockFetchBlob: FetchBlob = vi.fn().mockResolvedValue({
        ok: true,
        text: vi.fn().mockResolvedValue(''),
      });
      const makePlatform = vi.fn().mockResolvedValue({});
      const platformConfig = {
        http: { allow: [{ host: 'example.test' }] },
      };
      const { stream } = await makeVatSupervisor({
        makePlatform,
        platformOptions,
        makeAllowedGlobals: () => ({
          ...makeVatEndowments({}),
          ...(vatFetch && { fetch: vatFetch }),
        }),
        fetchBlob: mockFetchBlob,
      });

      await stream.receiveInput({
        id: 'test-init',
        method: 'initVat',
        params: {
          vatConfig: { bundleSpec: 'test.bundle', platformConfig },
          state: [],
        },
        jsonrpc: '2.0',
      });
      await delay(50);

      expect(makePlatform).toHaveBeenCalledWith(platformConfig, expected);
    });

    it("makes http's requests through the endowments' fetch", async () => {
      const makePlatform = vi.fn().mockResolvedValue({});
      const platformConfig = { http: { allow: [{ host: 'example.test' }] } };
      const { stream } = await makeVatSupervisor({
        makePlatform,
        makeAllowedGlobals: () => ({
          ...makeVatEndowments({}),
          fetch: endowmentsFetch,
        }),
        fetchBlob: vi.fn().mockResolvedValue({
          ok: true,
          text: vi.fn().mockResolvedValue(''),
        }),
      });
      await stream.receiveInput({
        id: 'test-init',
        method: 'initVat',
        params: {
          vatConfig: { bundleSpec: 'test.bundle', platformConfig },
          state: [],
        },
        jsonrpc: '2.0',
      });
      await delay(50);
      const [[, options]] = makePlatform.mock.calls as [
        [unknown, { http: { fetch: typeof fetch } }],
      ];
      const response = await options.http.fetch('https://example.test/');
      expect(endowmentsFetch).toHaveBeenCalledWith('https://example.test/');
      expect(await response.text()).toBe('body');
    });

    it('rejects an unknown global at the initVat RPC boundary', async () => {
      // VatConfig.globals is now typed as AllowedGlobalName[] and validated by
      // AllowedGlobalNameStruct at the RPC boundary, so an unknown name is
      // rejected before reaching the VatSupervisor's per-name check.
      const dispatch = vi.fn();

      const mockFetchBlob: FetchBlob = vi.fn().mockResolvedValue({
        ok: true,
        text: vi.fn().mockResolvedValue(''),
      });

      const { stream } = await makeVatSupervisor({
        dispatch,
        makeAllowedGlobals: () => makeVatEndowments({ Date: globalThis.Date }),
        fetchBlob: mockFetchBlob,
      });

      await stream.receiveInput({
        id: 'test-init',
        method: 'initVat',
        params: {
          vatConfig: {
            bundleSpec: 'test.bundle',
            parameters: {},
            globals: ['Date', 'UnknownThing'],
          },
          state: [],
        },
        jsonrpc: '2.0',
      });
      await delay(50);

      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'test-init',
          error: expect.objectContaining({
            message: expect.stringContaining('Invalid params'),
          }),
        }),
      );
    });
  });

  describe('syscalls', () => {
    type VatNamespace = { setTimeout: typeof setTimeout };
    type Dispatch = (delivery: VatDeliveryObject) => Promise<void>;

    /**
     * Start a vat, with its endowed `setTimeout` in hand.
     *
     * @param options - Options.
     * @param options.crankNumber - The crank the kernel starts the vat in.
     * @param options.onStart - What the vat does as it starts.
     * @returns The supervisor, the kernel's side of its stream, what the
     * kernel received, the vat's namespace, and a setter for what the vat
     * does on a delivery.
     */
    const startVat = async ({
      crankNumber,
      onStart = async () => undefined,
    }: {
      crankNumber?: number;
      onStart?: (vat: VatNamespace, supervisor: VatSupervisor) => Promise<void>;
    }): Promise<{
      supervisor: VatSupervisor;
      stream: TestDuplexStream<JsonRpcMessage, JsonRpcMessage>;
      received: ReturnType<typeof vi.fn>;
      vat: VatNamespace;
      setDispatch: (dispatch: Dispatch) => void;
    }> => {
      const received = vi.fn();
      const holder: {
        vat?: VatNamespace;
        dispatch?: Dispatch;
        supervisor?: VatSupervisor;
      } = {};
      vi.mocked(makeLiveSlots).mockImplementationOnce((...args: unknown[]) => {
        const buildVatNamespace = args[6] as (
          endowments: object,
          inescapable: object,
        ) => Promise<VatNamespace>;
        return {
          dispatch: async (delivery: VatDeliveryObject) => {
            holder.vat ??= await buildVatNamespace({}, {});
            if (delivery[0] === 'startVat' && holder.supervisor) {
              await onStart(holder.vat, holder.supervisor);
            }
            await holder.dispatch?.(delivery);
          },
          makeVat: vi.fn(),
        } as unknown as ReturnType<typeof makeLiveSlots>;
      });
      const { supervisor, stream } = await makeVatSupervisor({
        dispatch: received,
        makeAllowedGlobals: () =>
          makeVatEndowments({ setTimeout: globalThis.setTimeout }),
        fetchBlob: vi.fn().mockResolvedValue({
          ok: true,
          text: vi
            .fn()
            .mockResolvedValue(
              '{"moduleFormat":"iife","code":"var __vatExports__ = { setTimeout };"}',
            ),
        }),
      });
      holder.supervisor = supervisor;
      await stream.receiveInput({
        id: 'init',
        method: 'initVat',
        params: {
          vatConfig: { bundleSpec: 'test.bundle', globals: ['setTimeout'] },
          state: [],
          ...(crankNumber === undefined ? {} : { crankNumber }),
        },
        jsonrpc: '2.0',
      });
      await delay(50);
      if (!holder.vat) {
        throw new Error('the vat did not start');
      }
      return {
        supervisor,
        stream,
        received,
        vat: holder.vat,
        setDispatch: (dispatch) => {
          holder.dispatch = dispatch;
        },
      };
    };

    const deliver = async (
      stream: TestDuplexStream<JsonRpcMessage, JsonRpcMessage>,
      crankNumber: number,
    ): Promise<void> => {
      await stream.receiveInput({
        id: 'deliver',
        method: 'deliver',
        params: { delivery: ['bringOutYourDead'], crankNumber },
        jsonrpc: '2.0',
      });
      await delay(50);
    };

    it("sends a syscall made during a delivery as the delivery's", async () => {
      const { supervisor, stream, received, setDispatch } = await startVat({
        crankNumber: 3,
      });
      setDispatch(async () => {
        supervisor.executeSyscall(['subscribe', 'kp1']);
      });
      await deliver(stream, 5);

      expect(received).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'syscall',
          params: ['subscribe', 'kp1'],
        }),
      );
    });

    it('sends one made from a callback scheduled during a delivery as scheduled in its crank', async () => {
      const { supervisor, stream, received, vat, setDispatch } = await startVat(
        { crankNumber: 3 },
      );
      setDispatch(async () => {
        vat.setTimeout(() => supervisor.executeSyscall(['subscribe', 'kp1']));
      });
      await deliver(stream, 5);

      expect(received).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'scheduledSyscall',
          params: { syscall: ['subscribe', 'kp1'], cause: 5 },
        }),
      );
    });

    it('charges a callback scheduled as the vat starts to the crank of its start', async () => {
      const { received } = await startVat({
        crankNumber: 3,
        onStart: async (vat, supervisor) => {
          vat.setTimeout(() => supervisor.executeSyscall(['subscribe', 'kp1']));
        },
      });

      expect(received).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'scheduledSyscall',
          params: { syscall: ['subscribe', 'kp1'], cause: 3 },
        }),
      );
    });

    it("sends one made from a callback scheduled in no crank as the vat's own", async () => {
      const { supervisor, received, vat } = await startVat({});
      vat.setTimeout(() => supervisor.executeSyscall(['subscribe', 'kp1']));
      await delay(50);

      expect(received).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'syscall',
          params: ['subscribe', 'kp1'],
        }),
      );
    });
  });
});
