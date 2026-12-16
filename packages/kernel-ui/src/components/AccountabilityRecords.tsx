import {
  Button,
  ButtonVariant,
  ButtonSize,
  Box,
  Text as TextComponent,
  TextVariant,
  TextColor,
  FontWeight,
  IconName,
} from '@metamask/design-system-react';
import { recordKinds, witnesses } from '@consensys/ocap-kernel';
import type {
  AccountabilityRecord,
  AccountabilityRecordFilter,
  Cause,
  Witness,
} from '@consensys/ocap-kernel';
import { memo, useCallback, useEffect, useRef, useState } from 'react';

import { Input } from './shared/Input.tsx';
import { Select } from './shared/Select.tsx';
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableValue,
} from './table/index.ts';
import { useAccountability } from '../hooks/useAccountability.ts';

/** The filter bar's fields, as typed: a blank field is no condition. */
type FilterFields = {
  kind: string;
  witness: string;
  kref: string;
  involving: string;
  trace: string;
  crank: string;
  limit: string;
};

export const defaultLimit = 1000;

export const emptyFields: FilterFields = {
  kind: '',
  witness: '',
  kref: '',
  involving: '',
  trace: '',
  crank: '',
  limit: String(defaultLimit),
};

/**
 * Read a field as a count.
 *
 * @param field - The field.
 * @returns The count, if the field is one.
 */
const countOf = (field: string): number | undefined => {
  const text = field.trim();
  return /^\d+$/u.test(text) ? Number(text) : undefined;
};

/**
 * Turn the filter bar's fields into a record filter.
 *
 * @param fields - The fields.
 * @returns The filter.
 */
export const filterOf = (fields: FilterFields): AccountabilityRecordFilter => {
  const filter: AccountabilityRecordFilter = {};
  if (fields.kind) {
    filter.kind = fields.kind;
  }
  if (witnesses.includes(fields.witness as Witness)) {
    filter.witness = fields.witness as Witness;
  }
  if (fields.kref.trim()) {
    filter.kref = fields.kref.trim();
  }
  if (fields.involving.trim()) {
    filter.involving = fields.involving.trim();
  }
  if (fields.trace.trim()) {
    filter.trace = fields.trace.trim();
  }
  const crank = countOf(fields.crank);
  if (crank !== undefined) {
    filter.crank = crank;
  }
  const limit = countOf(fields.limit);
  if (limit !== undefined) {
    filter.limit = limit;
  } else if (fields.limit.trim()) {
    // A limit that is not a count is not a request for every record.
    filter.limit = defaultLimit;
  }
  return filter;
};

const describeCause = (cause: Cause): string => {
  if (cause === 'async') {
    return 'async';
  }
  if (typeof cause === 'number') {
    return `crank ${cause}`;
  }
  return `crank ${cause.crankNumber}, on ${cause.witness}' word`;
};

/** A record as a row of the table: the same columns for every kind. */
type Row = {
  object: string;
  from: string;
  to: string;
  detail: string;
};

/**
 * Lay a record out as a row.
 *
 * @param record - The record.
 * @returns The row.
 */
export const rowOf = (record: AccountabilityRecord): Row => {
  switch (record.kind) {
    case 'introduction':
      return {
        object: record.kref,
        from: record.sender ?? '',
        to: record.endpoint,
        detail: `via ${record.via}`,
      };
    case 'delivery':
      return {
        object: record.target,
        from: record.sender,
        to: record.targetEndpoint,
        detail: [
          `${record.method}, caused in ${describeCause(record.cause)}`,
          ...(record.onBehalfOf ? [`for ${record.onBehalfOf}`] : []),
        ].join('; '),
      };
    case 'conveyance':
      return {
        object: record.kref,
        from: record.sender ?? '',
        to: record.to,
        detail:
          record.carrier === null
            ? `via ${record.via}`
            : `via ${record.via}, in ${record.carrier}`,
      };
    case 'resolution':
      return {
        object: record.kpid,
        from: record.sender,
        to: record.endpoint,
        detail: record.rejected ? 'rejected' : 'fulfilled',
      };
    case 'incorporation':
      return {
        object: record.kref,
        from: '',
        to: record.endpoint,
        detail: `into ${record.objectKref ?? record.object}`,
      };
    case 'exercise':
      return {
        object: record.kref,
        from: '',
        to: record.endpoint,
        detail: `${record.method}, in ${describeCause(record.cause)}`,
      };
    default:
      return { object: '', from: '', to: '', detail: '' };
  }
};

