import { describe, it, expect, vi } from 'vitest';

import {
  MAX_READ_CHARS,
  describeDirectories,
  makeFileTools,
  toSegments,
} from './file-tools.ts';
import type { FsExo, Mode, Permissions } from './types.ts';

/**
 * @returns An fs whose files live in a map, by path.
 */
const makeFs = () => {
  const files = new Map<string, string>([['/a/notes.txt', 'hello']]);
  const fs: FsExo = {
    readFile: vi.fn(async (segments: string[]) => {
      const text = files.get(`/${segments.join('/')}`);
      if (text === undefined) {
        throw new Error('ENOENT');
      }
      return text;
    }),
    writeFile: vi.fn(async (segments: string[], data: string) => {
      files.set(`/${segments.join('/')}`, data);
    }),
    readdir: vi.fn(async () => [
      { name: 'notes.txt', kind: 'file' },
      { name: 'sub', kind: 'directory' },
    ]),
  };
  return { fs, files };
};

/**
 * @param options - Options.
 * @param options.read - The read mode on `/a`.
 * @param options.write - The write mode on `/a`.
 * @param options.approve - The user's answer to each request.
 * @returns The tools by name, the fs, and the approval requests made.
 */
const setUp = ({
  read = 'on',
  write = 'on',
  approve = true,
}: { read?: Mode; write?: Mode; approve?: boolean } = {}) => {
  const { fs, files } = makeFs();
  const permissions: Permissions = { '/a': { read, write } };
  const requestApproval = vi.fn(async () => approve);
  const tools = makeFileTools({
    directories: [
      { path: '/a', fs },
      { path: '/b', fs },
    ],
    permissions,
    requestApproval,
  });
  const run = async (name: string, args: Record<string, unknown>) =>
    tools.find((tool) => tool.name === name)?.run(args, { toolCallId: 'c1' });
  return { run, files, requestApproval };
};

describe('toSegments', () => {
  it('splits an absolute path', () => {
    expect(toSegments('/srv/data/')).toStrictEqual(['srv', 'data']);
  });
});

describe('describeDirectories', () => {
  it('lists each directory with its modes, off where unset', () => {
    expect(
      describeDirectories({
        directories: ['/a', '/b'],
        permissions: { '/a': { read: 'on', write: 'ask' } },
      }),
    ).toBe('- /a (read: on, write: ask)\n- /b (read: off, write: off)');
  });
});

describe('makeFileTools', () => {
  it('lists a directory, marking subdirectories', async () => {
    const { run } = setUp();

    expect(await run('list_directory', { path: '/a' })).toBe('notes.txt\nsub/');
  });

  it('reads a file', async () => {
    const { run } = setUp();

    expect(await run('read_file', { path: '/a/notes.txt' })).toBe('hello');
  });

  it('truncates a long read', async () => {
    const { run, files } = setUp();
    files.set('/a/long.txt', 'x'.repeat(MAX_READ_CHARS + 5));

    expect(await run('read_file', { path: '/a/long.txt' })).toBe(
      `${'x'.repeat(MAX_READ_CHARS)}\n[truncated: ${MAX_READ_CHARS + 5} characters in all]`,
    );
  });

  it('writes a file', async () => {
    const { run, files } = setUp();

    expect(
      await run('write_file', { path: '/a/new.txt', content: 'written' }),
    ).toBe('Wrote 7 characters to /a/new.txt');
    expect(files.get('/a/new.txt')).toBe('written');
  });

  it.each([
    { name: 'read_file', args: { path: '/a/notes.txt' }, read: 'off' as const },
    {
      name: 'write_file',
      args: { path: '/a/x.txt', content: '' },
      write: 'off' as const,
    },
  ])(
    'refuses $name where its mode is off',
    async ({ name, args, ...modes }) => {
      const { run, requestApproval } = setUp(modes);

      await expect(run(name, args)).rejects.toThrow(
        /Not permitted to (read|write) in \/a/u,
      );
      expect(requestApproval).not.toHaveBeenCalled();
    },
  );

  it('refuses a directory whose permissions were not given', async () => {
    const { run } = setUp();

    await expect(run('read_file', { path: '/b/x.txt' })).rejects.toThrow(
      'Not permitted to read in /b',
    );
  });

  it('refuses a path outside the shared directories', async () => {
    const { run } = setUp();

    await expect(run('read_file', { path: '/etc/passwd' })).rejects.toThrow(
      '/etc/passwd is outside the shared directories: /a, /b',
    );
  });

  it('refuses a directory whose name only starts like a shared one', async () => {
    const { run } = setUp();

    await expect(run('read_file', { path: '/ab/x.txt' })).rejects.toThrow(
      'is outside the shared directories',
    );
  });

  it('refuses a relative path', async () => {
    const { run } = setUp();

    await expect(run('read_file', { path: 'notes.txt' })).rejects.toThrow(
      'path must be an absolute path',
    );
  });

  it('asks before an operation whose mode is ask, and goes ahead if approved', async () => {
    const { run, files, requestApproval } = setUp({ write: 'ask' });

    await run('write_file', { path: '/a/new.txt', content: 'ok' });

    expect({
      requests: requestApproval.mock.calls,
      written: files.get('/a/new.txt'),
    }).toStrictEqual({
      requests: [[{ op: 'write', path: '/a/new.txt', toolCallId: 'c1' }]],
      written: 'ok',
    });
  });

  it('refuses an operation the user declines', async () => {
    const { run, files } = setUp({ write: 'ask', approve: false });

    await expect(
      run('write_file', { path: '/a/new.txt', content: 'no' }),
    ).rejects.toThrow('The user declined to let you write /a/new.txt');
    expect(files.has('/a/new.txt')).toBe(false);
  });
});
