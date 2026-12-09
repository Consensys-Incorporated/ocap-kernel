import type { MethodSpec, Handler } from '@consensys/kernel-rpc-methods';
import { EmptyJsonArray } from '@consensys/kernel-utils';
import { literal } from '@metamask/superstruct';

import type { Kernel } from '../../Kernel.ts';

export const collectGarbageSpec: MethodSpec<
  'collectGarbage',
  EmptyJsonArray,
  null
> = {
  method: 'collectGarbage',
  params: EmptyJsonArray,
  result: literal(null),
};

export type CollectGarbageHooks = { kernel: Pick<Kernel, 'collectGarbage'> };

export const collectGarbageHandler: Handler<
  'collectGarbage',
  EmptyJsonArray,
  Promise<null>,
  CollectGarbageHooks
> = {
  ...collectGarbageSpec,
  hooks: { kernel: true },
  implementation: async ({ kernel }): Promise<null> => {
    await kernel.collectGarbage();
    return null;
  },
};
