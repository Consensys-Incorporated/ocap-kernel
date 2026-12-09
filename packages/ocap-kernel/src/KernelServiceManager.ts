import { E } from '@endo/eventual-send';
import type { ExpectedKernelErrorCode } from '@consensys/kernel-errors';
import type { Logger } from '@consensys/logger';

import { attempt } from './KernelQueue.ts';
import type { KernelQueue } from './KernelQueue.ts';
import { kser, kunser, makeKernelError } from './liveslots/kernel-marshal.ts';
import type { KernelStore } from './store/index.ts';
import { nextHop } from './accountability/trace.ts';
import type { TraceContext } from './accountability/types.ts';
import type {
  Cause,
  CrankResult,
  KernelOneResolution,
  KRef,
  KernelMessage,
  Sender,
} from './types.ts';
import { assert } from './utils/assert.ts';

export type KernelService = {
  /**
   * The service's name. For services registered with
   * `registerKernelServiceObject` this is the key vats name in their
   * cluster config's `services` list, and it is unique. For objects
   * registered with `registerAnonymousKernelObject` it is only a
   * diagnostic label: those objects are deliberately absent from the
   * name index and need not be unique.
   */
  name: string;
  kref: KRef;
  service: object;
  systemOnly: boolean;
  /**
   * Whether each method is called with `{ caller, cause }`, the endpoint the
   * kernel saw the message come from and the crank it was sent in, ahead of
   * the caller's own arguments.
   */
  withCaller: boolean;
};

type KernelServiceManagerConstructorProps = {
  kernelStore: KernelStore;
  kernelQueue: KernelQueue;
  logger?: Logger;
};

/**
 * @param problem - What a kernel service threw or rejected with.
 * @returns Its message.
 */
const describe = (problem: unknown): string => {
  try {
    return String(problem instanceof Error ? problem.message : problem);
  } catch {
    // An object with no prototype, say, or a revoked proxy.
    return 'a reason that cannot be printed';
  }
};

/**
 * Manages kernel services registration and invocation.
 */
export class KernelServiceManager {
  /** Storage holding the kernel's persistent state */
  readonly #kernelStore: KernelStore;

  /** The kernel's run queue */
  readonly #kernelQueue: KernelQueue;

  /** Logger for outputting messages to the console */
  readonly #logger: Logger | undefined;

  /** Objects providing custom or kernel-privileged services to vats, indexed by name */
  readonly #kernelServicesByName: Map<string, KernelService> = new Map();

  /** Objects providing custom or kernel-privileged services to vats, indexed by kref */
  readonly #kernelServicesByObject: Map<KRef, KernelService> = new Map();

  /**
   * Creates a new KernelServiceManager instance.
   *
   * @param options - Constructor options.
   * @param options.kernelStore - The kernel's persistent state store.
   * @param options.kernelQueue - The kernel's message queue for scheduling deliveries.
   * @param options.logger - Logger instance for debugging and diagnostics.
   */
  constructor({
    kernelStore,
    kernelQueue,
    logger,
  }: KernelServiceManagerConstructorProps) {
    this.#kernelStore = kernelStore;
    this.#kernelQueue = kernelQueue;
    this.#logger = logger;
  }

  /**
   * Register a kernel service object.
   *
   * @param name - The name of the service.
   * @param service - The service object.
   * @param options - Registration options.
   * @param options.systemOnly - Whether the service is only available to system
   * subclusters. Defaults to `false`.
   * @param options.withCaller - Whether to call each method with the calling
   * endpoint and the crank it called from, as `{ caller, cause }`, ahead of
   * the arguments. Defaults to `false`.
   * @returns The registered kernel service with its kref.
   */
  registerKernelServiceObject(
    name: string,
    service: object,
    {
      systemOnly = false,
      withCaller = false,
    }: { systemOnly?: boolean; withCaller?: boolean } = {},
  ): KernelService {
    if (this.#kernelServicesByName.has(name)) {
      throw new Error(`Kernel service "${name}" is already registered`);
    }
    let kref = this.#kernelStore.getKernelServiceKref(name);
    if (!kref) {
      kref = this.#kernelStore.initKernelObject('kernel');
      this.#kernelStore.setKernelServiceKref(name, kref);
      this.#kernelStore.pinObject(kref);
    }
    const kernelService = { name, kref, service, systemOnly, withCaller };
    this.#kernelServicesByName.set(name, kernelService);
    this.#kernelServicesByObject.set(kref, kernelService);
    return kernelService;
  }

