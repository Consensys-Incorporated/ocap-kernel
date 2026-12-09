import { E } from '@endo/eventual-send';
import type { ERef } from '@endo/eventual-send';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import type { Baggage } from '@consensys/ocap-kernel';

import type { AgentEvent, Permissions, TaskSummary } from '../harness/types.ts';
import { makeMemory } from './memory.ts';

type Harness = {
  describe: () => Promise<{ directories: string[]; model: string | null }>;
  connectModel: (url: string) => Promise<{ model: string }>;
  listTasks: () => Promise<TaskSummary[]>;
  startTask: (options: {
    message: string;
    permissions: Permissions;
  }) => Promise<number>;
  watch: (
    id: number,
    from: number,
  ) => Promise<ERef<AsyncIterator<AgentEvent[]>>>;
  send: (id: number, message: string) => Promise<void>;
  answer: (id: number, approvalId: string, approved: boolean) => Promise<void>;
  resume: (id: number) => Promise<void>;
  close: (id: number) => Promise<void>;
};

type Redemption = { redeem: (url: string) => Promise<unknown> };

/**
 * Build function for the console vat, in the kernel the user directs the agent
 * from. It redeems the harness's ocap URL and holds the harness, which a
 * reference redeemed over the kernel's RPC would not keep alive; introduces
 * the harness to the model; and passes on what the user does with the
 * harness's tasks, which the harness keeps.
 *
 * @param _vatPowers - Unused.
 * @param _parameters - Unused.
 * @param baggage - The vat's persistent state: the redemption service and
 * the harness, kept across a restart.
 * @returns The root object for the new vat.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject(
  _vatPowers: unknown,
  _parameters: unknown,
  baggage: Baggage,
) {
  const memory = makeMemory(baggage);

  const redemption = (): ERef<Redemption> => {
    const kept = memory.recall<ERef<Redemption>>('redemption');
    if (kept === undefined) {
      throw new Error('The console has no ocap URL redemption service');
    }
    return kept;
  };

  const harness = (): ERef<Harness> => {
    const kept = memory.recall<ERef<Harness>>('harness');
    if (kept === undefined) {
      throw new Error('Not connected to a harness');
    }
    return kept;
  };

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
     * directly.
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
     * @returns The harness's tasks, newest first.
     */
    async listTasks() {
      return E(harness()).listTasks();
    },

    /**
     * Start a task on the harness.
     *
     * @param options - The task's first message and permissions.
     * @param options.message - The user's first message.
     * @param options.permissions - What the task may do in each shared
     * directory.
     * @returns The task's id.
     */
    async startTask(options: { message: string; permissions: Permissions }) {
      return E(harness()).startTask(options);
    },

    /**
     * Watch a task, from its first event or `from`.
     *
     * @param id - The task's id.
     * @param from - The first event to read.
     * @returns A reader of its events, in batches as they happen. Returning
     * it stops the watch.
     */
    async watch(id: number, from = 0) {
      return E(harness()).watch(id, from);
    },

    /**
     * Send a task feedback, or a follow-up.
     *
     * @param id - The task's id.
     * @param message - The message.
     */
    async send(id: number, message: string) {
      await E(harness()).send(id, message);
    },

    /**
     * Answer one of a task's approval requests.
     *
     * @param id - The task's id.
     * @param approvalId - The request's id.
     * @param approved - Whether the operation may go ahead.
     */
    async answer(id: number, approvalId: string, approved: boolean) {
      await E(harness()).answer(id, approvalId, approved);
    },

    /**
     * Carry an interrupted task on.
     *
     * @param id - The task's id.
     */
    async resume(id: number) {
      await E(harness()).resume(id);
    },

    /**
     * Close a task.
     *
     * @param id - The task's id.
     */
    async close(id: number) {
      await E(harness()).close(id);
    },
  });
}
