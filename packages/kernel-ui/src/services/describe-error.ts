import { stringify } from '@consensys/kernel-utils';

/**
 * Describe a failure for the user. A failed kernel RPC rejects with the
 * JSON-RPC error object, not an `Error`, so its message and data are spelled
 * out rather than left to `String`, which gives `[object Object]`.
 *
 * @param error - What was thrown or rejected.
 * @returns Its message, with any data the RPC error carries.
 */
export const describeError = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const { message, data } = error as { message: unknown; data?: unknown };
    return data === undefined
      ? String(message)
      : `${String(message)} (${stringify(data, 0)})`;
  }
  return typeof error === 'string' ? error : stringify(error, 0);
};
