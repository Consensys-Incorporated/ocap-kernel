import type { KernelObjectHost, ReleaseHosted } from '@consensys/ocap-kernel';
import { delay, waitUntilQuiescent } from '@consensys/kernel-utils';
import { describe, it, expect, vi } from 'vitest';

import {
  DEFAULT_READER_IDLE_TIMEOUT_MS,
  LANGUAGE_MODEL_SERVICE_NAME,
  makeKernelLanguageModelService,
  makeKernelLanguageModelServiceRegistration,
} from './kernel-service.ts';
import type { KernelLanguageModelServiceOptions } from './kernel-service.ts';
import type {
  ChatParams,
  ChatResult,
  ChatStreamChunk,
  ChatStreamReader,
  SampleParams,
  SampleResult,
} from './types.ts';

const makeChatResult = (): ChatResult => ({
  id: 'chat-1',
  model: 'test-model',
  choices: [
    {
      message: { role: 'assistant', content: 'hi' },
      index: 0,
      finish_reason: 'stop',
    },
  ],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
});

const makeSampleResult = (): SampleResult => ({ text: 'hello' });

/** The service as a vat sees it, which may ask for a stream. */
type Service = {
  chat: (params: ChatParams) => Promise<ChatResult>;
  chatStream: (params: ChatParams) => Promise<ChatStreamReader>;
  sample: (params: SampleParams) => Promise<SampleResult>;
};

const serviceOf = (options: KernelLanguageModelServiceOptions): Service =>
  makeKernelLanguageModelService(options).service as Service;

describe('LANGUAGE_MODEL_SERVICE_NAME', () => {
  it('equals languageModelService', () => {
    expect(LANGUAGE_MODEL_SERVICE_NAME).toBe('languageModelService');
  });
});

describe('makeKernelLanguageModelService', () => {
  it('returns a service named languageModelService', () => {
    expect(makeKernelLanguageModelService({ chat: vi.fn() })).toStrictEqual({
      name: LANGUAGE_MODEL_SERVICE_NAME,
      service: expect.any(Object),
    });
  });

  it('refuses a streaming backend without a host', () => {
    expect(() =>
      makeKernelLanguageModelService({ chat: vi.fn(), chatStream: vi.fn() }),
    ).toThrow('languageModelService needs a host to stream chat');
  });

  it('makes a service with chat and sample methods', async () => {
    expect(serviceOf({ chat: vi.fn() })).toStrictEqual({
      chat: expect.any(Function),
      chatStream: expect.any(Function),
      sample: expect.any(Function),
    });
  });

  it('chat delegates to underlying function and returns hardened result', async () => {
    const chatResult = makeChatResult();
    const chat = vi.fn().mockResolvedValue(chatResult);
    const service = serviceOf({ chat });

    const params: ChatParams = {
      model: 'test',
      messages: [{ role: 'user', content: 'hi' }],
    };
    const result = await service.chat(params);

    expect(chat).toHaveBeenCalledWith(params);
    expect(result).toStrictEqual(chatResult);
  });

  it('sample delegates to provided function and returns hardened result', async () => {
    const rawResult = makeSampleResult();
    const chat = vi.fn();
    const sample = vi.fn().mockResolvedValue(rawResult);
    const service = serviceOf({ chat, sample });

    const params: SampleParams = { model: 'test', prompt: 'hello' };
    const result = await service.sample(params);

    expect(sample).toHaveBeenCalledWith(params);
    expect(result).toStrictEqual(rawResult);
  });

  it('sample throws when no sample function provided', async () => {
    const chat = vi.fn();
    const service = serviceOf({ chat });

    await expect(
      service.sample({ model: 'test', prompt: 'hello' }),
    ).rejects.toThrow('raw sampling not supported by this backend');
  });

  it.each([
    ['chat', { model: 'test', messages: [], stream: true }],
    ['sample', { model: 'test', prompt: 'hello', stream: true }],
  ] as const)(
    '%s rejects stream: true without calling the backend',
    async (method, params) => {
      const chat = vi.fn();
      const sample = vi.fn();
      const service = serviceOf({ chat, sample });

      await expect(
        (service[method] as (params: object) => Promise<unknown>)(params),
      ).rejects.toThrow(
        `languageModelService.${method} does not support stream: true`,
      );
      expect(chat).not.toHaveBeenCalled();
      expect(sample).not.toHaveBeenCalled();
    },
  );
});

const chatParams: ChatParams = {
  model: 'test',
  messages: [{ role: 'user', content: 'hi' }],
};

