import { unlink } from 'node:fs/promises';

import { makeSQLKernelDatabase } from '@metamask/kernel-store/sqlite/nodejs';
import { makeDefaultExo, waitUntilQuiescent } from '@metamask/kernel-utils';
import { NodejsPlatformServices } from '@metamask/kernel-node-runtime';
import { kslot, kunser } from '@metamask/ocap-kernel';
import type {
  ClusterConfig,
  Kernel,
  KRef,
  ObjectHostFacet,
  SubclusterServiceFactory,
} from '@metamask/ocap-kernel';
import { afterEach, describe, expect, it } from 'vitest';

import {
  getBundleSpec,
  makeAuditedKernelOptions,
  makeTestLogger,
  makeTrackedKernel,
} from './utils.ts';

const config: ClusterConfig = {
  bootstrap: 'main',
  services: ['sessions'],
  vats: { main: { bundleSpec: getBundleSpec('session-vat') } },
};

/**
 * A per-subcluster service whose `open()` hosts a session that reads back its
 * subcluster's ID.
 *
 * @returns The factory, what it records, and each subcluster's host.
 */
const makeSessions = () => {
  const events: string[] = [];
  const hosts = new Map<string, ObjectHostFacet>();
  const factory: SubclusterServiceFactory = ({ subclusterId, host }) => {
    hosts.set(subclusterId, host);
    return {
      service: makeDefaultExo('sessions', {
        async open() {
          // The session's `close` needs the kref that hosting it gives.
          const hosted: { kref?: KRef } = {};
          const session = makeDefaultExo('session', {
            read: () => `hello from ${subclusterId}`,
            async close() {
              if (hosted.kref) {
                await host.release(hosted.kref);
                events.push(`released a session of ${subclusterId}`);
              }
            },
          });
          hosted.kref = await host.host(session, `session of ${subclusterId}`);
          events.push(`hosted a session of ${subclusterId}`);
          return kslot(hosted.kref, 'session');
        },
      }),
      destroy: () => {
        events.push(`destroyed the instance of ${subclusterId}`);
      },
    };
  };
  return { factory, events, hosts };
};

/**
 * @param factory - The `sessions` service's factory.
 * @param options - Options.
 * @param options.dbFilename - The database, in memory unless given.
 * @param options.resetStorage - Whether to start from an empty store.
 * @param options.systemOnly - Whether `sessions` is for system subclusters.
 * @returns A kernel with `sessions` registered per subcluster.
 */
const makeKernelWithSessions = async (
  factory: SubclusterServiceFactory,
  {
    dbFilename = ':memory:',
    resetStorage = true,
    systemOnly = false,
  }: { dbFilename?: string; resetStorage?: boolean; systemOnly?: boolean } = {},
): Promise<Kernel> => {
  const kernelDatabase = await makeSQLKernelDatabase({ dbFilename });
  const { logger } = makeTestLogger();
  return makeTrackedKernel(
    new NodejsPlatformServices({ logger: logger.subLogger('workers') }),
    kernelDatabase,
    {
      resetStorage,
      logger,
      kernelServices: [
        { name: 'sessions', perSubcluster: factory, systemOnly },
      ],
      ...makeAuditedKernelOptions(),
    },
  );
};

/**
 * @param kernel - The kernel.
 * @param root - A vat root's kref.
 * @param method - The method to call.
 * @returns What it returned.
 */
const call = async (
  kernel: Kernel,
  root: KRef,
  method: string,
): Promise<unknown> => kunser(await kernel.queueMessage(root, method, []));

