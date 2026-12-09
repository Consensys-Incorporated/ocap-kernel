import { kser, kslot } from '@consensys/ocap-kernel';
import type { ClusterConfig, KRef } from '@consensys/ocap-kernel';
import { describe, it, expect, vi } from 'vitest';

import {
  connect,
  ensureConsole,
  readStored,
  releaseTask,
  startTask,
  writeStored,
} from './agent-console.ts';
import type { PanelStorage } from './agent-console.ts';
import type { CallKernelMethod } from './stream.ts';

const config: ClusterConfig = {
  bootstrap: 'console',
  vats: { console: { bundleSpec: 'console-vat.bundle' } },
};

const makeStorage = (entries: Record<string, string> = {}): PanelStorage => {
  const store = new Map(Object.entries(entries));
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
};

/**
 * @param results - What each queueMessage returns, by method.
 * @param subclusters - The kernel's subclusters' ids.
 * @returns An RPC caller answering so, and the calls it took.
 */
const makeKernel = (
  results: Record<string, unknown> = {},
  subclusters: string[] = [],
) => {
  const calls: unknown[] = [];
  let kpids = 0;
  const callKernelMethod = vi.fn(
    async ({ method, params }: { method: string; params: unknown }) => {
      calls.push([method, params]);
      switch (method) {
        case 'getStatus':
          return { subclusters: subclusters.map((id) => ({ id })) };
        case 'launchSubcluster':
          return {
            subclusterId: 's9',
            rootKref: 'ko9',
            bootstrapResult: { body: '#null', slots: [], kpid: 'kp0' },
          };
        case 'releaseResult':
          return null;
        default: {
          const [, targetMethod] = params as [string, string];
          kpids += 1;
          return {
            ...kser(results[targetMethod] as never),
            kpid: `kp${kpids}`,
          };
        }
      }
    },
  ) as unknown as CallKernelMethod;
  return { callKernelMethod, calls };
};

describe('readStored and writeStored', () => {
  it('round-trips a value', () => {
    const storage = makeStorage();
    writeStored(storage, 'k', { a: 1 });

    expect(readStored(storage, 'k')).toStrictEqual({ a: 1 });
  });

  it('tolerates a store that throws, or holds garbage', () => {
    const throwing: PanelStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };

    expect(() => writeStored(throwing, 'k', 1)).not.toThrow();
    expect({
      throwing: readStored(throwing, 'k'),
      garbage: readStored(makeStorage({ k: '{' }), 'k'),
      absent: readStored(undefined, 'k'),
    }).toStrictEqual({
      throwing: undefined,
      garbage: undefined,
      absent: undefined,
    });
  });
});

describe('ensureConsole', () => {
  it('reuses the console it launched before, while it runs', async () => {
    const { callKernelMethod, calls } = makeKernel({}, ['s1']);
    const storage = makeStorage({
      'ocap.agentConsole.console': JSON.stringify({
        subclusterId: 's1',
        rootKref: 'ko1',
      }),
    });

    expect(await ensureConsole({ callKernelMethod, config, storage })).toBe(
      'ko1',
    );
    expect(calls).toStrictEqual([['getStatus', []]]);
  });

  it('launches a console, and remembers it, when the one before is gone', async () => {
    const { callKernelMethod, calls } = makeKernel({}, []);
    const storage = makeStorage({
      'ocap.agentConsole.console': JSON.stringify({
        subclusterId: 's1',
        rootKref: 'ko1',
      }),
    });

    expect(await ensureConsole({ callKernelMethod, config, storage })).toBe(
      'ko9',
    );
    expect({
      calls,
      remembered: readStored(storage, 'ocap.agentConsole.console'),
    }).toStrictEqual({
      calls: [
        ['getStatus', []],
        ['launchSubcluster', { config }],
        ['releaseResult', ['kp0']],
      ],
      remembered: { subclusterId: 's9', rootKref: 'ko9' },
    });
  });
});

describe('connect', () => {
  it('asks the console to connect, and releases the result', async () => {
    const { callKernelMethod, calls } = makeKernel({
      connect: { model: 'm', directories: ['/a'] },
    });

    expect(
      await connect({
        callKernelMethod,
        consoleRoot: 'ko1' as KRef,
        harnessUrl: 'ocap:h',
        modelUrl: 'ocap:m',
      }),
    ).toStrictEqual({ model: 'm', directories: ['/a'] });
    expect(calls).toStrictEqual([
      [
        'queueMessage',
        ['ko1', 'connect', [{ harnessUrl: 'ocap:h', modelUrl: 'ocap:m' }]],
      ],
      ['releaseResult', ['kp1']],
    ]);
  });
});

describe('startTask and releaseTask', () => {
  it('keeps the holds on the task and its events until released', async () => {
    const { callKernelMethod, calls } = makeKernel({
      startTask: kslot('ko5' as KRef),
      events: kslot('ko6' as KRef),
    });

    const started = await startTask({
      callKernelMethod,
      consoleRoot: 'ko1' as KRef,
      message: 'Go',
      permissions: { '/a': { read: 'on', write: 'ask' } },
    });
    const beforeRelease = calls.length;
    await releaseTask({ callKernelMethod, holds: started.holds });

    expect({
      started,
      beforeRelease,
      released: calls.slice(beforeRelease),
    }).toStrictEqual({
      started: { task: 'ko5', events: 'ko6', holds: ['kp1', 'kp2'] },
      beforeRelease: 2,
      released: [
        ['releaseResult', ['kp1']],
        ['releaseResult', ['kp2']],
      ],
    });
  });
});
