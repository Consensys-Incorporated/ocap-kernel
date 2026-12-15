import { attempt } from './KernelQueue.ts';
import type { KernelQueue } from './KernelQueue.ts';
import { kslot } from './liveslots/kernel-marshal.ts';
import type { KRef } from './types.ts';

/**
 * Stops hosting a handed-out object, once. It does nothing before the hosting
 * is committed, which only `make` itself could call it before: nothing else
 * can reach the object yet.
 */
export type ReleaseHosted = () => Promise<void>;

/**
 * What a kernel service uses to hand a vat an object of its own making, such
 * as a session or a stream reader, as an anonymous kernel object: reachable
 * only by reference, and hosted until the service releases it.
 */
export type KernelObjectHost = {
  /**
   * Host `object` as a kernel object reachable only by reference.
   *
   * @returns Its kref, for `kslot`, once the hosting is committed; rejects
   * only if nothing was hosted.
   */
  register: (object: object, label: string) => Promise<KRef>;
  /**
   * Stop hosting an object this host hosted; resolves once the release is
   * committed. Does nothing for any other kref.
   */
  release: (kref: KRef) => Promise<void>;
  /**
   * Host the object `make` returns, for a service method to return.
   *
   * @returns A reference to the object, once the hosting is committed: a
   * stand-in that reaches the object only from a vat, typed as the object for
   * the method that returns it.
   */
  handOut: <Made extends object>(
    make: (release: ReleaseHosted) => Made,
    label: string,
  ) => Promise<Made>;
};

/**
 * A kernel service for `Kernel.make`'s `kernelServices`: the service object,
 * or a function that makes it given a host of its own, for a service that
 * hands out objects.
 */
export type KernelServiceRegistration =
  | { name: string; service: object }
  | { name: string; makeService: (host: KernelObjectHost) => object };

type KernelObjectHostOptions = {
  /** What hosts the objects, completing "host an object of ...". */
  owner: string;
  kernelQueue: KernelQueue;
  registerAnonymous: (object: object, label: string) => KRef;
  releaseAnonymous: (kref: KRef) => void;
};

/**
 * Make a host for the objects one kernel service hands out.
 *
 * A service method runs outside the run loop, so `register` and `release` each
 * write the store in an inbox crank of their own, as IO's connections do.
 * Objects still hosted when the kernel stops are released at its next start,
 * with every other anonymous kernel object.
 *
 * @param options - Options.
 * @param options.owner - What hosts the objects.
 * @param options.kernelQueue - The kernel's queue.
 * @param options.registerAnonymous - Hosts an object as a kernel object.
 * @param options.releaseAnonymous - Stops hosting one.
 * @returns The host.
 */
export const makeKernelObjectHost = ({
  owner,
  kernelQueue,
  registerAnonymous,
  releaseAnonymous,
}: KernelObjectHostOptions): KernelObjectHost => {
  const hosted = new Set<KRef>();

  const register = async (object: object, label: string): Promise<KRef> =>
    kernelQueue.enqueueInbox(`host an object of ${owner}`, async () =>
      attempt(() => {
        const kref = registerAnonymous(object, label);
        hosted.add(kref);
        return kref;
      }),
    );

  const release = async (kref: KRef): Promise<void> =>
    kernelQueue.enqueueInbox(`release an object of ${owner}`, async () =>
      attempt(() => {
        // Another owner's object is not this host's to release.
        if (hosted.delete(kref)) {
          releaseAnonymous(kref);
        }
      }),
    );

  const handOut = async <Made extends object>(
    make: (release: ReleaseHosted) => Made,
    label: string,
  ): Promise<Made> => {
    // `release` exists before the kref it releases, which the hosting gives.
    const state: { kref?: KRef; released?: Promise<void> } = {};
    const releaseOnce: ReleaseHosted = async () => {
      if (state.kref !== undefined) {
        state.released ??= release(state.kref);
      }
      return state.released;
    };
    state.kref = await register(make(releaseOnce), label);
    return kslot(state.kref, label) as Made;
  };

  return harden({ register, release, handOut });
};
