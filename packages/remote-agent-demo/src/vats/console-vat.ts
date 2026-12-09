import { E } from '@endo/eventual-send';
import type { ERef } from '@endo/eventual-send';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import {
  makeIteratorRef,
  makeRefIterator,
} from '@consensys/kernel-utils/iterators';
import type { Baggage } from '@consensys/ocap-kernel';

import type { AgentEvent, Permissions } from '../harness/types.ts';
import { makeMemory } from './memory.ts';

type Task = {
  events: () => Promise<ERef<AsyncIterator<AgentEvent[]>>>;
  send: (message: string) => Promise<void>;
  answer: (id: string, approved: boolean) => Promise<void>;
  close: () => Promise<void>;
};

type Harness = {
  describe: () => Promise<{ directories: string[]; model: string | null }>;
  connectModel: (url: string) => Promise<{ model: string }>;
  startTask: (options: {
    message: string;
    permissions: Permissions;
  }) => Promise<ERef<Task>>;
};

type Redemption = { redeem: (url: string) => Promise<unknown> };

/** The task the console is running, and everything that has happened in it. */
type Current = {
  id: number;
  task: ERef<Task>;
  log: AgentEvent[];
  ended: boolean;
  /** Wakes each watcher waiting for the next event. */
  wakers: Set<() => void>;
};

/**
 * Build function for the console vat, in the kernel the user directs the agent
 * from. It redeems the harness's ocap URL and holds the harness, which a
 * reference redeemed over the kernel's RPC would not keep alive; introduces
 * the harness to the model; and runs one task at a time.
 *
 * The console reads the task's events itself and keeps them, so a panel that
 * closes and opens again, as an extension popup does whenever it loses focus,
 * finds the task and replays it.
 *
 * @param _vatPowers - Unused.
 * @param _parameters - Unused.
 * @param baggage - The vat's persistent state: the redemption service and
 * the harness, kept across a restart. The running task is not.
 * @returns The root object for the new vat.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject(
  _vatPowers: unknown,
  _parameters: unknown,
  baggage: Baggage,
) {
  const memory = makeMemory(baggage);
  let current: Current | undefined;
  let tasks = 0;

  const redemption = (): ERef<Redemption> => {
    const kept = memory.recall<ERef<Redemption>>('redemption');
    if (kept === undefined) {
      throw new Error('The console has no ocap URL redemption service');
    }
    return kept;
  };

  const connected = (): ERef<Harness> => {
    const harness = memory.recall<ERef<Harness>>('harness');
    if (harness === undefined) {
      throw new Error('Not connected to a harness');
    }
    return harness;
  };

  const running = (): Current => {
    if (current === undefined) {
      throw new Error('No task is running');
    }
    return current;
  };

  const wake = (entry: Current): void => {
    for (const waker of entry.wakers) {
      waker();
    }
    entry.wakers.clear();
  };

  /**
   * Read a task's events into its log until they end.
   *
   * @param entry - The task.
   */
  const record = async (entry: Current): Promise<void> => {
    try {
      const events = await E(entry.task).events();
      for await (const batch of makeRefIterator(events)) {
        entry.log.push(...batch);
        wake(entry);
      }
    } catch (error) {
      entry.log.push({ type: 'error', message: String(error) });
    } finally {
      entry.ended = true;
      wake(entry);
    }
  };

  /**
   * @param entry - The task.
   * @param from - The first event to yield.
   * @yields The task's events from `from`, as they happen, until it ends:
   * each time, every event since the last, so a reader pays one round trip
   * however fast the model streams.
   */
  async function* watch(
    entry: Current,
    from: number,
  ): AsyncGenerator<AgentEvent[]> {
    let index = from;
    for (;;) {
      if (index < entry.log.length) {
        const batch = entry.log.slice(index);
        index = entry.log.length;
        yield harden(batch);
        continue;
      }
      if (entry.ended) {
        return;
      }
      await new Promise<void>((resolve) => {
        entry.wakers.add(resolve);
      });
    }
  }

  return makeDefaultExo('console', {
    async bootstrap(
      _vats: unknown,
      services: { ocapURLRedemptionService: ERef<Redemption> },
    ) {
      memory.remember('redemption', services.ocapURLRedemptionService);
    },

    /**
     * Connect to the harness, and introduce it to the model. The harness
     * redeems the model's URL itself, so it reaches the model's kernel
     * directly. A running task is kept.
     *
     * @param urls - The ocap URLs.
     * @param urls.harnessUrl - The harness's.
     * @param urls.modelUrl - The model's.
     * @returns The harness's shared directories and the model's name.
     */
    async connect({
      harnessUrl,
      modelUrl,
    }: {
      harnessUrl: string;
      modelUrl: string;
    }) {
      const redeemed = (await E(redemption()).redeem(
        harnessUrl,
      )) as ERef<Harness>;
      const { model } = await E(redeemed).connectModel(modelUrl);
      const { directories } = await E(redeemed).describe();
      memory.remember('harness', redeemed);
      return harden({ directories, model });
    },

    /**
     * Start a task on the harness, closing the one before.
     *
     * @param options - The task's first message and permissions.
     * @param options.message - The user's first message.
     * @param options.permissions - What the task may do in each shared
     * directory.
     * @returns The task's id.
     */
    async startTask(options: { message: string; permissions: Permissions }) {
      const previous = current;
      current = undefined;
      if (previous) {
        await E(previous.task)
          .close()
          .catch(() => undefined);
      }
      const task = await E(connected()).startTask(options);
      tasks += 1;
      const entry: Current = {
        id: tasks,
        task,
        log: [],
        ended: false,
        wakers: new Set(),
      };
      current = entry;
      record(entry).catch(() => undefined);
      return entry.id;
    },

    /**
     * @returns The running task's id and how many events it has had, or
     * `null` if there is none.
     */
    async currentTask() {
      return current
        ? harden({ id: current.id, events: current.log.length })
        : null;
    },

    /**
     * Watch the running task.
     *
     * @param from - The first event to read; 0 replays the task from its
     * start.
     * @returns A reader of its events, from `from`, in batches as they happen.
     */
    async watch(from = 0) {
      return makeIteratorRef(watch(running(), from));
    },

    /**
     * Send the running task a follow-up message.
     *
     * @param message - The message.
     */
    async send(message: string) {
      await E(running().task).send(message);
    },

    /**
     * Answer an approval request of the running task.
     *
     * @param id - The request's id.
     * @param approved - Whether the operation may go ahead.
     */
    async answer(id: string, approved: boolean) {
      await E(running().task).answer(id, approved);
    },

    /** Close the running task. */
    async closeTask() {
      const entry = current;
      current = undefined;
      if (entry) {
        await E(entry.task).close();
      }
    },
  });
}
