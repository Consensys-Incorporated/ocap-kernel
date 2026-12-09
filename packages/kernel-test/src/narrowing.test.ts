import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import { waitUntilQuiescent } from '@consensys/kernel-utils';
import { kunser } from '@consensys/ocap-kernel';
import type { Kernel, KRef, VatConfig } from '@consensys/ocap-kernel';
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';

import { getBundleSpec, makeKernel, makeTestLogger } from './utils.ts';

const V1_ROOT = 'ko4' as KRef;

/**
 * Launch the narrowing vat.
 *
 * @param platformConfig - Platform capabilities to grant the vat, if any.
 * @param globals - Globals to grant the vat, if any.
 * @returns The running kernel.
 */
const launchNarrowingVat = async (
  platformConfig?: VatConfig['platformConfig'],
  globals?: VatConfig['globals'],
): Promise<Kernel> => {
  const { logger } = makeTestLogger();
  const database = await makeSQLKernelDatabase({});
  const kernel = await makeKernel(database, true, logger);
  const vat: VatConfig = {
    bundleSpec: getBundleSpec('narrowing-vat'),
    parameters: {},
    ...(platformConfig && { platformConfig }),
    ...(globals && { globals }),
  };
  await kernel.launchSubcluster({ bootstrap: 'main', vats: { main: vat } });
  await waitUntilQuiescent();
  return kernel;
};

/**
 * Invoke one of the vat's probes.
 *
 * @param kernel - The kernel to send through.
 * @param method - The probe to invoke.
 * @param args - The probe's arguments.
 * @returns `ok:<result>` or `rejected:<message>`, per the vat.
 */
const probe = async (
  kernel: Kernel,
  method: string,
  args: unknown[],
): Promise<unknown> => kunser(await kernel.queueMessage(V1_ROOT, method, args));

/**
 * Create a readable file two directories deep, so that a narrowing of the
 * directory holding it is strictly narrower than the configured root, and a
 * directory symlink inside the root leading out of it.
 *
 * @returns Absolute segment arrays for the tree, and the file's byte length.
 */
const makeTempTree = async (): Promise<{
  root: string[];
  inner: string[];
  file: string[];
  sibling: string[];
  throughLink: string[];
  size: number;
}> => {
  const contents = 'narrowed-fs\n';
  // `realpath` because the capability refuses a path through a symlink, and
  // the temporary directory is under one on macOS.
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'narrowing-')));
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'outside-')));
  await writeFile(join(outside, 'secret.txt'), contents);
  await mkdir(join(dir, 'inner'));
  await writeFile(join(dir, 'inner', 'hello.txt'), contents);
  await writeFile(join(dir, 'sibling.txt'), contents);
  await symlink(outside, join(dir, 'inner', 'link'));
  const root = dir.split(sep).filter(Boolean);
  return {
    root,
    inner: [...root, 'inner'],
    file: [...root, 'inner', 'hello.txt'],
    sibling: [...root, 'sibling.txt'],
    throughLink: [...root, 'inner', 'link', 'secret.txt'],
    size: contents.length,
  };
};

/**
 * Serve two resources and a redirect on localhost until the current test ends.
 *
 * @returns The options that address the server.
 */
const serveLocally = async (): Promise<{ protocol: 'http'; port: number }> => {
  const server = createServer((request, response) => {
    if (request.url === '/redirect') {
      response.writeHead(302, { location: '/inner/hello' }).end();
      return;
    }
    const body = { '/inner/hello': 'hello', '/sibling': 'sibling' }[
      request.url ?? ''
    ];
    response.writeHead(body ? 200 : 404).end(body ?? '');
  });
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  onTestFinished(() => {
    server.close();
  });
  return { protocol: 'http', port: (server.address() as AddressInfo).port };
};

const localHttp = { http: { allow: [{ host: 'localhost' }] } };

