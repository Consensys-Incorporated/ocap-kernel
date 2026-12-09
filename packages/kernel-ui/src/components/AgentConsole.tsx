import {
  Box,
  Button,
  ButtonSize,
  ButtonVariant,
  FontWeight,
  Text as TextComponent,
  TextColor,
  TextVariant,
} from '@metamask/design-system-react';
import type { ClusterConfig, KRef } from '@consensys/ocap-kernel';
import type { Json } from '@metamask/utils';
import { useCallback, useEffect, useRef, useState } from 'react';

import { usePanelContext } from '../context/PanelContext.tsx';
import {
  callConsole,
  connect,
  listTasks,
  ensureConsole,
  readStored,
  startTask,
  stopWatch,
  watchTask,
  writeStored,
} from '../services/agent-console.ts';
import type {
  AgentEvent,
  Mode,
  PanelStorage,
  Permissions,
  TaskStatus,
  TaskSummary,
  TaskWatch,
} from '../services/agent-console.ts';
import { readReader, releaseResult } from '../services/kernel-messages.ts';
import { describeError } from '../services/describe-error.ts';

const URLS_KEY = 'ocap.agentConsole.urls';
const PERMISSIONS_KEY = 'ocap.agentConsole.permissions';
const SELECTED_KEY = 'ocap.agentConsole.selected';
const DEFAULT_PERMISSION = { read: 'on', write: 'ask' } as const;

const inputStyle =
  'flex items-center h-9 px-3 rounded border border-border-default text-sm bg-background-default text-text-default transition-colors hover:bg-background-hover focus:outline-none focus:ring-2 focus:ring-primary-default';

type Connection =
  | { state: 'disconnected' }
  | { state: 'connecting' }
  | {
      state: 'connected';
      consoleRoot: KRef;
      model: string;
      directories: string[];
    }
  | { state: 'failed'; error: string };

/**
 * @returns The browser's local storage, if the page may use it.
 */
const getLocalStorage = (): PanelStorage | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

/**
 * Join the streamed pieces of the model's thinking and reply into one entry
 * each, as far as the step they belong to, and drop the markers between steps
 * and turns.
 *
 * @param events - The task's events.
 * @returns The entries of the log.
 */
export const toLogEntries = (events: AgentEvent[]): AgentEvent[] => {
  const entries: AgentEvent[] = [];
  for (const event of events) {
    const last = entries.at(-1);
    if (
      (event.type === 'thinking' || event.type === 'reply') &&
      last?.type === event.type
    ) {
      entries[entries.length - 1] = {
        type: event.type,
        text: last.text + event.text,
      };
    } else {
      // A step's or turn's end stays until the end, to part what streams
      // either side of it.
      entries.push(event);
    }
  }
  return entries.filter(
    ({ type }) => type !== 'step-end' && type !== 'turn-end',
  );
};

/**
 * @param props - Props.
 * @param props.event - An entry of the log.
 * @param props.pending - Whether it is an approval request awaiting an answer.
 * @param props.streaming - Whether it is thinking still streaming.
 * @param props.onAnswer - Answers it.
 * @returns The entry, as a line of the log.
 */
