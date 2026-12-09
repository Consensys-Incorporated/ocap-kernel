import { E } from '@endo/eventual-send';
import type { ERef } from '@endo/eventual-send';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';

import type { Permissions } from '../harness/types.ts';

type Harness = {
  describe: () => Promise<{ directories: string[]; model: string | null }>;
  connectModel: (url: string) => Promise<{ model: string }>;
  startTask: (options: {
    message: string;
    permissions: Permissions;
  }) => Promise<unknown>;
};

type Redemption = { redeem: (url: string) => Promise<unknown> };

/**
 * Build function for the console vat, in the kernel the user directs the agent
 * from. It redeems the harness's ocap URL and holds the harness, which a
 * reference redeemed over the kernel's RPC would not keep alive; introduces
 * the harness to the model; and hands out tasks.
 *
 * @returns The root object for the new vat.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject() {
  let redemption: ERef<Redemption>;
  let harness: ERef<Harness> | undefined;

  const connected = (): ERef<Harness> => {
    if (harness === undefined) {
      throw new Error('Not connected to a harness');
    }
    return harness;
  };

  return makeDefaultExo('console', {
    async bootstrap(
      _vats: unknown,
      services: { ocapURLRedemptionService: ERef<Redemption> },
    ) {
      redemption = services.ocapURLRedemptionService;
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
      const redeemed = (await E(redemption).redeem(
        harnessUrl,
      )) as ERef<Harness>;
      const { model } = await E(redeemed).connectModel(modelUrl);
      const { directories } = await E(redeemed).describe();
      harness = redeemed;
      return harden({ directories, model });
    },

    /**
     * Start a task on the harness.
     *
     * @param options - The task's first message and permissions.
     * @param options.message - The user's first message.
     * @param options.permissions - What the task may do in each shared
     * directory.
     * @returns The task.
     */
    async startTask(options: { message: string; permissions: Permissions }) {
      return E(connected()).startTask(options);
    },
  });
}
