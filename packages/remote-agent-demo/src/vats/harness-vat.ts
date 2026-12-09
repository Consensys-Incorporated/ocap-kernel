import { E } from '@endo/eventual-send';
import type { ERef } from '@endo/eventual-send';
import { makeChatStreamClient } from '@consensys/kernel-language-model-service';
import type { ChatStreamService } from '@consensys/kernel-language-model-service';
import { narrow, pathUnder } from '@consensys/kernel-utils';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import { makeIteratorRef } from '@consensys/kernel-utils/iterators';
import type { Baggage } from '@consensys/ocap-kernel';
import { enums, object, record, string, validate } from '@metamask/superstruct';

import { toSegments } from '../harness/file-tools.ts';
import type { SharedDirectory } from '../harness/file-tools.ts';
import type { BoundChatStream } from '../harness/session.ts';
import { makeTask, makeTaskRecord } from '../harness/task.ts';
import type { Task } from '../harness/task.ts';
import type { FsExo, Permissions, TaskRecord } from '../harness/types.ts';
import { makeMemory } from './memory.ts';

/** The vat's fs endowment, rooted at a directory holding every shared one. */
declare const fs: FsExo;

/** The inference vat's model: `chatStream` as the language model service's. */
type Model = ChatStreamService & {
  describe: () => Promise<{ model: string }>;
};

type Redemption = { redeem: (url: string) => Promise<unknown> };

const modeStruct = enums(['on', 'ask', 'off']);
const permissionsStruct = record(
  string(),
  object({ read: modeStruct, write: modeStruct }),
);

