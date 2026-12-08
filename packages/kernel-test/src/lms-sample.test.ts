import {
  LANGUAGE_MODEL_SERVICE_NAME,
  makeKernelLanguageModelService,
} from '@consensys/kernel-language-model-service';
import { makeMockSample } from '@consensys/kernel-language-model-service/test-utils';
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
    const { logger, entries } = makeTestLogger();
    const chat = vi.fn();
    const kernel = await makeKernelWithServices({
      logger,
      kernelServices: [
        makeKernelLanguageModelService({
          chat,
          sample: makeMockSample(['The sky is blue.']),
        }),
      ],
    });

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