  /**
   * Unregister a kernel service object by name.
   *
   * @param name - The name of the service to unregister.
   */
  unregisterKernelServiceObject(name: string): void {
    const service = this.#kernelServicesByName.get(name);
    if (!service) {
      return;
    }
    this.#kernelServicesByName.delete(name);
    this.#kernelServicesByObject.delete(service.kref);
    this.#kernelStore.unpinObject(service.kref);
    this.#kernelStore.deleteKernelServiceKref(name);
  }

  /**
   * Register a kernel-hosted object reachable *only* by reference.
   *
   * Unlike `registerKernelServiceObject`, this enters the object in the
   * by-kref routing table but deliberately not in the name index, so it
   * has no name in the global service namespace and cannot be requested
   * via a cluster config's `services` list. The only way to obtain one
   * is to be handed the reference, which is what makes it suitable for
   * per-session objects such as an accepted IO connection: authority is
   * conveyed by an unforgeable reference rather than by a string that
   * anything able to name it could use.
   *
   * The returned kref is meant to be passed to `kslot()` so a kernel
   * service method can return the object to a vat, which receives it as
   * an ordinary Presence.
   *
   * The object is pinned, so it stays alive until
   * `releaseAnonymousKernelObject` is called; the registrar owns that
   * lifetime.
   *
   * @param service - The object to host.
   * @param label - A diagnostic label. Need not be unique; it is never
   * used for lookup.
   * @returns The kref of the newly hosted object.
   */
  registerAnonymousKernelObject(service: object, label: string): KRef {
    const kref = this.#kernelStore.initKernelObject('kernel');
    this.#kernelStore.pinObject(kref);
    // Recorded persistently so `releaseAbandonedAnonymousKernelObjects` can
    // find it after a restart. The routing entry below is in-memory only,
    // and an anonymous object has no name to be re-registered under, so one
    // that outlives its incarnation is unreachable yet still pinned.
    this.#kernelStore.addAnonymousKernelObject(kref);
    this.#kernelServicesByObject.set(kref, {
      name: label,
      kref,
      service,
      systemOnly: false,
      withCaller: false,
    });
    return kref;
  }

  /**
   * Discard anonymous kernel objects left behind by a previous incarnation.
   *
   * These exist to host things that cannot outlive the process — an accepted
   * socket connection, say — so any that survived a restart are garbage, and
   * harmful if left: still pinned, so they accumulate with every restart.
   *
   * Note what this does *not* guarantee. The kernel object is deleted only
   * once nothing references it, so a survivor that a vat import or a still
   * queued message holds keeps its `'kernel'` owner, and a delivery to it
   * still routes to `invokeKernelService`. That case is made survivable there,
   * by rejecting the caller's promise rather than throwing, and not here.
   *
   * Runs before the run queue starts, so the unpinning is complete before
   * anything can address one of these krefs.
   *
   * @returns The number of objects discarded.
   */
  releaseAbandonedAnonymousKernelObjects(): number {
    const abandoned = this.#kernelStore
      .getAnonymousKernelObjects()
      .filter((kref) => !this.#kernelServicesByObject.has(kref));
    for (const kref of abandoned) {
      this.#kernelStore.unpinObject(kref);
      const { reachable, recognizable } =
        this.#kernelStore.getObjectRefCount(kref);
      if (reachable === 0 && recognizable === 0) {
        this.#kernelStore.deleteKernelObject(kref);
      }
      this.#kernelStore.removeAnonymousKernelObject(kref);
    }
    return abandoned.length;
  }

  /**
   * Release an object registered with `registerAnonymousKernelObject`,
   * unpinning it and removing it from the routing table. Idempotent, and
   * safe to call for a kref that was never registered.
   *
   * The kernel object itself is deleted here once nothing references it,
   * rather than being left to `collectGarbage`, which skips kernel-owned
   * objects.
   *
   * @param kref - The kref of the object to release.
   */
  releaseAnonymousKernelObject(kref: KRef): void {
    if (!this.#kernelServicesByObject.delete(kref)) {
      return;
    }
    this.#kernelStore.unpinObject(kref);
    const { reachable, recognizable } =
      this.#kernelStore.getObjectRefCount(kref);
    if (reachable === 0 && recognizable === 0) {
      this.#kernelStore.deleteKernelObject(kref);
    }
    this.#kernelStore.removeAnonymousKernelObject(kref);
  }

  /**
   * Get a kernel service by name.
   *
   * @param name - The name of the service.
   * @returns The kernel service or undefined if not found.
   */
  getKernelService(name: string): KernelService | undefined {
    return this.#kernelServicesByName.get(name);
  }

  /**
   * Get a kernel service by its kref.
   *
   * @param kref - The kref of the service.
   * @returns The kernel service or undefined if not found.
   */
  getKernelServiceByKref(kref: KRef): KernelService | undefined {
    return this.#kernelServicesByObject.get(kref);
  }

  /**
   * Check if a kref refers to a kernel service.
   *
   * @param kref - The kref to check.
   * @returns True if the kref refers to a kernel service, false otherwise.
   */
  isKernelService(kref: KRef): boolean {
    return this.#kernelServicesByObject.has(kref);
  }

  /**
   * Take delivery of a message to a kernel service. The service is called
   * once the crank commits: a call made inside the crank would be made again
   * when a crank that rolled back has its message redelivered. A crash between
   * the commit and the call loses the call, and the message's result is never
   * settled. Once the crank commits the kernel holds no reference to the
   * message's arguments, so a service must use an object it was passed, or
   * queue the use, before its first `await`. The result is not awaited: a
   * service method may
   * itself wait for a crank, which could not start while the run loop waited
   * on it. The result promise is resolved in a crank of its own once the
   * method settles.
   *
   * @param target - The target kref of the service.
   * @param message - The message to invoke the service with.
   * @param provenance - Who sent it, and from which crank.
   * @param provenance.sender - The sender.
   * @param provenance.cause - The crank the send was issued in.
   * @param provenance.trace - The trace the send was on, if any.
   * @returns The crank's `afterCommit`, which calls the service, or undefined
   * if the message was refused in the crank: nothing is registered for
   * `target`, or the method is not a string or the arguments not an array.
   */
  invokeKernelService(
    target: KRef,
    message: KernelMessage,
    {
      sender,
      cause,
      trace,
    }: { sender: Sender; cause: Cause; trace?: TraceContext | undefined },
  ): CrankResult['afterCommit'] {
    // Taken now: the result is settled in a later turn, when the crank that
    // delivered the call, and its trace, are gone.
    const carried = nextHop(trace) ?? null;
    const kernelService = this.#kernelServicesByObject.get(target);
    if (!kernelService) {
      // Reachable, and not necessarily a kernel bug: an anonymous kernel
      // object hosts something that cannot outlive the process, such as an
      // accepted socket connection. A vat holding one across a restart, or a
      // message to one still sitting in the run queue from the previous
      // incarnation, arrives here with nothing registered.
      //
      // Rejecting rather than throwing is the point. A throw escapes the
      // crank and takes the run loop with it, so one unreachable reference
      // becomes a dead kernel — and the sweep in `Kernel.#init` cannot
      // prevent that on its own, since the object survives with its `kernel`
      // owner intact whenever a vat import or queued message still
      // references it. This mirrors what `KernelRouter` already does for a
      // delivery whose endpoint has vanished.
      this.#failMessage(
        message.result,
        'ENDPOINT_UNREACHABLE',
        `No registered service for ${target}`,
        carried,
      );
      return undefined;
    }
    const { methargs, result } = message;
    let method: string;
    let args: unknown[];
    try {
      [method, args] = kunser(methargs) as [string, unknown[]];
      assert.typeof(method, 'string');
      assert(Array.isArray(args));
    } catch (problem) {
      // The sender's doing, and a throw would kill the run loop at every start.
      this.#failMessage(result, 'DELIVERY_FAILED', problem, carried);
      return undefined;
    }
    const service = kernelService.service as Record<
      string,
      (...methodArgs: unknown[]) => unknown
    >;
    const callArgs = kernelService.withCaller
      ? [harden({ caller: sender, cause }), ...args]
      : args;

    return async () => {
      // Use E() so this works for both local objects and remote presences
      // (CapTP proxies whose methods aren't enumerable). It can throw, for a
      // method named `name` or `length` say; the executor turns that into a
      // rejection, where a throw from here would kill the run loop.
      new Promise((resolve) => {
        // oxlint-disable-next-line typescript/no-non-null-assertion
        resolve(E(service)[method]!(...callArgs));
      })
        .then(async (resultValue) =>
          result
            ? this.#settle([result, false, kser(resultValue)], carried)
            : undefined,
        )
        .catch(async (problem: unknown) => {
          if (!result) {
            this.#logger?.error('Error in kernel service method:', problem);
            return undefined;
          }
          return this.#settle(
            [
              result,
              true,
              makeKernelError('DELIVERY_FAILED', describe(problem)),
            ],
            carried,
          );
        })
        .catch((error: unknown) => {
          this.#logUndelivered(result, error);
        });
    };
  }

  /**
   * Settle a kernel service's result promise in a crank of its own: the
   * service settles whenever it likes, and a write made then would join
   * whatever crank is open and be lost if that one aborts.
   *
   * @param resolution - The result promise and what to settle it with.
   * @param trace - The trace the settlement carries on, or null.
   * @returns A promise that rejects if the crank aborted. A resolution the
   * inbox refused or discarded is logged instead: the kernel is stopping or
   * its store was wiped, and a second try would land after that.
   */
  async #settle(
    resolution: KernelOneResolution,
    trace: TraceContext | null,
  ): Promise<void> {
    let aborted = false;
    try {
      await this.#kernelQueue.enqueueInbox(
        'settle a kernel service result',
        async () => {
          const outcome = await attempt(() =>
            this.#kernelQueue.resolvePromises('kernel', [resolution], {
              immediate: false,
              trace,
            }),
          );
          aborted = 'failure' in outcome;
          return outcome;
        },
      );
    } catch (error) {
      if (aborted) {
        throw error;
      }
      this.#logUndelivered(resolution[0], error);
    }
  }

  /**
   * @param result - The result promise that was not settled.
   * @param error - Why.
   */
  #logUndelivered(result: KernelMessage['result'], error: unknown): void {
    this.#logger?.error(
      `Kernel service result ${result} could not be delivered:`,
      error,
    );
  }

  /**
   * Report a failed kernel service message by rejecting the caller's result
   * promise, inside the crank that delivers it. A message sent with no result
   * promise has nobody to report to, so the problem is logged instead.
   *
   * @param result - The kref of the message's result promise, if it has one.
   * @param code - The kernel error code to report to the caller.
   * @param problem - The error or description of what went wrong.
   * @param trace - The trace the rejection carries on, or null.
   */
  #failMessage(
    result: KRef | null | undefined,
    code: ExpectedKernelErrorCode,
    problem: unknown,
    trace: TraceContext | null = null,
  ): void {
    if (result) {
      this.#kernelQueue.resolvePromises(
        'kernel',
        [[result, true, makeKernelError(code, describe(problem))]],
        { trace },
      );
    } else {
      this.#logger?.error('Error in kernel service method:', problem);
    }
  }
}
