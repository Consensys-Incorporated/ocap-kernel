import type { LanguageModelState } from '@consensys/kernel-browser-runtime';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { ServicesPanel } from './ServicesPanel.tsx';
import { usePanelContext } from '../context/PanelContext.tsx';
import type { PanelContextType } from '../context/PanelContext.tsx';

vi.mock('../context/PanelContext.tsx', () => ({
  usePanelContext: vi.fn(),
}));

/**
 * @param initial - The configuration the kernel reports at first.
 * @returns The quiet RPC caller, answering as the kernel would.
 */
const setUp = (initial: LanguageModelState = { config: null, error: null }) => {
  let state = initial;
  const callKernelMethodQuietly = vi.fn(
    async ({ method, params }: { method: string; params: unknown }) => {
      switch (method) {
        case 'getLanguageModelConfig':
          return state;
        case 'setLanguageModelConfig': {
          const { config } = params as {
            config: Record<string, unknown> | null;
          };
          if (config === null) {
            state = { config: null, error: null };
          } else {
            const { apiKey, ...rest } = config;
            state = {
              config: (config.kind === 'open-v1'
                ? { ...rest, hasApiKey: Boolean(apiKey) }
                : rest) as LanguageModelState['config'],
              error: null,
            };
          }
          return state;
        }
        case 'listLanguageModels':
          return ['llama3.2', 'gemma'];
        default:
          throw new Error(`unexpected ${method}`);
      }
    },
  );
  vi.mocked(usePanelContext).mockReturnValue({
    callKernelMethodQuietly,
  } as unknown as PanelContextType);
  return { callKernelMethodQuietly };
};

const calls = (mock: ReturnType<typeof setUp>['callKernelMethodQuietly']) =>
  mock.mock.calls
    .map(([call]) => call)
    .filter(({ method }) => method !== 'getLanguageModelConfig');

describe('ServicesPanel', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('says when no language model is configured', async () => {
    setUp();
    render(<ServicesPanel />);

    expect(await screen.findByTestId('lms-state')).toHaveTextContent(
      'Not configured',
    );
  });

  it('shows the configuration in effect, without its API key', async () => {
    setUp({
      config: {
        kind: 'open-v1',
        baseUrl: 'https://api.example.com',
        model: 'big',
        hasApiKey: true,
      },
      error: null,
    });
    render(<ServicesPanel />);

    expect(await screen.findByTestId('lms-state')).toHaveTextContent(
      'In effect: the Open /v1 server at https://api.example.com, model big, with an API key.',
    );
    expect({
      baseUrl: (screen.getByTestId('lms-base-url') as HTMLInputElement).value,
      apiKey: (screen.getByTestId('lms-api-key') as HTMLInputElement).value,
      placeholder: screen
        .getByTestId('lms-api-key')
        .getAttribute('placeholder'),
    }).toStrictEqual({
      baseUrl: 'https://api.example.com',
      apiKey: '',
      placeholder: 'Saved: leave empty to keep it',
    });
  });

  it('says why a configuration is not in effect', async () => {
    setUp({
      config: { kind: 'remote', url: 'ocap:gone' },
      error: 'no route to peer',
    });
    render(<ServicesPanel />);

    expect(await screen.findByTestId('lms-state')).toHaveTextContent(
      'Configured as a model in another kernel, but not in effect: no route to peer',
    );
  });

  it("finds an Open /v1 server's models, picks one, and saves it with its key", async () => {
    const { callKernelMethodQuietly } = setUp();
    render(<ServicesPanel />);
    await screen.findByTestId('lms-state');

    fireEvent.change(screen.getByTestId('lms-api-key'), {
      target: { value: 'sekrit' },
    });
    fireEvent.click(screen.getByTestId('lms-find-models'));
    fireEvent.click(await screen.findByText('gemma'));
    fireEvent.click(screen.getByTestId('lms-save'));

    await waitFor(() =>
      expect(screen.getByTestId('lms-state')).toHaveTextContent(
        'In effect: the Open /v1 server at http://localhost:11434, model gemma, with an API key.',
      ),
    );
    const config = {
      kind: 'open-v1',
      baseUrl: 'http://localhost:11434',
      apiKey: 'sekrit',
    };
    expect(calls(callKernelMethodQuietly)).toStrictEqual([
      { method: 'listLanguageModels', params: { config } },
      {
        method: 'setLanguageModelConfig',
        params: { config: { ...config, model: 'gemma' } },
      },
    ]);
    expect((screen.getByTestId('lms-api-key') as HTMLInputElement).value).toBe(
      '',
    );
  });

  it('saves a model in another kernel by its ocap URL', async () => {
    const { callKernelMethodQuietly } = setUp();
    render(<ServicesPanel />);
    await screen.findByTestId('lms-state');

    fireEvent.click(screen.getByTestId('lms-kind-remote'));
    fireEvent.change(screen.getByTestId('lms-url'), {
      target: { value: 'ocap:model' },
    });
    fireEvent.click(screen.getByTestId('lms-save'));

    await waitFor(() =>
      expect(calls(callKernelMethodQuietly)).toStrictEqual([
        {
          method: 'setLanguageModelConfig',
          params: { config: { kind: 'remote', url: 'ocap:model' } },
        },
      ]),
    );
  });

  it('clears the configuration', async () => {
    const { callKernelMethodQuietly } = setUp({
      config: { kind: 'remote', url: 'ocap:model' },
      error: null,
    });
    render(<ServicesPanel />);
    await screen.findByTestId('lms-state');

    fireEvent.click(screen.getByTestId('lms-clear'));

    await waitFor(() =>
      expect(screen.getByTestId('lms-state')).toHaveTextContent(
        'Not configured',
      ),
    );
    expect(calls(callKernelMethodQuietly)).toStrictEqual([
      { method: 'setLanguageModelConfig', params: { config: null } },
    ]);
  });

  it('shows the message of a failed request', async () => {
    const { callKernelMethodQuietly } = setUp();
    render(<ServicesPanel />);
    await screen.findByTestId('lms-state');
    callKernelMethodQuietly.mockRejectedValueOnce({
      code: -32603,
      message: 'fetch failed',
    });

    fireEvent.click(screen.getByTestId('lms-find-models'));

    expect(await screen.findByTestId('lms-problem')).toHaveTextContent(
      'fetch failed',
    );
  });
});
