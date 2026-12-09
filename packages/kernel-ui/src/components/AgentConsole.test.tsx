import type { ClusterConfig } from '@consensys/ocap-kernel';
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
  callConsole,
  connect,
  currentTask,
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
  currentTask: vi.fn(async () => undefined),
  startTask: vi.fn(async () => 1),
  watchTask: vi.fn(async () => ({ reader: 'ko6', hold: 'kp1' })),
  callConsole: vi.fn(async () => undefined),
}));

vi.mock('../services/kernel-messages.ts', () => ({
  readReader: vi.fn(),
  releaseResult: vi.fn(async () => undefined),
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

const savedUrls = (): PanelStorage =>
  makeStorage({
    'ocap.agentConsole.urls': JSON.stringify({
      modelUrl: 'ocap:model',
      harnessUrl: 'ocap:harness',
    }),
  });

/**
 * Make the task's watch yield `events`, then stay open.
 *
 * @param events - What it yields.
 */
const setEvents = (events: AgentEvent[]): void => {
  vi.mocked(readReader).mockImplementation(async function* () {
    yield events as never;
    await new Promise(() => undefined);
  });
};

const connected = async (): Promise<void> => {
  await screen.findByText('Connected: the harness uses gemma.');
};

const startWith = (text: string): void => {
  fireEvent.change(screen.getByTestId('agent-message'), {
    target: { value: text },
  });
  fireEvent.click(screen.getByTestId('agent-submit'));
};

const consoleCalls = () =>
  vi.mocked(callConsole).mock.calls.map(([{ method, args }]) => [method, args]);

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
    await connected();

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
    await connected();

    expect(
      JSON.parse(storage.getItem('ocap.agentConsole.urls') ?? ''),
    ).toStrictEqual({ modelUrl: 'ocap:m', harnessUrl: 'ocap:h' });
  });

  it('shows a failed connection', async () => {
    vi.mocked(ensureConsole).mockRejectedValueOnce(new Error('no relay'));
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);

    expect(await screen.findByText('no relay')).toBeInTheDocument();
  });

  // A failed kernel RPC rejects with the JSON-RPC error object.
  it('shows the message of a failed RPC', async () => {
    vi.mocked(connect).mockRejectedValueOnce({
      code: -32603,
      message: 'Kernel says no',
    });
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);

    expect(await screen.findByText('Kernel says no')).toBeInTheDocument();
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
      { type: 'reply', text: 'All tidy.' },
      { type: 'turn-end' },
    ]);
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);
    await connected();

    fireEvent.change(screen.getByLabelText('write /srv/drafts'), {
      target: { value: 'on' },
    });
    startWith('Tidy up');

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

  it('joins the streamed thinking and reply of each step, and folds the thinking away once done', async () => {
    setEvents([
      { type: 'user', text: 'Think' },
      { type: 'thinking', text: 'Hmm, ' },
      { type: 'thinking', text: 'fifty topics.' },
      { type: 'step-end' },
      { type: 'tool-call', id: 'c1', name: 'list_directory', args: {} },
      { type: 'tool-result', id: 'c1', ok: true, text: 'a.txt' },
      { type: 'thinking', text: 'Now pick.' },
      { type: 'reply', text: 'Here ' },
      { type: 'reply', text: 'they are.' },
      { type: 'step-end' },
      { type: 'turn-end' },
    ]);
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);
    await connected();
    startWith('Think');

    expect(await screen.findByText('Here they are.')).toBeInTheDocument();
    expect(
      screen.getAllByTestId('agent-thinking').map((block) => ({
        text: block.querySelector('p')?.textContent,
        open: (block as HTMLDetailsElement).open,
      })),
    ).toStrictEqual([
      { text: 'Hmm, fifty topics.', open: false },
      { text: 'Now pick.', open: false },
    ]);
  });

  it('keeps the thinking open while it streams', async () => {
    setEvents([
      { type: 'user', text: 'Think' },
      { type: 'thinking', text: 'Still going' },
    ]);
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);
    await connected();
    startWith('Think');

    const block = await screen.findByTestId('agent-thinking');
    expect({
      open: (block as HTMLDetailsElement).open,
      summary: block.querySelector('summary')?.textContent,
    }).toStrictEqual({ open: true, summary: 'Thinking…' });
  });

  it('picks up the task that was running when the panel opens', async () => {
    vi.mocked(currentTask).mockResolvedValueOnce(4);
    setEvents([
      { type: 'user', text: 'Write two haikus' },
      {
        type: 'approval-request',
        id: 'approval-1',
        op: 'write',
        path: '/srv/drafts/one.txt',
      },
    ]);
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);

    expect(await screen.findByTestId('approve-approval-1')).toBeInTheDocument();
    expect({
      started: vi.mocked(startTask).mock.calls.length,
      submit: screen.getByTestId('agent-submit').textContent,
    }).toStrictEqual({ started: 0, submit: 'Send' });
  });

  it('answers an approval request through the console', async () => {
    setEvents([
      { type: 'user', text: 'Write it' },
      {
        type: 'approval-request',
        id: 'approval-1',
        op: 'write',
        path: '/srv/drafts/x.md',
      },
    ]);
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);
    await connected();
    startWith('Write it');

    fireEvent.click(await screen.findByTestId('approve-approval-1'));

    await waitFor(() =>
      expect(consoleCalls()).toStrictEqual([['answer', ['approval-1', true]]]),
    );
  });

  it('sends a follow-up through the console, and closes the task for a new one', async () => {
    setEvents([
      { type: 'user', text: 'One' },
      { type: 'reply', text: 'Done one.' },
      { type: 'turn-end' },
    ]);
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);
    await connected();
    startWith('One');
    await screen.findByText('Done one.');

    startWith('Two');
    await waitFor(() => expect(callConsole).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('agent-new-task'));
    await waitFor(() => expect(callConsole).toHaveBeenCalledTimes(2));

    expect({
      calls: consoleCalls(),
      submit: screen.getByTestId('agent-submit').textContent,
      log: screen.getByTestId('agent-log').textContent,
    }).toStrictEqual({
      calls: [
        ['send', ['Two']],
        ['closeTask', undefined],
      ],
      submit: 'Start task',
      log: expect.stringMatching(/^Describe a task/u),
    });
  });
});
