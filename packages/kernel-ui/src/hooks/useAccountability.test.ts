import type { AccountabilityRecord } from '@metamask/ocap-kernel';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { useAccountability } from './useAccountability.ts';
import { usePanelContext } from '../context/PanelContext.tsx';

vi.mock('../context/PanelContext.tsx', () => ({
  usePanelContext: vi.fn(),
}));

describe('useAccountability', () => {
  const mockCallKernelMethod = vi.fn();
  const mockLogMessage = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(usePanelContext).mockReturnValue({
      callKernelMethod: mockCallKernelMethod,
      logMessage: mockLogMessage,
    } as unknown as ReturnType<typeof usePanelContext>);
  });

  it('starts with no records and no error', () => {
    const { result } = renderHook(() => useAccountability());
    expect({
      records: result.current.records,
      error: result.current.error,
    }).toStrictEqual({ records: null, error: null });
  });

  it('reads the records for a filter', async () => {
    const records = [
      { seq: 1, kind: 'introduction', witness: 'kernel', crankNumber: 1 },
    ] as unknown as AccountabilityRecord[];
    mockCallKernelMethod.mockResolvedValueOnce(records);
    const { result } = renderHook(() => useAccountability());
    act(() => result.current.fetchRecords({ kind: 'introduction' }));
    expect(mockCallKernelMethod).toHaveBeenCalledWith({
      method: 'getAccountabilityRecords',
      params: { kind: 'introduction' },
    });
    await waitFor(() => expect(result.current.records).toStrictEqual(records));
  });

  it('reports a failed read, and clears the report on the next read', async () => {
    const records = [{ seq: 1 }] as unknown as AccountabilityRecord[];
    mockCallKernelMethod.mockRejectedValueOnce(new Error('kernel gone'));
    mockCallKernelMethod.mockResolvedValueOnce(records);
    const { result } = renderHook(() => useAccountability());
    act(() => result.current.fetchRecords({}));
    await waitFor(() =>
      expect(result.current.error).toBe(
        'Failed to fetch accountability records: kernel gone',
      ),
    );
    expect(mockLogMessage).toHaveBeenCalledWith(
      'Failed to fetch accountability records: kernel gone',
      'error',
    );
    act(() => result.current.fetchRecords({}));
    await waitFor(() => expect(result.current.records).toStrictEqual(records));
    expect(result.current.error).toBeNull();
  });
});
