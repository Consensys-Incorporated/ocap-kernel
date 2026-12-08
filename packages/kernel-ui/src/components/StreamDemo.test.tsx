import type { ClusterConfig, KRef } from '@consensys/ocap-kernel';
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
import {
  readText,
  releaseResult,
  streamPlan,
} from '../services/stream-demo.ts';

vi.mock('../context/PanelContext.tsx', () => ({
  usePanelContext: vi.fn(),
}));

vi.mock('../services/stream-demo.ts', () => ({
  readText: vi.fn(),
  releaseResult: vi.fn(async () => undefined),
  streamPlan: vi.fn(),
}));

const makeClusterConfig = (model: string): ClusterConfig => ({
  bootstrap: 'writer',
  vats: { writer: { bundleSpec: 'demo.bundle', parameters: { model } } },
});

/**
 * Make each reader yield its pieces: `ko2` the raw ones, `ko3` the redacted.
 *
 * @param pieces - What each reader yields.
 * @param pieces.raw - What `ko2` yields.
 * @param pieces.redacted - What `ko3` yields.
 */
const setReaders = (pieces: {
  raw: () => AsyncGenerator<string>;
  redacted: () => AsyncGenerator<string>;
}): void => {
  vi.mocked(readText).mockImplementation(({ reader }) =>
    reader === 'ko2' ? pieces.raw() : pieces.redacted(),
  );
};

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

const paneText = (id: string): string =>
  (screen.getByTestId(id) as HTMLTextAreaElement).value;

describe('StreamDemo', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.mocked(streamPlan).mockResolvedValue({
      raw: 'ko2' as KRef,
      redacted: 'ko3' as KRef,
      kpid: 'kp9' as KRef,
    });
    setReaders({
      async *raw() {
        yield* ['Al', 'ice and Bob'];
      },
      async *redacted() {
        yield* ['Party A and Party B'];
      },
    });
  });

  it("fills each box from its own vat's reader, then terminates the subcluster", async () => {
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
      raw: paneText('stream-demo-raw'),
      redacted: paneText('stream-demo-redacted'),
      readers: vi.mocked(readText).mock.calls.map(([{ reader }]) => reader),
      released: vi.mocked(releaseResult).mock.calls.map(([{ kpid }]) => kpid),
      calls: callKernelMethodQuietly.mock.calls.map(([call]) => call),
    }).toStrictEqual({
      raw: 'Alice and Bob',
      redacted: 'Party A and Party B',
      readers: ['ko2', 'ko3'],
      released: ['kp9'],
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

  it('stops reading both boxes when Stop is pressed', async () => {
    setUp();
    let resume: () => void = () => undefined;
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    setReaders({
      async *raw() {
        yield 'one';
        await paused;
        yield 'two';
        yield 'three';
      },
      async *redacted() {
        yield 'uno';
        await paused;
        yield 'dos';
        yield 'tres';
      },
    });
    render(
      <StreamDemo makeClusterConfig={makeClusterConfig} defaultModel="m" />,
    );

    fireEvent.click(screen.getByTestId('stream-demo-button'));
    await waitFor(() => expect(paneText('stream-demo-redacted')).toBe('uno'));
    fireEvent.click(screen.getByTestId('stream-demo-button'));
    resume();

    await waitFor(() =>
      expect(screen.getByTestId('stream-demo-button')).toHaveTextContent(
        'Start',
      ),
    );
    expect({
      raw: paneText('stream-demo-raw'),
      redacted: paneText('stream-demo-redacted'),
    }).toStrictEqual({ raw: 'onetwo', redacted: 'unodos' });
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
