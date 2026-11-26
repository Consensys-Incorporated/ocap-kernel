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

  it('starts with no records', () => {
    const { result } = renderHook(() => useAccountability());
    expect(result.current.records).toBeNull();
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

  it('logs a failed read and keeps the records it had', async () => {
    const records = [{ seq: 1 }] as unknown as AccountabilityRecord[];
    mockCallKernelMethod.mockResolvedValueOnce(records);
    mockCallKernelMethod.mockRejectedValueOnce(new Error('kernel gone'));
    const { result } = renderHook(() => useAccountability());
    act(() => result.current.fetchRecords({}));
    await waitFor(() => expect(result.current.records).toStrictEqual(records));
    act(() => result.current.fetchRecords({}));
    await waitFor(() =>
      expect(mockLogMessage).toHaveBeenCalledWith(
        'Failed to fetch accountability records: kernel gone',
        'error',
      ),
    );
    expect(result.current.records).toStrictEqual(records);
  });
});
