import { E } from '@endo/eventual-send';
import { makeExo } from '@endo/exo';
import { M } from '@endo/patterns';
import { makeFetch } from '@consensys/kernel-platforms';
import type { HttpMethods, HttpOptions } from '@consensys/kernel-platforms';
import { join, narrow, pathUnder } from '@consensys/kernel-utils';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';

/**
 * `stat` is named here although the delta drops it, so that a probe can try to
 * call it.
 */
type Store = {
  read: (segments: string[]) => Promise<string>;
  stat: (segments: string[]) => Promise<string>;
  copy: (from: string[], to: string[]) => Promise<string>;
};

/**
 * The fs endowment's shape, claimed here rather than imported from
 * `@consensys/kernel-platforms` so that this file typechecks independently of it.
 *
 * The encoding is required: `readFile` without one resolves a `Buffer`, and no
 * typed array is Passable, so the result could not cross the exo boundary.
 */
type FsExo = {
  readFile: (segments: string[], encoding: string) => Promise<string>;
  writeFile: (
    segments: string[],
    data: string,
    encoding: string,
  ) => Promise<void>;
  readdir: (segments: string[]) => Promise<{ name: string; kind: string }[]>;
};

declare const fs: object;
declare const http: HttpMethods;

/**
 * Report an invocation's outcome, so a caller can tell a refusal from a result
 * without matching on a rejection.
 *
 * @param call - The invocation to attempt.
 * @returns `ok:<result>`, or `rejected:<message>`.
 */
const probe = async (call: () => Promise<unknown>): Promise<string> => {
  try {
    return `ok:${String(await call())}`;
  } catch (error) {
    return `rejected:${(error as Error).message}`;
  }
};

