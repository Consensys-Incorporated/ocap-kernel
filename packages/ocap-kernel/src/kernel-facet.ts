import { makeDefaultExo } from '@consensys/kernel-utils';

import type { CallContext } from './accountability/service.ts';
import type { Kernel } from './Kernel.ts';
import type { KRef, QueueMessageResult } from './types.ts';

const kernelFacetMethodNames = [
  'getPresence',
  'getStatus',
  'getSubcluster',
  'getSubclusters',
  'getSystemSubclusterRoot',
  'launchSubcluster',
  'pingVat',
  'queueMessage',
  'registerKernelServiceObject',
  'releaseResult',
  'reset',
  'terminateSubcluster',
] as const;

/**
 * The subset of Kernel that the kernel facet exposes.
 */
export type KernelFacetSource = Pick<
  Kernel,
  (typeof kernelFacetMethodNames)[number]
>;

/**
 * The kernel facet interface.
 *
 * This is the interface provided as a vatpower to the bootstrap vat of a
 * system vat, and as the bootstrap object of the kernel's CapTP endpoint. It
 * enables privileged kernel operations.
 */
export type KernelFacet = Omit<KernelFacetSource, 'queueMessage'> & {
  /** As the kernel's, less the attribution, which only the host gives. */
  queueMessage: (
    target: KRef,
    method: string,
    args: unknown[],
  ) => Promise<QueueMessageResult>;
  /**
   * Ping the kernel.
   *
   * @returns The string 'pong'.
   */
  ping: () => 'pong';
};

type WithCallContext<Method> = Method extends (
  ...args: infer Args
) => infer Result
  ? (caller: CallContext, ...args: Args) => Result
  : never;

/**
 * The kernel facet as a kernel service, registered `withCaller`: each method
 * takes the calling vat, as the kernel names it, ahead of the arguments the
 * vat passed.
 */
export type KernelFacetService = {
  [Name in keyof KernelFacet]: WithCallContext<KernelFacet[Name]>;
};

/**
 * Creates a kernel facet exo that provides privileged kernel operations.
 *
 * Binds each delegated method to the kernel instance so that private field
 * access works correctly when the methods are called through the exo.
 *
 * @param kernel - The kernel instance to bind methods from.
 * @returns The kernel facet exo.
 */
export function makeKernelFacet(kernel: KernelFacetSource): KernelFacet {
  const bound: Record<string, unknown> = {};
  for (const name of kernelFacetMethodNames) {
    bound[name] = kernel[name].bind(kernel);
  }
  return makeDefaultExo('kernelFacet', {
    ...bound,
    ping: () => 'pong' as const,
  }) as unknown as KernelFacet;
}

/**
 * Creates the kernel facet as a kernel service for system vats. A
 * `queueMessage` is recorded as sent by the calling vat; the other methods
 * ignore the caller.
 *
 * @param kernel - The kernel instance to bind methods from.
 * @returns The service exo.
 */
export function makeKernelFacetService(
  kernel: KernelFacetSource,
): KernelFacetService {
  const facet = makeKernelFacet(kernel) as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const called: Record<string, (...args: never[]) => unknown> = {};
  for (const name of [...kernelFacetMethodNames, 'ping']) {
    called[name] = (_caller: CallContext, ...args: unknown[]) =>
      facet[name]?.(...args);
  }
  called.queueMessage = async (
    { caller }: CallContext,
    target: KRef,
    method: string,
    args: unknown[],
  ) => kernel.queueMessage(target, method, args, undefined, { sender: caller });
  return makeDefaultExo('kernelFacet', called) as unknown as KernelFacetService;
}
