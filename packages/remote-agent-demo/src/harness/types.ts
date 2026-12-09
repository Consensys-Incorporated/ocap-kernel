import type { ChatMessage } from '@consensys/kernel-language-model-service';

/** Whether an operation goes ahead, asks the user first, or is refused. */
export type Mode = 'on' | 'ask' | 'off';

/** What a task may do in one directory. */
export type DirectoryPermission = { read: Mode; write: Mode };

/** What a task may do in each directory, by its absolute path. */
export type Permissions = Record<string, DirectoryPermission>;

/** An operation on a file or directory that a permission governs. */
export type FileOperation = 'read' | 'write';

/**
 * What happens in a task, in order, as the extension shows it. The model's
 * thinking and reply stream in pieces: consecutive `thinking` or `reply`
 * events continue one another, until a `step-end`.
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
  | { type: 'approval-request'; id: string; op: FileOperation; path: string }
  | { type: 'approval'; id: string; approved: boolean }
  | { type: 'turn-end' }
  | { type: 'error'; message: string };

/** Report an event. */
export type Emit = (event: AgentEvent) => void;

/** A tool the model may call. */
export type AgentTool = {
  name: string;
  description: string;
  /** JSON schema properties of its arguments, all required. */
  parameters: Record<string, { type: 'string'; description: string }>;
  /**
   * Run the tool. Its text is the model's to read; a throw is reported to the
   * model as an error.
   *
   * @param args - The arguments the model gave.
   * @param call - The call being run.
   * @param call.toolCallId - Its id in the conversation.
   */
  run: (
    args: Record<string, unknown>,
    call: { toolCallId: string },
  ) => Promise<string>;
};

/**
 * Asks the user whether an operation may go ahead.
 *
 * @param request - The operation.
 * @param request.op - Read or write.
 * @param request.path - The path.
 * @param request.toolCallId - The tool call it is for.
 */
export type RequestApproval = (request: {
  op: FileOperation;
  path: string;
  toolCallId: string;
}) => Promise<boolean>;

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

/** An approval request still waiting for the user's answer. */
export type PendingApproval = {
  id: string;
  op: FileOperation;
  path: string;
  toolCallId: string;
};

/** A task as the harness keeps it, across restarts. */
export type TaskRecord = {
  id: number;
  /** The task's first message. */
  title: string;
  permissions: Permissions;
  /** The conversation with the model, from the system prompt on. */
  history: ChatMessage[];
  /** What has happened in it, with streamed pieces joined. */
  log: AgentEvent[];
  status: TaskStatus;
  pendingApproval: PendingApproval | null;
  /** How many approval requests it has made. */
  approvals: number;
};

/** A task, as the extension lists it. */
export type TaskSummary = {
  id: number;
  title: string;
  status: TaskStatus;
  pendingApproval: { id: string; op: FileOperation; path: string } | null;
};

/**
 * The fs capability's shape, as the harness uses it. Claimed here rather than
 * imported, so that this package needs no platform package to typecheck.
 */
export type FsExo = {
  readFile: (segments: string[], encoding: string) => Promise<string>;
  writeFile: (
    segments: string[],
    data: string,
    encoding: string,
  ) => Promise<void>;
  readdir: (segments: string[]) => Promise<{ name: string; kind: string }[]>;
};
