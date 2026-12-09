import '@consensys/kernel-shims/endoify-node';

import {
  getOcapHome,
  pingDaemon,
  getSocketPath,
} from '@consensys/kernel-cli/daemon';
import { access, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import {
  ensureSubcluster,
  issueUrl,
  makeCallDaemon,
  resolveRelay,
  startDaemon,
} from './daemon.ts';

const usage = `Usage: yarn serve:inference --model <name> [--base-url <url>] [--relay <multiaddr>]

Starts this machine's kernel daemon with the language model service, runs the
inference vat on it, and prints the model's ocap URL.

  --model      The model to ask, e.g. llama3.2
  --base-url   An Open /v1 server (default: http://localhost:11434, a local Ollama)
  --relay      The relay's multiaddr (default: the one \`yarn ocap relay start\` runs here)
  --allow-ws-host  A host the kernel may reach by plain ws:// (repeatable)

Set OCAP_HOME to run more than one daemon on a machine.`;

/**
 * Write the daemon's language model config if there is none. The daemon reads
 * it as it starts, so a daemon already running is restarted.
 *
 * @param baseUrl - The Open /v1 server.
 */
const ensureLlmConfig = async (baseUrl: string): Promise<void> => {
  const path = join(getOcapHome(), 'llm.json');
  try {
    await access(path);
    return;
  } catch {
    // Written below.
  }
  await writeFile(
    path,
    `${JSON.stringify({ provider: 'open-v1', baseUrl }, null, 2)}\n`,
  );
  process.stderr.write(`Wrote ${path}\n`);
  if (await pingDaemon(getSocketPath())) {
    process.stderr.write('Restarting the daemon to load it...\n');
    await makeCallDaemon()('shutdown').catch(() => undefined);
    for (
      let tries = 0;
      tries < 50 && (await pingDaemon(getSocketPath()));
      tries++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
};

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      model: { type: 'string' },
      'base-url': { type: 'string', default: 'http://localhost:11434' },
      relay: { type: 'string' },
      'allow-ws-host': { type: 'string', multiple: true, default: [] },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help || !values.model) {
    process.stderr.write(`${usage}\n`);
    process.exitCode = values.help ? 0 : 1;
    return;
  }
  const { model } = values;
  const relay = await resolveRelay(values.relay);
  await ensureLlmConfig(values['base-url']);
  const { callDaemon, peerId } = await startDaemon({
    relay,
    allowedWsHosts: values['allow-ws-host'],
  });
  const rootKref = await ensureSubcluster({
    callDaemon,
    name: 'inference',
    key: model,
    config: {
      bootstrap: 'inference',
      services: ['languageModelService'],
      vats: {
        inference: {
          bundleSpec: new URL(
            '../vats/inference-vat.bundle',
            import.meta.url,
          ).toString(),
          parameters: { model },
        },
      },
    },
  });
  const url = await issueUrl(callDaemon, rootKref);
  process.stderr.write(
    `\nInference kernel ${peerId ?? ''} is serving ${model} through ${relay}.\nModel URL:\n`,
  );
  process.stdout.write(`${url}\n`);
};

main().catch((error: unknown) => {
  process.stderr.write(`serve:inference failed: ${String(error)}\n`);
  process.exitCode = 1;
});
