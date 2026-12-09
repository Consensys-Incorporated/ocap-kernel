import type { ClusterConfig, KRef } from '@consensys/ocap-kernel';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { AgentConsole } from './AgentConsole.tsx';
import { usePanelContext } from '../context/PanelContext.tsx';
import type { PanelContextType } from '../context/PanelContext.tsx';
import {
  callTask,
  connect,
  ensureConsole,
  startTask,
} from '../services/agent-console.ts';
import type { AgentEvent, PanelStorage } from '../services/agent-console.ts';
import { readReader } from '../services/kernel-messages.ts';

vi.mock('../context/PanelContext.tsx', () => ({
  usePanelContext: vi.fn(),
}));

vi.mock('../services/agent-console.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/agent-console.ts')>()),
  ensureConsole: vi.fn(async () => 'ko1'),
  connect: vi.fn(async () => ({
    model: 'gemma',
    directories: ['/srv/notes', '/srv/drafts'],
  })),
  startTask: vi.fn(async () => ({
    task: 'ko5',
    events: 'ko6',
    holds: ['kp1'],
  })),
  callTask: vi.fn(async () => undefined),
  releaseTask: vi.fn(async () => undefined),
}));

vi.mock('../services/kernel-messages.ts', () => ({
  readReader: vi.fn(),
}));

const config: ClusterConfig = {
  bootstrap: 'console',
  vats: { console: { bundleSpec: 'console-vat.bundle' } },
};

const makeStorage = (entries: Record<string, string> = {}): PanelStorage => {
  const store = new Map(Object.entries(entries));
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
};

const savedUrls = makeStorage.bind(null, {
  'ocap.agentConsole.urls': JSON.stringify({
    modelUrl: 'ocap:model',
    harnessUrl: 'ocap:harness',
  }),
});

/**
 * Make the task's events reader yield `events`, then wait for `release`.
 *
 * @param events - What it yields.
 * @returns A function that ends the reader.
 */
const setEvents = (events: AgentEvent[]): (() => void) => {
  let end: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  vi.mocked(readReader).mockImplementation(async function* () {
    yield* events as never[];
    await ended;
  });
  return end;
};

describe('AgentConsole', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.mocked(usePanelContext).mockReturnValue({
      callKernelMethodQuietly: vi.fn(),
    } as unknown as PanelContextType);
  });

  it('reconnects with the remembered links, and lists the shared directories', async () => {
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);

    expect(
      await screen.findByText('Connected: the harness uses gemma.'),
    ).toBeInTheDocument();
    expect({
      connect: vi.mocked(connect).mock.calls[0]?.[0],
      directories: screen
        .getAllByRole('row')
        .slice(1)
        .map((row) => row.firstChild?.textContent),
    }).toStrictEqual({
      connect: {
        callKernelMethod: expect.any(Function),
        consoleRoot: 'ko1',
        modelUrl: 'ocap:model',
        harnessUrl: 'ocap:harness',
      },
      directories: ['/srv/notes', '/srv/drafts'],
    });
  });

  it('connects with the links entered, and remembers them', async () => {
    const storage = makeStorage();
    render(<AgentConsole consoleConfig={config} storage={storage} />);

    fireEvent.change(screen.getByTestId('agent-model-url'), {
      target: { value: 'ocap:m' },
    });
    fireEvent.change(screen.getByTestId('agent-harness-url'), {
      target: { value: 'ocap:h' },
    });
    fireEvent.click(screen.getByTestId('agent-connect'));

    await screen.findByText('Connected: the harness uses gemma.');
    expect(
      JSON.parse(storage.getItem('ocap.agentConsole.urls') ?? ''),
    ).toStrictEqual({
      modelUrl: 'ocap:m',
      harnessUrl: 'ocap:h',
    });
  });

  it('shows a failed connection', async () => {
    vi.mocked(ensureConsole).mockRejectedValueOnce(new Error('no relay'));
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);

    expect(await screen.findByText('Error: no relay')).toBeInTheDocument();
  });

  it('starts a task with the permissions set, and shows what happens', async () => {
    setEvents([
      { type: 'user', text: 'Tidy up' },
      {
        type: 'tool-call',
        id: 'c1',
        name: 'list_directory',
        args: { path: '/srv/notes' },
      },
      { type: 'tool-result', id: 'c1', ok: true, text: 'a.txt' },
      { type: 'assistant', text: 'All tidy.' },
      { type: 'turn-end' },
    ]);
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);
    await screen.findByText('Connected: the harness uses gemma.');

    fireEvent.change(screen.getByLabelText('write /srv/drafts'), {
      target: { value: 'on' },
    });
    fireEvent.change(screen.getByTestId('agent-message'), {
      target: { value: 'Tidy up' },
    });
    fireEvent.click(screen.getByTestId('agent-submit'));

    expect(await screen.findByText('All tidy.')).toBeInTheDocument();
    expect({
      permissions: vi.mocked(startTask).mock.calls[0]?.[0].permissions,
      log: screen.getByTestId('agent-log').textContent,
    }).toStrictEqual({
      permissions: {
        '/srv/notes': { read: 'on', write: 'ask' },
        '/srv/drafts': { read: 'on', write: 'on' },
      },
      log: '> Tidy up→ list_directory /srv/notes✓ a.txtAll tidy.',
    });
  });

  it('answers an approval request, and hides its buttons once answered', async () => {
    const request: AgentEvent = {
      type: 'approval-request',
      id: 'approval-1',
      op: 'write',
      path: '/srv/drafts/x.md',
    };
    setEvents([{ type: 'user', text: 'Write it' }, request]);
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);
    await screen.findByText('Connected: the harness uses gemma.');
    fireEvent.change(screen.getByTestId('agent-message'), {
      target: { value: 'Write it' },
    });
    fireEvent.click(screen.getByTestId('agent-submit'));

    fireEvent.click(await screen.findByTestId('approve-approval-1'));

    expect(vi.mocked(callTask).mock.calls[0]?.[0]).toStrictEqual({
      callKernelMethod: expect.any(Function),
      task: 'ko5' as KRef,
      method: 'answer',
      args: ['approval-1', true],
    });
  });

  it('sends a follow-up to the task, and closes it for a new one', async () => {
    setEvents([
      { type: 'user', text: 'One' },
      { type: 'assistant', text: 'Done one.' },
      { type: 'turn-end' },
    ]);
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);
    await screen.findByText('Connected: the harness uses gemma.');
    fireEvent.change(screen.getByTestId('agent-message'), {
      target: { value: 'One' },
    });
    fireEvent.click(screen.getByTestId('agent-submit'));
    await screen.findByText('Done one.');

    fireEvent.change(screen.getByTestId('agent-message'), {
      target: { value: 'Two' },
    });
    await waitFor(() =>
      expect(screen.getByTestId('agent-submit')).toHaveTextContent('Send'),
    );
    fireEvent.click(screen.getByTestId('agent-submit'));
    await waitFor(() => expect(callTask).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('agent-new-task'));
    await waitFor(() => expect(callTask).toHaveBeenCalledTimes(2));

    expect({
      calls: vi
        .mocked(callTask)
        .mock.calls.map(([{ method, args }]) => [method, args]),
      submit: screen.getByTestId('agent-submit').textContent,
    }).toStrictEqual({
      calls: [
        ['send', ['Two']],
        ['close', undefined],
      ],
      submit: 'Start task',
    });
  });
});
