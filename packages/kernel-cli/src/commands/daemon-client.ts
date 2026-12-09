import { readLine, writeLine } from '@consensys/kernel-node-runtime/daemon';
import type { JsonRpcFailure, JsonRpcResponse } from '@metamask/utils';
import { assertIsJsonRpcResponse } from '@metamask/utils';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import type { Socket } from 'node:net';
import { join } from 'node:path';

import { getOcapHome } from '../ocap-home.ts';

/**
 * Get the default daemon socket path.
 *
 * @returns The socket path.
 */
export function getSocketPath(): string {
  return join(getOcapHome(), 'daemon.sock');
}

/**
 * Format a JSON-RPC error for stderr and set exit code 1.
 *
 * @param response - The failed JSON-RPC response.
 */
export function writeRpcError(response: JsonRpcFailure): void {
  process.stderr.write(
    `Error: ${response.error.message} (code ${String(response.error.code)})\n`,
  );
  process.exitCode = 1;
}

/**
 * Connect to a UNIX domain socket.
 *
 * @param socketPath - The socket path to connect to.
 * @returns A connected socket.
 */
async function connectSocket(socketPath: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath, () => {
      socket.removeListener('error', reject);
      resolve(socket);
    });
    socket.on('error', reject);
  });
}

/**
 * Options for {@link sendCommand}.
 */
type SendCommandOptions = {
  /** The UNIX socket path. */
  socketPath: string;
  /** The RPC method name. */
  method: string;
  /** Optional method parameters (object or positional array). */
  params?: Record<string, unknown> | unknown[] | undefined;
  /** Read timeout in milliseconds (default: no timeout). */
  timeoutMs?: number | undefined;
  /** What gives up on the request: the socket is destroyed, and the read rejects. */
  signal?: AbortSignal | undefined;
};

/**
 * Send a JSON-RPC request to the daemon over a UNIX socket and return the response.
 *
 * Opens a connection, writes one JSON-RPC request line, reads one JSON-RPC
 * response line, then closes the connection. Retries once after a short delay
 * if the connection is rejected (e.g. due to a probe connection race).
 *
 * @param options - Command options.
 * @param options.socketPath - The UNIX socket path.
 * @param options.method - The RPC method name.
 * @param options.params - Optional method parameters.
 * @param options.timeoutMs - Read timeout in milliseconds (default: no timeout).
 * @param options.signal - What gives up on the request.
 * @returns The parsed JSON-RPC response.
 */
export async function sendCommand({
  socketPath,
  method,
  params,
  timeoutMs,
  signal,
}: SendCommandOptions): Promise<JsonRpcResponse> {
  const id = randomUUID();
  const request = {
    jsonrpc: '2.0',
    id,
    method,
    ...(params === undefined ? {} : { params }),
  };

  const attempt = async (): Promise<JsonRpcResponse> => {
    signal?.throwIfAborted();
    const socket = await connectSocket(socketPath);
    // Destroyed without an error: nothing may be listening for one, and
    // the write or read in progress fails on its own.
    const giveUp = (): void => {
      socket.destroy();
    };
    if (signal?.aborted) {
      // Aborted while connecting, which the listener below would not hear.
      giveUp();
      signal.throwIfAborted();
    }
    signal?.addEventListener('abort', giveUp, { once: true });
    try {
      await writeLine(socket, JSON.stringify(request));
      // Told to give up as the write landed: the socket is gone, and a read
      // of it would wait for nothing.
      signal?.throwIfAborted();
      const responseLine = await readLine(socket, timeoutMs);
      const parsed: unknown = JSON.parse(responseLine);
      assertIsJsonRpcResponse(parsed);
      return parsed;
    } finally {
      signal?.removeEventListener('abort', giveUp);
      socket.destroy();
    }
  };

  try {
    return await attempt();
  } catch (error: unknown) {
    // Retry once on connection errors only — the daemon's socket may
    // still be cleaning up a previous connection.
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'ECONNREFUSED' && code !== 'ECONNRESET') {
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    return attempt();
  }
}

/**
 * Check whether the daemon is running by sending a lightweight `getStatus`
 * RPC call. Unlike a bare socket probe, this avoids spurious connect/disconnect
 * noise on the server.
 *
 * @param socketPath - The UNIX socket path.
 * @returns True if the daemon responds to the RPC call.
 */
export async function pingDaemon(socketPath: string): Promise<boolean> {
  try {
    await sendCommand({ socketPath, method: 'getStatus', timeoutMs: 3_000 });
    return true;
  } catch {
    return false;
  }
}
