import type { Logger } from '@consensys/logger';
import { describe, it, expect, vi } from 'vitest';

import { SubclusterServiceManager } from './SubclusterServiceManager.ts';
import type { SubclusterServiceFactory } from './SubclusterServiceManager.ts';
import type { KernelService } from '../KernelServiceManager.ts';
import { markStoreFaults } from '../store/utils/store-fault.ts';
import type { KRef } from '../types.ts';
import { asKRef, asSubclusterId } from '../../test/branded.ts';
import { makeImmediateKernelQueue } from '../../test/kernel-queue.ts';

const s1 = asSubclusterId('s1');
const s2 = asSubclusterId('s2');

type Session = { open: () => Promise<KRef> };

/**
 * @returns A manager over mocks that record what it does, in order, and the
 * services it registered by name.
 */
const makeManager = () => {
  const events: string[] = [];
  const services = new Map<string, Session>();
  let nextKref = 0;
  const registerService = vi.fn((name: string, service: object) => {
    events.push(`register ${name}`);
    services.set(name, service as Session);
    return { name } as KernelService;
  });
  const logError = vi.fn();
  const manager = new SubclusterServiceManager({
    kernelQueue: makeImmediateKernelQueue(),
    registerService,
    unregisterService: (name: string) => {
      events.push(`unregister ${name}`);
    },
    registerAnonymous: () => {
      nextKref += 1;
      return asKRef(`ko${nextKref}`);
    },
    releaseAnonymous: (kref: KRef) => {
      events.push(`release ${kref}`);
    },
    logger: { error: logError } as unknown as Logger,
  });
  /**
   * Open a session on a registered instance, as a vat would.
   *
   * @param name - The instance's name.
   * @returns The session's kref.
   */
  const open = async (name: string): Promise<KRef> => {
    const service = services.get(name);
    if (!service) {
      throw new Error(`no instance ${name}`);
    }
    return service.open();
  };
  return { manager, events, registerService, logError, open };
};

/**
 * A factory whose instances host a session per `open()` and record their
 * teardown.
 *
 * @param name - The service's name, for the record.
 * @param events - Where to record.
 * @returns The factory.
 */
const makeFactory =
  (name: string, events: string[]): SubclusterServiceFactory =>
  ({ subclusterId, host }) => ({
    service: { open: async () => host.host({}, `${name} session`) },
    destroy: () => {
      events.push(`destroy ${name}:${subclusterId}`);
    },
  });

