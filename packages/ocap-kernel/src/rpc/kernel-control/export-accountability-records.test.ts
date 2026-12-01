import { is } from '@metamask/superstruct';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  exportAccountabilityRecordsHandler,
  exportAccountabilityRecordsSpec,
} from './export-accountability-records.ts';
import type { AccountabilityExport } from '../../accountability/record-struct.ts';
import type { Kernel } from '../../Kernel.ts';

const exported: AccountabilityExport = {
  payload: { filter: { kind: 'conveyance' }, records: [], attestations: [] },
  signer: '12D3KooW',
  incarnationId: 'i',
  signature: 'ff',
};

describe('exportAccountabilityRecordsHandler', () => {
  let mockKernel: Kernel;

  beforeEach(() => {
    mockKernel = { exportAccountabilityRecords: vi.fn() } as unknown as Kernel;
  });

  it('returns the bundle the kernel signs for the filter', async () => {
    vi.mocked(mockKernel.exportAccountabilityRecords).mockResolvedValue(
      exported,
    );
    const result = await exportAccountabilityRecordsHandler.implementation(
      { kernel: mockKernel },
      { kind: 'conveyance' },
    );
    expect(mockKernel.exportAccountabilityRecords).toHaveBeenCalledWith({
      kind: 'conveyance',
    });
    expect(result).toStrictEqual(exported);
  });

  it.each([
    ['a bundle as the kernel signs one', exported, true],
    ['a bundle without its signature', { ...exported, signature: 7 }, false],
    [
      'a bundle of a record it does not know',
      {
        ...exported,
        payload: { ...exported.payload, records: [{ kind: 'teleportation' }] },
      },
      false,
    ],
  ])('checks %s on the way out: %s', (_what, bundle, ok) => {
    expect(is(bundle, exportAccountabilityRecordsSpec.result)).toBe(ok);
  });

  it('propagates errors from the kernel', async () => {
    const error = new Error('export failed');
    vi.mocked(mockKernel.exportAccountabilityRecords).mockRejectedValue(error);
    await expect(
      exportAccountabilityRecordsHandler.implementation(
        { kernel: mockKernel },
        {},
      ),
    ).rejects.toThrow(error);
  });
});
