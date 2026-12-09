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
  callTask,
  connect,
  ensureConsole,
  readStored,
  releaseTask,
  startTask,
  writeStored,
} from '../services/agent-console.ts';
import type {
  AgentEvent,
  Mode,
  PanelStorage,
  Permissions,
  StartedTask,
} from '../services/agent-console.ts';
import { readReader } from '../services/kernel-messages.ts';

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
 * @param props - Props.
 * @param props.event - An event of the task.
 * @param props.pending - Whether it is an approval request awaiting an answer.
 * @param props.onAnswer - Answers it.
 * @returns The event, as a line of the log.
 */
const EventLine: React.FC<{
  event: AgentEvent;
  pending: boolean;
  onAnswer: (id: string, approved: boolean) => void;
}> = ({ event, pending, onAnswer }) => {
  switch (event.type) {
    case 'user':
      return (
        <p className="m-0 mt-3 font-medium text-text-default">
          &gt; {event.text}
        </p>
      );
    case 'assistant':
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
  const [task, setTask] = useState<StartedTask | undefined>();
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [message, setMessage] = useState('');
  const [isRunning, setIsRunning] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);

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
      } catch (error) {
        setConnection({ state: 'failed', error: String(error) });
      }
    },
    [callKernelMethod, consoleConfig, storage],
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

  const readEvents = useCallback(
    async (started: StartedTask) => {
      try {
        for await (const event of readReader<AgentEvent>({
          callKernelMethod,
          reader: started.events,
        })) {
          setEvents((previous) => [...previous, event]);
          if (event.type === 'user') {
            setIsRunning(true);
          } else if (event.type === 'turn-end') {
            setIsRunning(false);
          }
        }
      } catch (error) {
        setEvents((previous) => [
          ...previous,
          { type: 'error', message: String(error) },
        ]);
      } finally {
        setIsRunning(false);
        await releaseTask({ callKernelMethod, holds: started.holds });
      }
    },
    [callKernelMethod],
  );

  const submit = async (): Promise<void> => {
    if (connection.state !== 'connected' || !message.trim()) {
      return;
    }
    const text = message;
    setMessage('');
    try {
      if (task) {
        setIsRunning(true);
        await callTask({
          callKernelMethod,
          task: task.task,
          method: 'send',
          args: [text],
        });
        return;
      }
      setIsRunning(true);
      const started = await startTask({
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
      setTask(started);
      readEvents(started).catch(() => undefined);
    } catch (error) {
      setIsRunning(false);
      setEvents((previous) => [
        ...previous,
        { type: 'error', message: String(error) },
      ]);
    }
  };

  const newTask = async (): Promise<void> => {
    const current = task;
    setTask(undefined);
    setEvents([]);
    setIsRunning(false);
    if (current) {
      // Closing ends the events reader, whose loop releases the task.
      await callTask({
        callKernelMethod,
        task: current.task,
        method: 'close',
      }).catch(() => undefined);
    }
  };

  const answer = (id: string, approved: boolean): void => {
    if (!task) {
      return;
    }
    callTask({
      callKernelMethod,
      task: task.task,
      method: 'answer',
      args: [id, approved],
    }).catch((error: unknown) =>
      setEvents((previous) => [
        ...previous,
        { type: 'error', message: String(error) },
      ]),
    );
  };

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
            {events.map((event, index) => (
              <EventLine
                key={index}
                event={event}
                pending={
                  event.type === 'approval-request' && !answered.has(event.id)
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
