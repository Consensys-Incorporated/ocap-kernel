import { makeKernelLanguageModelService } from '@consensys/kernel-language-model-service';
import { makeMockChat } from '@consensys/kernel-language-model-service/test-utils';
import type { MockChatTurn } from '@consensys/kernel-language-model-service/test-utils';
import { krefOf, kunser } from '@consensys/ocap-kernel';
import type { Kernel, KRef, SlotValue } from '@consensys/ocap-kernel';
import type { AgentEvent, Permissions } from '@ocap/remote-agent-demo';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

import { makeKernelWithServices, makeTestLogger } from './utils.ts';

type Directories = {
  root: string;
  source: string;
  target: string;
  hidden: string;
};

/**
 * @param name - A vat of `@ocap/remote-agent-demo`.
 * @returns Its bundle's URL.
 */
const demoBundle = (name: string): string =>
  new URL(
    `../../remote-agent-demo/src/vats/${name}.bundle`,
    import.meta.url,
  ).toString();

/**
 * @returns A canonical temporary directory holding the shared directories
 * `source`, `target` and `hidden`, with a note in `source`.
 */
const makeDirectories = async (): Promise<Directories> => {
  // `realpath` because the fs capability refuses a path through a symlink,
  // and the temporary directory is under one on macOS.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'remote-agent-')));
  const [source, target, hidden] = ['source', 'target', 'hidden'].map((name) =>
    join(root, name),
  ) as [string, string, string];
  await Promise.all([mkdir(source), mkdir(target), mkdir(hidden)]);
  await writeFile(join(source, 'notes.txt'), 'hello from source');
  return { root, source, target, hidden };
};

/**
 * Run the inference and harness vats in one kernel, on a model that takes
 * the turns `makeTurns` gives for the shared directories.
 *
 * @param makeTurns - What the model replies, in order.
 * @returns The kernel, the harness's root, the model's ocap URL, and the
 * shared directories.
 */
const launch = async (
  makeTurns: (directories: Directories) => MockChatTurn[],
) => {
  const directories = await makeDirectories();
  const { logger } = makeTestLogger();
  const kernel = await makeKernelWithServices({
    logger,
    kernelServices: [
      makeKernelLanguageModelService({
        chat: makeMockChat(makeTurns(directories)),
      }),
    ],
  });
  await kernel.initIdentity();
  const inference = await kernel.launchSubcluster({
    bootstrap: 'inference',
    services: ['languageModelService'],
    vats: {
      inference: {
        bundleSpec: demoBundle('inference-vat'),
        parameters: { model: 'test-model' },
      },
    },
  });
  const harness = await kernel.launchSubcluster({
    bootstrap: 'harness',
    services: ['ocapURLRedemptionService'],
    vats: {
      harness: {
        bundleSpec: demoBundle('harness-vat'),
        parameters: {
          directories: [
            directories.source,
            directories.target,
            directories.hidden,
          ],
        },
        platformConfig: {
          fs: {
            root: directories.root.split(sep).filter(Boolean),
            methods: ['readFile', 'writeFile', 'readdir'],
          },
        },
      },
    },
  });
  const modelUrl = await kernel.issueOcapURL(inference.rootKref);
  return { kernel, harness: harness.rootKref, modelUrl, directories };
};

const send = async (
  kernel: Kernel,
  target: KRef,
  method: string,
  args: unknown[] = [],
): Promise<unknown> =>
  kunser(await kernel.queueMessage(target, method, args as never[]));

/**
 * Read a task's events until the agent finishes a turn, answering each
 * approval request with `approve`.
 *
 * @param options - Options.
 * @param options.kernel - The kernel.
 * @param options.task - The task.
 * @param options.events - The task's events reader.
 * @param options.approve - The answer to each approval request.
 * @returns The events read.
 */
const readTurn = async ({
  kernel,
  task,
  events,
  approve = true,
}: {
  kernel: Kernel;
  task: KRef;
  events: KRef;
  approve?: boolean;
}): Promise<AgentEvent[]> => {
  const read: AgentEvent[] = [];
  for (;;) {
    const { done, value } = (await send(
      kernel,
      events,
      'next',
    )) as IteratorResult<AgentEvent>;
    if (done) {
      return read;
    }
    read.push(value);
    if (value.type === 'approval-request') {
      await send(kernel, task, 'answer', [value.id, approve]);
    }
    if (value.type === 'turn-end') {
      return read;
    }
  }
};

