import { krefOf } from '@consensys/ocap-kernel';
import type { ClusterConfig, KRef, SlotValue } from '@consensys/ocap-kernel';
import type { Json } from '@metamask/utils';

import { releaseResult, sendMessage } from './kernel-messages.ts';
import type { CallKernelMethod } from './stream.ts';

/** Whether an operation goes ahead, asks the user first, or is refused. */
export type Mode = 'on' | 'ask' | 'off';

/** What a task may do in each shared directory, by its path. */
export type Permissions = Record<string, { read: Mode; write: Mode }>;

/**
 * What happens in a task, as the harness reports it. The model's thinking and
 * reply stream in pieces: consecutive `thinking` or `reply` events continue
 * one another, until a `step-end`.
 */
export type AgentEvent =
  | { type: 'user'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'reply'; text: string }
  | { type: 'step-end' }
  | {
      type: 'tool-call';
      id: string;
      name: string;
      args: Record<string, unknown>;
    }
  | { type: 'tool-result'; id: string; ok: boolean; text: string }
  | {
      type: 'approval-request';
      id: string;
      op: 'read' | 'write';
      path: string;
    }
  | { type: 'approval'; id: string; approved: boolean }
  | { type: 'turn-end' }
  | { type: 'error'; message: string };

/**
 * Where a task stands. `interrupted` is a task the harness was running, or
 * waiting on an approval for, when it restarted.
 */
export type TaskStatus =
  | 'running'
  | 'awaiting-approval'
  | 'idle'
  | 'interrupted'
  | 'closed';

/** A task, as the harness lists it. */
export type TaskSummary = {
  id: number;
  title: string;
  status: TaskStatus;
  pendingApproval: {
    id: string;
    op: 'read' | 'write';
    path: string;
  } | null;
};

/** A store for what the panel remembers across restarts. */
export type PanelStorage = Pick<Storage, 'getItem' | 'setItem'>;

// Versioned, so that after a change to the console vat's interface the
// panel launches a new console rather than reuse one that predates it.
const CONSOLE_KEY = 'ocap.agentConsole.console.v4';

/**
 * @param storage - The store.
 * @param key - The key.
 * @returns The JSON value stored under `key`, if any and readable.
 */
export const readStored = <Value>(
  storage: PanelStorage | undefined,
  key: string,
): Value | undefined => {
  try {
    const text = storage?.getItem(key);
    return text ? (JSON.parse(text) as Value) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Store a JSON value, if the store can.
 *
 * @param storage - The store.
 * @param key - The key.
 * @param value - The value.
 */
export const writeStored = (
  storage: PanelStorage | undefined,
  key: string,
  value: unknown,
): void => {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // Remembering is a convenience.
  }
};

/**
 * Find the console subcluster this panel launched before, or launch it.
 *
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.config - The console subcluster's config.
 * @param options.storage - Where the panel remembers the subcluster.
 * @returns The console vat's root.
 */
export const ensureConsole = async ({
  callKernelMethod,
  config,
  storage,
}: {
  callKernelMethod: CallKernelMethod;
  config: ClusterConfig;
  storage: PanelStorage | undefined;
}): Promise<KRef> => {
  const known = readStored<{ subclusterId: string; rootKref: KRef }>(
    storage,
    CONSOLE_KEY,
  );
  if (known) {
    const { subclusters } = await callKernelMethod({
      method: 'getStatus',
      params: [],
    });
    if (subclusters.some(({ id }) => id === known.subclusterId)) {
      return known.rootKref;
    }
  }
  const launched = await callKernelMethod({
    method: 'launchSubcluster',
    params: { config },
  });
  await releaseResult({
    callKernelMethod,
    kpid: launched.bootstrapResult?.kpid,
  });
  writeStored(storage, CONSOLE_KEY, {
    subclusterId: launched.subclusterId,
    rootKref: launched.rootKref,
  });
  return launched.rootKref;
};

/**
 * Connect the console to the harness, and introduce the harness to the
 * model.
 *
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.consoleRoot - The console vat's root.
 * @param options.harnessUrl - The harness's ocap URL.
 * @param options.modelUrl - The model's ocap URL.
 * @returns The model's name and the harness's shared directories.
 */
export const connect = async ({
  callKernelMethod,
  consoleRoot,
  harnessUrl,
  modelUrl,
}: {
  callKernelMethod: CallKernelMethod;
  consoleRoot: KRef;
  harnessUrl: string;
  modelUrl: string;
}): Promise<{ model: string; directories: string[] }> =>
  (
    await sendMessage({
      callKernelMethod,
      target: consoleRoot,
      method: 'connect',
      args: [{ harnessUrl, modelUrl }],
    })
  ).value as { model: string; directories: string[] };

/**
 * Start a task.
 *
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.consoleRoot - The console vat's root.
 * @param options.message - The user's first message.
 * @param options.permissions - What the task may do in each directory.
 * @returns The task's id.
 */
export const startTask = async ({
  callKernelMethod,
  consoleRoot,
  message,
  permissions,
}: {
  callKernelMethod: CallKernelMethod;
  consoleRoot: KRef;
  message: string;
  permissions: Permissions;
}): Promise<number> =>
  (
    await sendMessage({
      callKernelMethod,
      target: consoleRoot,
      method: 'startTask',
      args: [{ message, permissions } as Json],
    })
  ).value as number;

/**
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.consoleRoot - The console vat's root.
 * @returns The tasks the harness keeps, newest first.
 */
export const listTasks = async ({
  callKernelMethod,
  consoleRoot,
}: {
  callKernelMethod: CallKernelMethod;
  consoleRoot: KRef;
}): Promise<TaskSummary[]> =>
  (
    await sendMessage({
      callKernelMethod,
      target: consoleRoot,
      method: 'listTasks',
    })
  ).value as TaskSummary[];

/** A reader of a task's events, and the hold keeping it alive. */
export type TaskWatch = { reader: KRef; hold: KRef | undefined };

/**
 * Watch a task from its first event.
 *
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.consoleRoot - The console vat's root.
 * @param options.id - The task's id.
 * @returns The reader, and the hold to release once it is read.
 */
export const watchTask = async ({
  callKernelMethod,
  consoleRoot,
  id,
}: {
  callKernelMethod: CallKernelMethod;
  consoleRoot: KRef;
  id: number;
}): Promise<TaskWatch> => {
  const { value, kpid } = await sendMessage({
    callKernelMethod,
    target: consoleRoot,
    method: 'watch',
    args: [id, 0],
    keep: true,
  });
  return { reader: krefOf(value as SlotValue), hold: kpid };
};

/**
 * Stop a watch.
 *
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.watch - The watch.
 */
export const stopWatch = async ({
  callKernelMethod,
  watch,
}: {
  callKernelMethod: CallKernelMethod;
  watch: TaskWatch;
}): Promise<void> => {
  await sendMessage({
    callKernelMethod,
    target: watch.reader,
    method: 'return',
  });
};

/**
 * Act on a task through the console.
 *
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.consoleRoot - The console vat's root.
 * @param options.method - `send`, `answer`, `resume` or `close`.
 * @param options.args - Its arguments, the task's id first.
 */
export const callConsole = async ({
  callKernelMethod,
  consoleRoot,
  method,
  args,
}: {
  callKernelMethod: CallKernelMethod;
  consoleRoot: KRef;
  method: 'send' | 'answer' | 'resume' | 'close';
  args: Json[];
}): Promise<void> => {
  await sendMessage({ callKernelMethod, target: consoleRoot, method, args });
};
