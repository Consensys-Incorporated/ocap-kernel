import { JsonRpcEngineV2 } from '@metamask/json-rpc-engine/v2';
import { describe, it, expect, vi } from 'vitest';

import { makeLanguageModelMiddleware } from './language-model.ts';
import type { LanguageModelSettings } from '../../language-model/settings.ts';

const makeSettings = (): LanguageModelSettings => ({
  get: vi.fn(() => ({ config: null, error: null })),
  set: vi.fn(async () => ({
    config: { kind: 'remote' as const, url: 'ocap:model' },
    error: null,
  })),
  listModels: vi.fn(async () => ['a', 'b']),
  load: vi.fn(),
});

const request = (method: string, params: unknown) => ({
  id: 1,
  jsonrpc: '2.0' as const,
  method,
  params: params as never,
});

describe('makeLanguageModelMiddleware', () => {
  it('serves the language model methods', async () => {
    const settings = makeSettings();
    const engine = JsonRpcEngineV2.create({
      middleware: [makeLanguageModelMiddleware(settings)],
    });

    expect({
      got: await engine.handle(request('getLanguageModelConfig', [])),
      set: await engine.handle(
        request('setLanguageModelConfig', {
          config: { kind: 'remote', url: 'ocap:model' },
        }),
      ),
      listed: await engine.handle(request('listLanguageModels', {})),
    }).toStrictEqual({
      got: { config: null, error: null },
      set: { config: { kind: 'remote', url: 'ocap:model' }, error: null },
      listed: ['a', 'b'],
    });
  });

  it('passes any other request on', async () => {
    const next = vi.fn(() => 'from the next');
    const engine = JsonRpcEngineV2.create({
      middleware: [makeLanguageModelMiddleware(makeSettings()), next],
    });

    expect(await engine.handle(request('getStatus', []))).toBe('from the next');
  });
});
