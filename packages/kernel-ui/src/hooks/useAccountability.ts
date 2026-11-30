import type {
  AccountabilityRecord,
  AccountabilityRecordFilter,
} from '@metamask/ocap-kernel';
import { useCallback, useState } from 'react';

import { usePanelContext } from '../context/PanelContext.tsx';

/**
 * Hook for reading the kernel's accountability records.
 *
 * @returns The records last read, why the last read failed if it did, and a
 * function to read them.
 */
export function useAccountability(): {
  records: AccountabilityRecord[] | null;
  error: string | null;
  fetchRecords: (filter: AccountabilityRecordFilter) => void;
} {
  const { callKernelMethod, logMessage } = usePanelContext();
  const [records, setRecords] = useState<AccountabilityRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchRecords = useCallback(
    (filter: AccountabilityRecordFilter): void => {
      setError(null);
      callKernelMethod({ method: 'getAccountabilityRecords', params: filter })
        .then(setRecords)
        .catch((reason: Error) => {
          const message = `Failed to fetch accountability records: ${reason.message}`;
          setError(message);
          logMessage(message, 'error');
        });
    },
    [callKernelMethod, logMessage],
  );

  return { records, error, fetchRecords };
}
