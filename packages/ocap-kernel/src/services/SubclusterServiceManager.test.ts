import { describe, it, expect, vi } from 'vitest';

import { SubclusterServiceManager } from './SubclusterServiceManager.ts';
import type { SubclusterServiceFactory } from './SubclusterServiceManager.ts';
import type { KernelQueue } from '../KernelQueue.ts';
import type { KernelService } from '../KernelServiceManager.ts';
import type { KRef } from '../types.ts';
import { asKRef, asSubclusterId } from '../../test/branded.ts';

const s1 = asSubclusterId('s1');
const s2 = asSubclusterId('s2');

/**
 * A queue whose inbox runs each item at once, as before the run loop starts.
 *
 * @returns The queue.
 */
const makeKernelQueue = (): KernelQueue =>
  ({
    enqueueInbox: vi.fn(
      async (
        _what: string,
        work: Parameters<KernelQueue['enqueueInbox']>[1],
      ) => {
        const outcome = await work();
        if ('failure' in outcome) {
          throw outcome.failure;
        }
        return outcome.value;
      },
    ),
  }) as unknown as KernelQueue;

const makeManager = () => {
  const events: string[] = [];
  let nextKref = 0;
  const registerService = vi.fn((name: string) => {
    events.push(`register ${name}`);
    return { name } as KernelService;
  });
  const unregisterService = vi.fn((name: string) => {
    events.push(`unregister ${name}`);
  });
  const releaseAnonymous = vi.fn((kref: KRef) => {
    events.push(`release ${kref}`);
  });
  const manager = new SubclusterServiceManager({
    kernelQueue: makeKernelQueue(),
    registerService,
    unregisterService,
    registerAnonymous: () => {
      nextKref += 1;
      return asKRef(`ko${nextKref}`);
    },
    releaseAnonymous,
  });
  return { manager, events, registerService };
};

/**
 * A factory whose instances host one object each and record their teardown.
 *
 * @param name - The service's name, for the record.
 * @param events - Where to record.
 * @returns The factory.
 */
const makeFactory =
  (name: string, events: string[]): SubclusterServiceFactory =>
  async ({ subclusterId, host }) => {
    await host.host({}, `${name} session`);
    return {
      service: { name, subclusterId },
      destroy: () => {
        events.push(`destroy ${name}:${subclusterId}`);
      },
    };
  };

describe('SubclusterServiceManager', () => {
  it('names an instance by its subcluster and service', () => {
    expect(SubclusterServiceManager.instanceName(s1, 'lms')).toBe('svc:s1:lms');
  });

  it('reports how a service is registered', () => {
    const { manager, events } = makeManager();
    manager.register('lms', makeFactory('lms', events), { systemOnly: true });

    expect([manager.get('lms'), manager.get('other')]).toStrictEqual([
      { systemOnly: true },
      undefined,
    ]);
  });

  it('refuses a second registration under one name', () => {
    const { manager, events } = makeManager();
    manager.register('lms', makeFactory('lms', events));

    expect(() => manager.register('lms', makeFactory('lms', events))).toThrow(
      'Per-subcluster service "lms" is already registered',
    );
  });

  it('makes an instance of each per-subcluster service a subcluster names', async () => {
    const { manager, events, registerService } = makeManager();
    manager.register('lms', makeFactory('lms', events), { systemOnly: true });

    await manager.create(s1, ['lms', 'shared']);

    expect(registerService.mock.calls).toStrictEqual([
      ['svc:s1:lms', { name: 'lms', subclusterId: 's1' }, { systemOnly: true }],
    ]);
  });

  it('destroys a subcluster’s instances last made first, releasing what each hosted', async () => {
    const { manager, events } = makeManager();
    manager.register('a', makeFactory('a', events));
    manager.register('b', makeFactory('b', events));
    await manager.create(s1, ['a', 'b']);
    await manager.create(s2, ['a']);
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

  it('destroys every subcluster’s instances', async () => {
    const { manager, events } = makeManager();
    manager.register('a', makeFactory('a', events));
    await manager.create(s1, ['a']);
    await manager.create(s2, ['a']);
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

  it('destroys the instances already made when a factory fails', async () => {
    const { manager, events } = makeManager();
    manager.register('a', makeFactory('a', events));
    manager.register('b', async () => {
      throw new Error('no model');
    });

    await expect(manager.create(s1, ['a', 'b'])).rejects.toThrow('no model');
    await manager.destroy(s1);

    expect(events).toStrictEqual([
      'register svc:s1:a',
      'unregister svc:s1:a',
      'destroy a:s1',
      'release ko1',
    ]);
  });

  it('destroys an instance whose registration fails, without unregistering it', async () => {
    const { manager, events, registerService } = makeManager();
    manager.register('a', makeFactory('a', events));
    registerService.mockImplementationOnce(() => {
      throw new Error('taken');
    });

    await expect(manager.create(s1, ['a'])).rejects.toThrow('taken');

    expect(events).toStrictEqual(['destroy a:s1', 'release ko1']);
  });

  it('refuses hosting once an instance is destroyed', async () => {
    const { manager } = makeManager();
    let host: Parameters<SubclusterServiceFactory>[0]['host'] | undefined;
    manager.register('a', ({ host: given }) => {
      host = given;
      return { service: {} };
    });
    await manager.create(s1, ['a']);
    await manager.destroy(s1);

    await expect(host?.host({}, 'late')).rejects.toThrow(
      'Service "svc:s1:a" is gone; "late" was not hosted',
    );
  });
});
