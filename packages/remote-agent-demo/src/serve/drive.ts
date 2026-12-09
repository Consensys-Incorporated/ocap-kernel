import '@consensys/kernel-shims/endoify-node';

import { krefOf, kunser } from '@consensys/ocap-kernel';
import type { SlotValue } from '@consensys/ocap-kernel';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';

import type { AgentEvent, Mode, Permissions } from '../harness/types.ts';
import { ensureSubcluster, resolveRelay, startDaemon } from './daemon.ts';
import type { CallDaemon } from './daemon.ts';

const usage = `Usage: yarn drive --harness <url> --model <url> [--allow <dir>=<read><write> ...] [--yes] <message>

Does from a terminal what the extension's Agent tab does: introduces the
harness to the model, runs a task, prints what happens, and asks you to
approve what the task's permissions mark "ask".

  --harness    The harness's ocap URL (from yarn serve:harness)
  --model      The model's ocap URL (from yarn serve:inference)
  --allow      What the task may do in a shared directory, as <dir>=<read><write>,
               each one of on, ask, off; e.g. /srv/notes=on,ask (repeatable).
               A directory left out is off.
  --yes        Approve every request without asking
  --relay      The relay's multiaddr (default: the one \`yarn ocap relay start\` runs here)

Set OCAP_HOME to use a daemon of its own.`;

const modes = new Set<string>(['on', 'ask', 'off']);

/**
 * @param allows - The --allow options.
 * @returns The permissions they give.
 */
const parsePermissions = (allows: string[]): Permissions =>
  Object.fromEntries(
    allows.map((allow) => {
      const [dir, spec = ''] = allow.split('=');
      const [read, write] = spec.split(',');
      if (!dir || !read || !write || !modes.has(read) || !modes.has(write)) {
        throw new Error(`Bad --allow ${allow}: expected <dir>=<read>,<write>`);
      }
      return [dir, { read: read as Mode, write: write as Mode }];
    }),
  );

/**
 * Send a message and release the kernel's hold on its result, unless it
 * carries an object the caller goes on to use.
 *
 * @param options - Options.
 * @param options.callDaemon - Calls the daemon.
 * @param options.target - The object to send to.
 * @param options.method - The method to call.
 * @param options.args - Its arguments.
 * @param options.keep - Keep the kernel's hold on the result.
 * @returns The result.
 */
const send = async ({
  callDaemon,
  target,
  method,
  args = [],
  keep = false,
}: {
  callDaemon: CallDaemon;
  target: string;
  method: string;
  args?: unknown[];
  keep?: boolean;
}): Promise<unknown> => {
  const result = (await callDaemon(
    'queueMessage',
    [target, method, args],
    600_000,
  )) as { body: string; slots: string[]; kpid?: string };
  if (result.kpid && !keep) {
    await callDaemon('releaseResult', [result.kpid]);
  }
  return kunser({ body: result.body, slots: result.slots } as never);
};

const describeEvent = (event: AgentEvent): string => {
  switch (event.type) {
    case 'user':
      return `\n> ${event.text}`;
    case 'assistant':
      return `\n${event.text}`;
    case 'tool-call':
      return `  → ${event.name} ${JSON.stringify(event.args)}`;
    case 'tool-result':
      return `  ${event.ok ? '✓' : '✗'} ${event.text.split('\n')[0] ?? ''}`;
    case 'approval-request':
      return `  ? ${event.op} ${event.path}`;
    case 'approval':
      return `  ${event.approved ? 'approved' : 'declined'}`;
    case 'error':
      return `  error: ${event.message}`;
    default:
      return '';
  }
};

const main = async (): Promise<void> => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      harness: { type: 'string' },
      model: { type: 'string' },
      allow: { type: 'string', multiple: true, default: [] },
      yes: { type: 'boolean', default: false },
      relay: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  const message = positionals.join(' ');
  if (values.help || !values.harness || !values.model || !message) {
    process.stderr.write(`${usage}\n`);
    process.exitCode = values.help ? 0 : 1;
    return;
  }
  const { callDaemon } = await startDaemon({
    relay: await resolveRelay(values.relay),
  });
  // The console vat holds the harness: a reference redeemed over the RPC
  // would not stay alive between calls.
  const consoleRoot = await ensureSubcluster({
    callDaemon,
    name: 'console',
    key: 'console',
    config: {
      bootstrap: 'console',
      services: ['ocapURLRedemptionService'],
      vats: {
        console: {
          bundleSpec: new URL(
            '../vats/console-vat.bundle',
            import.meta.url,
          ).toString(),
        },
      },
    },
  });
  const { model, directories } = (await send({
    callDaemon,
    target: consoleRoot,
    method: 'connect',
    args: [{ harnessUrl: values.harness, modelUrl: values.model }],
  })) as { model: string; directories: string[] };
  process.stderr.write(
    `Harness connected to ${model}, sharing ${directories.join(', ')}.\n`,
  );

  const task = krefOf(
    (await send({
      callDaemon,
      target: consoleRoot,
      method: 'startTask',
      args: [{ message, permissions: parsePermissions(values.allow) }],
      keep: true,
    })) as SlotValue,
  );
  const events = krefOf(
    (await send({
      callDaemon,
      target: task,
      method: 'events',
      keep: true,
    })) as SlotValue,
  );
  const prompt = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    for (;;) {
      const { done, value } = (await send({
        callDaemon,
        target: events,
        method: 'next',
      })) as IteratorResult<AgentEvent>;
      if (done) {
        return;
      }
      const line = describeEvent(value);
      if (line) {
        process.stdout.write(`${line}\n`);
      }
      if (value.type === 'approval-request') {
        const approved =
          values.yes ||
          /^y/iu.test(
            await prompt.question(`  Allow ${value.op} ${value.path}? [y/N] `),
          );
        await send({
          callDaemon,
          target: task,
          method: 'answer',
          args: [value.id, approved],
        });
      }
      if (value.type === 'turn-end') {
        await send({ callDaemon, target: task, method: 'close' });
      }
    }
  } finally {
    prompt.close();
  }
};

main().catch((error: unknown) => {
  process.stderr.write(`drive failed: ${String(error)}\n`);
  process.exitCode = 1;
});