const EventLine: React.FC<{
  event: AgentEvent;
  pending: boolean;
  streaming: boolean;
  onAnswer: (id: string, approved: boolean) => void;
}> = ({ event, pending, streaming, onAnswer }) => {
  switch (event.type) {
    case 'user':
      return (
        <p className="m-0 mt-3 font-medium text-text-default">
          &gt; {event.text}
        </p>
      );
    case 'thinking':
      return (
        <details
          className="my-1 text-xs text-text-alternative"
          open={streaming}
          data-testid="agent-thinking"
        >
          <summary className="cursor-pointer select-none">
            {streaming ? 'Thinking…' : 'Thinking'}
          </summary>
          <p className="m-0 mt-1 whitespace-pre-wrap italic">{event.text}</p>
        </details>
      );
    case 'reply':
      return (
        <p className="m-0 mt-2 whitespace-pre-wrap text-text-default">
          {event.text}
        </p>
      );
    case 'tool-call':
      return (
        <p className="m-0 font-mono text-xs text-text-alternative">
          → {event.name}{' '}
          {typeof event.args.path === 'string' ? event.args.path : ''}
        </p>
      );
    case 'tool-result':
      return (
        <p
          className={`m-0 font-mono text-xs ${event.ok ? 'text-success-default' : 'text-error-default'}`}
        >
          {event.ok ? '✓' : '✗'} {event.text.split('\n')[0]}
        </p>
      );
    case 'approval-request':
      return (
        <Box className="flex flex-wrap items-center gap-2 my-1 p-2 rounded bg-warning-muted">
          <TextComponent variant={TextVariant.BodySm}>
            Allow {event.op} {event.path}?
          </TextComponent>
          {pending && (
            <>
              <Button
                size={ButtonSize.Sm}
                variant={ButtonVariant.Primary}
                onClick={() => onAnswer(event.id, true)}
                data-testid={`approve-${event.id}`}
              >
                Approve
              </Button>
              <Button
                size={ButtonSize.Sm}
                variant={ButtonVariant.Secondary}
                onClick={() => onAnswer(event.id, false)}
                data-testid={`decline-${event.id}`}
              >
                Decline
              </Button>
            </>
          )}
        </Box>
      );
    case 'approval':
      return (
        <p className="m-0 font-mono text-xs text-text-alternative">
          {event.approved ? 'approved' : 'declined'}
        </p>
      );
    case 'error':
      return (
        <p className="m-0 text-sm text-error-default">Error: {event.message}</p>
      );
    default:
      return null;
  }
};

const STATUS_LABELS: Record<TaskStatus, string> = {
  running: 'working',
  'awaiting-approval': 'needs approval',
  idle: 'idle',
  interrupted: 'interrupted',
  closed: 'closed',
};

/** How often the panel refreshes the task list, in milliseconds. */
export const TASK_LIST_REFRESH_MS = 3_000;

/**
 * Direct an agent running in a harness on another kernel, on a model on a
 * third. The panel launches a console subcluster, which connects to the
 * harness by its ocap URL and introduces it to the model by its. The URLs
 * are remembered, and the panel reconnects when it opens.
 *
 * The harness keeps its tasks across restarts. The panel lists them; a task
 * picked from the list is replayed, and, if idle or interrupted, takes
 * feedback, or an answer to the approval it was waiting on, or is resumed.
 *
 * @param props - Props.
 * @param props.consoleConfig - The console subcluster's config.
 * @param props.storage - Where the panel remembers the URLs, permissions and
 * the task picked; the browser's local storage by default.
 * @returns The panel.
 */
