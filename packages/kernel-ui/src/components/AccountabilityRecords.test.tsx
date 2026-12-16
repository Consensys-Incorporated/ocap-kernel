import type { AccountabilityRecord, KRef, VatId } from '@consensys/ocap-kernel';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import {
  AccountabilityRecords,
  emptyFields,
  filterOf,
  rowOf,
} from './AccountabilityRecords.tsx';
import { useAccountability } from '../hooks/useAccountability.ts';

vi.mock('../hooks/useAccountability.ts', () => ({
  useAccountability: vi.fn(),
}));

const ko = (ref: string): KRef => ref as KRef;
const vat = (id: string): VatId => id as VatId;

const records: AccountabilityRecord[] = [
  {
    seq: 1,
    kind: 'introduction',
    witness: 'kernel',
    crankNumber: 1,
    kref: ko('ko1'),
    endpoint: vat('v2'),
    sender: vat('v1'),
    via: 'message',
  },
  {
    seq: 2,
    kind: 'delivery',
    witness: 'kernel',
    crankNumber: 2,
    target: ko('ko1'),
    targetEndpoint: vat('v1'),
    sender: vat('v2'),
    cause: 1,
    method: 'hello',
    slots: [],
    result: null,
    wallClock: 0,
    traceId: 't1',
    hop: 0,
    hopLimit: 8,
  },
];

