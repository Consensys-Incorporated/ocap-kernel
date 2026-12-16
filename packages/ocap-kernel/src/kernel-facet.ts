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
 * The kernel facet interface, as a vat calls it.
 *
 * This is the interface provided as a vatpower to the bootstrap vat of a
 * system vat. It enables privileged kernel operations.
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

/** The kernel facet as the kernel calls it, with the caller ahead of the arguments. */
export type KernelFacetAsCalled = {
  [Name in keyof KernelFacet]: WithCallContext<KernelFacet[Name]>;
};

/**
 * Creates a kernel facet exo that provides privileged kernel operations.
 *
 * Registered `withCallContext`, so each method takes the calling vat, as the
 * kernel names it, ahead of the arguments the vat passed. A `queueMessage`
 * is recorded as sent by that vat; the rest ignore it.
 *
 * @param kernel - The kernel instance to bind methods from.
 * @returns The kernel facet exo.
 */
export function makeKernelFacet(
  kernel: KernelFacetSource,
): KernelFacetAsCalled {
  const bound: Record<string, unknown> = {};
  for (const name of kernelFacetMethodNames) {
    const method = kernel[name].bind(kernel) as (...args: unknown[]) => unknown;
    bound[name] = (_caller: CallContext, ...args: unknown[]) => method(...args);
  }
  bound.queueMessage = async (
    { caller }: CallContext,
    target: KRef,
    method: string,
    args: unknown[],
  ) => kernel.queueMessage(target, method, args, undefined, { sender: caller });
  return makeDefaultExo('kernelFacet', {
    ...bound,
    ping: (_caller: CallContext) => 'pong' as const,
  }) as unknown as KernelFacetAsCalled;
}
