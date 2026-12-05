import type { KernelDatabase } from '@consensys/kernel-store';
import type { Kernel } from '@consensys/ocap-kernel';

import { startRpcSocketServer } from './rpc-socket-server.ts';

/**
 * Options for starting the daemon.
 */
export type StartDaemonOptions = {
  /** UNIX socket path for the RPC server. */
  socketPath: string;
  /** A running kernel instance. */
  kernel: Kernel;
  /** The kernel database instance. */
  kernelDatabase: KernelDatabase;
  /** Optional callback invoked when a `shutdown` RPC is received. */
  onShutdown?: () => Promise<void>;
  /**
   * When true, also serve the dev-only methods on the control socket.
   * See `DEV_ONLY_METHODS` for the list and the reasoning.
   */
  devMode?: boolean;
};

/**
 * Handle returned by {@link startDaemon}.
 */
export type DaemonHandle = {
  kernel: Kernel;
  socketPath: string;
  close: () => Promise<void>;
};

/**
 * Start the OCAP daemon.
 *
 * Starts a JSON-RPC socket server that exposes kernel control methods
 * on a UNIX domain socket.
 *
 * @param options - Configuration options.
 * @returns A daemon handle.
 */
export async function startDaemon(
  options: StartDaemonOptions,
): Promise<DaemonHandle> {
  const { socketPath, kernel, kernelDatabase, onShutdown, devMode } = options;

  const rpcServer = await startRpcSocketServer({
    socketPath,
    kernel,
    kernelDatabase,
    onShutdown,
    devMode: devMode ?? false,
  });

  const close = async (): Promise<void> => {
    await rpcServer.close();
    await kernel.stop();
  };

  return {
    kernel,
    socketPath,
    close,
  };
}