/**
 * @param directories - The shared directories, to shorten in the summary.
 * @param directories.root - Their parent.
 * @returns A function from an event to a one-line summary of it.
 */
const summarize =
  ({ root }: Directories) =>
  (event: AgentEvent): string => {
    const short = (text: string): string => text.split(root).join('');
    switch (event.type) {
      case 'tool-result':
        return `result ${event.id} ${event.ok ? 'ok' : 'error'}: ${short(event.text)}`;
      case 'approval-request':
        return `asked ${event.op} ${short(event.path)}`;
      case 'approval':
        return `answered ${String(event.approved)}`;
      case 'user':
      case 'assistant':
        return `${event.type}: ${event.text}`;
      case 'tool-call':
        return `call ${event.id}`;
      default:
        return event.type;
    }
  };

/**
 * @param kernel - The kernel.
 * @param harness - The harness's root.
 * @param permissions - The task's permissions.
 * @returns The task and its events reader.
 */
const startTask = async (
  kernel: Kernel,
  harness: KRef,
  permissions: Permissions,
): Promise<{ task: KRef; events: KRef }> => {
  const task = krefOf(
    (await send(kernel, harness, 'startTask', [
      { message: 'Summarize source into target', permissions },
    ])) as SlotValue,
  );
  const events = krefOf((await send(kernel, task, 'events')) as SlotValue);
  return { task, events };
};

