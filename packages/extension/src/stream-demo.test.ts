import { describe, it, expect, vi } from 'vitest';

import { makeStreamDemoConfig, streamDemoTab } from './stream-demo.ts';

vi.mock('@consensys/kernel-ui', () => ({
  StreamDemo: vi.fn(() => null),
}));

describe('makeStreamDemoConfig', () => {
  it('runs the stream-redact vat on the model, with the language model service', () => {
    expect(makeStreamDemoConfig('llama3.2')).toStrictEqual({
      bootstrap: 'main',
      services: ['languageModelService'],
      vats: {
        main: {
          bundleSpec: 'stream-redact-vat.bundle',
          parameters: { model: 'llama3.2' },
        },
      },
    });
  });
});

describe('streamDemoTab', () => {
  it('is labelled Stream Demo', () => {
    expect(streamDemoTab).toStrictEqual({
      label: 'Stream Demo',
      value: 'stream-demo',
      component: expect.anything(),
    });
  });
});
