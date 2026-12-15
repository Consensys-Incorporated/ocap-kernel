import { attempt } from './KernelQueue.ts';
import type { KernelQueue } from './KernelQueue.ts';
import { kslot } from './liveslots/kernel-marshal.ts';
import type { KRef } from './types.ts';

/**
 * Stops hosting a handed-out object, once; resolves once the release is
 * committed. A call before the hosting is committed resolves at once and is
 * remembered: the object is released as soon as it is hosted, and `handOut`
 * rejects.
 */
export type ReleaseHosted = () => Promise<void>;

/**
 * What a kernel service uses to hand a vat an object of its own making, such
 * as a session or a stream reader, as an anonymous kernel object: reachable
 * only by reference, and hosted until the service releases it.
 */
export type KernelObjectHost = {
  /**
   * Host the object `make` returns, for a service method to return.
   *
   * @returns A reference to the object, once the hosting is committed: a
   * stand-in that reaches the object only from a vat, typed as the object for
   * the method that returns it. Rejects if nothing was hosted, or if `release`
   * was called first.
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
 * A service method runs outside the run loop, so hosting and releasing each
 * write the store in an inbox crank of their own, as IO's connections do.
 * Objects still hosted when the kernel stops are released at its next start,
 * with every other anonymous kernel object.
 *
 * @param options - Options.
 * @param options.owner - What hosts the objects.
 * @param options.kernelQueue - The kernel's queue.
 * @param options.registerAnonymous - Hosts an object as a kernel object.
 * @param options.releaseAnonymous - Stops hosting one.
 * @returns The host, and `releaseAll`, which releases everything it hosts
 * within the caller's crank: for the kernel to call before it wipes the store,
 * after which a kref may name another object.
 */
export const makeKernelObjectHost = ({
  owner,
  kernelQueue,
  registerAnonymous,
  releaseAnonymous,
}: KernelObjectHostOptions): {
  host: KernelObjectHost;
  releaseAll: () => void;
} => {
  // Each hosted kref's hand-out. A wipe empties this and the store may then
  // issue a kref again, so a release checks that the kref is still its own.
  const hosted = new Map<KRef, object>();

  const handOut = async <Made extends object>(
    make: (release: ReleaseHosted) => Made,
    label: string,
  ): Promise<Made> => {
    // `release` exists before the kref it releases, which the hosting gives.
    const state: { kref?: KRef; released?: Promise<void>; early?: true } = {};
    const releaseOnce: ReleaseHosted = async () => {
      const { kref } = state;
      if (kref === undefined) {
        state.early = true;
      } else {
        state.released ??= kernelQueue.enqueueInbox(
          `release an object of ${owner}`,
          async () =>
            attempt(() => {
              if (hosted.get(kref) === state) {
                hosted.delete(kref);
                releaseAnonymous(kref);
              }
            }),
        );
      }
      return state.released;
    };
    const made = make(releaseOnce);
    state.kref = await kernelQueue.enqueueInbox(
      `host an object of ${owner}`,
      async () =>
        attempt(() => {
          const kref = registerAnonymous(made, label);
          hosted.set(kref, state);
          return kref;
        }),
    );
    if (state.early) {
      await releaseOnce();
      throw new Error(`${label} of ${owner} was released before it was hosted`);
    }
    return kslot(state.kref, label) as Made;
  };

  const releaseAll = (): void => {
    for (const kref of hosted.keys()) {
      releaseAnonymous(kref);
    }
    hosted.clear();
  };

  return harden({ host: harden({ handOut }), releaseAll });
};