describe('AccountabilityRecords', () => {
  const fetchRecords = vi.fn();

  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.mocked(useAccountability).mockReturnValue({
      records,
      error: null,
      fetchRecords,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('reads the records on mount, up to the default limit', () => {
    render(<AccountabilityRecords />);
    expect(fetchRecords).toHaveBeenCalledTimes(1);
    expect(fetchRecords).toHaveBeenCalledWith({ limit: 1000 });
  });

  it('shows loading until the records arrive', () => {
    vi.mocked(useAccountability).mockReturnValue({
      records: null,
      error: null,
      fetchRecords,
    });
    render(<AccountabilityRecords />);
    expect(screen.getByText('Loading...')).toBeInTheDocument();
  });

  it('shows why a read failed, in place of the records', () => {
    vi.mocked(useAccountability).mockReturnValue({
      records,
      error: 'Failed to fetch accountability records: kernel gone',
      fetchRecords,
    });
    render(<AccountabilityRecords />);
    expect(screen.getByTestId('records-error')).toHaveTextContent(
      'Failed to fetch accountability records: kernel gone',
    );
    expect(screen.queryByTestId('records-table')).not.toBeInTheDocument();
  });

  it('lays each record out as a row', () => {
    render(<AccountabilityRecords />);
    expect(screen.getByTestId('records-count')).toHaveTextContent('2 records');
    expect(screen.getByTestId('record-row-1')).toHaveTextContent(
      'introductionkernelko1v1v2via message',
    );
    expect(screen.getByTestId('record-row-2')).toHaveTextContent(
      'deliverykernelko1v2v1hello, caused in crank 1t1 (0/8)',
    );
  });

  it('notes when the read reached its limit', () => {
    render(<AccountabilityRecords />);
    fireEvent.change(screen.getByTestId('records-limit-filter'), {
      target: { value: '2' },
    });
    fireEvent.click(screen.getByTestId('refresh-records-button'));
    expect(fetchRecords).toHaveBeenLastCalledWith({ limit: 2 });
    expect(screen.getByTestId('records-count')).toHaveTextContent(
      '2 records (limit reached)',
    );
  });

  it('reads again with the fields as filter', () => {
    render(<AccountabilityRecords />);
    fireEvent.change(screen.getByTestId('records-kind-filter'), {
      target: { value: 'delivery' },
    });
    fireEvent.change(screen.getByTestId('records-witness-filter'), {
      target: { value: 'vat' },
    });
    fireEvent.change(screen.getByTestId('records-involving-filter'), {
      target: { value: ' v1 ' },
    });
    fireEvent.change(screen.getByTestId('records-crank-filter'), {
      target: { value: '7' },
    });
    fireEvent.click(screen.getByTestId('refresh-records-button'));
    expect(fetchRecords).toHaveBeenLastCalledWith({
      kind: 'delivery',
      witness: 'vat',
      involving: 'v1',
      crank: 7,
      limit: 1000,
    });
  });

  it('reads again on Enter in a field', () => {
    render(<AccountabilityRecords />);
    const field = screen.getByTestId('records-trace-filter');
    fireEvent.change(field, { target: { value: 't1' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(fetchRecords).toHaveBeenLastCalledWith({ trace: 't1', limit: 1000 });
  });

  it.each([
    ['object', 'record-object-1', 'records-kref-filter', { kref: 'ko1' }],
    [
      'sender',
      'record-from-2',
      'records-involving-filter',
      { involving: 'v2' },
    ],
    [
      'endpoint',
      'record-to-1',
      'records-involving-filter',
      { involving: 'v2' },
    ],
    ['trace', 'record-trace-2', 'records-trace-filter', { trace: 't1' }],
  ])(
    'filters by a clicked %s, keeping the other fields',
    (_what, link, field, filter) => {
      render(<AccountabilityRecords />);
      fireEvent.change(screen.getByTestId('records-crank-filter'), {
        target: { value: '2' },
      });
      fireEvent.click(screen.getByTestId(link));
      expect(fetchRecords).toHaveBeenLastCalledWith({
        ...filter,
        crank: 2,
        limit: 1000,
      });
      expect(screen.getByTestId(field)).toHaveValue(Object.values(filter)[0]);
    },
  );

  it('clears the filter', () => {
    render(<AccountabilityRecords />);
    fireEvent.click(screen.getByTestId('record-object-1'));
    fireEvent.click(screen.getByTestId('clear-records-filter-button'));
    expect(fetchRecords).toHaveBeenLastCalledWith({ limit: 1000 });
    expect(screen.getByTestId('records-kref-filter')).toHaveValue('');
  });
});

describe('filterOf', () => {
  it.each([
    ['the default limit from blank fields', {}, { limit: 1000 }],
    ['no limit from a blank limit', { limit: '' }, {}],
    ['a kind', { kind: 'exercise' }, { kind: 'exercise', limit: 1000 }],
    ['no witness it does not know', { witness: 'host' }, { limit: 1000 }],
    ['a trimmed kref', { kref: ' ko1 ' }, { kref: 'ko1', limit: 1000 }],
    ['no kref from blanks', { kref: '  ' }, { limit: 1000 }],
    ['no crank from a non-number', { crank: 'x' }, { limit: 1000 }],
    ['no crank from a number with a tail', { crank: '12abc' }, { limit: 1000 }],
    ['no negative crank', { crank: '-1' }, { limit: 1000 }],
    ['crank zero', { crank: '0' }, { crank: 0, limit: 1000 }],
    ['a padded limit', { limit: ' 5 ' }, { limit: 5 }],
    [
      'the default limit from a limit that is not a count',
      { limit: '1e3' },
      { limit: 1000 },
    ],
    [
      'the default limit from a negative limit',
      { limit: '-1' },
      { limit: 1000 },
    ],
  ])('takes %s', (_what, fields, filter) => {
    expect(filterOf({ ...emptyFields, ...fields })).toStrictEqual(filter);
  });
});

describe('rowOf', () => {
  const base = { seq: 1, witness: 'kernel', crankNumber: 1 } as const;

  it.each([
    [
      'an introduction with no sender',
      {
        ...base,
        kind: 'introduction',
        kref: ko('ko1'),
        endpoint: vat('v1'),
        sender: null,
        via: 'ocap-url',
      },
      { object: 'ko1', from: '', to: 'v1', detail: 'via ocap-url' },
    ],
    [
      'an attributed delivery from a callback',
      {
        ...base,
        kind: 'delivery',
        target: ko('ko1'),
        targetEndpoint: 'kernel',
        sender: vat('v2'),
        cause: { crankNumber: 3, witness: 'liveslots' },
        method: 'm',
        slots: [],
        result: null,
        wallClock: 0,
        onBehalfOf: 'ed25519:00',
      },
      {
        object: 'ko1',
        from: 'v2',
        to: 'kernel',
        detail: "m, caused in crank 3, on liveslots' word; for ed25519:00",
      },
    ],
    [
      'a conveyance',
      {
        ...base,
        kind: 'conveyance',
        kref: ko('ko1'),
        sender: vat('v1'),
        to: vat('v2'),
        via: 'notify',
        carrier: ko('kp1'),
      },
      { object: 'ko1', from: 'v1', to: 'v2', detail: 'via notify, in kp1' },
    ],
    [
      'a redemption',
      {
        ...base,
        kind: 'conveyance',
        kref: ko('ko1'),
        sender: null,
        to: vat('r0'),
        via: 'ocap-url',
        carrier: null,
      },
      { object: 'ko1', from: '', to: 'r0', detail: 'via ocap-url' },
    ],
    [
      'a rejection',
      {
        ...base,
        kind: 'resolution',
        kpid: ko('kp1'),
        endpoint: vat('v1'),
        sender: vat('v2'),
        rejected: true,
        slots: [],
        traceId: 't',
        hop: 1,
        hopLimit: 2,
      },
      { object: 'kp1', from: 'v2', to: 'v1', detail: 'rejected' },
    ],
    [
      'a fulfillment',
      {
        ...base,
        kind: 'resolution',
        kpid: ko('kp1'),
        endpoint: vat('v1'),
        sender: 'kernel',
        rejected: false,
        slots: [],
        traceId: 't',
        hop: 1,
        hopLimit: 2,
      },
      { object: 'kp1', from: 'kernel', to: 'v1', detail: 'fulfilled' },
    ],
    [
      'an incorporation into an unexported object',
      {
        ...base,
        kind: 'incorporation',
        witness: 'liveslots',
        kref: ko('ko1'),
        endpoint: vat('v1'),
        object: 'o+d6/1',
      },
      { object: 'ko1', from: '', to: 'v1', detail: 'into o+d6/1' },
    ],
    [
      'an incorporation into an exported object',
      {
        ...base,
        kind: 'incorporation',
        witness: 'liveslots',
        kref: ko('ko1'),
        endpoint: vat('v1'),
        object: 'o+d6/1',
        objectKref: ko('ko9'),
      },
      { object: 'ko1', from: '', to: 'v1', detail: 'into ko9' },
    ],
    [
      'an exercise from an async callback',
      {
        ...base,
        kind: 'exercise',
        witness: 'vat',
        kref: ko('ko1'),
        endpoint: vat('v1'),
        method: 'use',
        cause: 'async',
      },
      { object: 'ko1', from: '', to: 'v1', detail: 'use, in async' },
    ],
    [
      'a record of a kind it does not know, as an empty row',
      { ...base, kind: 'teleportation' },
      { object: '', from: '', to: '', detail: '' },
    ],
  ])('lays out %s', (_what, record, row) => {
    expect(rowOf(record as AccountabilityRecord)).toStrictEqual(row);
  });
});
