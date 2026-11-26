import type { MethodSpec, Handler } from '@metamask/kernel-rpc-methods';
import type { AccountabilityRecordFilter } from '@metamask/kernel-store';
import { array } from '@metamask/superstruct';
import { UnsafeJsonStruct } from '@metamask/utils';

import { AccountabilityRecordFilterStruct } from '../../accountability/types.ts';
import type { AccountabilityRecord } from '../../accountability/types.ts';
import type { Kernel } from '../../Kernel.ts';

type GetAccountabilityRecordsSpec = MethodSpec<
  'getAccountabilityRecords',
  AccountabilityRecordFilter,
  AccountabilityRecord[]
>;

/**
 * Read the kernel's accountability records, in the order written.
 */
export const getAccountabilityRecordsSpec: GetAccountabilityRecordsSpec = {
  method: 'getAccountabilityRecords',
  params: AccountabilityRecordFilterStruct,
  // The kernel wrote the records; checking their shape on the way out would
  // only repeat it.
  result: array(UnsafeJsonStruct),
} as unknown as GetAccountabilityRecordsSpec;

export type GetAccountabilityRecordsHooks = {
  kernel: Pick<Kernel, 'getAccountabilityRecords'>;
};

export const getAccountabilityRecordsHandler: Handler<
  'getAccountabilityRecords',
  AccountabilityRecordFilter,
  Promise<AccountabilityRecord[]>,
  GetAccountabilityRecordsHooks
> = {
  ...getAccountabilityRecordsSpec,
  hooks: { kernel: true },
  implementation: async (
    { kernel },
    filter,
  ): Promise<AccountabilityRecord[]> => {
    return kernel.getAccountabilityRecords(filter);
  },
};
