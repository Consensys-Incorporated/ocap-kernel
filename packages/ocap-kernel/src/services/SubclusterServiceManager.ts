import type { Logger } from '@consensys/logger';

import { ObjectHost } from './ObjectHost.ts';
import type {
  ObjectHostFacet,
  RegisterAnonymous,
  ReleaseAnonymous,
} from './ObjectHost.ts';
import type { KernelQueue } from '../KernelQueue.ts';
import type { KernelService } from '../KernelServiceManager.ts';
import { isStoreFault } from '../store/utils/store-fault.ts';
import type { SubclusterId } from '../types.ts';

/**
 * Whether a name is in a namespace the kernel registers per subcluster
 * (`svc:` and `io:`), which a config may not name directly: it would reach
 * another subcluster's instance.
 *
 * @param name - A service name.
 * @returns True if it is reserved.
 */
export const isScopedServiceName = (name: string): boolean =>
  name.startsWith('svc:') || name.startsWith('io:');

/**
 * One subcluster's instance of a per-subcluster service.
 */
export type SubclusterServiceInstance = {
  /** The object the subcluster's bootstrap vat is handed. */
  service: object;
  /**
   * Stop the instance's own work, such as in-flight requests, when its
   * subcluster goes or the kernel stops. With its subcluster, what it hosted
   * is released after this, whether or not it is given. `host` and `release`
   * reject during it: it runs inside a crank, or as the kernel goes away.
   */
  destroy?: () => void | Promise<void>;
};

/**
 * Make a service's instance for one subcluster. It runs inside the launch's
 * crank, or at boot, so it returns promptly, and `host` and `release` reject
 * until it has returned.
 */
export type SubclusterServiceFactory = (options: {
  subclusterId: SubclusterId;
  /** Hosts the objects the instance hands out, until its subcluster goes. */
  host: ObjectHostFacet;
}) => SubclusterServiceInstance | Promise<SubclusterServiceInstance>;

/**
 * A per-subcluster service: its name, the factory for each subcluster's
 * instance, and whether only system subclusters may name it.
 */
export type SubclusterServiceRegistration = {
  name: string;
  factory: SubclusterServiceFactory;
  systemOnly?: boolean;
};

type Registration = {
  factory: SubclusterServiceFactory;
  systemOnly: boolean;
};

type Instance = {
  serviceName: string;
  host: ObjectHost;
  destroy: SubclusterServiceInstance['destroy'];
};

type SubclusterServiceManagerOptions = {
  kernelQueue: KernelQueue;
  registerService: (
    name: string,
    service: object,
    options?: { systemOnly?: boolean },
  ) => KernelService;
  unregisterService: (name: string) => void;
  registerAnonymous: RegisterAnonymous;
  releaseAnonymous: ReleaseAnonymous;
  logger?: Logger;
};

/**
 * Makes a per-subcluster service's instance when a subcluster that names it in
 * `services` launches, or is restored at boot, and destroys it with the
 * subcluster, releasing what it hosted.
 *
 * An instance is registered under `svc:<subclusterId>:<name>`, so the kref a
 * vat holds for it is the same in every incarnation. `create` and `destroy`
 * write the store directly: their callers are inside a crank or run at boot.
 */
export class SubclusterServiceManager {
  readonly #kernelQueue: KernelQueue;

  readonly #registerService: SubclusterServiceManagerOptions['registerService'];

  readonly #unregisterService: SubclusterServiceManagerOptions['unregisterService'];

  readonly #registerAnonymous: RegisterAnonymous;

  readonly #releaseAnonymous: ReleaseAnonymous;

  readonly #logger: Logger | undefined;

  readonly #registrations = new Map<string, Registration>();

  readonly #instances = new Map<SubclusterId, Instance[]>();

  /**
   * @param options - Constructor options.
   * @param options.kernelQueue - The kernel's queue.
   * @param options.registerService - Registers a named kernel service.
   * @param options.unregisterService - Unregisters one.
   * @param options.registerAnonymous - Hosts an object as a kernel object.
   * @param options.releaseAnonymous - Stops hosting one.
   * @param options.logger - Optional logger.
   */
  constructor({
    kernelQueue,
    registerService,
    unregisterService,
    registerAnonymous,
    releaseAnonymous,
    logger,
  }: SubclusterServiceManagerOptions) {
    this.#kernelQueue = kernelQueue;
    this.#registerService = registerService;
    this.#unregisterService = unregisterService;
    this.#registerAnonymous = registerAnonymous;
    this.#releaseAnonymous = releaseAnonymous;
    this.#logger = logger;
    harden(this);
  }

  /**
   * The name a subcluster's instance of a service is registered under.
   *
   * @param subclusterId - The subcluster.
   * @param name - The service's name.
   * @returns The instance's name.
   */
  static instanceName(subclusterId: SubclusterId, name: string): string {
    return `svc:${subclusterId}:${name}`;
  }

