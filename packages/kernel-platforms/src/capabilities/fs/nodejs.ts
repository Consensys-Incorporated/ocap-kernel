import { constants } from 'node:fs';
import fs from 'node:fs/promises';

import { makeFsSpecification } from './shared.ts';
import type { FsSpecification } from './shared.ts';
import type {
  DirEntry,
  FsConfigStruct,
  PathSegments,
  SegmentsCaveat,
} from './types.ts';

/**
 * Joins absolute segments into a Node.js path.
 *
 * @param segments - The segments to join
 * @returns The corresponding absolute path
 */
export const toPath = (segments: PathSegments): string =>
  `/${segments.join('/')}`;

/**
 * Asserts that the path is its own `realpath`.
 *
 * A symlink at any position, or on a case-insensitive filesystem a segment
 * differing in case from the entry it names, would let a path satisfy a
 * prefix pattern while naming something outside it. The base cannot see which
 * prefix a holder was narrowed to, so it refuses every alias rather than only
 * those leaving the configured root.
 *
 * @param path - The absolute path to check
 */
export const assertCanonical = async (path: string): Promise<void> => {
  const real = await fs.realpath(path);
  if (real !== path) {
    throw new Error(`Path is not canonical: ${path} resolves to ${real}`);
  }
};

/**
 * Node.js caveat refusing any path that is not canonical.
 *
 * @returns A caveat function that validates segments against aliasing
 */
export const makeCanonicalPathCaveat = (): SegmentsCaveat =>
  harden(async (segments: PathSegments) => assertCanonical(toPath(segments)));

/**
 * Node.js caveat on a path being written: the file may not exist yet, so its
 * parent directory must be canonical instead. The write itself refuses a file
 * that is a symlink.
 *
 * @returns A caveat function that validates segments against aliasing
 */
export const makeCanonicalParentCaveat = (): SegmentsCaveat =>
  harden(async (segments: PathSegments) => {
    if (segments.length === 0) {
      throw new Error('Cannot write the root directory');
    }
    await assertCanonical(toPath(segments.slice(0, -1)));
  });

/**
 * Asserts that a handle is on the file a path names.
 *
 * @param handle - The open handle.
 * @param path - The path it was opened at.
 * @returns The handle's stats.
 */
const assertOpenedAt = async (
  handle: fs.FileHandle,
  path: string,
): Promise<Awaited<ReturnType<fs.FileHandle['stat']>>> => {
  await assertCanonical(path);
  const [opened, named] = await Promise.all([handle.stat(), fs.stat(path)]);
  if (opened.dev !== named.dev || opened.ino !== named.ino) {
    throw new Error(`Path changed while it was opened: ${path}`);
  }
  return opened;
};

/**
 * Reads a file, refusing one reached through an alias at the time it is opened.
 *
 * The caveat has already run, but a component could be swapped for a symlink
 * between it and the open. So the path is checked again after opening, and
 * must still name the opened file: a swap either side of the open leaves the
 * handle on a file the path no longer names.
 *
 * @param path - The absolute path to read
 * @param encoding - The encoding to decode the contents with
 * @returns The file's contents
 */
export const readFile = async (
  path: string,
  encoding: BufferEncoding,
): Promise<string> => {
  // oxlint-disable-next-line no-bitwise -- open flags are a bitmask
  const handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    await assertOpenedAt(handle, path);
    return await handle.readFile({ encoding });
  } finally {
    await handle.close();
  }
};

/**
 * Writes a file, creating it if need be, and refusing one reached through an
 * alias at the time it is opened.
 *
 * The file is opened without truncating, and emptied only once the path is
 * known to name it: a swap that redirected the open would otherwise truncate
 * the file it was redirected to. Such a swap can still leave an empty file
 * where it led, if none was there.
 *
 * @param path - The absolute path to write
 * @param data - The contents to write
 * @param encoding - The encoding to encode the contents with
 */
export const writeFile = async (
  path: string,
  data: string,
  encoding: BufferEncoding,
): Promise<void> => {
  const handle = await fs.open(
    path,
    // oxlint-disable-next-line no-bitwise -- open flags are a bitmask
    constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW,
    0o644,
  );
  try {
    const opened = await assertOpenedAt(handle, path);
    if (!opened.isFile()) {
      throw new Error(`Not a file: ${path}`);
    }
    await handle.truncate(0);
    await handle.writeFile(data, { encoding });
  } finally {
    await handle.close();
  }
};

/**
 * Lists a directory, refusing one reached through an alias by the time it is
 * read.
 *
 * @param path - The absolute path of the directory
 * @returns Its entries, by name
 */
export const readdir = async (path: string): Promise<DirEntry[]> => {
  const entries = await fs.readdir(path, { withFileTypes: true });
  await assertCanonical(path);
  const kindOf = (entry: (typeof entries)[number]): DirEntry['kind'] => {
    if (entry.isDirectory()) {
      return 'directory';
    }
    return entry.isFile() ? 'file' : 'other';
  };
  return harden(
    entries
      .map((entry) => ({ name: entry.name, kind: kindOf(entry) }))
      .sort((a, b) => (a.name < b.name ? -1 : 1)),
  );
};

const specification: FsSpecification = makeFsSpecification({
  makeReadFile: () => readFile as typeof fs.readFile,
  makeAccess: () => fs.access,
  makeWriteFile: () => writeFile,
  makeReaddir: () => readdir,
  makePathCaveat: makeCanonicalPathCaveat,
  makeWritePathCaveat: makeCanonicalParentCaveat,
  toPath,
});

export const configStruct: FsConfigStruct = specification.configStruct;
export const { capabilityFactory } = specification;