describe('remote agent demo', () => {
  it('runs a task on the model it was introduced to, within its permissions, and a follow-up', async () => {
    const { kernel, harness, modelUrl, directories } = await launch(
      ({ source, target, hidden }) => [
        [
          {
            id: 'read',
            name: 'read_file',
            args: { path: `${source}/notes.txt` },
          },
        ],
        [
          {
            id: 'write',
            name: 'write_file',
            args: {
              path: `${target}/summary.txt`,
              content: 'source says hello',
            },
          },
        ],
        [
          {
            id: 'off',
            name: 'write_file',
            args: { path: `${source}/x.txt`, content: 'no' },
          },
        ],
        'Done.',
        [{ id: 'list', name: 'list_directory', args: { path: hidden } }],
        'I may not look in hidden.',
      ],
    );
    const { source, target } = directories;

    const model = await send(kernel, harness, 'connectModel', [modelUrl]);
    const { task, events } = await startTask(kernel, harness, {
      [source]: { read: 'on', write: 'off' },
      [target]: { read: 'on', write: 'ask' },
    });
    const first = await readTurn({ kernel, task, events });
    await send(kernel, task, 'send', ['And hidden?']);
    const second = await readTurn({ kernel, task, events });

    expect({
      model,
      first: first.map(summarize(directories)),
      second: second.map(summarize(directories)),
      summary: await readFile(join(target, 'summary.txt'), 'utf8'),
    }).toStrictEqual({
      model: { model: 'test-model' },
      first: [
        'user: Summarize source into target',
        'call read',
        'result read ok: hello from source',
        'call write',
        'asked write /target/summary.txt',
        'answered true',
        'result write ok: Wrote 17 characters to /target/summary.txt',
        'call off',
        'result off error: Error: Not permitted to write in /source',
        'assistant: Done.',
        'turn-end',
      ],
      second: [
        'user: And hidden?',
        'call list',
        'result list error: Error: Not permitted to read in /hidden',
        'assistant: I may not look in hidden.',
        'turn-end',
      ],
      summary: 'source says hello',
    });
    await expect(access(join(source, 'x.txt'))).rejects.toThrow('ENOENT');
  });

  it('writes nothing the user declines', async () => {
    const { kernel, harness, modelUrl, directories } = await launch(
      ({ target }) => [
        [
          {
            id: 'write',
            name: 'write_file',
            args: { path: `${target}/summary.txt`, content: 'hello' },
          },
        ],
        'Understood.',
      ],
    );
    const { target } = directories;

    await send(kernel, harness, 'connectModel', [modelUrl]);
    const { task, events } = await startTask(kernel, harness, {
      [target]: { read: 'on', write: 'ask' },
    });
    const turn = await readTurn({ kernel, task, events, approve: false });

    expect(turn.map(summarize(directories))).toContain(
      'result write error: Error: The user declined to let you write /target/summary.txt',
    );
    await expect(access(join(target, 'summary.txt'))).rejects.toThrow('ENOENT');
  });

  it('introduces the harness to the model through the console vat', async () => {
    const { kernel, harness, modelUrl, directories } = await launch(
      ({ source }) => [
        [
          {
            id: 'list',
            name: 'list_directory',
            args: { path: source },
          },
        ],
        'One note.',
      ],
    );
    const consoleSubcluster = await kernel.launchSubcluster({
      bootstrap: 'console',
      services: ['ocapURLRedemptionService'],
      vats: { console: { bundleSpec: demoBundle('console-vat') } },
    });
    const harnessUrl = await kernel.issueOcapURL(harness);

    const connected = await send(
      kernel,
      consoleSubcluster.rootKref,
      'connect',
      [{ harnessUrl, modelUrl }],
    );
    const root = consoleSubcluster.rootKref;
    const id = await send(kernel, root, 'startTask', [
      {
        message: 'What is in source?',
        permissions: { [directories.source]: { read: 'on', write: 'off' } },
      },
    ]);
    const watch = async (): Promise<KRef> =>
      krefOf((await send(kernel, root, 'watch', [0])) as SlotValue);
    // Approvals and follow-ups go through the console, as the panel sends
    // them.
    const turn = await readTurn({ kernel, task: root, events: await watch() });
    // A panel that opens again watches from the start, and sees it all.
    const replay = await readTurn({
      kernel,
      task: root,
      events: await watch(),
    });

    expect({
      id,
      current: await send(kernel, root, 'currentTask'),
      replayed: replay.map(summarize(directories)),
      connected,
      turn: turn.map(summarize(directories)),
    }).toStrictEqual({
      id: 1,
      current: { id: 1, events: 5 },
      replayed: turn.map(summarize(directories)),
      connected: {
        model: 'test-model',
        directories: [
          directories.source,
          directories.target,
          directories.hidden,
        ],
      },
      turn: [
        'user: What is in source?',
        'call list',
        'result list ok: notes.txt',
        'assistant: One note.',
        'turn-end',
      ],
    });
  });

  // A restarted vat runs `buildRootObject` again but not `bootstrap`, as
  // when the extension reloads or a daemon restarts.
  it('connects and runs a task after every vat restarts', async () => {
    const { kernel, harness, modelUrl, directories } = await launch(
      ({ source }) => [
        'Before.',
        [{ id: 'list', name: 'list_directory', args: { path: source } }],
        'After.',
      ],
    );
    const consoleSubcluster = await kernel.launchSubcluster({
      bootstrap: 'console',
      services: ['ocapURLRedemptionService'],
      vats: { console: { bundleSpec: demoBundle('console-vat') } },
    });
    const root = consoleSubcluster.rootKref;
    const harnessUrl = await kernel.issueOcapURL(harness);
    const permissions = {
      [directories.source]: { read: 'on', write: 'off' },
    };
    const runTask = async (message: string): Promise<string[]> => {
      await send(kernel, root, 'startTask', [{ message, permissions }]);
      const events = krefOf(
        (await send(kernel, root, 'watch', [0])) as SlotValue,
      );
      return (await readTurn({ kernel, task: root, events })).map(
        summarize(directories),
      );
    };

    await send(kernel, root, 'connect', [{ harnessUrl, modelUrl }]);
    const before = await runTask('Hello');
    for (const { vats } of (await kernel.getStatus()).subclusters) {
      for (const vatId of Object.values(vats)) {
        await kernel.restartVat(vatId);
      }
    }
    const reconnected = await send(kernel, root, 'connect', [
      { harnessUrl, modelUrl },
    ]);
    const after = await runTask('What is in source?');

    expect({ before, reconnected, after }).toStrictEqual({
      before: ['user: Hello', 'assistant: Before.', 'turn-end'],
      reconnected: {
        model: 'test-model',
        directories: [
          directories.source,
          directories.target,
          directories.hidden,
        ],
      },
      after: [
        'user: What is in source?',
        'call list',
        'result list ok: notes.txt',
        'assistant: After.',
        'turn-end',
      ],
    });
  });

  it('refuses a task before a model is connected', async () => {
    const { kernel, harness } = await launch(() => []);

    await expect(
      send(kernel, harness, 'startTask', [{ message: 'Hi', permissions: {} }]),
    ).rejects.toThrow('No model is connected');
  });
});
