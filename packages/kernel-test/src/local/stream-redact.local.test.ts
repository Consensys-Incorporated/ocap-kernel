import { makeOpenV1NodejsService } from '@consensys/kernel-language-model-service';
import { waitUntilQuiescent } from '@consensys/kernel-utils';
import { fetchMock } from '@ocap/repo-tools/test-utils/fetch-mock';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { makeStreamRedactConfig, readPlan } from '../stream-redact/host.ts';
import { makeKernelWithStreaming } from '../utils.ts';
import { LMS_BASE_URL, LMS_CHAT_MODEL } from './constants.ts';

describe('stream-redact demo (e2e)', () => {
  beforeAll(() => {
    fetchMock.disableMocks();
  });

  afterAll(() => {
    fetchMock.enableMocks();
  });

  it(
    'streams the plan a live model writes with the names replaced',
    { retry: 2, timeout: 120_000 },
    async () => {
      const { chat } = makeOpenV1NodejsService({
        endowments: { fetch },
        baseUrl: LMS_BASE_URL,
      });
      const events: string[] = [];
      const { kernel } = await makeKernelWithStreaming({
        // Calls the streaming overload of `chat`.
        chatStream: (params, options) => chat(params, options),
        events,
      });
      const { rootKref } = await kernel.launchSubcluster(
        makeStreamRedactConfig(LMS_CHAT_MODEL),
      );

      const pieces: string[] = [];
      for await (const piece of readPlan(kernel, rootKref)) {
        pieces.push(piece);
      }
      await waitUntilQuiescent(100);
      const text = pieces.join('');

      // Two reads with text show it streamed rather than arriving whole.
      expect({
        streamed: pieces.filter((piece) => piece.length > 0).length >= 2,
        names: text.match(/Alice|Bob/gu),
        events,
      }).toStrictEqual({
        streamed: true,
        names: null,
        events: ['hosted chat stream', 'released'],
      });
    },
  );
});
