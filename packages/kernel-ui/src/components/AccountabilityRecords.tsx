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
import type {
  AccountabilityRecord,
  AccountabilityRecordFilter,
  Cause,
  Witness,
} from '@metamask/ocap-kernel';
import { useCallback, useEffect, useState } from 'react';

import { Input } from './shared/Input.tsx';
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableValue,
} from './table/index.ts';
import { useAccountability } from '../hooks/useAccountability.ts';

const kinds = [
  'introduction',
  'delivery',
  'conveyance',
  'resolution',
  'incorporation',
  'exercise',
] as const;

const witnesses: Witness[] = ['kernel', 'liveslots', 'vat'];

/** The filter bar's fields, as typed: a blank field is no condition. */
type FilterFields = {
  kind: string;
  witness: string;
  kref: string;
  involving: string;
  trace: string;
  crank: string;
};

const emptyFields: FilterFields = {
  kind: '',
  witness: '',
  kref: '',
  involving: '',
  trace: '',
  crank: '',
};

const selectStyle =
  'flex items-center h-9 px-3 rounded border border-border-default text-sm bg-background-default text-text-default cursor-pointer transition-colors hover:bg-background-hover focus:outline-none focus:ring-2 focus:ring-primary-default';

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
  const crank = Number.parseInt(fields.crank, 10);
  if (Number.isInteger(crank) && crank >= 0) {
    filter.crank = crank;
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
        from: record.sender,
        to: record.to,
        detail: `via ${record.via}, in ${record.carrier}`,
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
      throw new Error(
        `unknown record kind ${String((record as { kind: unknown }).kind)}`,
      );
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

export const AccountabilityRecords: React.FC = () => {
  const { records, fetchRecords } = useAccountability();
  const [fields, setFields] = useState<FilterFields>(emptyFields);

  const refresh = useCallback(
    (next: FilterFields): void => {
      setFields(next);
      fetchRecords(filterOf(next));
    },
    [fetchRecords],
  );

  useEffect(() => {
    fetchRecords({});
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
        <select
          className={selectStyle}
          value={fields.kind}
          onChange={setField('kind')}
          data-testid="records-kind-filter"
        >
          <option value="">Any kind</option>
          {kinds.map((kind) => (
            <option key={kind} value={kind}>
              {kind}
            </option>
          ))}
        </select>
        <select
          className={selectStyle}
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
        </select>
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
      </Box>

      {records === null ? (
        <TextComponent color={TextColor.TextMuted}>Loading...</TextComponent>
      ) : (
        <Box className="w-full">
          <TextComponent
            variant={TextVariant.BodySm}
            color={TextColor.TextMuted}
            className="mb-3"
            data-testid="records-count"
          >
            {records.length} record{records.length === 1 ? '' : 's'}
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
                    <TableCell>
                      <TextComponent
                        variant={TextVariant.BodyXs}
                        color={TextColor.TextDefault}
                      >
                        <FilterLink
                          value={row.object}
                          onClick={(kref) => refresh({ ...fields, kref })}
                          testId={`record-object-${record.seq}`}
                        />
                      </TextComponent>
                    </TableCell>
                    <TableCell>
                      <TextComponent
                        variant={TextVariant.BodyXs}
                        color={TextColor.TextDefault}
                      >
                        <FilterLink
                          value={row.from}
                          onClick={(involving) =>
                            refresh({ ...fields, involving })
                          }
                          testId={`record-from-${record.seq}`}
                        />
                      </TextComponent>
                    </TableCell>
                    <TableCell>
                      <TextComponent
                        variant={TextVariant.BodyXs}
                        color={TextColor.TextDefault}
                      >
                        <FilterLink
                          value={row.to}
                          onClick={(involving) =>
                            refresh({ ...fields, involving })
                          }
                          testId={`record-to-${record.seq}`}
                        />
                      </TextComponent>
                    </TableCell>
                    <TableValue>{row.detail}</TableValue>
                    <TableCell>
                      <TextComponent
                        variant={TextVariant.BodyXs}
                        color={TextColor.TextDefault}
                      >
                        {trace ? (
                          <FilterLink
                            value={trace.label}
                            onClick={() =>
                              refresh({ ...fields, trace: trace.id })
                            }
                            testId={`record-trace-${record.seq}`}
                          />
                        ) : null}
                      </TextComponent>
                    </TableCell>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Box>
      )}
    </Box>
  );
};