/**
 * Name the trace a record is on, with how far along it the record is.
 *
 * @param record - The record.
 * @returns The trace id and the label to show for it, if the record is on one.
 */
const traceOf = (
  record: AccountabilityRecord,
): { id: string; label: string } | undefined => {
  if ('traceId' in record && record.traceId !== undefined) {
    return {
      id: record.traceId,
      label: `${record.traceId} (${record.hop ?? '?'}/${record.hopLimit ?? '?'})`,
    };
  }
  return undefined;
};

const FilterLink: React.FC<{
  value: string;
  onClick: (value: string) => void;
  testId: string;
}> = ({ value, onClick, testId }) =>
  value ? (
    <button
      type="button"
      className="underline decoration-dotted cursor-pointer"
      onClick={() => onClick(value)}
      data-testid={testId}
    >
      {value}
    </button>
  ) : null;

const LinkCell: React.FC<{
  value: string;
  onClick: (value: string) => void;
  testId: string;
}> = (props) => (
  <TableCell>
    <TextComponent variant={TextVariant.BodyXs} color={TextColor.TextDefault}>
      <FilterLink {...props} />
    </TextComponent>
  </TableCell>
);

/**
 * The records as a table. Memoized, so that typing in the filter bar does not
 * lay the table out again.
 */
const RecordsTable = memo(
  ({
    records,
    limitReached,
    refine,
  }: {
    records: AccountabilityRecord[];
    limitReached: boolean;
    refine: (patch: Partial<FilterFields>) => void;
  }): React.ReactElement => (
    <Box className="w-full">
      <TextComponent
        variant={TextVariant.BodySm}
        color={TextColor.TextMuted}
        className="mb-3"
        data-testid="records-count"
      >
        {records.length} record{records.length === 1 ? '' : 's'}
        {limitReached ? ' (limit reached)' : ''}
      </TextComponent>
      <Table dataTestid="records-table">
        <TableHead>
          <TableHeader first>Seq</TableHeader>
          <TableHeader>Crank</TableHeader>
          <TableHeader>Kind</TableHeader>
          <TableHeader>Witness</TableHeader>
          <TableHeader>Object</TableHeader>
          <TableHeader>From</TableHeader>
          <TableHeader>To</TableHeader>
          <TableHeader>Detail</TableHeader>
          <TableHeader>Trace</TableHeader>
        </TableHead>
        <tbody>
          {records.map((record) => {
            const row = rowOf(record);
            const trace = traceOf(record);
            return (
              <tr
                key={record.seq}
                className="hover:bg-alternative border-b border-muted"
                data-testid={`record-row-${record.seq}`}
              >
                <TableValue first>{record.seq}</TableValue>
                <TableValue>{record.crankNumber}</TableValue>
                <TableValue>{record.kind}</TableValue>
                <TableValue>{record.witness}</TableValue>
                <LinkCell
                  value={row.object}
                  onClick={(kref) => refine({ kref })}
                  testId={`record-object-${record.seq}`}
                />
                <LinkCell
                  value={row.from}
                  onClick={(involving) => refine({ involving })}
                  testId={`record-from-${record.seq}`}
                />
                <LinkCell
                  value={row.to}
                  onClick={(involving) => refine({ involving })}
                  testId={`record-to-${record.seq}`}
                />
                <TableValue>{row.detail}</TableValue>
                <LinkCell
                  value={trace?.label ?? ''}
                  onClick={() => trace && refine({ trace: trace.id })}
                  testId={`record-trace-${record.seq}`}
                />
              </tr>
            );
          })}
        </tbody>
      </Table>
    </Box>
  ),
);

