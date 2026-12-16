import type { AccountabilityRecord } from './types.ts';
import type { Cause } from '../types.ts';

/** A record as a row: the same columns for every kind. */
export type RecordRow = {
  object: string;
  from: string;
  to: string;
  detail: string;
};

/**
 * Describe a cause in a few words.
 *
 * @param cause - The cause.
 * @returns The description.
 */
export const describeCause = (cause: Cause): string => {
  if (cause === 'async') {
    return 'async';
  }
  if (typeof cause === 'number') {
    return `crank ${cause}`;
  }
  return `crank ${cause.crankNumber}, on ${cause.witness}' word`;
};
harden(describeCause);

/**
 * Lay a record out as a row, as the Accountability tab and the command line
 * show one.
 *
 * @param record - The record.
 * @returns The row.
 */
export const recordRow = (record: AccountabilityRecord): RecordRow => {
  switch (record.kind) {
    case 'introduction':
      return harden({
        object: record.kref,
        from: record.sender ?? '',
        to: record.endpoint,
        detail: `via ${record.via}`,
      });
    case 'delivery':
      return harden({
        object: record.target,
        from: record.sender,
        to: record.targetEndpoint,
        detail: [
          `${record.method}, caused in ${describeCause(record.cause)}`,
          ...(record.onBehalfOf ? [`for ${record.onBehalfOf}`] : []),
        ].join('; '),
      });
    case 'conveyance':
      return harden({
        object: record.kref,
        from: record.sender ?? '',
        to: record.to,
        detail:
          record.carrier === null
            ? `via ${record.via}`
            : `via ${record.via}, in ${record.carrier}`,
      });
    case 'resolution':
      return harden({
        object: record.kpid,
        from: record.sender,
        to: record.endpoint,
        detail: record.rejected ? 'rejected' : 'fulfilled',
      });
    case 'incorporation':
      return harden({
        object: record.kref,
        from: '',
        to: record.endpoint,
        detail: `into ${record.objectKref ?? record.object}`,
      });
    case 'exercise':
      return harden({
        object: record.kref,
        from: '',
        to: record.endpoint,
        detail: `${record.method}, in ${describeCause(record.cause)}`,
      });
    default:
      return harden({ object: '', from: '', to: '', detail: '' });
  }
};
harden(recordRow);

/**
 * Name the trace a record is on, with how far along it the record is.
 *
 * @param record - The record.
 * @returns The trace id and a label for it, if the record is on one.
 */
export const recordTrace = (
  record: AccountabilityRecord,
): { id: string; label: string } | undefined => {
  if ('traceId' in record && record.traceId !== undefined) {
    return harden({
      id: record.traceId,
      label: `${record.traceId} (${record.hop ?? '?'}/${record.hopLimit ?? '?'})`,
    });
  }
  return undefined;
};
harden(recordTrace);
