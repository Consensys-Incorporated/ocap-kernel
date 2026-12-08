import type { KernelQueue } from '../KernelQueue.ts';
import { kslot } from '../liveslots/kernel-marshal.ts';
import type { KRef } from '../types.ts';

export type RegisterAnonymous = (object: object, label: string) => KRef;
export type ReleaseAnonymous = (kref: KRef) => void;

/**
 * What a kernel service uses to hand a vat an object of its own making, such
 * as a session, and to stop hosting it.
 */
export type ObjectHostFacet = {
  /**
   * Host `object` as a kernel object reachable only by reference.
   *
   * @returns Its kref, for `kslot`, once the hosting is committed. Rejects
   * once the host is closed.
   */
  host: (object: object, label: string) => Promise<KRef>;
  /** Stop hosting an object; resolves once the release is committed. */
  release: (kref: KRef) => Promise<void>;
  /**
   * Host the object `make` returns, for a service method to return.
   *
   * @returns A reference to the object, once the hosting is committed: a
   * stand-in that reaches the object only from a vat, typed as the object for
   * the method that returns it. Rejects if the host refuses it, or closes as
   * it commits.
   */
  handOut: <Made extends object>(
    make: (release: ReleaseHosted) => Made,
    label: string,
  ) => Promise<Made>;
};

/**
 * Stops hosting a handed-out object, once. It does nothing before the hosting
 * is committed, which only `make` itself could call it before: nothing else
 * can reach the object yet.
 */
export type ReleaseHosted = () => Promise<void>;

type ObjectHostOptions = {
  /** What hosts the objects, for the refusal once it is closed. */
  owner: string;
  /** What each object is, completing "host ..." (e.g. `an IO connection`). */
  kind: string;
  kernelQueue: KernelQueue;
  registerAnonymous: RegisterAnonymous;
  releaseAnonymous: ReleaseAnonymous;
};

/**
 * Hosts the objects one owner hands out, and releases whatever is left when
 * the owner goes.
 *
 * `host` and `release` are for the owner's service methods, which run outside
 * the run loop, so each writes the store in an inbox crank of its own.
 * `close` is for the owner's teardown, which runs inside a crank or at boot,
 * so it writes the store directly: awaiting the inbox from inside a crank
 * would never return.
 */
export class ObjectHost {
  readonly #owner: string;

  readonly #kind: string;

  readonly #kernelQueue: KernelQueue;

  readonly #registerAnonymous: RegisterAnonymous;

  readonly #releaseAnonymous: ReleaseAnonymous;

  readonly #hosted = new Set<KRef>();

  #closed = false;

  #inCrank = false;

  /**
   * @param options - Constructor options.
   * @param options.owner - What hosts the objects.
   * @param options.kind - What each object is.
   * @param options.kernelQueue - The kernel's queue.
   * @param options.registerAnonymous - Hosts an object as a kernel object.
   * @param options.releaseAnonymous - Stops hosting one.
   */
  constructor({
    owner,
    kind,
    kernelQueue,
    registerAnonymous,
    releaseAnonymous,
  }: ObjectHostOptions) {
    this.#owner = owner;
    this.#kind = kind;
    this.#kernelQueue = kernelQueue;
    this.#registerAnonymous = registerAnonymous;
    this.#releaseAnonymous = releaseAnonymous;
    harden(this);
  }

  /**
   * @param object - The object to host.
   * @param label - A diagnostic label.
   * @returns Its kref, once the hosting is committed.
   */
  async host(object: object, label: string): Promise<KRef> {
    this.#assertNotInCrank(`host "${label}"`);
    return this.#kernelQueue.enqueueInbox(`host ${this.#kind}`, () => {
      if (this.#closed) {
        // Queued behind the crank that closed this host, so nothing would
        // release it.
        return {
          failure: new Error(
            `${this.#owner} is gone; "${label}" was not hosted`,
          ),
        };
      }
      const kref = this.#registerAnonymous(object, label);
      this.#hosted.add(kref);
      return { value: kref };
    });
  }

  /**
   * @param kref - The kref `host` gave.
   * @returns A promise that resolves once the release is committed.
   */
  async release(kref: KRef): Promise<void> {
    this.#assertNotInCrank(`release ${kref}`);
    return this.#kernelQueue.enqueueInbox(`release ${this.#kind}`, () => {
      // Only what this host hosted: a kref from anywhere else may be another
      // owner's object, or a named service.
      if (!this.#closed && this.#hosted.delete(kref)) {
        this.#releaseAnonymous(kref);
      }
      return { value: undefined };
    });
  }

  /**
   * @param make - Makes the object, given what releases it.
   * @param label - A diagnostic label, and the reference's interface name.
   * @returns A reference to the object, once the hosting is committed.
   */
  async handOut<Made extends object>(
    make: (release: ReleaseHosted) => Made,
    label: string,
  ): Promise<Made> {
    // `release` exists before the kref it releases, which the hosting gives.
    const hosted: { kref?: KRef; released?: Promise<void> } = {};
    const release: ReleaseHosted = async () => {
      if (hosted.kref !== undefined) {
        hosted.released ??= this.release(hosted.kref);
      }
      return hosted.released;
    };
    hosted.kref = await this.host(make(release), label);
    if (this.#closed) {
      // Closed after the hosting committed, which released the object.
      throw new Error(`${this.#owner} is gone; "${label}" is no longer hosted`);
    }
    return kslot(hosted.kref, label) as Made;
  }

  /**
   * Run the owner's own work inside a crank, such as making or destroying it,
   * during which `host` and `release` reject: their inbox work would wait for
   * the end of the crank that is waiting for them.
   *
   * @param work - The work.
   * @returns What the work returns.
   */
  async whileInCrank<Value>(
    work: () => Promise<Value> | Value,
  ): Promise<Value> {
    this.#inCrank = true;
    try {
      return await work();
    } finally {
      this.#inCrank = false;
    }
  }

  /**
   * @param what - What was asked, for the error.
   */
  #assertNotInCrank(what: string): void {
    if (this.#inCrank) {
      throw new Error(
        `${this.#owner} cannot ${what} while it is being made or destroyed`,
      );
    }
  }

  /**
   * Refuse any further hosting and release everything still hosted. Call it
   * from inside a crank or at boot.
   */
  close(): void {
    this.#closed = true;
    for (const kref of this.#hosted) {
      this.#releaseAnonymous(kref);
    }
    this.#hosted.clear();
  }

  /**
   * Refuse any further hosting or release, writing nothing, for a kernel that
   * is going away: before its run loop starts, the inbox runs work at once.
   */
  abandon(): void {
    this.#closed = true;
  }

  /**
   * @returns The facet a service is given.
   */
  facet(): ObjectHostFacet {
    return harden({
      host: async (object: object, label: string) => this.host(object, label),
      release: async (kref: KRef) => this.release(kref),
      handOut: async <Made extends object>(
        make: (release: ReleaseHosted) => Made,
        label: string,
      ) => this.handOut(make, label),
    });
  }
}
harden(ObjectHost);
