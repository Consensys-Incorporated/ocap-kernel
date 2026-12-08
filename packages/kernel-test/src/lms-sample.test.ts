import { LANGUAGE_MODEL_SERVICE_NAME } from '@consensys/kernel-language-model-service';
import { makeKernelLanguageModelService } from '@consensys/kernel-language-model-service/kernel-service';
import { makeMockSample } from '@consensys/kernel-language-model-service/test-utils';
import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import { waitUntilQuiescent } from '@consensys/kernel-utils';
import type { LogEntry } from '@consensys/logger';
import { describe, expect, it, vi } from 'vitest';

import {
  getBundleSpec,
  makeKernelWithServices,
  makeTestLogger,
  runTestVats,
} from './utils.ts';

describe('lms-sample vat', () => {
  it('receives sample response via makeSampleClient', async () => {
    const kernelDatabase = await makeSQLKernelDatabase({
      dbFilename: ':memory:',
    });
    const { logger, entries } = makeTestLogger();
    const chat = vi.fn();
    const kernel = await makeKernelWithServices(kernelDatabase, logger, [
      makeKernelLanguageModelService({
        chat,
        sample: makeMockSample(['The sky is blue.']),
      }),
    ]);

    await runTestVats(kernel, {
      bootstrap: 'main',
      services: [LANGUAGE_MODEL_SERVICE_NAME],
      vats: {
        main: {
          bundleSpec: getBundleSpec('lms-sample-vat'),
          parameters: { prompt: 'What color is the sky?' },
        },
      },
    });
    await waitUntilQuiescent(100);

    expect(
      entries.some(
        (entry: LogEntry) =>
          entry.message?.includes('response: The sky is blue.') ?? false,
      ),
    ).toBe(true);
  });
});