describe('per-subcluster kernel services', () => {
  it('gives each subcluster an instance of its own', async () => {
    const { factory, events } = makeSessions();
    const kernel = await makeKernelWithSessions(factory);
    const first = await kernel.launchSubcluster(config);
    const second = await kernel.launchSubcluster(config);

    const texts = [
      await call(kernel, first.rootKref, 'readSession'),
      await call(kernel, second.rootKref, 'readSession'),
    ];
    await waitUntilQuiescent(100);

    const [s1, s2] = [first.subclusterId, second.subclusterId];
    expect({ texts, events }).toStrictEqual({
      texts: [`hello from ${s1}`, `hello from ${s2}`],
      events: [
        `hosted a session of ${s1}`,
        `released a session of ${s1}`,
        `hosted a session of ${s2}`,
        `released a session of ${s2}`,
      ],
    });
  });

  it("destroys a terminated subcluster's instance and refuses its hosting", async () => {
    const { factory, events, hosts } = makeSessions();
    const kernel = await makeKernelWithSessions(factory);
    const { subclusterId, rootKref } = await kernel.launchSubcluster(config);
    expect(await call(kernel, rootKref, 'keepSession')).toBe(
      `hello from ${subclusterId}`,
    );

    await kernel.terminateSubcluster(subclusterId);
    await waitUntilQuiescent(100);

    expect(events).toStrictEqual([
      `hosted a session of ${subclusterId}`,
      `destroyed the instance of ${subclusterId}`,
    ]);
    await expect(hosts.get(subclusterId)?.host({}, 'late')).rejects.toThrow(
      `Service "svc:${subclusterId}:sessions" is gone; "late" was not hosted`,
    );
  });
  describe('across a restart', () => {
    const dbFilename = `./per-subcluster-service-${Date.now()}-${Math.random()}.db`;

    afterEach(async () => {
      await unlink(dbFilename).catch(() => undefined);
    });

    it('makes the instance again, at the kref the vat already holds', async () => {
      const before = makeSessions();
      const kernel1 = await makeKernelWithSessions(before.factory, {
        dbFilename,
      });
      const { subclusterId, rootKref } = await kernel1.launchSubcluster(config);
      await call(kernel1, rootKref, 'readSession');
      await kernel1.stop();

      const after = makeSessions();
      const kernel2 = await makeKernelWithSessions(after.factory, {
        dbFilename,
        resetStorage: false,
      });
      const text = await call(kernel2, rootKref, 'readSession');
      await waitUntilQuiescent(100);

      expect({ text, events: after.events }).toStrictEqual({
        text: `hello from ${subclusterId}`,
        events: [
          `hosted a session of ${subclusterId}`,
          `released a session of ${subclusterId}`,
        ],
      });
    });
  });

  it('destroys every instance on a reset', async () => {
    const { factory, events, hosts } = makeSessions();
    const kernel = await makeKernelWithSessions(factory);
    const { subclusterId, rootKref } = await kernel.launchSubcluster(config);
    await call(kernel, rootKref, 'keepSession');

    await kernel.reset();

    expect(events).toStrictEqual([
      `hosted a session of ${subclusterId}`,
      `destroyed the instance of ${subclusterId}`,
    ]);
    await expect(hosts.get(subclusterId)?.host({}, 'late')).rejects.toThrow(
      'is gone',
    );
  });

  it('refuses a system-only service to a user subcluster', async () => {
    const { factory } = makeSessions();
    const kernel = await makeKernelWithSessions(factory, { systemOnly: true });

    await expect(kernel.launchSubcluster(config)).rejects.toThrow(
      "no registered kernel service 'sessions'",
    );
  });

  it('refuses a shared and a per-subcluster service under one name', async () => {
    const { factory } = makeSessions();
    const kernelDatabase = await makeSQLKernelDatabase({
      dbFilename: ':memory:',
    });
    const { logger } = makeTestLogger();

    await expect(
      makeTrackedKernel(
        new NodejsPlatformServices({ logger: logger.subLogger('workers') }),
        kernelDatabase,
        {
          resetStorage: true,
          logger,
          kernelServices: [
            { name: 'sessions', service: makeDefaultExo('shared', {}) },
            { name: 'sessions', perSubcluster: factory },
          ],
        },
      ),
    ).rejects.toThrow('Kernel service "sessions" is already registered');
  });
});
