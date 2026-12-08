import { describe, it, expect, vi } from 'vitest';

import { makeStreamDemoConfig, streamDemoTab } from './stream-demo.ts';

vi.mock('@consensys/kernel-ui', () => ({
  StreamDemo: vi.fn(() => null),
}));

describe('makeStreamDemoConfig', () => {
  it('bootstraps the writer vat on the model, beside the redactor vat', () => {
    expect(makeStreamDemoConfig('llama3.2')).toStrictEqual({
      bootstrap: 'writer',
      services: ['languageModelService'],
      vats: {
        writer: {
          bundleSpec: 'plan-writer-vat.bundle',
          parameters: { model: 'llama3.2' },
        },
        redactor: {
          bundleSpec: 'redactor-vat.bundle',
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
