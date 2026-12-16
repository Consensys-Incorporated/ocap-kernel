import type { MethodSpec, Handler } from '@consensys/kernel-rpc-methods';

import { AccountabilityExportStruct } from '../../accountability/record-struct.ts';
import type { AccountabilityExport } from '../../accountability/record-struct.ts';
import { AccountabilityRecordFilterStruct } from '../../accountability/types.ts';
import type { AccountabilityRecordFilter } from '../../accountability/types.ts';
import type { Kernel } from '../../Kernel.ts';

/**
 * Read the records a filter selects, with the attestations the kernel holds,
 * as a bundle signed by the kernel.
 */
export const exportAccountabilityRecordsSpec: MethodSpec<
  'exportAccountabilityRecords',
  AccountabilityRecordFilter,
  AccountabilityExport
> = {
  method: 'exportAccountabilityRecords',
  params: AccountabilityRecordFilterStruct,
  result: AccountabilityExportStruct,
};

export type ExportAccountabilityRecordsHooks = {
  kernel: Pick<Kernel, 'exportAccountabilityRecords'>;
};

export const exportAccountabilityRecordsHandler: Handler<
  'exportAccountabilityRecords',
  AccountabilityRecordFilter,
  Promise<AccountabilityExport>,
  ExportAccountabilityRecordsHooks
> = {
  ...exportAccountabilityRecordsSpec,
  hooks: { kernel: true },
  implementation: async ({ kernel }, filter): Promise<AccountabilityExport> => {
    return kernel.exportAccountabilityRecords(filter);
  },
};