describe('SubclusterServiceManager', () => {
  it('names an instance by its subcluster and service', () => {
    expect(SubclusterServiceManager.instanceName(s1, 'lms')).toBe('svc:s1:lms');
  });

  it('reports how a service is registered', () => {
    const { manager, events } = makeManager();
    manager.register({
      name: 'lms',
      factory: makeFactory('lms', events),
      systemOnly: true,
    });

    expect([manager.get('lms'), manager.get('other')]).toStrictEqual([
      { systemOnly: true },
      undefined,
    ]);
  });

  it('refuses a second registration under one name', () => {
    const { manager, events } = makeManager();
    manager.register({ name: 'lms', factory: makeFactory('lms', events) });

    expect(() =>
      manager.register({ name: 'lms', factory: makeFactory('lms', events) }),
    ).toThrow('Per-subcluster service "lms" is already registered');
  });

  it('refuses a name in a scoped namespace', () => {
    const { manager, events } = makeManager();

    expect(() =>
      manager.register({
        name: 'svc:s2:lms',
        factory: makeFactory('lms', events),
      }),
    ).toThrow('Service name "svc:s2:lms" is reserved');
  });

  it('makes an instance of each per-subcluster service a subcluster names', async () => {
    const { manager, events, registerService } = makeManager();
    manager.register({
      name: 'lms',
      factory: makeFactory('lms', events),
      systemOnly: true,
    });

    await manager.create(s1, ['lms', 'shared']);

    expect(registerService.mock.calls).toStrictEqual([
      ['svc:s1:lms', { open: expect.any(Function) }, { systemOnly: true }],
    ]);
  });

  it("destroys a subcluster's instances last made first, releasing what each hosted", async () => {
    const { manager, events, open } = makeManager();
    manager.register({ name: 'a', factory: makeFactory('a', events) });
    manager.register({ name: 'b', factory: makeFactory('b', events) });
    await manager.create(s1, ['a', 'b']);
    await manager.create(s2, ['a']);
    await open('svc:s1:a');
    await open('svc:s1:b');
    await open('svc:s2:a');
    events.length = 0;

    await manager.destroy(s1);
    await manager.destroy(s1);

    expect(events).toStrictEqual([
      'unregister svc:s1:b',
      'destroy b:s1',
      'release ko2',
      'unregister svc:s1:a',
      'destroy a:s1',
      'release ko1',
    ]);
  });

  it("destroys every subcluster's instances", async () => {
    const { manager, events, open } = makeManager();
    manager.register({ name: 'a', factory: makeFactory('a', events) });
    await manager.create(s1, ['a']);
    await manager.create(s2, ['a']);
    await open('svc:s1:a');
    await open('svc:s2:a');
    events.length = 0;

    await manager.destroyAll();

    expect(events).toStrictEqual([
      'unregister svc:s1:a',
      'destroy a:s1',
      'release ko1',
      'unregister svc:s2:a',
      'destroy a:s2',
      'release ko2',
    ]);
  });

  it('stops every instance once, writing nothing and refusing later hosting', async () => {
    const { manager, events, open } = makeManager();
    manager.register({ name: 'a', factory: makeFactory('a', events) });
    manager.register({ name: 'b', factory: makeFactory('b', events) });
    await manager.create(s1, ['a', 'b']);
    await manager.create(s2, ['a']);
    await open('svc:s1:a');
    events.length = 0;

    await manager.stopAll();
    await manager.stopAll();
    const late = await open('svc:s1:a').catch((error: Error) => error.message);

    expect({ events, late }).toStrictEqual({
      events: ['destroy b:s1', 'destroy a:s1', 'destroy a:s2'],
      late: 'Service "svc:s1:a" is gone; "a session" was not hosted',
    });
  });

  it('destroys the instances already made when a factory fails', async () => {
    const { manager, events } = makeManager();
    manager.register({ name: 'a', factory: makeFactory('a', events) });
    manager.register({
      name: 'b',
      factory: async () => {
        throw new Error('no model');
      },
    });

    await expect(manager.create(s1, ['a', 'b'])).rejects.toThrow('no model');
    await manager.destroy(s1);

    expect(events).toStrictEqual([
      'register svc:s1:a',
      'unregister svc:s1:a',
      'destroy a:s1',
    ]);
  });

  it('destroys an instance whose registration fails, without unregistering it', async () => {
    const { manager, events, registerService } = makeManager();
    manager.register({ name: 'a', factory: makeFactory('a', events) });
    registerService.mockImplementationOnce(() => {
      throw new Error('taken');
    });

    await expect(manager.create(s1, ['a'])).rejects.toThrow('taken');

    expect(events).toStrictEqual(['destroy a:s1']);
  });

  it('refuses hosting once an instance is destroyed', async () => {
    const { manager, events, open } = makeManager();
    manager.register({ name: 'a', factory: makeFactory('a', events) });
    await manager.create(s1, ['a']);
    const service = { open: async () => open('svc:s1:a') };
    await manager.destroy(s1);

    await expect(service.open()).rejects.toThrow(
      'Service "svc:s1:a" is gone; "a session" was not hosted',
    );
  });

  it('rejects hosting from inside the factory rather than waiting on the crank', async () => {
    const { manager } = makeManager();
    manager.register({
      name: 'a',
      factory: async ({ host }) => {
        await host.host({}, 'too early');
        return { service: {} };
      },
    });

    await expect(manager.create(s1, ['a'])).rejects.toThrow(
      'Service "svc:s1:a" cannot host "too early" while it is being made or destroyed',
    );
  });

  it('logs a destroy that throws, and still releases what the instance hosted', async () => {
    const { manager, events, logError, open } = makeManager();
    manager.register({
      name: 'a',
      factory: ({ host }) => ({
        service: { open: async () => host.host({}, 'session') },
        destroy: () => {
          throw new Error('stuck');
        },
      }),
    });
    await manager.create(s1, ['a']);
    await open('svc:s1:a');
    events.length = 0;

    await manager.destroy(s1);

    expect({
      events,
      logged: logError.mock.calls.map(([message]) => message),
    }).toStrictEqual({
      events: ['unregister svc:s1:a', 'release ko1'],
      logged: ['Error destroying service "svc:s1:a":'],
    });
  });

  it('lets a store fault in a destroy through', async () => {
    const { manager } = makeManager();
    const fault = new Error('SQLITE_FULL');
    const store = markStoreFaults({
      get: () => {
        throw fault;
      },
    } as never);
    manager.register({
      name: 'a',
      factory: () => ({
        service: {},
        destroy: () => {
          store.get('key');
        },
      }),
    });
    await manager.create(s1, ['a']);

    await expect(manager.destroy(s1)).rejects.toThrow(fault);
  });
});
