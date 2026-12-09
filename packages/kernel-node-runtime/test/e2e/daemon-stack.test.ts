import type { KernelDatabase } from '@consensys/kernel-store';
import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import type { Kernel } from '@consensys/ocap-kernel';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';

import type { RpcSocketServerHandle } from '../../src/daemon/index.ts';
import {
  readLine,
  startRpcSocketServer,
  writeLine,
} from '../../src/daemon/index.ts';
import { makeTestKernel } from '../helpers/kernel.ts';

/**
 * Generate a unique temp socket path.
 *
 * @returns A unique socket path.
 */
function tempSocketPath(): string {
  return join(
    tmpdir(),
    `daemon-e2e-${Date.now()}-${Math.random().toString(36).slice(2)}.sock`,
  );
}

/**
 * Connect to a UNIX socket.
 *
 * @param socketPath - The socket path.
 * @returns The connected socket.
 */
async function connectToSocket(socketPath: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socketPath, () => {
      client.removeListener('error', reject);
      resolve(client);
    });
    client.on('error', reject);
  });
}

/**
 * Send a JSON-RPC request over a socket and read the JSON-RPC response.
 *
 * @param socketPath - The socket path.
 * @param method - The RPC method name.
 * @param params - Optional method parameters.
 * @returns The parsed JSON-RPC response.
 */
async function sendJsonRpc(
  socketPath: string,
  method: string,
  params?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const socket = await connectToSocket(socketPath);
  try {
    const request = {
      jsonrpc: '2.0',
      id: '1',
      method,
      ...(params === undefined ? {} : { params }),
    };
    await writeLine(socket, JSON.stringify(request));
    const responseLine = await readLine(socket);
    return JSON.parse(responseLine) as Record<string, unknown>;
  } finally {
    socket.destroy();
  }
}

describe('Daemon Stack (JSON-RPC socket protocol)', { timeout: 30_000 }, () => {
  let kernel: Kernel | undefined;
  let kernelDatabase: KernelDatabase | undefined;
  let rpcServer: RpcSocketServerHandle | undefined;

  /**
   * Boot a kernel with an RPC socket server.
   *
   * @param devMode - Whether to serve the dev-only RPC methods.
   * @returns The socket path.
   */
  async function bootDaemonStack(devMode = false): Promise<string> {
    const socketPath = tempSocketPath();

    kernelDatabase = await makeSQLKernelDatabase({ dbFilename: ':memory:' });
    kernel = await makeTestKernel(kernelDatabase);
    await kernel.initIdentity();

    rpcServer = await startRpcSocketServer({
      socketPath,
      kernel,
      kernelDatabase,
      devMode,
    });

    return socketPath;
  }

  afterEach(async () => {
    if (rpcServer) {
      const toClose = rpcServer;
      rpcServer = undefined;
      await toClose.close();
    }
    if (kernel) {
      const stopResult = kernel.stop();
      kernel = undefined;
      await stopResult;
    }
    if (kernelDatabase) {
      kernelDatabase.close();
      kernelDatabase = undefined;
    }
  });

  it('returns kernel status via getStatus', async () => {
    const socketPath = await bootDaemonStack();

    const response = await sendJsonRpc(socketPath, 'getStatus');

    expect(response.jsonrpc).toBe('2.0');
    expect(response.error).toBeUndefined();
    expect(response.result).toBeDefined();
    const result = response.result as Record<string, unknown>;
    expect(result).toHaveProperty('vats');
    expect(result).toHaveProperty('subclusters');
    // `runLoop` is required by `KernelStatusStruct`, and this transport doesn't
    // validate results — so without this assertion a kernel that stopped emitting
    // it would break every `RpcClient` consumer while this test stayed green.
    expect(result).toHaveProperty('runLoop', { state: 'running' });
  });

  it('returns error for unknown method', async () => {
    const socketPath = await bootDaemonStack();

    const response = await sendJsonRpc(socketPath, 'nonexistentMethod');

    expect(response.error).toBeDefined();
    expect((response.error as { code: number }).code).toBe(-32601);
  });

  it('executes DB query in dev mode', async () => {
    const socketPath = await bootDaemonStack(true);

    const response = await sendJsonRpc(socketPath, 'executeDBQuery', {
      sql: 'SELECT key, value FROM kv LIMIT 5',
    });

    expect(response.error).toBeUndefined();
    expect(Array.isArray(response.result)).toBe(true);
  });

  it('refuses DB query against a default daemon', async () => {
    const socketPath = await bootDaemonStack();

    const response = await sendJsonRpc(socketPath, 'executeDBQuery', {
      sql: 'SELECT key, value FROM kv LIMIT 5',
    });

    expect((response.error as { code: number }).code).toBe(-32601);
    expect(response.result).toBeUndefined();
  });

  it('handles sequential requests on separate connections', async () => {
    const socketPath = await bootDaemonStack();

    const response1 = await sendJsonRpc(socketPath, 'getStatus');
    expect(response1.error).toBeUndefined();
    expect(response1.result).toBeDefined();

    const response2 = await sendJsonRpc(socketPath, 'getStatus');
    expect(response2.error).toBeUndefined();
    expect(response2.result).toBeDefined();
  });

  it('terminates all vats in dev mode', async () => {
    const socketPath = await bootDaemonStack(true);

    const response = await sendJsonRpc(socketPath, 'terminateAllVats');

    expect(response.error).toBeUndefined();
  });

  it('returns proper JSON-RPC error structure', async () => {
    const socketPath = await bootDaemonStack();

    const response = await sendJsonRpc(socketPath, 'nonexistent');

    expect(response).toStrictEqual({
      jsonrpc: '2.0',
      id: '1',
      error: expect.objectContaining({
        code: expect.any(Number),
        message: expect.any(String),
      }),
    });
  });
});
