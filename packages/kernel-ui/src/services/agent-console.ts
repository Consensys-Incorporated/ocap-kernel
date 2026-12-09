import { krefOf } from '@consensys/ocap-kernel';
import type { ClusterConfig, KRef, SlotValue } from '@consensys/ocap-kernel';
import type { Json } from '@metamask/utils';

import { releaseResult, sendMessage } from './kernel-messages.ts';
import type { CallKernelMethod } from './stream.ts';

/** Whether an operation goes ahead, asks the user first, or is refused. */
export type Mode = 'on' | 'ask' | 'off';

/** What a task may do in each shared directory, by its path. */
export type Permissions = Record<string, { read: Mode; write: Mode }>;

/** What happens in a task, as the harness reports it. */
export type AgentEvent =
  | { type: 'user'; text: string }
  | { type: 'assistant'; text: string }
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

/** A store for what the panel remembers across restarts. */
export type PanelStorage = Pick<Storage, 'getItem' | 'setItem'>;

const CONSOLE_KEY = 'ocap.agentConsole.console';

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

/** A started task, with the holds that keep it and its events alive. */
export type StartedTask = { task: KRef; events: KRef; holds: KRef[] };

/**
 * Start a task, and get its events reader.
 *
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.consoleRoot - The console vat's root.
 * @param options.message - The user's first message.
 * @param options.permissions - What the task may do in each directory.
 * @returns The task.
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
}): Promise<StartedTask> => {
  const started = await sendMessage({
    callKernelMethod,
    target: consoleRoot,
    method: 'startTask',
    args: [{ message, permissions } as Json],
    keep: true,
  });
  const task = krefOf(started.value as SlotValue);
  const reader = await sendMessage({
    callKernelMethod,
    target: task,
    method: 'events',
    keep: true,
  });
  return {
    task,
    events: krefOf(reader.value as SlotValue),
    holds: [started.kpid, reader.kpid].filter(
      (kpid): kpid is KRef => kpid !== undefined,
    ),
  };
};

/**
 * Call a method of a task.
 *
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.task - The task.
 * @param options.method - `send`, `answer` or `close`.
 * @param options.args - Its arguments.
 */
export const callTask = async ({
  callKernelMethod,
  task,
  method,
  args = [],
}: {
  callKernelMethod: CallKernelMethod;
  task: KRef;
  method: 'send' | 'answer' | 'close';
  args?: Json[];
}): Promise<void> => {
  await sendMessage({ callKernelMethod, target: task, method, args });
};

/**
 * Release the holds that keep a task alive.
 *
 * @param options - Options.
 * @param options.callKernelMethod - Calls the kernel's RPC.
 * @param options.holds - The task's holds.
 */
export const releaseTask = async ({
  callKernelMethod,
  holds,
}: {
  callKernelMethod: CallKernelMethod;
  holds: KRef[];
}): Promise<void> => {
  for (const kpid of holds) {
    await releaseResult({ callKernelMethod, kpid });
  }
};