export const AccountabilityRecords: React.FC = () => {
  const { records, error, fetchRecords } = useAccountability();
  const [fields, setFields] = useState<FilterFields>(emptyFields);
  const [applied, setApplied] = useState<AccountabilityRecordFilter>(() =>
    filterOf(emptyFields),
  );
  const fieldsRef = useRef(fields);

  useEffect(() => {
    fieldsRef.current = fields;
  }, [fields]);

  const refresh = useCallback(
    (next: FilterFields): void => {
      const filter = filterOf(next);
      setFields(next);
      setApplied(filter);
      fetchRecords(filter);
    },
    [fetchRecords],
  );

  // Stable across renders, so that the memoized table keeps its props.
  const refine = useCallback(
    (patch: Partial<FilterFields>): void =>
      refresh({ ...fieldsRef.current, ...patch }),
    [refresh],
  );

  useEffect(() => {
    fetchRecords(filterOf(emptyFields));
  }, [fetchRecords]);

  const setField =
    (name: keyof FilterFields) =>
    (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>): void =>
      setFields((prev) => ({ ...prev, [name]: event.target.value }));

  const onEnter = (event: React.KeyboardEvent): void => {
    if (event.key === 'Enter') {
      refresh(fields);
    }
  };

  const limitReached =
    applied.limit !== undefined && (records?.length ?? 0) >= applied.limit;

  return (
    <Box>
      <Box className="flex justify-between items-center mb-6">
        <TextComponent
          variant={TextVariant.HeadingSm}
          fontWeight={FontWeight.Medium}
          className="m-0"
        >
          Accountability Records
        </TextComponent>
        <Box className="flex gap-3">
          <Button
            variant={ButtonVariant.Secondary}
            size={ButtonSize.Md}
            onClick={() => refresh(emptyFields)}
            className="rounded-md h-9"
            data-testid="clear-records-filter-button"
          >
            <TextComponent
              variant={TextVariant.BodySm}
              fontWeight={FontWeight.Medium}
              className="select-none"
            >
              Clear Filter
            </TextComponent>
          </Button>
          <Button
            variant={ButtonVariant.Secondary}
            size={ButtonSize.Md}
            startIconName={IconName.Refresh}
            onClick={() => refresh(fields)}
            className="rounded-md h-9"
            data-testid="refresh-records-button"
          >
            <TextComponent
              variant={TextVariant.BodySm}
              fontWeight={FontWeight.Medium}
              className="select-none"
            >
              Refresh
            </TextComponent>
          </Button>
        </Box>
      </Box>

      <Box className="flex flex-wrap gap-3 mb-6">
        <Select
          value={fields.kind}
          onChange={setField('kind')}
          data-testid="records-kind-filter"
        >
          <option value="">Any kind</option>
          {recordKinds.map((kind) => (
            <option key={kind} value={kind}>
              {kind}
            </option>
          ))}
        </Select>
        <Select
          value={fields.witness}
          onChange={setField('witness')}
          data-testid="records-witness-filter"
        >
          <option value="">Any witness</option>
          {witnesses.map((witness) => (
            <option key={witness} value={witness}>
              {witness}
            </option>
          ))}
        </Select>
        <Input
          value={fields.kref}
          onChange={setField('kref')}
          onKeyDown={onEnter}
          placeholder="Object (kref)"
          data-testid="records-kref-filter"
        />
        <Input
          value={fields.involving}
          onChange={setField('involving')}
          onKeyDown={onEnter}
          placeholder="Involving (endpoint)"
          data-testid="records-involving-filter"
        />
        <Input
          value={fields.trace}
          onChange={setField('trace')}
          onKeyDown={onEnter}
          placeholder="Trace"
          data-testid="records-trace-filter"
        />
        <Input
          value={fields.crank}
          onChange={setField('crank')}
          onKeyDown={onEnter}
          placeholder="Crank"
          data-testid="records-crank-filter"
        />
        <Input
          value={fields.limit}
          onChange={setField('limit')}
          onKeyDown={onEnter}
          placeholder="Limit"
          data-testid="records-limit-filter"
        />
      </Box>

      {error === null ? null : (
        <TextComponent
          color={TextColor.ErrorDefault}
          data-testid="records-error"
        >
          {error}
        </TextComponent>
      )}
      {error === null && records === null ? (
        <TextComponent color={TextColor.TextMuted}>Loading...</TextComponent>
      ) : null}
      {error === null && records !== null ? (
        <RecordsTable
          records={records}
          limitReached={limitReached}
          refine={refine}
        />
      ) : null}
    </Box>
  );
};
