import { describe, it, expect } from 'vitest';

import * as accountability from './index.ts';

describe('accountability', () => {
  it('has the expected exports', () => {
    expect(Object.keys(accountability).sort()).toStrictEqual([
      'AccountabilityExportStruct',
      'AccountabilityRecordFilterStruct',
      'AccountabilityRecordStruct',
      'AccountabilityRetentionStruct',
      'AttestationFilterStruct',
      'DEFAULT_EXPORT_PAGE_SIZE',
      'StoredAttestationStruct',
      'attestationKinds',
      'describeCause',
      'recordKinds',
      'recordRow',
      'recordTrace',
      'verifyAccountabilityExport',
      'verifyKernelSignature',
      'witnesses',
    ]);
  });
});
