import type {
  KRef,
  SubclusterId,
  SubclusterServiceInstance,
} from '@consensys/ocap-kernel';
import { describe, it, expect, vi } from 'vitest';

import {
  LANGUAGE_MODEL_SERVICE_NAME,
  makeKernelLanguageModelService,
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

type Service = {
  chat: (params: ChatParams) => Promise<ChatResult>;
  chatStream: (params: ChatParams) => Promise<ChatStreamReader>;
  sample: (params: SampleParams) => Promise<SampleResult>;
};

const params: ChatParams = {
  model: 'test',
  messages: [{ role: 'user', content: 'hi' }],
};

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

const makeChunk = (content: string): ChatStreamChunk => ({
  id: 'chat-1',
  model: 'test-model',
  choices: [
    { delta: { role: 'assistant', content }, index: 0, finish_reason: null },
  ],
});

const kref = 'ko42' as KRef;

const done = { done: true, value: undefined };

const batch = (chunks: ChatStreamChunk[]) => ({ done: false, value: chunks });

const flush = async (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

/**
 * @returns A host that hosts every object at `ko42`.
 */
const makeHost = () => ({
  host: vi.fn(async (_object: object, _label: string): Promise<KRef> => kref),
  release: vi.fn(async (_kref: KRef): Promise<void> => undefined),
});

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
 * Make one subcluster's instance of the service.
 *
 * @param options - The backend functions.
 * @returns The instance, its service, and its host.
 */
const makeInstance = async (
  options: Partial<KernelLanguageModelServiceOptions> = {},
): Promise<{
  instance: SubclusterServiceInstance;
  service: Service;
  host: ReturnType<typeof makeHost>;
}> => {
  const host = makeHost();
  const { factory } = makeKernelLanguageModelService({
    chat: vi.fn(),
    ...options,
  });
  const instance = await factory({
    subclusterId: 's1' as SubclusterId,
    host,
  });
  return { instance, service: instance.service as Service, host };
};

/**
 * Open a stream, returning the reader the service hosted.
 *
 * @param service - The service.
 * @param host - Its host.
 * @returns The hosted reader and what the vat was handed.
 */
const openStream = async (
  service: Service,
  host: ReturnType<typeof makeHost>,
): Promise<{ reader: ChatStreamReader; handed: unknown }> => {
  const handed = await service.chatStream(params);
  const reader = host.host.mock.calls[0]?.[0] as ChatStreamReader;
  return { reader, handed };
};

describe('makeKernelLanguageModelService', () => {
  it('registers a per-subcluster languageModelService', async () => {
    const registration = makeKernelLanguageModelService({ chat: vi.fn() });
    expect(registration.name).toBe(LANGUAGE_MODEL_SERVICE_NAME);
    expect(LANGUAGE_MODEL_SERVICE_NAME).toBe('languageModelService');

    const { service } = await makeInstance();
    expect(service).toStrictEqual({
      chat: expect.any(Function),
      chatStream: expect.any(Function),
      sample: expect.any(Function),
    });
  });

  it('chat delegates to the backend', async () => {
    const chatResult = makeChatResult();
    const chat = vi.fn().mockResolvedValue(chatResult);
    const { service } = await makeInstance({ chat });

    expect(await service.chat(params)).toStrictEqual(chatResult);
    expect(chat).toHaveBeenCalledWith(params);
  });

  it('sample delegates to the backend', async () => {
    const sample = vi.fn().mockResolvedValue({ text: 'hello' });
    const { service } = await makeInstance({ sample });

    const sampleParams: SampleParams = { model: 'test', prompt: 'hello' };
    expect(await service.sample(sampleParams)).toStrictEqual({
      text: 'hello',
    });
    expect(sample).toHaveBeenCalledWith(sampleParams);
  });

  it.each([
    ['sample', 'raw sampling not supported by this backend'],
    ['chatStream', 'streaming chat not supported by this backend'],
  ] as const)(
    '%s rejects when the backend has none',
    async (method, message) => {
      const { service } = await makeInstance();
      await expect(
        (service[method] as (args: object) => Promise<unknown>)(params),
      ).rejects.toThrow(message);
    },
  );

  it.each([
    ['chat', { model: 'test', messages: [], stream: true }],
    ['sample', { model: 'test', prompt: 'hello', stream: true }],
  ] as const)(
    '%s rejects stream: true without calling the backend',
    async (method, methodParams) => {
      const chat = vi.fn();
      const sample = vi.fn();
      const { service } = await makeInstance({ chat, sample });

      await expect(
        (service[method] as (args: object) => Promise<unknown>)(methodParams),
      ).rejects.toThrow(
        `languageModelService.${method} does not support stream: true`,
      );
      expect(chat).not.toHaveBeenCalled();
      expect(sample).not.toHaveBeenCalled();
    },
  );
});

describe('chatStream', () => {
  it('hosts a reader and hands the vat its kref', async () => {
    const backend = makeStreamBackend();
    const { service, host } = await makeInstance({
      chatStream: backend.chatStream,
    });

    const { reader, handed } = await openStream(service, host);

    expect(host.host).toHaveBeenCalledWith(reader, 'chat stream of s1');
    expect(reader).toHaveProperty('next', expect.any(Function));
    expect(reader).toHaveProperty('return', expect.any(Function));
    expect(reader).toHaveProperty('throw', expect.any(Function));
    expect((handed as { getKref: () => KRef }).getKref()).toBe('ko42');
    expect(backend.chatStream).toHaveBeenCalledWith(
      { ...params, stream: true },
      { signal: expect.any(AbortSignal) },
    );
  });

  it('yields every chunk since the last next(), then done, then releases', async () => {
    const backend = makeStreamBackend();
    const { service, host } = await makeInstance({
      chatStream: backend.chatStream,
    });
    const { reader } = await openStream(service, host);

    backend.push(makeChunk('Al'));
    backend.push(makeChunk('ice'));
    await flush();
    expect(await reader.next()).toStrictEqual(
      batch([makeChunk('Al'), makeChunk('ice')]),
    );

    const pending = reader.next();
    backend.push(makeChunk(' and Bob'));
    expect(await pending).toStrictEqual(batch([makeChunk(' and Bob')]));

    backend.push(null);
    expect(await reader.next()).toStrictEqual(done);
    expect(host.release).toHaveBeenCalledOnce();
    expect(host.release).toHaveBeenCalledWith('ko42');
  });

  it('holds chunks that arrive before the end until they are taken', async () => {
    const backend = makeStreamBackend();
    const { service, host } = await makeInstance({
      chatStream: backend.chatStream,
    });
    const { reader } = await openStream(service, host);

    backend.push(makeChunk('last'));
    backend.push(null);
    await flush();

    expect(await reader.next()).toStrictEqual(batch([makeChunk('last')]));
    expect(host.release).not.toHaveBeenCalled();
    expect(await reader.next()).toStrictEqual(done);
    expect(host.release).toHaveBeenCalledOnce();
  });

  it("rejects next() with the upstream request's error, then releases", async () => {
    const backend = makeStreamBackend();
    const { service, host } = await makeInstance({
      chatStream: backend.chatStream,
    });
    const { reader } = await openStream(service, host);

    backend.push(new Error('upstream failed'));

    await expect(reader.next()).rejects.toThrow('upstream failed');
    expect(host.release).toHaveBeenCalledOnce();
  });

  it('return aborts the request, releases once, and ends pending nexts', async () => {
    const backend = makeStreamBackend();
    const { service, host } = await makeInstance({
      chatStream: backend.chatStream,
    });
    const { reader } = await openStream(service, host);
    const pending = reader.next();

    await reader.return();
    await reader.return();

    expect(backend.signal()?.aborted).toBe(true);
    expect(host.release).toHaveBeenCalledOnce();
    expect(await pending).toStrictEqual(done);
    expect(await reader.next()).toStrictEqual(done);
  });

  it('rejects with an error that follows chunks once they are taken', async () => {
    const backend = makeStreamBackend();
    const { service, host } = await makeInstance({
      chatStream: backend.chatStream,
    });
    const { reader } = await openStream(service, host);

    backend.push(makeChunk('partial'));
    backend.push(new Error('upstream failed'));
    await flush();

    expect(await reader.next()).toStrictEqual(batch([makeChunk('partial')]));
    expect(host.release).not.toHaveBeenCalled();
    await expect(reader.next()).rejects.toThrow('upstream failed');
    expect(host.release).toHaveBeenCalledOnce();
  });

  it('wakes every pending next()', async () => {
    const backend = makeStreamBackend();
    const { service, host } = await makeInstance({
      chatStream: backend.chatStream,
    });
    const { reader } = await openStream(service, host);
    const first = reader.next();
    const second = reader.next();

    backend.push(makeChunk('only'));
    backend.push(null);

    expect(await Promise.all([first, second])).toStrictEqual([
      batch([makeChunk('only')]),
      done,
    ]);
    expect(host.release).toHaveBeenCalledOnce();
  });

  it('is done after return, even with chunks buffered', async () => {
    const backend = makeStreamBackend();
    const { service, host } = await makeInstance({
      chatStream: backend.chatStream,
    });
    const { reader } = await openStream(service, host);
    backend.push(makeChunk('unread'));
    await flush();

    await reader.return();

    expect(await reader.next()).toStrictEqual(done);
  });

  it('throw aborts the request and releases, as return does', async () => {
    const backend = makeStreamBackend();
    const { service, host } = await makeInstance({
      chatStream: backend.chatStream,
    });
    const { reader } = await openStream(service, host);

    expect(await reader.throw(new Error('stop'))).toStrictEqual(done);

    expect(backend.signal()?.aborted).toBe(true);
    expect(host.release).toHaveBeenCalledOnce();
  });

  it('aborts the request if the hosting is refused', async () => {
    const backend = makeStreamBackend();
    const { service, host } = await makeInstance({
      chatStream: backend.chatStream,
    });
    host.host.mockRejectedValueOnce(new Error('s1 is gone'));

    await expect(service.chatStream(params)).rejects.toThrow('s1 is gone');
    expect(backend.signal()?.aborted).toBe(true);
  });

  it('aborts and rejects if the instance is destroyed while hosting', async () => {
    const backend = makeStreamBackend();
    const { instance, service, host } = await makeInstance({
      chatStream: backend.chatStream,
    });
    let commit: (kref: KRef) => void = () => undefined;
    host.host.mockReturnValueOnce(
      new Promise<KRef>((resolve) => {
        commit = resolve;
      }),
    );

    const opening = service.chatStream(params);
    await instance.destroy?.();
    commit(kref);

    await expect(opening).rejects.toThrow(
      '"chat stream of s1" was hosted after its service was destroyed',
    );
    expect(backend.signal()?.aborted).toBe(true);
  });

  it("destroy aborts the instance's requests and refuses new streams", async () => {
    const backend = makeStreamBackend();
    const { instance, service, host } = await makeInstance({
      chatStream: backend.chatStream,
    });
    await openStream(service, host);

    await instance.destroy?.();

    expect(backend.signal()?.aborted).toBe(true);
    await expect(service.chatStream(params)).rejects.toThrow(
      'languageModelService of s1 is gone',
    );
    expect(backend.chatStream).toHaveBeenCalledOnce();
  });
});
