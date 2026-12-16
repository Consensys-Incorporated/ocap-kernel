import { is } from '@metamask/superstruct';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  getAccountabilityRecordsHandler,
  getAccountabilityRecordsSpec,
} from './get-accountability-records.ts';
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

  it.each([
    ['a kind it does not know', { kind: 'teleportation' }, false],
    ['a witness it does not know', { witness: 'host' }, false],
    ['a record as the kernel writes one', {}, true],
  ])('checks a record with %s on the way out', (_what, change, ok) => {
    const record = {
      seq: 1,
      kind: 'exercise',
      witness: 'vat',
      crankNumber: 1,
      kref: 'ko1',
      endpoint: 'v1',
      method: 'use',
      cause: 'async',
      ...change,
    };
    expect(is([record], getAccountabilityRecordsSpec.result)).toBe(ok);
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
