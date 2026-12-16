import type { MethodSpec, Handler } from '@consensys/kernel-rpc-methods';
import { exactOptional, object, string } from '@metamask/superstruct';
import type { Infer } from '@metamask/superstruct';

import { AccountabilityExportStruct } from '../../accountability/record-struct.ts';
import type { AccountabilityExport } from '../../accountability/record-struct.ts';
import { AccountabilityRecordFilterStruct } from '../../accountability/types.ts';
import type { Kernel } from '../../Kernel.ts';

export const ExportAccountabilityRecordsParamsStruct = object({
  filter: exactOptional(AccountabilityRecordFilterStruct),
  /** The signature of the page before, for a page after the first. */
  previous: exactOptional(string()),
});

export type ExportAccountabilityRecordsParams = Infer<
  typeof ExportAccountabilityRecordsParamsStruct
>;

/**
 * Read a page of the records a filter selects, signed by the kernel, with
 * the attestations the kernel holds on the first page.
 */
export const exportAccountabilityRecordsSpec: MethodSpec<
  'exportAccountabilityRecords',
  ExportAccountabilityRecordsParams,
  AccountabilityExport
> = {
  method: 'exportAccountabilityRecords',
  params: ExportAccountabilityRecordsParamsStruct,
  result: AccountabilityExportStruct,
};

export type ExportAccountabilityRecordsHooks = {
  kernel: Pick<Kernel, 'exportAccountabilityRecords'>;
};

export const exportAccountabilityRecordsHandler: Handler<
  'exportAccountabilityRecords',
  ExportAccountabilityRecordsParams,
  Promise<AccountabilityExport>,
  ExportAccountabilityRecordsHooks
> = {
  ...exportAccountabilityRecordsSpec,
  hooks: { kernel: true },
  implementation: async (
    { kernel },
    { filter, previous },
  ): Promise<AccountabilityExport> => {
    return kernel.exportAccountabilityRecords(
      filter,
      previous === undefined ? {} : { previous },
    );
  },
};
