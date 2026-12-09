import { is } from '@metamask/superstruct';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  exportAccountabilityRecordsHandler,
  exportAccountabilityRecordsSpec,
} from './export-accountability-records.ts';
import type { AccountabilityExport } from '../../accountability/record-struct.ts';
import type { Kernel } from '../../Kernel.ts';

const exported: AccountabilityExport = {
  payload: {
    filter: { kind: 'conveyance' },
    records: [],
    attestations: [],
    previous: null,
    complete: true,
  },
  signer: '12D3KooW',
  incarnationId: 'i',
  signature: 'ff',
};

describe('exportAccountabilityRecordsHandler', () => {
  let mockKernel: Kernel;

  beforeEach(() => {
    mockKernel = { exportAccountabilityRecords: vi.fn() } as unknown as Kernel;
  });

  it.each([
    ['the first page', { filter: { kind: 'conveyance' } }, {}],
    [
      'a page after another',
      { filter: { kind: 'conveyance' }, previous: 'ee' },
      { previous: 'ee' },
    ],
  ])(
    'returns %s the kernel signs for the filter',
    async (_what, params, options) => {
      vi.mocked(mockKernel.exportAccountabilityRecords).mockResolvedValue(
        exported,
      );
      const result = await exportAccountabilityRecordsHandler.implementation(
        { kernel: mockKernel },
        params,
      );
      expect(mockKernel.exportAccountabilityRecords).toHaveBeenCalledWith(
        { kind: 'conveyance' },
        options,
      );
      expect(result).toStrictEqual(exported);
    },
  );

  it.each([
    ['no filter', {}, true],
    ['a filter and the page before', { filter: {}, previous: 'ee' }, true],
    ['a witness it does not know', { filter: { witness: 'host' } }, false],
    ['a page before that is not a signature', { previous: 3 }, false],
  ])('takes %s: %s', (_what, params, ok) => {
    expect(is(params, exportAccountabilityRecordsSpec.params)).toBe(ok);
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
