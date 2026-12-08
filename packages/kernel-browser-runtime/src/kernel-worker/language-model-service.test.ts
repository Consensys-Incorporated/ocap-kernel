import { LANGUAGE_MODEL_SERVICE_NAME } from '@consensys/kernel-language-model-service';
import type {
  ChatParams,
  ChatResult,
  ChatStreamChunk,
} from '@consensys/kernel-language-model-service';
import { makeMockOpenV1Fetch } from '@consensys/kernel-language-model-service/test-utils';
import type {
  ReleaseHosted,
  SubclusterId,
  SubclusterServiceRegistration,
} from '@consensys/ocap-kernel';
import { describe, it, expect, vi } from 'vitest';

import {
  LMS_BASE_URL_PARAM,
  makeLanguageModelServices,
} from './language-model-service.ts';

type Reader = {
  next: () => Promise<IteratorResult<ChatStreamChunk[], undefined>>;
};

type Service = {
  chat: (params: ChatParams) => Promise<ChatResult>;
  chatStream: (params: ChatParams) => Promise<Reader>;
};

/**
 * @param registration - The language model service's registration.
 * @returns An instance of the service, whose host hands out what it hosts
 * as is.
 */
const serviceOf = async (
  registration: SubclusterServiceRegistration,
): Promise<Service> => {
  const host = {
    handOut: async <Made extends object>(
      make: (release: ReleaseHosted) => Made,
    ): Promise<Made> => make(async () => undefined),
  };
  const { service } = await registration.factory({
    subclusterId: 's1' as SubclusterId,
    host: host as unknown as Parameters<
      SubclusterServiceRegistration['factory']
    >[0]['host'],
  });
  return service as Service;
};

const messages = [{ role: 'user' as const, content: 'Hi' }];

describe('makeLanguageModelServices', () => {
  it('makes no services without an lms-base-url', () => {
    expect(
      makeLanguageModelServices({
        urlParams: new URLSearchParams(),
        fetchFn: vi.fn(),
      }),
    ).toStrictEqual([]);
  });

  it('makes the language model service for an lms-base-url', () => {
    expect(
      makeLanguageModelServices({
        urlParams: new URLSearchParams({
          [LMS_BASE_URL_PARAM]: 'http://localhost:11434',
        }),
        fetchFn: vi.fn(),
      }),
    ).toStrictEqual([
      { name: LANGUAGE_MODEL_SERVICE_NAME, factory: expect.any(Function) },
    ]);
  });

  it('asks the server at lms-base-url', async () => {
    const fetchFn = vi.fn(makeMockOpenV1Fetch(['Hello']));
    const [registration] = makeLanguageModelServices({
      urlParams: new URLSearchParams({
        [LMS_BASE_URL_PARAM]: 'http://localhost:11434',
      }),
      fetchFn,
    });
    const service = await serviceOf(
      registration as SubclusterServiceRegistration,
    );

    const result = await service.chat({ model: 'm', messages });

    expect(fetchFn).toHaveBeenCalledWith(
      'http://localhost:11434/v1/chat/completions',
      expect.anything(),
    );
    expect(result.choices[0]?.message.content).toBe('Hello');
  });

  it('streams from the server at lms-base-url', async () => {
    const [registration] = makeLanguageModelServices({
      urlParams: new URLSearchParams({
        [LMS_BASE_URL_PARAM]: 'http://localhost:11434',
      }),
      fetchFn: makeMockOpenV1Fetch([['Hel', 'lo']]),
    });
    const service = await serviceOf(
      registration as SubclusterServiceRegistration,
    );

    const reader = await service.chatStream({ model: 'm', messages });
    const contents: string[] = [];
    for (;;) {
      const result = await reader.next();
      if (result.done) {
        break;
      }
      for (const chunk of result.value) {
        contents.push(chunk.choices[0]?.delta.content ?? '');
      }
    }

    expect(contents.join('')).toBe('Hello');
  });
});
