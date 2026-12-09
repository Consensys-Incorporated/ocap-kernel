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
  ensureConsole,
  listTasks,
  startTask,
  watchTask,
} from '../services/agent-console.ts';
import type {
  AgentEvent,
  PanelStorage,
  TaskSummary,
} from '../services/agent-console.ts';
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
  listTasks: vi.fn(async () => []),
  startTask: vi.fn(async () => 1),
  watchTask: vi.fn(async () => ({ reader: 'ko6', hold: 'kp1' })),
  stopWatch: vi.fn(async () => undefined),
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

const savedUrls = (entries: Record<string, string> = {}): PanelStorage =>
  makeStorage({
    'ocap.agentConsole.urls': JSON.stringify({
      modelUrl: 'ocap:model',
      harnessUrl: 'ocap:harness',
    }),
    ...entries,
  });

const summary = (
  id: number,
  status: TaskSummary['status'],
  pendingApproval: TaskSummary['pendingApproval'] = null,
): TaskSummary => ({ id, title: `Task ${id}`, status, pendingApproval });

/**
 * Make a watched task's reader yield `events`, then stay open.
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

const submit = (text: string): void => {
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
    setEvents([]);
  });

  it('reconnects with the remembered links, and offers the shared directories for a new task', async () => {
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

  it.each([
    ['a failed connection', new Error('no relay'), 'no relay'],
    [
      'a failed RPC',
      { code: -32603, message: 'Kernel says no' },
      'Kernel says no',
    ],
  ])('shows %s', async (_name, error, shown) => {
    vi.mocked(ensureConsole).mockRejectedValueOnce(error);
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);

    expect(await screen.findByText(shown)).toBeInTheDocument();
  });

  it('starts a task with the permissions set, then picks and watches it', async () => {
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
    vi.mocked(listTasks)
      .mockResolvedValueOnce([])
      .mockResolvedValue([summary(1, 'idle')]);
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);
    await connected();

    fireEvent.change(screen.getByLabelText('write /srv/drafts'), {
      target: { value: 'on' },
    });
    submit('Tidy up');

    expect(await screen.findByText('All tidy.')).toBeInTheDocument();
    expect({
      permissions: vi.mocked(startTask).mock.calls[0]?.[0].permissions,
      watched: vi.mocked(watchTask).mock.calls[0]?.[0].id,
      log: screen.getByTestId('agent-log').textContent,
      submit: screen.getByTestId('agent-submit').textContent,
    }).toStrictEqual({
      permissions: {
        '/srv/notes': { read: 'on', write: 'ask' },
        '/srv/drafts': { read: 'on', write: 'on' },
      },
      watched: 1,
      log: '> Tidy up→ list_directory /srv/notes✓ a.txtAll tidy.',
      submit: 'Send',
    });
  });

  it('lists the tasks with their status, and replays the one picked', async () => {
    vi.mocked(listTasks).mockResolvedValue([
      summary(2, 'awaiting-approval'),
      summary(1, 'idle'),
    ]);
    setEvents([
      { type: 'user', text: 'Task 1' },
      { type: 'reply', text: 'Done long ago.' },
      { type: 'turn-end' },
    ]);
    render(<AgentConsole consoleConfig={config} storage={savedUrls()} />);
    await connected();

    const listed = screen.getByTestId('agent-tasks').textContent;
    fireEvent.click(screen.getByTestId('agent-task-1'));

    expect(await screen.findByText('Done long ago.')).toBeInTheDocument();
    expect({
      listed,
      watched: vi.mocked(watchTask).mock.calls.map(([{ id }]) => id),
    }).toStrictEqual({
      listed: '#2 Task 2needs approval#1 Task 1idle',
      watched: [1],
    });
  });

  it('picks again the task picked when the panel last closed', async () => {
    vi.mocked(listTasks).mockResolvedValue([summary(1, 'idle')]);
    render(
      <AgentConsole
        consoleConfig={config}
        storage={savedUrls({ 'ocap.agentConsole.selected': '1' })}
      />,
    );

    await waitFor(() =>
      expect(
        vi.mocked(watchTask).mock.calls.map(([{ id }]) => id),
      ).toStrictEqual([1]),
    );
  });

  it('answers the approval an interrupted task waits on, or resumes it', async () => {
    vi.mocked(listTasks).mockResolvedValue([
      summary(1, 'interrupted', {
        id: 'approval-1',
        op: 'write',
        path: '/srv/drafts/x.md',
      }),
    ]);
    setEvents([
      { type: 'user', text: 'Write it' },
      {
        type: 'approval-request',
        id: 'approval-1',
        op: 'write',
        path: '/srv/drafts/x.md',
      },
    ]);
    render(
      <AgentConsole
        consoleConfig={config}
        storage={savedUrls({ 'ocap.agentConsole.selected': '1' })}
      />,
    );

    expect(await screen.findByTestId('agent-interrupted')).toHaveTextContent(
      'The harness restarted while this task was waiting on an approval.',
    );
    fireEvent.click(await screen.findByTestId('approve-approval-1'));
    fireEvent.click(screen.getByTestId('agent-resume'));

    await waitFor(() =>
      expect(consoleCalls()).toStrictEqual([
        ['answer', [1, 'approval-1', true]],
        ['resume', [1]],
      ]),
    );
  });

  it('sends feedback to the task picked, closes it, and starts afresh', async () => {
    vi.mocked(listTasks).mockResolvedValue([summary(1, 'idle')]);
    setEvents([
      { type: 'user', text: 'One' },
      { type: 'reply', text: 'Done one.' },
      { type: 'turn-end' },
    ]);
    render(
      <AgentConsole
        consoleConfig={config}
        storage={savedUrls({ 'ocap.agentConsole.selected': '1' })}
      />,
    );
    await screen.findByText('Done one.');

    submit('Try again, shorter');
    await waitFor(() => expect(callConsole).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('agent-close-task'));
    await waitFor(() => expect(callConsole).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByTestId('agent-new-task'));

    expect({
      calls: consoleCalls(),
      submit: screen.getByTestId('agent-submit').textContent,
    }).toStrictEqual({
      calls: [
        ['send', [1, 'Try again, shorter']],
        ['close', [1]],
      ],
      submit: 'Start task',
    });
  });

  it('joins the streamed thinking and reply of each step, and folds the thinking away once done', async () => {
    vi.mocked(listTasks).mockResolvedValue([summary(1, 'idle')]);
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
    render(
      <AgentConsole
        consoleConfig={config}
        storage={savedUrls({ 'ocap.agentConsole.selected': '1' })}
      />,
    );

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
    vi.mocked(listTasks).mockResolvedValue([summary(1, 'running')]);
    setEvents([
      { type: 'user', text: 'Think' },
      { type: 'thinking', text: 'Still going' },
    ]);
    render(
      <AgentConsole
        consoleConfig={config}
        storage={savedUrls({ 'ocap.agentConsole.selected': '1' })}
      />,
    );

    const block = await screen.findByTestId('agent-thinking');
    expect({
      open: (block as HTMLDetailsElement).open,
      summary: block.querySelector('summary')?.textContent,
    }).toStrictEqual({ open: true, summary: 'Thinking…' });
  });
});