describe('narrowing', () => {
  it('narrows a vat-local exo', async () => {
    const kernel = await launchNarrowingVat();
    expect(
      await probe(kernel, 'probeNarrowed', ['read', ['srv', 'data', 'x']]),
    ).toBe('ok:read:srv/data/x');
  });

  it('rejects a call outside the narrowing', async () => {
    const kernel = await launchNarrowingVat();
    expect(
      await probe(kernel, 'probeNarrowed', ['read', ['etc', 'passwd']]),
    ).toMatch(/^rejected:.*\bread\b/u);
  });

  it('drops methods absent from the delta', async () => {
    const kernel = await launchNarrowingVat();
    expect(
      await probe(kernel, 'probeNarrowed', ['stat', ['srv', 'data', 'x']]),
    ).toMatch(/^rejected:.*\bstat\b/u);
  });

  it('joins two narrowings of a common base', async () => {
    const kernel = await launchNarrowingVat();
    expect(await probe(kernel, 'probeJoined', [['srv', 'logs', 'y']])).toBe(
      'ok:read:srv/logs/y',
    );
  });

  it.each([
    { from: ['srv', 'data', 'x'], to: ['srv', 'data', 'y'] },
    { from: ['srv', 'logs', 'x'], to: ['srv', 'logs', 'y'] },
  ])(
    'joins multi-argument narrowings: copy($from, $to)',
    async ({ from, to }) => {
      const kernel = await launchNarrowingVat();
      expect(await probe(kernel, 'probeJoinedCopy', [from, to])).toBe(
        `ok:copy:${from.join('/')}->${to.join('/')}`,
      );
    },
  );

  it('rejects a call combining the arguments of two joined narrowings', async () => {
    const kernel = await launchNarrowingVat();
    expect(
      await probe(kernel, 'probeJoinedCopy', [
        ['srv', 'data', 'x'],
        ['srv', 'logs', 'y'],
      ]),
    ).toMatch(/^rejected:.*\bcopy\b/u);
  });

  it.each([
    {
      scenario: 'admits a call within one operand',
      to: ['srv', 'logs', 'y'],
      from: ['srv', 'logs', 'x'],
      expected: /^ok:copy:srv\/logs\/x->srv\/logs\/y$/u,
    },
    {
      scenario: 'rejects a call the narrowing excludes',
      from: ['srv', 'logs', 'x'],
      to: ['srv', 'logs', 'secret'],
      expected: /^rejected:.*\bcopy\b/u,
    },
    {
      scenario: 'rejects the cross-combination',
      from: ['srv', 'data', 'x'],
      to: ['srv', 'logs', 'y'],
      expected: /^rejected:.*\bcopy\b/u,
    },
  ])('narrows a join: $scenario', async ({ from, to, expected }) => {
    const kernel = await launchNarrowingVat();
    expect(await probe(kernel, 'probeNarrowedJoin', [from, to])).toMatch(
      expected,
    );
  });

  it('flattens a narrowed join onto the original base', async () => {
    const kernel = await launchNarrowingVat();
    expect(
      await probe(kernel, 'probeNarrowedJoinWithBase', [
        ['srv', 'data', 'x'],
        ['srv', 'logs', 'secret'],
      ]),
    ).toBe('ok:copy:srv/data/x->srv/logs/secret');
  });

  it.each([
    { segments: ['srv', 'data', 'x'], expected: /^ok:read:srv\/data\/x$/u },
    { segments: ['srv', 'logs', 'y'], expected: /^ok:read:srv\/logs\/y$/u },
    { segments: ['srv', 'data', 'secret'], expected: /^rejected:.*\bread\b/u },
  ])(
    'flattens and joins narrowings given as promises: read($segments)',
    async ({ segments, expected }) => {
      const kernel = await launchNarrowingVat();
      expect(await probe(kernel, 'probeNarrowedPromise', [segments])).toMatch(
        expected,
      );
    },
  );

  it('narrows a default-guarded exo', async () => {
    const kernel = await launchNarrowingVat();
    expect(
      await probe(kernel, 'probeDefaultGuarded', [['srv', 'data', 'x']]),
    ).toBe('ok:loose:srv/data/x');
  });

  it('receives fs as an exo', async () => {
    const { root, file, size } = await makeTempTree();
    const kernel = await launchNarrowingVat({
      fs: { root, methods: ['readFile'] },
    });
    expect(await probe(kernel, 'probeFs', [file])).toBe(`ok:${size}`);
  });

  it('scopes fs by config', async () => {
    const { root, file, size } = await makeTempTree();
    const kernel = await launchNarrowingVat({
      fs: { root, methods: ['readFile'] },
    });
    expect(await probe(kernel, 'probeFs', [file])).toBe(`ok:${size}`);
    expect(await probe(kernel, 'probeFs', [['etc', 'passwd']])).toMatch(
      /^rejected:/u,
    );
  });

  it('scopes fs writes and listings by config', async () => {
    const { root, inner } = await makeTempTree();
    const kernel = await launchNarrowingVat({
      fs: { root, methods: ['readFile', 'writeFile', 'readdir'] },
    });
    expect({
      write: await probe(kernel, 'probeFsWrite', [
        [...inner, 'new.txt'],
        'written',
      ]),
      writeOutside: await probe(kernel, 'probeFsWrite', [
        ['tmp', 'escaped.txt'],
        'written',
      ]),
      list: await probe(kernel, 'probeFsList', [inner]),
      listOutside: await probe(kernel, 'probeFsList', [['etc']]),
    }).toStrictEqual({
      write: 'ok:written',
      writeOutside: expect.stringMatching(/^rejected:/u),
      list: 'ok:hello.txt:file,link:other,new.txt:file',
      listOutside: expect.stringMatching(/^rejected:/u),
    });
  });

  it('drops writes from an fs configured to read', async () => {
    const { inner } = await makeTempTree();
    const kernel = await launchNarrowingVat({
      fs: { root: inner, methods: ['readFile'] },
    });
    expect(
      await probe(kernel, 'probeFsWrite', [[...inner, 'new.txt'], 'written']),
    ).toMatch(/^rejected:/u);
  });

  // `pathUnder` matches the root's positions and cannot see inside a segment,
  // so this satisfies the config's pattern and is refused by the capability's
  // own well-formedness check, which the narrowing inherits by forwarding.
  it('rejects a separator inside a segment the config pattern admits', async () => {
    const { root } = await makeTempTree();
    const kernel = await launchNarrowingVat({
      fs: { root, methods: ['readFile'] },
    });
    expect(
      await probe(kernel, 'probeFs', [[...root, 'x/../../etc/passwd']]),
    ).toMatch(/^rejected:.*invalid segment/u);
  });

  it('narrows the config-scoped fs further', async () => {
    const { root, inner, file, sibling, size } = await makeTempTree();
    const kernel = await launchNarrowingVat({
      fs: { root, methods: ['readFile'] },
    });
    expect(await probe(kernel, 'probeFsNarrowed', [inner, file])).toBe(
      `ok:${size}`,
    );
    expect(await probe(kernel, 'probeFsNarrowed', [inner, sibling])).toMatch(
      /^rejected:/u,
    );
  });

  it('rejects a path through a directory symlink inside the root', async () => {
    const { root, throughLink } = await makeTempTree();
    const kernel = await launchNarrowingVat({
      fs: { root, methods: ['readFile'] },
    });
    expect(await probe(kernel, 'probeFs', [throughLink])).toMatch(
      /^rejected:.*not canonical/u,
    );
  });

  it('rejects a path through a directory symlink inside a narrowing', async () => {
    const { root, inner, throughLink } = await makeTempTree();
    const kernel = await launchNarrowingVat({
      fs: { root, methods: ['readFile'] },
    });
    expect(
      await probe(kernel, 'probeFsNarrowed', [inner, throughLink]),
    ).toMatch(/^rejected:.*not canonical/u);
  });

  it('receives http as an exo', async () => {
    const options = await serveLocally();
    const kernel = await launchNarrowingVat(localHttp);
    expect(
      await probe(kernel, 'probeHttp', [
        ['localhost'],
        ['inner', 'hello'],
        options,
      ]),
    ).toBe('ok:200:hello');
  });

  it('scopes http by config', async () => {
    const options = await serveLocally();
    const kernel = await launchNarrowingVat(localHttp);
    expect(
      await probe(kernel, 'probeHttp', [['com', 'example'], [], options]),
    ).toMatch(/^rejected:In "request" method of \(Http\)/u);
  });

  it.each([
    { name: 'a listed port', rule: { protocol: 'http' }, listPort: true },
    { name: 'default ports only', rule: { ports: [] }, listPort: false },
    { name: 'https only', rule: { protocol: 'https' }, listPort: false },
    {
      name: 'methods without GET',
      rule: { methods: ['POST'] },
      listPort: false,
    },
  ] as {
    name: string;
    rule: { protocol?: 'http' | 'https'; ports?: number[]; methods?: string[] };
    listPort: boolean;
  }[])('scopes http by a rule with $name', async ({ name, rule, listPort }) => {
    const options = await serveLocally();
    const kernel = await launchNarrowingVat({
      http: {
        allow: [
          {
            host: 'localhost',
            ...rule,
            ...(listPort && { ports: [options.port] }),
          },
        ],
      },
    });
    const outcome = await probe(kernel, 'probeHttp', [
      ['localhost'],
      ['inner', 'hello'],
      options,
    ]);
    expect(outcome).toMatch(
      name === 'a listed port'
        ? /^ok:200:hello$/u
        : /^rejected:In "request" method of \(Http\)/u,
    );
  });

  it.each([
    { path: ['inner', 'hello'], outcome: /^ok:200:hello$/u },
    { path: ['other'], outcome: /^rejected:In "request" method of \(Http\)/u },
  ])(
    "pairs each rule's host with its own path: $path",
    async ({ path, outcome }) => {
      const options = await serveLocally();
      const kernel = await launchNarrowingVat({
        http: {
          allow: [
            { host: 'localhost', path: 'inner' },
            { host: 'example.com', path: 'other' },
          ],
        },
      });
      expect(
        await probe(kernel, 'probeHttp', [['localhost'], path, options]),
      ).toMatch(outcome);
    },
  );

  it('rejects a dot inside a label the config pattern admits', async () => {
    const options = await serveLocally();
    const kernel = await launchNarrowingVat(localHttp);
    expect(
      await probe(kernel, 'probeHttp', [
        ['localhost', 'evil.test'],
        [],
        options,
      ]),
    ).toMatch(/^rejected:.*invalid label/u);
  });

  it('returns a redirect rather than following it', async () => {
    const options = await serveLocally();
    const kernel = await launchNarrowingVat(localHttp);
    expect(
      await probe(kernel, 'probeHttp', [['localhost'], ['redirect'], options]),
    ).toBe('ok:302:');
  });

  it('narrows the config-scoped http further by path', async () => {
    const options = await serveLocally();
    const kernel = await launchNarrowingVat(localHttp);
    expect(
      await probe(kernel, 'probeHttpNarrowed', [
        ['inner'],
        ['inner', 'hello'],
        options,
      ]),
    ).toBe('ok:200:hello');
    expect(
      await probe(kernel, 'probeHttpNarrowed', [
        ['inner'],
        ['sibling'],
        options,
      ]),
    ).toMatch(/^rejected:/u);
  });

  it.each([
    ['follows a redirect through makeFetch', [], 'ok:200:true:hello'],
    [
      'checks each redirect hop against the narrowing',
      ['redirect'],
      /^rejected:In "request" method of \(ScopedHttp\)/u,
    ],
  ])('%s', async (_, prefix, expected) => {
    const { port } = await serveLocally();
    const kernel = await launchNarrowingVat(localHttp, [
      'URL',
      'Request',
      'Headers',
      'Response',
    ]);
    const result = await probe(kernel, 'probeAdaptedFetch', [
      `http://localhost:${port}/redirect`,
      prefix,
    ]);
    expect(result).toMatch(expected);
  });
});
