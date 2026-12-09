import type { MethodSpec, Handler } from '@consensys/kernel-rpc-methods';
import { array } from '@metamask/superstruct';

import { AccountabilityRecordStruct } from '../../accountability/record-struct.ts';
import { AccountabilityRecordFilterStruct } from '../../accountability/types.ts';
import type {
  AccountabilityRecord,
  AccountabilityRecordFilter,
} from '../../accountability/types.ts';
import type { Kernel } from '../../Kernel.ts';

/**
 * Read the kernel's accountability records, in the order written.
 */
export const getAccountabilityRecordsSpec: MethodSpec<
  'getAccountabilityRecords',
  AccountabilityRecordFilter,
  AccountabilityRecord[]
> = {
  method: 'getAccountabilityRecords',
  params: AccountabilityRecordFilterStruct,
  result: array(AccountabilityRecordStruct),
};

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
