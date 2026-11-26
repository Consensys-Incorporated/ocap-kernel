import type {
  AccountabilityRecord,
  AccountabilityRecordFilter,
} from '@metamask/ocap-kernel';
import { useCallback, useState } from 'react';

import { usePanelContext } from '../context/PanelContext.tsx';

/**
 * Hook for reading the kernel's accountability records.
 *
 * @returns The records last read, and a function to read them.
 */
export function useAccountability(): {
  records: AccountabilityRecord[] | null;
  fetchRecords: (filter: AccountabilityRecordFilter) => void;
} {
  const { callKernelMethod, logMessage } = usePanelContext();
  const [records, setRecords] = useState<AccountabilityRecord[] | null>(null);

  const fetchRecords = useCallback(
    (filter: AccountabilityRecordFilter): void => {
      callKernelMethod({ method: 'getAccountabilityRecords', params: filter })
        .then(setRecords)
        .catch((error: Error) =>
          logMessage(
            `Failed to fetch accountability records: ${error.message}`,
            'error',
          ),
        );
    },
    [callKernelMethod, logMessage],
  );

  return { records, fetchRecords };
}