/**
 * Build function for the harness vat: it holds the fs capability for some
 * directories, and runs tasks in which a model, reached by ocap URL, works in
 * them as far as each task's permissions allow.
 *
 * Tasks are kept in the vat's baggage, so they outlive a restart: one that
 * was running then is interrupted, and can be resumed, or answered if it was
 * waiting on an approval, or sent feedback.
 *
 * @param _vatPowers - Unused.
 * @param parameters - The vat's parameters.
 * @param parameters.directories - The shared directories' absolute paths.
 * @param baggage - The vat's persistent state: the redemption service, the
 * model connected last, and the tasks.
 * @returns The root object for the new vat.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject(
  _vatPowers: unknown,
  { directories }: { directories: string[] },
  baggage: Baggage,
) {
  const memory = makeMemory(baggage);
  let shared: Promise<SharedDirectory[]> | undefined;
  let loaded: Promise<Map<number, Task>> | undefined;

  const redemption = (): ERef<Redemption> => {
    const kept = memory.recall<ERef<Redemption>>('redemption');
    if (kept === undefined) {
      throw new Error('The harness has no ocap URL redemption service');
    }
    return kept;
  };

  // Each directory gets an fs narrowed to it, so a task's tools can reach no
  // further than the directory they name.
  const getShared = async (): Promise<SharedDirectory[]> => {
    shared ??= Promise.all(
      directories.map(async (path) => {
        const under = [pathUnder(toSegments(path))];
        return {
          path,
          fs: (await narrow({
            name: `Fs ${path}`,
            base: fs,
            delta: { readFile: under, writeFile: under, readdir: under },
          })) as unknown as FsExo,
        };
      }),
    );
    return shared;
  };

  // The model connected when the request is made, so a task kept from
  // before a reconnection asks the model connected now.
  const chatStream: BoundChatStream = (params) => {
    const model = memory.recall<ERef<Model>>('model');
    if (model === undefined) {
      throw new Error('No model is connected');
    }
    return makeChatStreamClient(
      model,
      memory.recall<string>('modelName'),
    ).stream(params);
  };

  const taskKey = (id: number): string => `task:${id}`;

  const open = async (taskRecord: TaskRecord): Promise<Task> =>
    makeTask({
      record: taskRecord,
      save: (next) => memory.remember(taskKey(next.id), next),
      chatStream,
      directories: await getShared(),
    });

  const getTasks = async (): Promise<Map<number, Task>> => {
    loaded ??= (async () => {
      const tasks = new Map<number, Task>();
      for (const id of memory.recall<number[]>('taskIds') ?? []) {
        const kept = memory.recall<TaskRecord>(taskKey(id));
        if (kept !== undefined) {
          tasks.set(id, await open(kept));
        }
      }
      return tasks;
    })();
    return loaded;
  };

  const getTask = async (id: number): Promise<Task> => {
    const task = (await getTasks()).get(id);
    if (task === undefined) {
      throw new Error(`No task ${id}`);
    }
    return task;
  };

  return makeDefaultExo('harness', {
    async bootstrap(
      _vats: unknown,
      services: { ocapURLRedemptionService: ERef<Redemption> },
    ) {
      memory.remember('redemption', services.ocapURLRedemptionService);
    },

    /**
     * @returns The shared directories, and the model, once connected.
     */
    async describe() {
      return harden({
        directories,
        model: memory.recall<string>('modelName') ?? null,
      });
    },

    /**
     * Use the model at an ocap URL. The harness redeems it itself, so it
     * reaches the model's kernel directly rather than through the kernel that
     * introduced them.
     *
     * @param url - The model's ocap URL.
     * @returns The model's description.
     */
    async connectModel(url: string) {
      const redeemed = (await E(redemption()).redeem(url)) as ERef<Model>;
      const description = await E(redeemed).describe();
      memory.remember('model', redeemed);
      memory.remember('modelName', description.model);
      return description;
    },

    /**
     * @returns Every task the harness keeps, newest first.
     */
    async listTasks() {
      const tasks = [...(await getTasks()).values()];
      return harden(tasks.map((task) => task.summary()).reverse());
    },

    /**
     * Start a task.
     *
     * @param options - Options.
     * @param options.message - The user's first message.
     * @param options.permissions - What the task may do in each shared
     * directory, by its path. A directory left out is off.
     * @returns The task's id.
     */
    async startTask({
      message,
      permissions,
    }: {
      message: string;
      permissions: Permissions;
    }) {
      const [error] = validate(permissions, permissionsStruct);
      if (error) {
        throw new Error(`Invalid permissions: ${error.message}`);
      }
      if (memory.recall('model') === undefined) {
        throw new Error('No model is connected');
      }
      const tasks = await getTasks();
      const id = (memory.recall<number>('nextTaskId') ?? 0) + 1;
      memory.remember('nextTaskId', id);
      const taskRecord = makeTaskRecord({
        id,
        message,
        permissions,
        directories,
      });
      memory.remember(taskKey(id), harden(taskRecord));
      memory.remember(
        'taskIds',
        harden([...(memory.recall<number[]>('taskIds') ?? []), id]),
      );
      const task = await open(taskRecord);
      tasks.set(id, task);
      task.send(message);
      return id;
    },

    /**
     * Watch a task: what has happened in it from `from` on, then what happens
     * as it does, in batches. Returning the reader stops the watch.
     *
     * @param id - The task's id.
     * @param from - The first event to read.
     * @returns The reader.
     */
    async watch(id: number, from = 0) {
      return makeIteratorRef((await getTask(id)).watch(from));
    },

    /**
     * Send a task a message: feedback, or a follow-up.
     *
     * @param id - The task's id.
     * @param message - The message.
     */
    async send(id: number, message: string) {
      (await getTask(id)).send(message);
    },

    /**
     * Answer one of a task's approval requests.
     *
     * @param id - The task's id.
     * @param approvalId - The request's id.
     * @param approved - Whether the operation may go ahead.
     */
    async answer(id: number, approvalId: string, approved: boolean) {
      (await getTask(id)).answer(approvalId, approved);
    },

    /**
     * Carry an interrupted task on from where it stopped.
     *
     * @param id - The task's id.
     */
    async resume(id: number) {
      (await getTask(id)).resume();
    },

    /**
     * Close a task.
     *
     * @param id - The task's id.
     */
    async close(id: number) {
      (await getTask(id)).close();
    },
  });
}
