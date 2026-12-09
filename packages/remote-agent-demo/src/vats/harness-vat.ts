import { E } from '@endo/eventual-send';
import type { ERef } from '@endo/eventual-send';
import type {
  ChatParams,
  ChatResult,
} from '@consensys/kernel-language-model-service';
import { narrow, pathUnder } from '@consensys/kernel-utils';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import { makeIteratorRef } from '@consensys/kernel-utils/iterators';
import { enums, object, record, string, validate } from '@metamask/superstruct';

import { toSegments } from '../harness/file-tools.ts';
import type { SharedDirectory } from '../harness/file-tools.ts';
import { startTask } from '../harness/task.ts';
import type { FsExo, Permissions } from '../harness/types.ts';

/** The vat's fs endowment, rooted at a directory holding every shared one. */
declare const fs: FsExo;

type Model = {
  describe: () => Promise<{ model: string }>;
  chat: (params: Omit<ChatParams, 'model'>) => Promise<ChatResult>;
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
 * @param _vatPowers - Unused.
 * @param parameters - The vat's parameters.
 * @param parameters.directories - The shared directories' absolute paths.
 * @returns The root object for the new vat.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject(
  _vatPowers: unknown,
  { directories }: { directories: string[] },
) {
  let redemption: ERef<Redemption>;
  let model: ERef<Model> | undefined;
  let modelName: string | undefined;
  let shared: Promise<SharedDirectory[]> | undefined;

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

  return makeDefaultExo('harness', {
    async bootstrap(
      _vats: unknown,
      services: { ocapURLRedemptionService: ERef<Redemption> },
    ) {
      redemption = services.ocapURLRedemptionService;
    },

    /**
     * @returns The shared directories, and the model, once connected.
     */
    async describe() {
      return harden({ directories, model: modelName ?? null });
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
      const redeemed = (await E(redemption).redeem(url)) as ERef<Model>;
      const description = await E(redeemed).describe();
      model = redeemed;
      modelName = description.model;
      return description;
    },

    /**
     * Start a task.
     *
     * @param options - Options.
     * @param options.message - The user's first message.
     * @param options.permissions - What the task may do in each shared
     * directory, by its path. A directory left out is off.
     * @returns The task.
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
      const connected = model;
      if (connected === undefined) {
        throw new Error('No model is connected');
      }
      const task = startTask({
        chat: async (params) => E(connected).chat(harden(params)),
        directories: await getShared(),
        permissions,
        message,
      });
      const events = makeIteratorRef(task.events);
      return makeDefaultExo('task', {
        async events() {
          return events;
        },
        async send(text: string) {
          task.send(text);
        },
        async answer(id: string, approved: boolean) {
          task.answer(id, approved);
        },
        async close() {
          task.close();
        },
      });
    },
  });
}