const makeChunk = (content: string): ChatStreamChunk => ({
  id: 'chat-1',
  model: 'test-model',
  choices: [
    { delta: { role: 'assistant', content }, index: 0, finish_reason: null },
  ],
});

const done = { done: true, value: undefined };

const batch = (chunks: ChatStreamChunk[]) => ({ done: false, value: chunks });

/**
 * A host whose `handOut` makes the object at once, keeps it in `handedOut`,
 * and hands out its label. `releaseHosted` is the release it gives `make`.
 * After `refuseNext(error)`, the next hosting makes the object, then fails
 * with `error`.
 *
 * @returns The host.
 */
const makeHost = () => {
  const handedOut: object[] = [];
  const releaseHosted = vi.fn(async () => undefined);
  let refusal: Error | undefined;
  return {
    handedOut,
    releaseHosted,
    refuseNext: (error: Error): void => {
      refusal = error;
    },
    host: vi.fn(),
    release: vi.fn(),
    handOut: async <Made extends object>(
      make: (release: ReleaseHosted) => Made,
      label: string,
    ): Promise<Made> => {
      handedOut.push(make(releaseHosted));
      const error = refusal;
      refusal = undefined;
      if (error) {
        throw error;
      }
      // Its label stands in for the reference a real host gives.
      return { label } as unknown as Made;
    },
  };
};

/**
 * A streaming backend that yields what the test pushes: a chunk, an error to
 * fail with, or `null` to end. It fails with `aborted` once its signal aborts.
 *
 * @returns The backend, `push`, and the last request's signal.
 */
const makeStreamBackend = () => {
  const queue: (ChatStreamChunk | Error | null)[] = [];
  let notify: (() => void) | undefined;
  let signal: AbortSignal | undefined;
  const push = (item: ChatStreamChunk | Error | null): void => {
    queue.push(item);
    notify?.();
  };
  const chatStream = vi.fn(async function* (
    _params: ChatParams & { stream: true },
    options: { signal: AbortSignal },
  ): AsyncGenerator<ChatStreamChunk> {
    signal = options.signal;
    const nextPush = async (): Promise<void> =>
      new Promise((resolve) => {
        notify = resolve;
        options.signal.addEventListener('abort', () => resolve());
      });
    for (;;) {
      if (options.signal.aborted) {
        throw new Error('aborted');
      }
      const item = queue.shift();
      if (item === undefined) {
        await nextPush();
      } else if (item === null) {
        return;
      } else if (item instanceof Error) {
        throw item;
      } else {
        yield item;
      }
    }
  });
  return { chatStream, push, signal: () => signal };
};

/**
 * Make the service on a streaming backend.
 *
 * @param options - Options to use instead of the defaults.
 * @returns The service and its host, the backend, and `open`, which opens a
 * stream and returns the reader the service hosted.
 */
const setup = async (
  options: Partial<KernelLanguageModelServiceOptions> = {},
) => {
  const host = makeHost();
  const backend = makeStreamBackend();
  const service = serviceOf({
    chat: vi.fn(),
    chatStream: backend.chatStream,
    host: host as unknown as KernelObjectHost,
    ...options,
  });
  const open = async (): Promise<ChatStreamReader> => {
    await service.chatStream(chatParams);
    return host.handedOut.at(-1) as ChatStreamReader;
  };
  return { service, host, backend, open };
};

