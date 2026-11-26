import { describe, it, expect, vi, beforeEach } from 'vitest';

import { getAccountabilityRecordsHandler } from './get-accountability-records.ts';
import { asKRef, asVatId } from '../../../test/branded.ts';
import type { AccountabilityRecord } from '../../accountability/types.ts';
import type { Kernel } from '../../Kernel.ts';

describe('getAccountabilityRecordsHandler', () => {
  let mockKernel: Kernel;

  beforeEach(() => {
    mockKernel = {
      getAccountabilityRecords: vi.fn(),
    } as unknown as Kernel;
  });

  it('returns the records the kernel reads for the filter', async () => {
    const records: AccountabilityRecord[] = [
      {
        seq: 1,
        kind: 'introduction',
        witness: 'kernel',
        crankNumber: 1,
        kref: asKRef('ko1'),
        endpoint: asVatId('v1'),
        sender: asVatId('v2'),
        via: 'message',
      },
    ];
    vi.mocked(mockKernel.getAccountabilityRecords).mockResolvedValue(records);
    const result = await getAccountabilityRecordsHandler.implementation(
      { kernel: mockKernel },
      { kind: 'introduction' },
    );
    expect(mockKernel.getAccountabilityRecords).toHaveBeenCalledWith({
      kind: 'introduction',
    });
    expect(result).toStrictEqual(records);
  });

  it('propagates errors from the kernel', async () => {
    const error = new Error('read failed');
    vi.mocked(mockKernel.getAccountabilityRecords).mockRejectedValue(error);
    await expect(
      getAccountabilityRecordsHandler.implementation(
        { kernel: mockKernel },
        {},
      ),
    ).rejects.toThrow(error);
  });
});
