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
   */
  run: (args: Record<string, unknown>) => Promise<string>;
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
