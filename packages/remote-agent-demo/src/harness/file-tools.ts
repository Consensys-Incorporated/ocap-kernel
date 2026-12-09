import type {
  AgentTool,
  FileOperation,
  FsExo,
  Mode,
  Permissions,
  RequestApproval,
} from './types.ts';

/** The most text a read hands the model. */
export const MAX_READ_CHARS = 20_000;

/**
 * A shared directory, with the fs capability narrowed to it. The narrowing is
 * an exo in the harness's own vat, so the tools call it directly.
 */
export type SharedDirectory = { path: string; fs: FsExo };

/**
 * @param path - An absolute path.
 * @returns Its segments.
 */
export const toSegments = (path: string): string[] =>
  path.split('/').filter((segment) => segment.length > 0);

/**
 * @param path - A path.
 * @param directory - A directory's path.
 * @returns Whether the path is the directory or under it.
 */
const isUnder = (path: string[], directory: string[]): boolean =>
  directory.length <= path.length &&
  directory.every((segment, index) => path[index] === segment);

/**
 * Describe the shared directories and what the task may do in each, for the
 * model.
 *
 * @param options - Options.
 * @param options.directories - The shared directories' paths.
 * @param options.permissions - What the task may do in each.
 * @returns The description.
 */
export const describeDirectories = ({
  directories,
  permissions,
}: {
  directories: string[];
  permissions: Permissions;
}): string =>
  directories
    .map((path) => {
      const { read, write } = permissions[path] ?? {
        read: 'off',
        write: 'off',
      };
      return `- ${path} (read: ${read}, write: ${write})`;
    })
    .join('\n');

/**
 * Make the tools that let the model list, read and write files in the shared
 * directories, as far as the task's permissions allow. Where a permission is
 * `ask`, each call waits for the user's answer.
 *
 * @param options - Options.
 * @param options.directories - The shared directories.
 * @param options.permissions - What the task may do in each.
 * @param options.requestApproval - Asks the user whether an operation may go
 * ahead.
 * @returns The tools.
 */
export const makeFileTools = ({
  directories,
  permissions,
  requestApproval,
}: {
  directories: SharedDirectory[];
  permissions: Permissions;
  requestApproval: RequestApproval;
}): AgentTool[] => {
  const pathArg = (args: Record<string, unknown>): string => {
    const { path } = args;
    if (typeof path !== 'string' || !path.startsWith('/')) {
      throw new Error('path must be an absolute path');
    }
    return path;
  };

  /**
   * Find the shared directory a path is in, and check that the task may
   * perform the operation there.
   *
   * @param op - The operation.
   * @param path - The path.
   * @param toolCallId - The tool call it is for.
   * @returns The directory's fs capability, and the path's segments.
   */
  const authorize = async (
    op: FileOperation,
    path: string,
    toolCallId: string,
  ): Promise<{ fs: FsExo; segments: string[] }> => {
    const segments = toSegments(path);
    const directory = directories.find((candidate) =>
      isUnder(segments, toSegments(candidate.path)),
    );
    if (directory === undefined) {
      throw new Error(
        `${path} is outside the shared directories: ${directories
          .map(({ path: shared }) => shared)
          .join(', ')}`,
      );
    }
    const mode: Mode = permissions[directory.path]?.[op] ?? 'off';
    if (mode === 'off') {
      throw new Error(`Not permitted to ${op} in ${directory.path}`);
    }
    if (mode === 'ask' && !(await requestApproval({ op, path, toolCallId }))) {
      throw new Error(`The user declined to let you ${op} ${path}`);
    }
    return { fs: directory.fs, segments };
  };

  return harden([
    {
      name: 'list_directory',
      description:
        'List the files and directories in a directory. Directories end with "/".',
      parameters: {
        path: { type: 'string', description: 'Absolute path of the directory' },
      },
      run: async (args, { toolCallId }) => {
        const path = pathArg(args);
        const { fs, segments } = await authorize('read', path, toolCallId);
        const entries = await fs.readdir(segments);
        if (entries.length === 0) {
          return '(empty)';
        }
        return entries
          .map(({ name, kind }) => (kind === 'directory' ? `${name}/` : name))
          .join('\n');
      },
    },
    {
      name: 'read_file',
      description: 'Read a text file.',
      parameters: {
        path: { type: 'string', description: 'Absolute path of the file' },
      },
      run: async (args, { toolCallId }) => {
        const path = pathArg(args);
        const { fs, segments } = await authorize('read', path, toolCallId);
        const text = await fs.readFile(segments, 'utf8');
        return text.length > MAX_READ_CHARS
          ? `${text.slice(0, MAX_READ_CHARS)}\n[truncated: ${text.length} characters in all]`
          : text;
      },
    },
    {
      name: 'write_file',
      description:
        'Write a text file, replacing it if it exists. Its directory must exist.',
      parameters: {
        path: { type: 'string', description: 'Absolute path of the file' },
        content: { type: 'string', description: 'The text to write' },
      },
      run: async (args, { toolCallId }) => {
        const path = pathArg(args);
        const { content } = args;
        if (typeof content !== 'string') {
          throw new Error('content must be a string');
        }
        const { fs, segments } = await authorize('write', path, toolCallId);
        await fs.writeFile(segments, content, 'utf8');
        return `Wrote ${content.length} characters to ${path}`;
      },
    },
  ]);
};
