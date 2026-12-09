import '@consensys/kernel-shims/endoify-node';

import { realpath, stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';

import { toSegments } from '../harness/file-tools.ts';
import {
  ensureSubcluster,
  issueUrl,
  resolveRelay,
  startDaemon,
} from './daemon.ts';

const usage = `Usage: yarn serve:harness --dir <path> [--dir <path> ...] [--relay <multiaddr>]

Starts this machine's kernel daemon, runs the harness vat on it with the
directories to share, and prints the harness's ocap URL.

  --dir        A directory the agent may be given (repeatable)
  --relay      The relay's multiaddr (default: the one \`yarn ocap relay start\` runs here)
  --allow-ws-host  A host the kernel may reach by plain ws:// (repeatable)

Set OCAP_HOME to run more than one daemon on a machine.`;

/**
 * @param directories - Absolute paths.
 * @returns The segments they all start with.
 */
const commonSegments = (directories: string[]): string[] => {
  const [first = [], ...rest] = directories.map(toSegments);
  const common: string[] = [];
  for (const [index, segment] of first.entries()) {
    if (!rest.every((segments) => segments[index] === segment)) {
      break;
    }
    common.push(segment);
  }
  return common;
};

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      dir: { type: 'string', multiple: true, default: [] },
      relay: { type: 'string' },
      'allow-ws-host': { type: 'string', multiple: true, default: [] },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help || values.dir.length === 0) {
    process.stderr.write(`${usage}\n`);
    process.exitCode = values.help ? 0 : 1;
    return;
  }
  // Canonical, because the fs capability refuses a path through a symlink.
  const directories = await Promise.all(
    values.dir.map(async (dir) => {
      const path = await realpath(dir);
      if (!(await stat(path)).isDirectory()) {
        throw new Error(`Not a directory: ${dir}`);
      }
      return path;
    }),
  );
  const root = commonSegments(directories);
  if (root.length === 0) {
    throw new Error(
      `The directories share no parent but /, which the fs capability refuses: ${directories.join(', ')}`,
    );
  }
  const relay = await resolveRelay(values.relay);
  const { callDaemon, peerId } = await startDaemon({
    relay,
    allowedWsHosts: values['allow-ws-host'],
  });
  const rootKref = await ensureSubcluster({
    callDaemon,
    name: 'harness',
    key: directories.join('\n'),
    config: {
      bootstrap: 'harness',
      services: ['ocapURLRedemptionService'],
      vats: {
        harness: {
          bundleSpec: new URL(
            '../vats/harness-vat.bundle',
            import.meta.url,
          ).toString(),
          parameters: { directories },
          platformConfig: {
            fs: { root, methods: ['readFile', 'writeFile', 'readdir'] },
          },
        },
      },
    },
  });
  const url = await issueUrl(callDaemon, rootKref);
  process.stderr.write(
    `\nHarness kernel ${peerId ?? ''} shares:\n${directories
      .map((path) => `  ${path}`)
      .join('\n')}\nthrough ${relay}.\nHarness URL:\n`,
  );
  process.stdout.write(`${url}\n`);
};

main().catch((error: unknown) => {
  process.stderr.write(`serve:harness failed: ${String(error)}\n`);
  process.exitCode = 1;
});
