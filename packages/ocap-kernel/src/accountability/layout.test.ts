import { describe, it, expect } from 'vitest';

import { describeCause, recordRow, recordTrace } from './layout.ts';
import type { AccountabilityRecord } from './types.ts';
import type { Cause } from '../types.ts';
import { asKRef, asRemoteId, asVatId } from '../../test/branded.ts';

const base = { seq: 1, witness: 'kernel', crankNumber: 1 } as const;

describe('describeCause', () => {
  it.each([
    ['a crank', 3, 'crank 3'],
    ['no crank', 'async', 'async'],
    [
      "a crank on the supervisor's word",
      { crankNumber: 3, witness: 'liveslots' },
      "crank 3, on liveslots' word",
    ],
  ])('describes %s', (_what, cause, description) => {
    expect(describeCause(cause as Cause)).toBe(description);
  });
});

describe('recordRow', () => {
  it.each([
    [
      'an introduction with no sender',
      {
        ...base,
        kind: 'introduction',
        kref: asKRef('ko1'),
        endpoint: asVatId('v1'),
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
        target: asKRef('ko1'),
        targetEndpoint: 'kernel',
        sender: asVatId('v2'),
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
        kref: asKRef('ko1'),
        sender: asVatId('v1'),
        to: asVatId('v2'),
        via: 'notify',
        carrier: asKRef('kp1'),
      },
      { object: 'ko1', from: 'v1', to: 'v2', detail: 'via notify, in kp1' },
    ],
    [
      'a redemption',
      {
        ...base,
        kind: 'conveyance',
        kref: asKRef('ko1'),
        sender: null,
        to: asRemoteId('r0'),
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
        kpid: asKRef('kp1'),
        endpoint: asVatId('v1'),
        sender: asVatId('v2'),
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
        kpid: asKRef('kp1'),
        endpoint: asVatId('v1'),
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
        kref: asKRef('ko1'),
        endpoint: asVatId('v1'),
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
        kref: asKRef('ko1'),
        endpoint: asVatId('v1'),
        object: 'o+d6/1',
        objectKref: asKRef('ko9'),
      },
      { object: 'ko1', from: '', to: 'v1', detail: 'into ko9' },
    ],
    [
      'an exercise from an async callback',
      {
        ...base,
        kind: 'exercise',
        witness: 'vat',
        kref: asKRef('ko1'),
        endpoint: asVatId('v1'),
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
    const laid = recordRow(record as AccountabilityRecord);
    expect(laid).toStrictEqual(row);
    expect(Object.isFrozen(laid)).toBe(true);
  });
});

describe('recordTrace', () => {
  it.each([
    [
      'a traced record',
      { ...base, kind: 'exercise', traceId: 't1', hop: 2, hopLimit: 8 },
      { id: 't1', label: 't1 (2/8)' },
    ],
    [
      'a record on a trace of unknown length',
      { ...base, kind: 'exercise', traceId: 't1' },
      { id: 't1', label: 't1 (?/?)' },
    ],
    ['an untraced record', { ...base, kind: 'exercise' }, undefined],
  ])('names the trace of %s', (_what, record, trace) => {
    expect(recordTrace(record as AccountabilityRecord)).toStrictEqual(trace);
  });
});