describe('chatStream', () => {
  it('rejects when the backend has none', async () => {
    const service = serviceOf({ chat: vi.fn() });
    await expect(service.chatStream(chatParams)).rejects.toThrow(
      'streaming chat not supported by this backend',
    );
  });

  it('hands out a reader for the request', async () => {
    const { service, host, backend } = await setup();

    expect(await service.chatStream(chatParams)).toStrictEqual({
      label: 'chat stream',
    });
    expect(host.handedOut[0]).toMatchObject({
      next: expect.any(Function),
      return: expect.any(Function),
      throw: expect.any(Function),
    });
    expect(backend.chatStream).toHaveBeenCalledWith(
      { ...chatParams, stream: true },
      { signal: expect.any(AbortSignal) },
    );
  });

  it('answers next() with every chunk since the last', async () => {
    const { backend, open } = await setup();
    const reader = await open();

    backend.push(makeChunk('Al'));
    backend.push(makeChunk('ice'));
    await waitUntilQuiescent();
    expect(await reader.next()).toStrictEqual(
      batch([makeChunk('Al'), makeChunk('ice')]),
    );

    const pending = reader.next();
    backend.push(makeChunk(' and Bob'));
    expect(await pending).toStrictEqual(batch([makeChunk(' and Bob')]));
  });

  it('releases the reader once it is drained', async () => {
    const { host, backend, open } = await setup();
    const reader = await open();

    backend.push(makeChunk('hi'));
    backend.push(null);
    await waitUntilQuiescent();
    expect(await reader.next()).toStrictEqual(batch([makeChunk('hi')]));
    expect(host.releaseHosted).not.toHaveBeenCalled();

    expect(await reader.next()).toStrictEqual(done);
    expect(host.releaseHosted).toHaveBeenCalledOnce();
  });

  it("rejects next() with the upstream request's error, then releases", async () => {
    const { host, backend, open } = await setup();
    const reader = await open();

    backend.push(new Error('upstream failed'));

    await expect(reader.next()).rejects.toThrow('upstream failed');
    expect(host.releaseHosted).toHaveBeenCalledOnce();
  });

  it.each(['return', 'throw'] as const)(
    '%s aborts the request and releases the reader once',
    async (method) => {
      const { host, backend, open } = await setup();
      const reader = await open();

      expect(await reader[method]()).toStrictEqual(done);
      expect(await reader[method]()).toStrictEqual(done);

      expect(backend.signal()?.aborted).toBe(true);
      expect(host.releaseHosted).toHaveBeenCalledOnce();
    },
  );

  it('answers a pending next() with done after return', async () => {
    const { open } = await setup();
    const reader = await open();
    const pending = reader.next();

    await reader.return();

    expect(await pending).toStrictEqual(done);
    expect(await reader.next()).toStrictEqual(done);
  });

  it('aborts the request if the hosting is refused', async () => {
    const { service, host, backend } = await setup();
    host.refuseNext(new Error('kernel stopped'));

    await expect(service.chatStream(chatParams)).rejects.toThrow(
      'kernel stopped',
    );
    expect(backend.signal()?.aborted).toBe(true);
  });

  describe('a reader left alone', () => {
    it('aborts the request and releases itself once idle', async () => {
      const { host, backend, open } = await setup({ readerIdleTimeoutMs: 20 });
      const reader = await open();

      await vi.waitFor(() => expect(host.releaseHosted).toHaveBeenCalledOnce());

      expect(backend.signal()?.aborted).toBe(true);
      expect(await reader.next()).toStrictEqual(done);
    });

    it('counts from the last next(), not the time a next() waits', async () => {
      const { host, backend, open } = await setup({ readerIdleTimeoutMs: 50 });
      const reader = await open();

      const pending = reader.next();
      await delay(150);
      backend.push(makeChunk('hi'));
      expect(await pending).toStrictEqual(batch([makeChunk('hi')]));
      expect(host.releaseHosted).not.toHaveBeenCalled();

      await vi.waitFor(() => expect(host.releaseHosted).toHaveBeenCalledOnce());
    });

    it('does not count while another next() waits', async () => {
      const { host, backend, open } = await setup({ readerIdleTimeoutMs: 50 });
      const reader = await open();

      const first = reader.next();
      const second = reader.next();
      backend.push(makeChunk('Al'));
      expect(await first).toStrictEqual(batch([makeChunk('Al')]));
      await delay(150);
      expect(host.releaseHosted).not.toHaveBeenCalled();

      backend.push(makeChunk('ice'));
      expect(await second).toStrictEqual(batch([makeChunk('ice')]));
      await vi.waitFor(() => expect(host.releaseHosted).toHaveBeenCalledOnce());
    });

    it('stops counting once the reader is done', async () => {
      const { host, backend, open } = await setup({ readerIdleTimeoutMs: 20 });
      const reader = await open();

      backend.push(null);
      expect(await reader.next()).toStrictEqual(done);
      await delay(60);

      expect(host.releaseHosted).toHaveBeenCalledOnce();
    });

    it('waits a minute by default', () => {
      expect(DEFAULT_READER_IDLE_TIMEOUT_MS).toBe(60_000);
    });
  });
});

describe('makeKernelLanguageModelServiceRegistration', () => {
  it('makes the service with the host the kernel gives it', async () => {
    const backend = makeStreamBackend();
    const host = makeHost();
    const { name, makeService } = makeKernelLanguageModelServiceRegistration({
      chat: vi.fn(),
      chatStream: backend.chatStream,
    }) as {
      name: string;
      makeService: (host: KernelObjectHost) => Service;
    };
    const service = makeService(host as unknown as KernelObjectHost);

    expect({
      name,
      reader: await service.chatStream(chatParams),
    }).toStrictEqual({
      name: LANGUAGE_MODEL_SERVICE_NAME,
      reader: { label: 'chat stream' },
    });
  });
});
