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
import { useCallback, useEffect, useRef, useState } from 'react';

import { usePanelContext } from '../context/PanelContext.tsx';
import {
  callConsole,
  connect,
  currentTask,
  ensureConsole,
  readStored,
  startTask,
  watchTask,
  writeStored,
} from '../services/agent-console.ts';
import type {
  AgentEvent,
  Mode,
  PanelStorage,
  Permissions,
} from '../services/agent-console.ts';
import { readReader, releaseResult } from '../services/kernel-messages.ts';
import { describeError } from '../services/describe-error.ts';

const URLS_KEY = 'ocap.agentConsole.urls';
const PERMISSIONS_KEY = 'ocap.agentConsole.permissions';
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

/**
 * Direct an agent running in a harness on another kernel, on a model on a
 * third. The panel launches a console subcluster, which connects to the
 * harness by its ocap URL and introduces it to the model by its. The URLs
 * are remembered, and the panel reconnects when it opens.
 *
 * @param props - Props.
 * @param props.consoleConfig - The console subcluster's config.
 * @param props.storage - Where the panel remembers the URLs and
 * permissions; the browser's local storage by default.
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
  const [task, setTask] = useState<number | undefined>();
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [message, setMessage] = useState('');
  const [isSending, setIsSending] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  // Each watch has its own generation; a watch whose generation is past
  // stops reading.
  const generation = useRef(0);

  const reportError = useCallback((error: unknown) => {
    setEvents((previous) => [
      ...previous,
      { type: 'error', message: describeError(error) },
    ]);
  }, []);

  /**
   * Show the running task's events from its start, as they happen. The
   * console keeps them, so this picks up a task started before the panel
   * last closed.
   *
   * @param consoleRoot - The console vat's root.
   */
  const watch = useCallback(
    async (consoleRoot: KRef) => {
      generation.current += 1;
      const mine = generation.current;
      setEvents([]);
      const { reader, hold } = await watchTask({
        callKernelMethod,
        consoleRoot,
      });
      try {
        for await (const batch of readReader<AgentEvent[]>({
          callKernelMethod,
          reader,
        })) {
          if (generation.current !== mine) {
            break;
          }
          setEvents((previous) => [...previous, ...batch]);
        }
      } finally {
        await releaseResult({ callKernelMethod, kpid: hold });
      }
    },
    [callKernelMethod],
  );

  const doConnect = useCallback(
    async (urls: { modelUrl: string; harnessUrl: string }) => {
      setConnection({ state: 'connecting' });
      try {
        const consoleRoot = await ensureConsole({
          callKernelMethod,
          config: consoleConfig,
          storage,
        });
        const { model, directories } = await connect({
          callKernelMethod,
          consoleRoot,
          ...urls,
        });
        writeStored(storage, URLS_KEY, urls);
        setConnection({ state: 'connected', consoleRoot, model, directories });
        const running = await currentTask({ callKernelMethod, consoleRoot });
        setTask(running);
        if (running !== undefined) {
          watch(consoleRoot).catch(reportError);
        }
      } catch (error) {
        setConnection({ state: 'failed', error: describeError(error) });
      }
    },
    [callKernelMethod, consoleConfig, reportError, storage, watch],
  );

  // Reconnect with the remembered links when the panel opens.
  useEffect(() => {
    if (saved?.modelUrl && saved.harnessUrl) {
      doConnect(saved).catch(() => undefined);
    }
    // Only on open.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  const submit = async (): Promise<void> => {
    if (connection.state !== 'connected' || !message.trim()) {
      return;
    }
    const text = message;
    setMessage('');
    setIsSending(true);
    try {
      if (task === undefined) {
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
        setTask(id);
        watch(connection.consoleRoot).catch(reportError);
      } else {
        await callConsole({
          callKernelMethod,
          consoleRoot: connection.consoleRoot,
          method: 'send',
          args: [text],
        });
      }
    } catch (error) {
      reportError(error);
    } finally {
      setIsSending(false);
    }
  };

  const newTask = async (): Promise<void> => {
    generation.current += 1;
    setTask(undefined);
    setEvents([]);
    if (connection.state === 'connected') {
      await callConsole({
        callKernelMethod,
        consoleRoot: connection.consoleRoot,
        method: 'closeTask',
      }).catch(() => undefined);
    }
  };

  const answer = (id: string, approved: boolean): void => {
    if (connection.state !== 'connected') {
      return;
    }
    callConsole({
      callKernelMethod,
      consoleRoot: connection.consoleRoot,
      method: 'answer',
      args: [id, approved],
    }).catch(reportError);
  };

  // The agent is working from a message until the end of its turn.
  const lastOf = (type: AgentEvent['type']): number =>
    events.map((event) => event.type).lastIndexOf(type);
  const isRunning = isSending || lastOf('user') > lastOf('turn-end');
  const entries = toLogEntries(events);

  const answered = new Set(
    events.flatMap((event) => (event.type === 'approval' ? [event.id] : [])),
  );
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
                        disabled={task !== undefined}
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

          <div
            ref={logRef}
            className="max-h-96 min-h-24 overflow-y-auto p-3 rounded border border-border-default bg-background-default text-sm"
            data-testid="agent-log"
          >
            {events.length === 0 && (
              <p className="m-0 text-text-muted">
                Describe a task. The permissions above apply to it, and are
                fixed once it starts.
              </p>
            )}
            {entries.map((event, index) => (
              <EventLine
                key={index}
                event={event}
                pending={
                  event.type === 'approval-request' && !answered.has(event.id)
                }
                streaming={
                  isRunning &&
                  event.type === 'thinking' &&
                  index === entries.length - 1
                }
                onAnswer={answer}
              />
            ))}
          </div>

          <Box className="flex flex-col gap-2">
            <textarea
              className={`${inputStyle} h-20 py-2`}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder={task ? 'Follow up…' : 'What should the agent do?'}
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
                {task ? 'Send' : 'Start task'}
              </Button>
              <Button
                size={ButtonSize.Sm}
                variant={ButtonVariant.Secondary}
                isDisabled={task === undefined}
                onClick={() => {
                  newTask().catch(() => undefined);
                }}
                data-testid="agent-new-task"
              >
                New task
              </Button>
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
        </>
      )}
    </Box>
  );
};
