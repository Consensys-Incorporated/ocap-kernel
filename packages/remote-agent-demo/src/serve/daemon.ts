import {
  ensureDaemon,
  getOcapHome,
  getRelayAddrPath,
  getSocketPath,
  sendCommand,
} from '@consensys/kernel-cli/daemon';
import type { ClusterConfig } from '@consensys/ocap-kernel';
import { isJsonRpcFailure } from '@metamask/utils';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Calls a method of the daemon's RPC, throwing its error. */
export type CallDaemon = (
  method: string,
  params?: Record<string, unknown> | unknown[],
  timeoutMs?: number,
) => Promise<unknown>;

type Status = {
  subclusters: { id: string }[];
  remoteComms?: { state: string; peerId?: string };
};

/**
 * @returns A function calling the daemon of `$OCAP_HOME` over its socket.
 */
export const makeCallDaemon = (): CallDaemon => {
  const socketPath = getSocketPath();
  return async (method, params, timeoutMs = 30_000) => {
    const response = await sendCommand({
      socketPath,
      method,
      ...(params === undefined ? {} : { params }),
      timeoutMs,
    });
    if (isJsonRpcFailure(response)) {
      throw new Error(`${method}: ${response.error.message}`);
    }
    return response.result;
  };
};

/**
 * @param relay - A relay given on the command line, if any.
 * @returns It, or else the address of the relay `ocap relay start` runs here.
 */
export const resolveRelay = async (
  relay: string | undefined,
): Promise<string> => {
  if (relay) {
    return relay;
  }
  try {
    return (await readFile(getRelayAddrPath(), 'utf8')).trim();
  } catch {
    throw new Error(
      'No relay given, and none running here. Pass --relay <multiaddr>, or start one with `yarn ocap relay start`.',
    );
  }
};

/**
 * Start the daemon of `$OCAP_HOME` if it is not running, and connect it to
 * the relay if it is not connected.
 *
 * @param options - Options.
 * @param options.relay - The relay's multiaddr.
 * @param options.allowedWsHosts - Hosts it may reach by plain ws:// besides
 * the relay's.
 * @returns A function calling the daemon, and its peer ID.
 */
export const startDaemon = async ({
  relay,
  allowedWsHosts = [],
}: {
  relay: string;
  allowedWsHosts?: string[];
}): Promise<{ callDaemon: CallDaemon; peerId: string | undefined }> => {
  await ensureDaemon(getSocketPath());
  const callDaemon = makeCallDaemon();
  let status = (await callDaemon('getStatus')) as Status;
  if (status.remoteComms?.state !== 'connected') {
    await callDaemon('initRemoteComms', {
      relays: [relay],
      ...(allowedWsHosts.length > 0 && { allowedWsHosts }),
    });
    status = (await callDaemon('getStatus')) as Status;
  }
  return { callDaemon, peerId: status.remoteComms?.peerId };
};

// Raised when the vats change in a way a running subcluster cannot take up, so
// that the scripts launch the vats anew.
const VATS_VERSION = 3;

type Launched = { subclusterId: string; rootKref: string; key: string };

/**
 * Launch a subcluster once, and find it again on later runs: its record is
 * kept in `$OCAP_HOME`, and the daemon restarts its vats. A subcluster
 * launched for another `key` (say, another model) is replaced.
 *
 * @param options - Options.
 * @param options.callDaemon - Calls the daemon.
 * @param options.name - The subcluster's name in the record.
 * @param options.key - What the subcluster was launched for.
 * @param options.config - The subcluster's config.
 * @returns The subcluster's root.
 */
export const ensureSubcluster = async ({
  callDaemon,
  name,
  key,
  config,
}: {
  callDaemon: CallDaemon;
  name: string;
  key: string;
  config: ClusterConfig;
}): Promise<string> => {
  const recordPath = join(getOcapHome(), 'remote-agent-demo.json');
  const versioned = `v${VATS_VERSION}:${key}`;
  const records: Record<string, Launched> = await readFile(recordPath, 'utf8')
    .then((text) => JSON.parse(text) as Record<string, Launched>)
    .catch(() => ({}));
  const { subclusters } = (await callDaemon('getStatus')) as Status;
  const existing = records[name];
  const running =
    existing !== undefined &&
    subclusters.some(({ id }) => id === existing.subclusterId);
  if (running && existing.key === versioned) {
    return existing.rootKref;
  }
  if (running) {
    await callDaemon('terminateSubcluster', { id: existing.subclusterId });
  }
  const { subclusterId, rootKref } = (await callDaemon(
    'launchSubcluster',
    { config },
    120_000,
  )) as { subclusterId: string; rootKref: string };
  records[name] = { subclusterId, rootKref, key: versioned };
  await writeFile(recordPath, `${JSON.stringify(records, null, 2)}\n`);
  return rootKref;
};

/**
 * @param callDaemon - Calls the daemon.
 * @param kref - The object to issue a URL for.
 * @returns An ocap URL for it.
 */
export const issueUrl = async (
  callDaemon: CallDaemon,
  kref: string,
): Promise<string> => (await callDaemon('issueOcapURL', { kref })) as string;
