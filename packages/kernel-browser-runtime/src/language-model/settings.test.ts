import type { LanguageModelBackend } from '@consensys/kernel-language-model-service';
import { makeMockOpenV1Fetch } from '@consensys/kernel-language-model-service/test-utils';
import { describe, it, expect, vi } from 'vitest';

import {
  LANGUAGE_MODEL_CONFIG_KEY,
  makeLanguageModelSettings,
} from './settings.ts';
import { makeRemoteKernel } from '../../test/remote-kernel.ts';

/**
 * @param entries - What the store holds at first.
 * @returns A key-value store in a map.
 */
const makeKV = (entries: Record<string, string> = {}) => {
  const map = new Map(Object.entries(entries));
  return {
    map,
    kv: {
      get: (key: string) => map.get(key),
      set: (key: string, value: string) => {
        map.set(key, value);
      },
      delete: (key: string) => {
        map.delete(key);
      },
    },
  };
};

/**
 * @param options - Options.
 * @param options.entries - What the store holds at first.
 * @param options.fetchFn - The fetch an Open /v1 backend uses.
 * @returns The settings, the backend they set last, and their store.
 */
const setUp = ({
  entries,
  fetchFn = vi.fn(makeMockOpenV1Fetch([])),
}: {
  entries?: Record<string, string>;
  fetchFn?: typeof globalThis.fetch;
} = {}) => {
  const { kernel, calls } = makeRemoteKernel();
  const { kv, map } = makeKV(entries);
  let backend: LanguageModelBackend | undefined;
  const settings = makeLanguageModelSettings({
    kernel: kernel as never,
    kv,
    fetchFn,
    modelSwitch: {
      set: (next) => {
        backend = next;
      },
    },
  });
  return { settings, kernel, calls, map, backend: () => backend };
};

const openV1 = {
  kind: 'open-v1',
  baseUrl: 'http://localhost:11434',
  model: 'llama3.2',
} as const;

describe('makeLanguageModelSettings', () => {
  it('starts with no model, and none in effect', () => {
    const { settings, backend } = setUp();

    expect({ state: settings.get(), backend: backend() }).toStrictEqual({
      state: { config: null, error: null },
      backend: undefined,
    });
  });

  it('puts an Open /v1 server in effect and keeps it, showing whether it has a key but not the key', async () => {
    const { settings, backend, map } = setUp();

    const state = await settings.set({ ...openV1, apiKey: 'sekrit' });

    expect({
      state,
      inEffect: backend() !== undefined,
      kept: JSON.parse(map.get(LANGUAGE_MODEL_CONFIG_KEY) ?? 'null'),
    }).toStrictEqual({
      state: {
        config: {
          kind: 'open-v1',
          baseUrl: 'http://localhost:11434',
          model: 'llama3.2',
          hasApiKey: true,
        },
        error: null,
      },
      inEffect: true,
      kept: { ...openV1, apiKey: 'sekrit' },
    });
  });

  it('keeps the API key for the same server when it is left out, but not for another', async () => {
    const { settings, map } = setUp();
    await settings.set({ ...openV1, apiKey: 'sekrit' });

    await settings.set({ ...openV1, model: 'other' });
    const sameServer = JSON.parse(map.get(LANGUAGE_MODEL_CONFIG_KEY) ?? '');
    await settings.set({ ...openV1, baseUrl: 'https://api.example.com' });
    const otherServer = JSON.parse(map.get(LANGUAGE_MODEL_CONFIG_KEY) ?? '');

    expect({
      sameServer: sameServer.apiKey,
      otherServer: otherServer.apiKey,
    }).toStrictEqual({ sameServer: 'sekrit', otherServer: undefined });
  });

  it('connects to a model in another kernel, and lets go of the one before', async () => {
    const { settings, calls } = setUp();

    await settings.set({ kind: 'remote', url: 'ocap:first' });
    await settings.set({ kind: 'remote', url: 'ocap:second', model: 'm' });

    expect({ state: settings.get(), calls }).toStrictEqual({
      state: {
        config: { kind: 'remote', url: 'ocap:second', model: 'm' },
        error: null,
      },
      calls: ['pin ko1', 'unpin ko1', 'pin ko1'],
    });
  });

  it('keeps a configuration that cannot be reached, and says why', async () => {
    const { settings, kernel, backend } = setUp();
    kernel.redeemOcapURL.mockRejectedValueOnce(new Error('no route to peer'));

    const state = await settings.set({ kind: 'remote', url: 'ocap:gone' });

    expect({ state, backend: backend() }).toStrictEqual({
      state: {
        config: { kind: 'remote', url: 'ocap:gone' },
        error: 'no route to peer',
      },
      backend: undefined,
    });
  });

  it('refuses an invalid configuration', async () => {
    const { settings } = setUp();

    await expect(
      settings.set({ kind: 'open-v1', baseUrl: '' } as never),
    ).rejects.toThrow('Invalid configuration');
  });

  it('clears the configuration', async () => {
    const { settings, map, backend } = setUp();
    await settings.set(openV1);

    const state = await settings.set(null);

    expect({
      state,
      backend: backend(),
      kept: map.has(LANGUAGE_MODEL_CONFIG_KEY),
    }).toStrictEqual({
      state: { config: null, error: null },
      backend: undefined,
      kept: false,
    });
  });

  it('puts the kept configuration in effect on load', async () => {
    const { settings, backend } = setUp({
      entries: { [LANGUAGE_MODEL_CONFIG_KEY]: JSON.stringify(openV1) },
    });

    await settings.load();

    expect({
      config: settings.get().config,
      inEffect: backend() !== undefined,
    }).toStrictEqual({
      config: { ...openV1, hasApiKey: false },
      inEffect: true,
    });
  });

  it('says why a kept configuration is invalid on load', async () => {
    const { settings } = setUp({
      entries: { [LANGUAGE_MODEL_CONFIG_KEY]: '{"kind":"carrier pigeon"}' },
    });

    await settings.load();

    expect(settings.get().error).toMatch(/^The kept configuration is invalid/u);
  });

  it('lists the models of a configuration without putting it in effect', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => JSON.stringify({ data: [{ id: 'llama3.2' }] }),
      json: async () => ({ data: [{ id: 'llama3.2' }] }),
    })) as unknown as typeof globalThis.fetch;
    const { settings, backend, calls } = setUp({ fetchFn });

    const openV1Models = await settings.listModels(openV1);
    const remoteModels = await settings.listModels({
      kind: 'remote',
      url: 'ocap:model',
    });

    expect({
      openV1Models,
      remoteModels,
      backend: backend(),
      calls,
    }).toStrictEqual({
      openV1Models: ['llama3.2'],
      remoteModels: ['remote-model'],
      backend: undefined,
      calls: ['pin ko1', 'ko1.listModels', 'release kp1', 'unpin ko1'],
    });
  });

  it('refuses to list the models of no configuration', async () => {
    const { settings } = setUp();

    await expect(settings.listModels()).rejects.toThrow(
      'No language model is configured',
    );
  });
});