export const AgentConsole: React.FC<{
  consoleConfig: ClusterConfig;
  storage?: PanelStorage;
}> = ({ consoleConfig, storage = getLocalStorage() }) => {
  const { callKernelMethodQuietly: callKernelMethod } = usePanelContext();
  const saved = readStored<{ modelUrl: string; harnessUrl: string }>(
    storage,
    URLS_KEY,
  );
  const [modelUrl, setModelUrl] = useState(saved?.modelUrl ?? '');
  const [harnessUrl, setHarnessUrl] = useState(saved?.harnessUrl ?? '');
  const [connection, setConnection] = useState<Connection>({
    state: 'disconnected',
  });
  const [permissions, setPermissions] = useState<Permissions>(
    readStored<Permissions>(storage, PERMISSIONS_KEY) ?? {},
  );
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [selected, setSelected] = useState<number | undefined>();
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [message, setMessage] = useState('');
  const [isSending, setIsSending] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  // Each watch has its own generation; a watch whose generation is past
  // stops reading.
  const generation = useRef(0);
  const currentWatch = useRef<TaskWatch | undefined>(undefined);

  const reportError = useCallback((error: unknown) => {
    setEvents((previous) => [
      ...previous,
      { type: 'error', message: describeError(error) },
    ]);
  }, []);

  const consoleRoot =
    connection.state === 'connected' ? connection.consoleRoot : undefined;

  const refreshTasks = useCallback(
    async (root: KRef) => {
      setTasks(await listTasks({ callKernelMethod, consoleRoot: root }));
    },
    [callKernelMethod],
  );

  const stopWatching = useCallback(() => {
    generation.current += 1;
    const watch = currentWatch.current;
    currentWatch.current = undefined;
    if (watch) {
      stopWatch({ callKernelMethod, watch }).catch(() => undefined);
    }
  }, [callKernelMethod]);

  /**
   * Show a task's events from its start, as they happen.
   *
   * @param root - The console vat's root.
   * @param id - The task's id.
   */
  const watch = useCallback(
    async (root: KRef, id: number) => {
      stopWatching();
      const mine = generation.current;
      setEvents([]);
      const taskWatch = await watchTask({
        callKernelMethod,
        consoleRoot: root,
        id,
      });
      if (generation.current !== mine) {
        await stopWatch({ callKernelMethod, watch: taskWatch });
        return;
      }
      currentWatch.current = taskWatch;
      try {
        for await (const batch of readReader<AgentEvent[]>({
          callKernelMethod,
          reader: taskWatch.reader,
        })) {
          if (generation.current !== mine) {
            break;
          }
          setEvents((previous) => [...previous, ...batch]);
        }
      } finally {
        await releaseResult({ callKernelMethod, kpid: taskWatch.hold });
      }
    },
    [callKernelMethod, stopWatching],
  );

  const select = useCallback(
    (root: KRef, id: number | undefined) => {
      setSelected(id);
      writeStored(storage, SELECTED_KEY, id ?? null);
      if (id === undefined) {
        stopWatching();
        setEvents([]);
      } else {
        watch(root, id).catch(reportError);
      }
    },
    [reportError, stopWatching, storage, watch],
  );

  const doConnect = useCallback(
    async (urls: { modelUrl: string; harnessUrl: string }) => {
      setConnection({ state: 'connecting' });
      try {
        const root = await ensureConsole({
          callKernelMethod,
          config: consoleConfig,
          storage,
        });
        const { model, directories } = await connect({
          callKernelMethod,
          consoleRoot: root,
          ...urls,
        });
        writeStored(storage, URLS_KEY, urls);
        const listed = await listTasks({ callKernelMethod, consoleRoot: root });
        setTasks(listed);
        setConnection({
          state: 'connected',
          consoleRoot: root,
          model,
          directories,
        });
        const remembered = readStored<number | null>(storage, SELECTED_KEY);
        if (listed.some(({ id }) => id === remembered)) {
          select(root, remembered ?? undefined);
        }
      } catch (error) {
        setConnection({ state: 'failed', error: describeError(error) });
      }
    },
    [callKernelMethod, consoleConfig, select, storage],
  );

  // Reconnect with the remembered links when the panel opens.
  useEffect(() => {
    if (saved?.modelUrl && saved.harnessUrl) {
      doConnect(saved).catch(() => undefined);
    }
    return stopWatching;
    // Only on open.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the task list current: a task's status changes as it works.
  useEffect(() => {
    if (consoleRoot === undefined) {
      return undefined;
    }
    const timer = setInterval(() => {
      refreshTasks(consoleRoot).catch(() => undefined);
    }, TASK_LIST_REFRESH_MS);
    return () => clearInterval(timer);
  }, [consoleRoot, refreshTasks]);

  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [events]);

  const permissionOf = (directory: string): Permissions[string] =>
    permissions[directory] ?? DEFAULT_PERMISSION;

  const setMode = (
    directory: string,
    op: 'read' | 'write',
    mode: Mode,
  ): void => {
    const next = {
      ...permissions,
      [directory]: { ...permissionOf(directory), [op]: mode },
    };
    setPermissions(next);
    writeStored(storage, PERMISSIONS_KEY, next);
  };

  const act = async (
    method: 'send' | 'answer' | 'resume' | 'close',
    args: Json[],
  ): Promise<void> => {
    if (consoleRoot === undefined || selected === undefined) {
      return;
    }
    try {
      await callConsole({
        callKernelMethod,
        consoleRoot,
        method,
        args: [selected, ...args],
      });
    } catch (error) {
      reportError(error);
    }
    await refreshTasks(consoleRoot).catch(() => undefined);
  };

  const submit = async (): Promise<void> => {
    if (connection.state !== 'connected' || !message.trim()) {
      return;
    }
    const text = message;
    setMessage('');
    setIsSending(true);
    try {
      if (selected === undefined) {
        const id = await startTask({
          callKernelMethod,
          consoleRoot: connection.consoleRoot,
          message: text,
          permissions: Object.fromEntries(
            connection.directories.map((directory) => [
              directory,
              permissionOf(directory),
            ]),
          ),
        });
        await refreshTasks(connection.consoleRoot);
        select(connection.consoleRoot, id);
      } else {
        await act('send', [text]);
      }
    } catch (error) {
      reportError(error);
    } finally {
      setIsSending(false);
    }
  };

  const task = tasks.find(({ id }) => id === selected);
  const answered = new Set(
    events.flatMap((event) => (event.type === 'approval' ? [event.id] : [])),
  );
  // The agent is working from a message until the end of its turn.
  const lastOf = (type: AgentEvent['type']): number =>
    events.map((event) => event.type).lastIndexOf(type);
  const isRunning =
    isSending ||
    task?.status === 'running' ||
    task?.status === 'awaiting-approval' ||
    (task?.status !== 'interrupted' && lastOf('user') > lastOf('turn-end'));
  const isClosed = task?.status === 'closed';
  // A request is answerable while unanswered, unless the task was sent
  // feedback in its place, or is closed.
  const isPending = (id: string): boolean =>
    !answered.has(id) &&
    !isClosed &&
    (task?.status !== 'interrupted' || task.pendingApproval?.id === id) &&
    task?.status !== 'idle';
  const entries = toLogEntries(events);
  const connected = connection.state === 'connected' ? connection : undefined;

  return (
    <Box className="bg-section p-4 rounded mb-4 flex flex-col gap-4">
      <TextComponent
        variant={TextVariant.BodySm}
        fontWeight={FontWeight.Medium}
      >
        Agent
      </TextComponent>

      <Box className="flex flex-col gap-2">
        <label htmlFor="agent-model-url" className="text-sm text-text-default">
          Model URL (from <code>serve:inference</code>):
        </label>
        <input
          id="agent-model-url"
          className={inputStyle}
          value={modelUrl}
          onChange={(event) => setModelUrl(event.target.value.trim())}
          placeholder="ocap:…"
          data-testid="agent-model-url"
        />
        <label
          htmlFor="agent-harness-url"
          className="text-sm text-text-default"
        >
          Harness URL (from <code>serve:harness</code>):
        </label>
        <input
          id="agent-harness-url"
          className={inputStyle}
          value={harnessUrl}
          onChange={(event) => setHarnessUrl(event.target.value.trim())}
          placeholder="ocap:…"
          data-testid="agent-harness-url"
        />
        <Box className="flex items-center gap-3">
          <Button
            size={ButtonSize.Sm}
            variant={ButtonVariant.Primary}
            isDisabled={
              !modelUrl || !harnessUrl || connection.state === 'connecting'
            }
            onClick={() => {
              doConnect({ modelUrl, harnessUrl }).catch(() => undefined);
            }}
            data-testid="agent-connect"
          >
            {connection.state === 'connecting' ? 'Connecting…' : 'Connect'}
          </Button>
          <TextComponent
            variant={TextVariant.BodySm}
            color={
              connection.state === 'failed'
                ? TextColor.ErrorDefault
                : TextColor.TextAlternative
            }
            data-testid="agent-connection"
          >
            {connection.state === 'connected' &&
              `Connected: the harness uses ${connection.model}.`}
            {connection.state === 'failed' && connection.error}
          </TextComponent>
        </Box>
      </Box>

      {connected && (
        <>
          <Box className="flex flex-col gap-1">
            <Box className="flex items-center justify-between">
              <TextComponent
                variant={TextVariant.BodySm}
                fontWeight={FontWeight.Medium}
              >
                Tasks
              </TextComponent>
              <Button
                size={ButtonSize.Sm}
                variant={ButtonVariant.Secondary}
                isDisabled={selected === undefined}
                onClick={() => select(connected.consoleRoot, undefined)}
                data-testid="agent-new-task"
              >
                New task
              </Button>
            </Box>
            {tasks.length === 0 && (
              <p className="m-0 text-xs text-text-muted">No tasks yet.</p>
            )}
            <ul
              className="m-0 p-0 list-none max-h-40 overflow-y-auto"
              data-testid="agent-tasks"
            >
              {tasks.map((listed) => (
                <li key={listed.id}>
                  <button
                    type="button"
                    className={`w-full flex justify-between gap-3 px-2 py-1 rounded text-left text-sm ${listed.id === selected ? 'bg-primary-muted' : 'hover:bg-background-hover'}`}
                    onClick={() => select(connected.consoleRoot, listed.id)}
                    data-testid={`agent-task-${listed.id}`}
                  >
                    <span className="truncate text-text-default">
                      #{listed.id} {listed.title}
                    </span>
                    <span
                      className={`shrink-0 text-xs ${listed.status === 'awaiting-approval' || listed.status === 'interrupted' ? 'text-warning-default' : 'text-text-alternative'}`}
                    >
                      {STATUS_LABELS[listed.status]}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Box>

          {selected === undefined && (
            <table className="text-sm text-text-default">
              <thead>
                <tr>
                  <th className="text-left font-medium">Directory</th>
                  <th className="text-left font-medium">Read</th>
                  <th className="text-left font-medium">Write</th>
                </tr>
              </thead>
              <tbody>
                {connected.directories.map((directory) => (
                  <tr key={directory}>
                    <td className="font-mono text-xs pr-3">{directory}</td>
                    {(['read', 'write'] as const).map((op) => (
                      <td key={op} className="pr-3">
                        <select
                          aria-label={`${op} ${directory}`}
                          className={`${inputStyle} h-7`}
                          value={permissionOf(directory)[op]}
                          onChange={(event) =>
                            setMode(directory, op, event.target.value as Mode)
                          }
                        >
                          <option value="on">on</option>
                          <option value="ask">ask</option>
                          <option value="off">off</option>
                        </select>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <div
            ref={logRef}
            className="max-h-96 min-h-24 overflow-y-auto p-3 rounded border border-border-default bg-background-default text-sm"
            data-testid="agent-log"
          >
            {selected === undefined && (
              <p className="m-0 text-text-muted">
                Describe a new task. The permissions above apply to it, and are
                fixed once it starts. Or pick a task above.
              </p>
            )}
            {entries.map((event, index) => (
              <EventLine
                key={index}
                event={event}
                pending={
                  event.type === 'approval-request' && isPending(event.id)
                }
                streaming={
                  isRunning &&
                  event.type === 'thinking' &&
                  index === entries.length - 1
                }
                onAnswer={(id, approved) => {
                  act('answer', [id, approved]).catch(() => undefined);
                }}
              />
            ))}
          </div>

          {task?.status === 'interrupted' && (
            <Box
              className="flex flex-wrap items-center gap-3 p-2 rounded bg-warning-muted"
              data-testid="agent-interrupted"
            >
              <TextComponent variant={TextVariant.BodySm}>
                The harness restarted while this task was{' '}
                {task.pendingApproval ? 'waiting on an approval' : 'working'}.
                {task.pendingApproval
                  ? ' Answer it above, or resume to be asked again, or send feedback.'
                  : ' Resume it, or send feedback.'}
              </TextComponent>
              <Button
                size={ButtonSize.Sm}
                variant={ButtonVariant.Primary}
                onClick={() => {
                  act('resume', []).catch(() => undefined);
                }}
                data-testid="agent-resume"
              >
                Resume
              </Button>
            </Box>
          )}

          {!isClosed && (
            <Box className="flex flex-col gap-2">
              <textarea
                className={`${inputStyle} h-20 py-2`}
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                placeholder={
                  selected === undefined
                    ? 'What should the agent do?'
                    : 'Feedback or a follow-up…'
                }
                data-testid="agent-message"
              />
              <Box className="flex gap-3">
                <Button
                  size={ButtonSize.Sm}
                  variant={ButtonVariant.Primary}
                  isDisabled={isRunning || !message.trim()}
                  onClick={() => {
                    submit().catch(() => undefined);
                  }}
                  data-testid="agent-submit"
                >
                  {selected === undefined ? 'Start task' : 'Send'}
                </Button>
                {selected !== undefined && (
                  <Button
                    size={ButtonSize.Sm}
                    variant={ButtonVariant.Secondary}
                    onClick={() => {
                      act('close', []).catch(() => undefined);
                    }}
                    data-testid="agent-close-task"
                  >
                    Close task
                  </Button>
                )}
                {isRunning && (
                  <TextComponent
                    variant={TextVariant.BodySm}
                    color={TextColor.TextAlternative}
                  >
                    Working…
                  </TextComponent>
                )}
              </Box>
            </Box>
          )}
        </>
      )}
    </Box>
  );
};
