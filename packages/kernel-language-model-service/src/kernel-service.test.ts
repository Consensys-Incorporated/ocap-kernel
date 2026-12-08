import type { SubclusterId } from '@consensys/ocap-kernel';
import { describe, it, expect, vi } from 'vitest';

import {
  LANGUAGE_MODEL_SERVICE_NAME,
  makeKernelLanguageModelService,
} from './kernel-service.ts';
import type { KernelLanguageModelServiceOptions } from './kernel-service.ts';
import type {
  ChatParams,
  ChatResult,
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
  sample: (params: SampleParams) => Promise<SampleResult>;
};

const serviceOf = async (
  options: KernelLanguageModelServiceOptions,
): Promise<Service> => {
  const { factory } = makeKernelLanguageModelService(options);
  const { service } = await factory({
    subclusterId: 's1' as SubclusterId,
    host: {} as Parameters<typeof factory>[0]['host'],
  });
  return service as Service;
};

describe('LANGUAGE_MODEL_SERVICE_NAME', () => {
  it('equals languageModelService', () => {
    expect(LANGUAGE_MODEL_SERVICE_NAME).toBe('languageModelService');
  });
});

describe('makeKernelLanguageModelService', () => {
  it('returns a registration named languageModelService', () => {
    expect(makeKernelLanguageModelService({ chat: vi.fn() })).toStrictEqual({
      name: LANGUAGE_MODEL_SERVICE_NAME,
      factory: expect.any(Function),
    });
  });

  it('makes a service with chat and sample methods', async () => {
    expect(await serviceOf({ chat: vi.fn() })).toStrictEqual({
      chat: expect.any(Function),
      sample: expect.any(Function),
    });
  });

  it('chat delegates to underlying function and returns hardened result', async () => {
    const chatResult = makeChatResult();
    const chat = vi.fn().mockResolvedValue(chatResult);
    const service = await serviceOf({ chat });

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
    const service = await serviceOf({ chat, sample });

    const params: SampleParams = { model: 'test', prompt: 'hello' };
    const result = await service.sample(params);

    expect(sample).toHaveBeenCalledWith(params);
    expect(result).toStrictEqual(rawResult);
  });

  it('sample throws when no sample function provided', async () => {
    const chat = vi.fn();
    const service = await serviceOf({ chat });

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
      const service = await serviceOf({ chat, sample });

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