/**
 * Build function for a vat that narrows capabilities — ones it builds itself,
 * and the `fs` and `http` platform endowments.
 *
 * @returns The root object for the new vat.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject() {
  const base = makeExo(
    'Store',
    M.interface('Store', {
      read: M.call(M.arrayOf(M.string())).returns(M.string()),
      stat: M.call(M.arrayOf(M.string())).returns(M.string()),
      copy: M.call(M.arrayOf(M.string()), M.arrayOf(M.string())).returns(
        M.string(),
      ),
    }),
    {
      read: (segments: string[]) => `read:${segments.join('/')}`,
      stat: (segments: string[]) => `stat:${segments.join('/')}`,
      copy: (from: string[], to: string[]) =>
        `copy:${from.join('/')}->${to.join('/')}`,
    },
  );

  const looseBase = makeDefaultExo('LooseStore', {
    read: (segments: string[]) => `loose:${segments.join('/')}`,
  });

  const underData = { read: [pathUnder(['srv', 'data'])] };

  /**
   * Join a narrowing that copies within `srv/data` with one that copies within
   * `srv/logs`.
   *
   * @returns The join.
   */
  const joinCopies = async (): Promise<Store> => {
    const within = async (name: string, prefix: string[]): Promise<Store> =>
      narrow<Store>({
        name,
        base,
        delta: { copy: [pathUnder(prefix), pathUnder(prefix)] },
      });
    return join<Store>({
      name: 'DataOrLogCopier',
      refs: [
        await within('DataCopier', ['srv', 'data']),
        await within('LogCopier', ['srv', 'logs']),
      ],
    });
  };

  /**
   * Narrow the join of copiers so that no destination segment is `secret`.
   *
   * @returns The narrowed join.
   */
  const narrowJoinedCopies = async (): Promise<Store> =>
    narrow<Store>({
      name: 'DataOrLogCopierNoSecrets',
      base: await joinCopies(),
      delta: {
        copy: [undefined, M.arrayOf(M.not(M.eq('secret')))],
      },
    });

  return makeDefaultExo('root', {
    bootstrap: () => 'narrowing-vat',

    probeNarrowed: async (method: 'read' | 'stat', segments: string[]) => {
      const scoped = await narrow<Store>({
        name: 'DataStore',
        base,
        delta: underData,
      });
      return probe(async () => E(scoped)[method](segments));
    },

    probeJoined: async (segments: string[]) => {
      const data = await narrow<Store>({
        name: 'DataStore',
        base,
        delta: underData,
      });
      const logs = await narrow<Store>({
        name: 'LogStore',
        base,
        delta: { read: [pathUnder(['srv', 'logs'])] },
      });
      const both = await join<Store>({
        name: 'DataAndLogStore',
        refs: [data, logs],
      });
      return probe(async () => E(both).read(segments));
    },

    probeJoinedCopy: async (from: string[], to: string[]) => {
      const both = await joinCopies();
      return probe(async () => E(both).copy(from, to));
    },

    probeNarrowedJoin: async (from: string[], to: string[]) => {
      const narrowed = await narrowJoinedCopies();
      return probe(async () => E(narrowed).copy(from, to));
    },

    // Joining with `base` succeeds only if the narrowed join's record names
    // `base` itself rather than the join it narrowed, and `base` then absorbs.
    probeNarrowedJoinWithBase: async (from: string[], to: string[]) => {
      const flattened = await join<Store>({
        name: 'Flattened',
        refs: [await narrowJoinedCopies(), base],
      });
      return probe(async () => E(flattened).copy(from, to));
    },

    probeNarrowedPromise: async (segments: string[]) => {
      const data = await narrow<Store>({
        name: 'DataStore',
        base,
        delta: underData,
      });
      const narrowed = await narrow<Store>({
        name: 'DataStoreX',
        base: Promise.resolve(data),
        delta: {
          read: [M.splitArray([], [], M.arrayOf(M.not(M.eq('secret'))))],
        },
      });
      const logs = await narrow<Store>({
        name: 'LogStore',
        base,
        delta: { read: [pathUnder(['srv', 'logs'])] },
      });
      const both = await join<Store>({
        name: 'Joined',
        refs: [Promise.resolve(narrowed), logs],
      });
      return probe(async () => E(both).read(segments));
    },

    probeDefaultGuarded: async (segments: string[]) => {
      const scoped = await narrow<Store>({
        name: 'LooseDataStore',
        base: looseBase,
        delta: underData,
      });
      return probe(async () => E(scoped).read(segments));
    },

    probeFs: async (segments: string[]) =>
      probe(
        async () => (await E(fs as FsExo).readFile(segments, 'utf8')).length,
      ),

    probeFsWrite: async (segments: string[], data: string) =>
      probe(async () => {
        await E(fs as FsExo).writeFile(segments, data, 'utf8');
        return E(fs as FsExo).readFile(segments, 'utf8');
      }),

    probeFsList: async (segments: string[]) =>
      probe(async () =>
        (await E(fs as FsExo).readdir(segments))
          .map(({ name, kind }) => `${name}:${kind}`)
          .join(','),
      ),

    probeHttp: async (host: string[], path: string[], options: HttpOptions) =>
      probe(async () => {
        const { status, body } = await E(http).request(host, path, options);
        return `${status}:${body}`;
      }),

    probeHttpNarrowed: async (
      prefix: string[],
      path: string[],
      options: HttpOptions,
    ) => {
      const scoped = await narrow<HttpMethods>({
        name: 'ScopedHttp',
        base: http,
        delta: { request: [undefined, pathUnder(prefix)] },
      });
      return probe(async () => {
        const { status, body } = await E(scoped).request(
          ['localhost'],
          path,
          options,
        );
        return `${status}:${body}`;
      });
    },

    // `prefix` narrows `http` by path before `makeFetch` wraps it, so a
    // redirect out of the prefix shows the adapter's hops pass the narrowing.
    probeAdaptedFetch: async (url: string, prefix: string[]) => {
      const scoped = await narrow<HttpMethods>({
        name: 'ScopedHttp',
        base: http,
        delta: { request: [undefined, pathUnder(prefix)] },
      });
      return probe(async () => {
        const response = await makeFetch(scoped)(url);
        return `${response.status}:${response.redirected}:${await response.text()}`;
      });
    },

    probeFsNarrowed: async (prefix: string[], segments: string[]) => {
      const scoped = await narrow<FsExo>({
        name: 'ScopedFs',
        base: fs,
        delta: { readFile: [pathUnder(prefix)] },
      });
      return probe(
        async () => (await E(scoped).readFile(segments, 'utf8')).length,
      );
    },
  });
}
