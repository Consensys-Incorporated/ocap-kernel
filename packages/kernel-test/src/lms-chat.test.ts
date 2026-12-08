import {
  LANGUAGE_MODEL_SERVICE_NAME,
  makeOpenV1NodejsService,
} from '@consensys/kernel-language-model-service';
import { makeKernelLanguageModelService } from '@consensys/kernel-language-model-service/kernel-service';
import { makeMockOpenV1Fetch } from '@consensys/kernel-language-model-service/test-utils';
import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import { waitUntilQuiescent } from '@consensys/kernel-utils';
import { describe, expect, it } from 'vitest';

import {
  getBundleSpec,
  makeKernelWithServices,
  makeTestLogger,
  runTestVats,
} from './utils.ts';

describe('lms-chat vat', () => {
  it('receives chat response via makeChatClient', async () => {
    const kernelDatabase = await makeSQLKernelDatabase({
      dbFilename: ':memory:',
    });
    const { logger, entries } = makeTestLogger();
    const { chat } = makeOpenV1NodejsService({
      endowments: { fetch: makeMockOpenV1Fetch(['My name is Alice.']) },
      baseUrl: 'http://localhost:11434',
    });
    const kernel = await makeKernelWithServices(kernelDatabase, logger, [
      makeKernelLanguageModelService({ chat }),
    ]);

    await runTestVats(kernel, {
      bootstrap: 'main',
      services: [LANGUAGE_MODEL_SERVICE_NAME],
      vats: {
        main: {
          bundleSpec: getBundleSpec('lms-chat-vat'),
          parameters: { name: 'Alice' },
        },
      },
    });
    await waitUntilQuiescent(100);

    expect(
      entries.some((entry) =>
        entry.message?.includes('response: My name is Alice.'),
      ),
    ).toBe(true);
  });
});
