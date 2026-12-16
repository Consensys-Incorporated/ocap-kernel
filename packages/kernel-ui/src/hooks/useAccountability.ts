import type {
  AccountabilityRecord,
  AccountabilityRecordFilter,
} from '@consensys/ocap-kernel';
import { useCallback, useRef, useState } from 'react';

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
  const latestRead = useRef(0);

  // Only the latest read's outcome counts, so that a read that fails after a
  // newer one started cannot hide the newer one's records.
  const fetchRecords = useCallback(
    (filter: AccountabilityRecordFilter): void => {
      latestRead.current += 1;
      const read = latestRead.current;
      setError(null);
      callKernelMethod({ method: 'getAccountabilityRecords', params: filter })
        .then((result) =>
          read === latestRead.current ? setRecords(result) : undefined,
        )
        .catch((reason: Error) => {
          if (read !== latestRead.current) {
            return;
          }
          const message = `Failed to fetch accountability records: ${reason.message}`;
          setError(message);
          logMessage(message, 'error');
        });
    },
    [callKernelMethod, logMessage],
  );

  return { records, error, fetchRecords };
}
