import { is } from '@metamask/superstruct';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  pruneAccountabilityRecordsHandler,
  pruneAccountabilityRecordsSpec,
} from './prune-accountability-records.ts';
import type { Kernel } from '../../Kernel.ts';

describe('pruneAccountabilityRecordsHandler', () => {
  let mockKernel: Kernel;

  beforeEach(() => {
    mockKernel = { pruneAccountabilityRecords: vi.fn() } as unknown as Kernel;
  });

  it('returns how many records the kernel deleted for the filter', async () => {
    vi.mocked(mockKernel.pruneAccountabilityRecords).mockResolvedValue(3);
    const result = await pruneAccountabilityRecordsHandler.implementation(
      { kernel: mockKernel },
      { throughCrank: 10 },
    );
    expect(mockKernel.pruneAccountabilityRecords).toHaveBeenCalledWith({
      throughCrank: 10,
    });
    expect(result).toBe(3);
  });

  it.each([
    ['a witness it does not know', { witness: 'host' }, false],
    ['a crank', { throughCrank: 10 }, true],
  ])('takes a filter with %s: %s', (_what, filter, ok) => {
    expect(is(filter, pruneAccountabilityRecordsSpec.params)).toBe(ok);
  });

  it.each([
    [3, true],
    [1.5, false],
  ])('checks the count on the way out: %s is %s', (deleted, ok) => {
    expect(is(deleted, pruneAccountabilityRecordsSpec.result)).toBe(ok);
  });

  it('propagates errors from the kernel', async () => {
    const error = new Error('prune failed');
    vi.mocked(mockKernel.pruneAccountabilityRecords).mockRejectedValue(error);
    await expect(
      pruneAccountabilityRecordsHandler.implementation(
        { kernel: mockKernel },
        {},
      ),
    ).rejects.toThrow(error);
  });
});
