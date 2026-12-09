import type { MethodSpec, Handler } from '@consensys/kernel-rpc-methods';
import { integer } from '@metamask/superstruct';

import { AccountabilityRecordFilterStruct } from '../../accountability/types.ts';
import type { AccountabilityRecordFilter } from '../../accountability/types.ts';
import type { Kernel } from '../../Kernel.ts';

/**
 * Delete the records a filter selects. Nothing else deletes records.
 */
export const pruneAccountabilityRecordsSpec: MethodSpec<
  'pruneAccountabilityRecords',
  AccountabilityRecordFilter,
  number
> = {
  method: 'pruneAccountabilityRecords',
  params: AccountabilityRecordFilterStruct,
  result: integer(),
};

export type PruneAccountabilityRecordsHooks = {
  kernel: Pick<Kernel, 'pruneAccountabilityRecords'>;
};

export const pruneAccountabilityRecordsHandler: Handler<
  'pruneAccountabilityRecords',
  AccountabilityRecordFilter,
  Promise<number>,
  PruneAccountabilityRecordsHooks
> = {
  ...pruneAccountabilityRecordsSpec,
  hooks: { kernel: true },
  implementation: async ({ kernel }, filter): Promise<number> => {
    return kernel.pruneAccountabilityRecords(filter);
  },
};
