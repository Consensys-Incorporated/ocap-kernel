import type { ClusterConfig } from '@consensys/ocap-kernel';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { StreamDemo } from './StreamDemo.tsx';
import { usePanelContext } from '../context/PanelContext.tsx';
import type { PanelContextType } from '../context/PanelContext.tsx';
import { readStreamPieces } from '../services/stream-demo.ts';
import type { StreamPiece } from '../services/stream-demo.ts';

vi.mock('../context/PanelContext.tsx', () => ({
  usePanelContext: vi.fn(),
}));

vi.mock('../services/stream-demo.ts', () => ({
  readStreamPieces: vi.fn(),
}));

const pieces: StreamPiece[] = [
  { raw: 'Al', redacted: '' },
  { raw: 'ice and Bob', redacted: 'Party A and Party B' },
];

const makeClusterConfig = (model: string): ClusterConfig => ({
  bootstrap: 'main',
  vats: { main: { bundleSpec: 'demo.bundle', parameters: { model } } },
});

/**
 * @param launch - What `launchSubcluster` does.
 * @returns The quiet RPC caller and the panel's logger.
 */
const setUp = (
  launch: () => Promise<unknown> = async () => ({
    subclusterId: 's1',
    rootKref: 'ko1',
    bootstrapResult: { body: '#null', slots: [], kpid: 'kp1' },
  }),
) => {
  const callKernelMethodQuietly = vi.fn(
    async ({ method }: { method: string }) =>
      method === 'launchSubcluster' ? launch() : null,
  );
  const logMessage = vi.fn();
  vi.mocked(usePanelContext).mockReturnValue({
    callKernelMethodQuietly,
    logMessage,
  } as unknown as PanelContextType);
  return { callKernelMethodQuietly, logMessage };
};

describe('StreamDemo', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.mocked(readStreamPieces).mockImplementation(async function* () {
      yield* pieces;
    });
  });

  it('streams the raw and redacted text side by side, then terminates the subcluster', async () => {
    const { callKernelMethodQuietly } = setUp();
    render(
      <StreamDemo makeClusterConfig={makeClusterConfig} defaultModel="m" />,
    );

    fireEvent.click(screen.getByTestId('stream-demo-button'));

    await waitFor(() =>
      expect(screen.getByTestId('stream-demo-button')).toHaveTextContent(
        'Start',
      ),
    );
    expect({
      raw: (screen.getByTestId('stream-demo-raw') as HTMLTextAreaElement).value,
      redacted: (
        screen.getByTestId('stream-demo-redacted') as HTMLTextAreaElement
      ).value,
      calls: callKernelMethodQuietly.mock.calls.map(([call]) => call),
    }).toStrictEqual({
      raw: 'Alice and Bob',
      redacted: 'Party A and Party B',
      calls: [
        {
          method: 'launchSubcluster',
          params: { config: makeClusterConfig('m') },
        },
        { method: 'releaseResult', params: ['kp1'] },
        { method: 'terminateSubcluster', params: { id: 's1' } },
      ],
    });
  });

  it('stops reading when Stop is pressed', async () => {
    setUp();
    let resume: () => void = () => undefined;
    vi.mocked(readStreamPieces).mockImplementation(async function* () {
      yield { raw: 'one', redacted: 'one' };
      await new Promise<void>((resolve) => {
        resume = resolve;
      });
      yield { raw: 'two', redacted: 'two' };
      yield { raw: 'three', redacted: 'three' };
    });
    render(
      <StreamDemo makeClusterConfig={makeClusterConfig} defaultModel="m" />,
    );

    fireEvent.click(screen.getByTestId('stream-demo-button'));
    await waitFor(() =>
      expect(screen.getByTestId('stream-demo-button')).toHaveTextContent(
        'Stop',
      ),
    );
    fireEvent.click(screen.getByTestId('stream-demo-button'));
    resume();

    await waitFor(() =>
      expect(screen.getByTestId('stream-demo-button')).toHaveTextContent(
        'Start',
      ),
    );
    expect(
      (screen.getByTestId('stream-demo-raw') as HTMLTextAreaElement).value,
    ).toBe('onetwo');
  });

  it('logs a failed launch', async () => {
    const { logMessage } = setUp(async () => {
      throw new Error('no bundle');
    });
    render(
      <StreamDemo makeClusterConfig={makeClusterConfig} defaultModel="m" />,
    );

    fireEvent.click(screen.getByTestId('stream-demo-button'));

    await waitFor(() =>
      expect(logMessage).toHaveBeenCalledWith(
        'Stream demo failed: Error: no bundle',
        'error',
      ),
    );
  });

  it('needs a model to start', () => {
    setUp();
    render(<StreamDemo makeClusterConfig={makeClusterConfig} />);

    expect(screen.getByTestId('stream-demo-button')).toBeDisabled();
  });
});