  /**
   * Register a per-subcluster service.
   *
   * @param registration - The registration.
   * @param registration.name - The name subclusters give in `services`.
   * @param registration.factory - Makes each subcluster's instance.
   * @param registration.systemOnly - Whether only system subclusters may
   * name it.
   */
  register({
    name,
    factory,
    systemOnly = false,
  }: SubclusterServiceRegistration): void {
    if (isScopedServiceName(name)) {
      throw new Error(`Service name "${name}" is reserved`);
    }
    if (this.#registrations.has(name)) {
      throw new Error(`Per-subcluster service "${name}" is already registered`);
    }
    this.#registrations.set(name, { factory, systemOnly });
  }

  /**
   * @param name - A service name.
   * @returns How it is registered, if it is a per-subcluster service.
   */
  get(name: string): { systemOnly: boolean } | undefined {
    const registration = this.#registrations.get(name);
    return registration && { systemOnly: registration.systemOnly };
  }

  /**
   * Make a subcluster's instance of each per-subcluster service it names. If
   * one fails, those already made are destroyed before the failure is thrown.
   *
   * @param subclusterId - The subcluster.
   * @param names - The services its config names.
   */
  async create(
    subclusterId: SubclusterId,
    names: readonly string[],
  ): Promise<void> {
    const instances: Instance[] = [];
    for (const name of names) {
      const registration = this.#registrations.get(name);
      if (!registration) {
        continue;
      }
      const serviceName = SubclusterServiceManager.instanceName(
        subclusterId,
        name,
      );
      const host = new ObjectHost({
        owner: `Service "${serviceName}"`,
        kind: `an object of ${name}`,
        kernelQueue: this.#kernelQueue,
        registerAnonymous: this.#registerAnonymous,
        releaseAnonymous: this.#releaseAnonymous,
      });
      let made: Instance | undefined;
      try {
        const { service, destroy } = await host.whileInCrank(async () =>
          registration.factory(harden({ subclusterId, host: host.facet() })),
        );
        made = { serviceName, host, destroy };
        this.#registerService(serviceName, service, {
          systemOnly: registration.systemOnly,
        });
        instances.push(made);
      } catch (error) {
        if (made) {
          await this.#destroyInstance(made, { registered: false });
        } else {
          host.close();
        }
        await this.#destroyInstances(instances);
        throw error;
      }
    }
    if (instances.length > 0) {
      this.#instances.set(subclusterId, instances);
    }
  }

  /**
   * Destroy a subcluster's instances: unregister each, stop its work, and
   * release what it hosted.
   *
   * @param subclusterId - The subcluster.
   */
  async destroy(subclusterId: SubclusterId): Promise<void> {
    const instances = this.#instances.get(subclusterId);
    if (!instances) {
      return;
    }
    this.#instances.delete(subclusterId);
    await this.#destroyInstances(instances);
  }

  /**
   * Destroy every subcluster's instances, for a kernel reset.
   */
  async destroyAll(): Promise<void> {
    for (const subclusterId of [...this.#instances.keys()]) {
      await this.destroy(subclusterId);
    }
  }

  /**
   * Stop every instance's own work, for a kernel that is going away. Nothing
   * is written: the next start releases what the instances hosted. No
   * instance is stopped twice.
   */
  async stopAll(): Promise<void> {
    const all = [...this.#instances.values()];
    this.#instances.clear();
    for (const instances of all) {
      for (const instance of [...instances].reverse()) {
        await this.#stopInstance(instance);
        instance.host.abandon();
      }
    }
  }

  /**
   * @param instances - The instances to destroy, last made first.
   */
  async #destroyInstances(instances: Instance[]): Promise<void> {
    for (const instance of [...instances].reverse()) {
      await this.#destroyInstance(instance, { registered: true });
    }
  }

  /**
   * @param instance - The instance.
   * @param options - Options.
   * @param options.registered - Whether it was registered as a service.
   */
  async #destroyInstance(
    instance: Instance,
    { registered }: { registered: boolean },
  ): Promise<void> {
    if (registered) {
      this.#unregisterService(instance.serviceName);
    }
    await this.#stopInstance(instance);
    instance.host.close();
  }

  /**
   * Run an instance's `destroy`, logging what it throws unless the store
   * failed.
   *
   * @param instance - The instance.
   */
  async #stopInstance(instance: Instance): Promise<void> {
    try {
      await instance.host.whileInCrank(async () => instance.destroy?.());
    } catch (error) {
      if (isStoreFault(error)) {
        throw error;
      }
      this.#logger?.error(
        `Error destroying service "${instance.serviceName}":`,
        error,
      );
    }
  }
}
harden(SubclusterServiceManager);

/**
 * A kernel service the host registers when the kernel is made: one object
 * every subcluster shares, or a factory for one instance per subcluster.
 */
export type KernelServiceRegistration =
  | { name: string; service: object }
  | SubclusterServiceRegistration;
