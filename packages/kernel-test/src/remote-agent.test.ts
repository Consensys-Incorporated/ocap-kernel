import { makeKernelLanguageModelService } from '@consensys/kernel-language-model-service';
import { makeMockChat } from '@consensys/kernel-language-model-service/test-utils';
import type { MockChatTurn } from '@consensys/kernel-language-model-service/test-utils';
import { krefOf, kunser } from '@consensys/ocap-kernel';
import type { Kernel, KRef, SlotValue } from '@consensys/ocap-kernel';
import type { ChatStreamChunk } from '@consensys/kernel-language-model-service';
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
 * A model that streams `turns`, in order. Each call thinks `(thinking N)`,
 * then streams its reply in two pieces, or its tool calls.
 *
 * @param turns - What the model replies, in order.
 * @returns The streaming backend.
 */
const streamTurns = (turns: MockChatTurn[]) => {
  let index = 0;
  return async function* (): AsyncGenerator<ChatStreamChunk> {
    const turn = turns[index] ?? '';
    index += 1;
    const chunk = (delta: object): ChatStreamChunk =>
      harden({
        id: `chat-${index}`,
        model: 'test-model',
        choices: [
          {
            index: 0,
            finish_reason: null,
            delta: { role: 'assistant', ...delta },
          },
        ],
      });
    yield chunk({ reasoning: `(thinking ${index})` });
    if (typeof turn === 'string') {
      const half = Math.ceil(turn.length / 2);
      yield chunk({ content: turn.slice(0, half) });
      yield chunk({ content: turn.slice(half) });
      return;
    }
    for (const [callIndex, { id, name, args }] of turn.entries()) {
      yield chunk({
        tool_calls: [
          {
            index: callIndex,
            id: id ?? `call-${index}-${callIndex}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      });
    }
  };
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
        chatStream: streamTurns(makeTurns(directories)),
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
 * @param options.target - The harness or console, which answers for the task.
 * @param options.id - The task's id.
 * @param options.events - The task's events reader.
 * @param options.approve - The answer to each approval request, or `'stop'`
 * to stop reading at the first unanswered one.
 * @returns The events read.
 */
const readTurn = async ({
  kernel,
  target,
  id,
  events,
  approve = true,
}: {
  kernel: Kernel;
  target: KRef;
  id: number;
  events: KRef;
  approve?: boolean | 'stop';
}): Promise<AgentEvent[]> => {
  const read: AgentEvent[] = [];
  for (;;) {
    const { done, value: batch } = (await send(
      kernel,
      events,
      'next',
    )) as IteratorResult<AgentEvent[]>;
    if (done) {
      return read;
    }
    // A watch replays the task from its start: a request answered before has
    // its answer after it.
    const answered = new Set(
      [...read, ...batch].flatMap((event) =>
        event.type === 'approval' ? [event.id] : [],
      ),
    );
    for (const event of batch) {
      read.push(event);
      if (event.type === 'approval-request' && !answered.has(event.id)) {
        if (approve === 'stop') {
          await send(kernel, events, 'return');
          return read;
        }
        await send(kernel, target, 'answer', [id, event.id, approve]);
      }
      if (event.type === 'turn-end') {
        await send(kernel, events, 'return');
        return read;
      }
    }
  }
};

/**
 * Summarize a task's events a line each. The streamed pieces of the model's
 * thinking and reply are joined; the thinking is left out unless asked for.
 *
 * @param directories - The shared directories, to shorten in the summary.
 * @param directories.root - Their parent.
 * @param options - Options.
 * @param options.thinking - Whether to include the thinking.
 * @returns A function from events to their summary.
 */
const summarize =
  ({ root }: Directories, { thinking = false } = {}) =>
  (events: AgentEvent[]): string[] => {
    const short = (text: string): string => text.split(root).join('');
    const lines: string[] = [];
    let streaming: 'thinking' | 'reply' | undefined;
    for (const event of events) {
      if (event.type === 'thinking' || event.type === 'reply') {
        if (event.type === 'thinking' && !thinking) {
          continue;
        }
        if (streaming === event.type) {
          lines[lines.length - 1] += event.text;
        } else {
          lines.push(`${event.type}: ${event.text}`);
        }
        streaming = event.type;
        continue;
      }
      streaming = undefined;
      switch (event.type) {
        case 'step-end':
          break;
        case 'tool-result':
          lines.push(
            `result ${event.id} ${event.ok ? 'ok' : 'error'}: ${short(event.text)}`,
          );
          break;
        case 'approval-request':
          lines.push(`asked ${event.op} ${short(event.path)}`);
          break;
        case 'approval':
          lines.push(`answered ${String(event.approved)}`);
          break;
        case 'user':
          lines.push(`user: ${event.text}`);
          break;
        case 'tool-call':
          lines.push(`call ${event.id}`);
          break;
        default:
          lines.push(event.type);
      }
    }
    return lines;
  };

/**
 * @param kernel - The kernel.
 * @param target - The harness or console.
 * @param id - A task's id.
 * @param from - The first event to read.
 * @returns A reader of the task's events from `from`.
 */
const watch = async (
  kernel: Kernel,
  target: KRef,
  id: number,
  from = 0,
): Promise<KRef> =>
  krefOf((await send(kernel, target, 'watch', [id, from])) as SlotValue);

/**
 * Start a task on the harness or console, and watch it.
 *
 * @param options - Options.
 * @param options.kernel - The kernel.
 * @param options.target - The harness or console.
 * @param options.permissions - The task's permissions.
 * @param options.message - Its first message.
 * @returns The task's id, and its events reader.
 */
const startTask = async ({
  kernel,
  target,
  permissions,
  message = 'Summarize source into target',
}: {
  kernel: Kernel;
  target: KRef;
  permissions: Permissions;
  message?: string;
}): Promise<{ id: number; events: KRef }> => {
  const id = (await send(kernel, target, 'startTask', [
    { message, permissions },
  ])) as number;
  return { id, events: await watch(kernel, target, id) };
};

/**
 * @param kernel - The kernel.
 * @returns The console subcluster's root.
 */
const launchConsole = async (kernel: Kernel): Promise<KRef> =>
  (
    await kernel.launchSubcluster({
      bootstrap: 'console',
      services: ['ocapURLRedemptionService'],
      vats: { console: { bundleSpec: demoBundle('console-vat') } },
    })
  ).rootKref;

/**
 * Restart every vat, as a daemon's restart, or the extension's reload, would.
 *
 * @param kernel - The kernel.
 */
const restartVats = async (kernel: Kernel): Promise<void> => {
  for (const { vats } of (await kernel.getStatus()).subclusters) {
    for (const vatId of Object.values(vats)) {
      await kernel.restartVat(vatId);
    }
  }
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
    const { id, events } = await startTask({
      kernel,
      target: harness,
      permissions: {
        [source]: { read: 'on', write: 'off' },
        [target]: { read: 'on', write: 'ask' },
      },
    });
    const first = await readTurn({ kernel, target: harness, id, events });
    await send(kernel, harness, 'send', [id, 'And hidden?']);
    const second = await readTurn({
      kernel,
      target: harness,
      id,
      events: await watch(kernel, harness, id, first.length),
    });

    expect({
      model,
      first: summarize(directories)(first),
      second: summarize(directories)(second),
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
        'reply: Done.',
        'turn-end',
      ],
      second: [
        'user: And hidden?',
        'call list',
        'result list error: Error: Not permitted to read in /hidden',
        'reply: I may not look in hidden.',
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
    const { id, events } = await startTask({
      kernel,
      target: harness,
      permissions: { [target]: { read: 'on', write: 'ask' } },
    });
    const turn = await readTurn({
      kernel,
      target: harness,
      id,
      events,
      approve: false,
    });

    expect(summarize(directories)(turn)).toContain(
      'result write error: Error: The user declined to let you write /target/summary.txt',
    );
    await expect(access(join(target, 'summary.txt'))).rejects.toThrow('ENOENT');
  });

  it('introduces the harness to the model through the console vat, which lists and replays its tasks', async () => {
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
    const root = await launchConsole(kernel);
    const harnessUrl = await kernel.issueOcapURL(harness);

    const connected = await send(kernel, root, 'connect', [
      { harnessUrl, modelUrl },
    ]);
    const { id, events } = await startTask({
      kernel,
      target: root,
      message: 'What is in source?',
      permissions: { [directories.source]: { read: 'on', write: 'off' } },
    });
    const turn = await readTurn({ kernel, target: root, id, events });
    // A panel that opens again watches from the start, and sees it all, its
    // streamed pieces joined.
    const replay = await readTurn({
      kernel,
      target: root,
      id,
      events: await watch(kernel, root, id),
    });

    expect({
      connected,
      tasks: await send(kernel, root, 'listTasks'),
      turn: summarize(directories, { thinking: true })(turn),
      replayed: summarize(directories, { thinking: true })(replay),
    }).toStrictEqual({
      connected: {
        model: 'test-model',
        directories: [
          directories.source,
          directories.target,
          directories.hidden,
        ],
      },
      tasks: [
        {
          id: 1,
          title: 'What is in source?',
          status: 'idle',
          pendingApproval: null,
        },
      ],
      // The model's thinking streams from the language model service,
      // through the inference vat, the harness and the console.
      turn: [
        'user: What is in source?',
        'thinking: (thinking 1)',
        'call list',
        'result list ok: notes.txt',
        'thinking: (thinking 2)',
        'reply: One note.',
        'turn-end',
      ],
      replayed: [
        'user: What is in source?',
        'thinking: (thinking 1)',
        'call list',
        'result list ok: notes.txt',
        'thinking: (thinking 2)',
        'reply: One note.',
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
    const root = await launchConsole(kernel);
    const harnessUrl = await kernel.issueOcapURL(harness);
    const permissions = {
      [directories.source]: { read: 'on' as const, write: 'off' as const },
    };
    const runTask = async (message: string): Promise<string[]> => {
      const { id, events } = await startTask({
        kernel,
        target: root,
        message,
        permissions,
      });
      return summarize(directories)(
        await readTurn({ kernel, target: root, id, events }),
      );
    };

    await send(kernel, root, 'connect', [{ harnessUrl, modelUrl }]);
    const before = await runTask('Hello');
    await restartVats(kernel);
    const reconnected = await send(kernel, root, 'connect', [
      { harnessUrl, modelUrl },
    ]);
    const after = await runTask('What is in source?');

    expect({ before, reconnected, after }).toStrictEqual({
      before: ['user: Hello', 'reply: Before.', 'turn-end'],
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
        'reply: After.',
        'turn-end',
      ],
    });
  });

  it('keeps a task waiting on an approval across a restart, and carries it on once approved', async () => {
    const { kernel, harness, modelUrl, directories } = await launch(
      ({ target }) => [
        [
          {
            id: 'write',
            name: 'write_file',
            args: { path: `${target}/kept.txt`, content: 'kept' },
          },
        ],
        'Wrote it after all.',
      ],
    );
    const { target } = directories;
    const root = await launchConsole(kernel);
    const harnessUrl = await kernel.issueOcapURL(harness);
    await send(kernel, root, 'connect', [{ harnessUrl, modelUrl }]);
    const { id, events } = await startTask({
      kernel,
      target: root,
      message: 'Write kept.txt',
      permissions: { [target]: { read: 'on', write: 'ask' } },
    });
    await readTurn({ kernel, target: root, id, events, approve: 'stop' });

    await restartVats(kernel);
    await send(kernel, root, 'connect', [{ harnessUrl, modelUrl }]);
    const interrupted = await send(kernel, root, 'listTasks');
    await send(kernel, root, 'answer', [id, 'approval-1', true]);
    const all = await readTurn({
      kernel,
      target: root,
      id,
      events: await watch(kernel, root, id),
    });

    expect({
      interrupted,
      log: summarize(directories)(all),
      listed: await send(kernel, root, 'listTasks'),
      written: await readFile(join(target, 'kept.txt'), 'utf8'),
    }).toStrictEqual({
      interrupted: [
        {
          id: 1,
          title: 'Write kept.txt',
          status: 'interrupted',
          pendingApproval: {
            id: 'approval-1',
            op: 'write',
            path: `${target}/kept.txt`,
          },
        },
      ],
      log: [
        'user: Write kept.txt',
        'call write',
        'asked write /target/kept.txt',
        'answered true',
        'call write',
        'result write ok: Wrote 4 characters to /target/kept.txt',
        'reply: Wrote it after all.',
        'turn-end',
      ],
      listed: [
        {
          id: 1,
          title: 'Write kept.txt',
          status: 'idle',
          pendingApproval: null,
        },
      ],
      written: 'kept',
    });
  });

  it('refuses a task before a model is connected', async () => {
    const { kernel, harness } = await launch(() => []);

    await expect(
      send(kernel, harness, 'startTask', [{ message: 'Hi', permissions: {} }]),
    ).rejects.toThrow('No model is connected');
  });
});
