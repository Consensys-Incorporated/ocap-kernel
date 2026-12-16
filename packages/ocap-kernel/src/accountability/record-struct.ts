import {
  array,
  boolean,
  enums,
  exactOptional,
  integer,
  literal,
  nullable,
  number,
  object,
  string,
  union,
} from '@metamask/superstruct';
import type { Infer } from '@metamask/superstruct';

import {
  AccountabilityRecordFilterStruct,
  IntentStruct,
  PartyRefStruct,
  StoredAttestationStruct,
  witnesses,
} from './types.ts';
import type { AccountabilityRecord } from './types.ts';
import {
  CauseStruct,
  EndpointIdStruct,
  ERefStruct,
  KRefStruct,
  SenderStruct,
  VatIdStruct,
} from '../types.ts';

const base = {
  seq: integer(),
  witness: enums(witnesses),
  crankNumber: integer(),
};

const traced = {
  traceId: exactOptional(string()),
  hop: exactOptional(integer()),
  hopLimit: exactOptional(integer()),
};

/**
 * A record as the kernel writes one. The RPC read checks records against it
 * on the way out, so a record from a newer kernel fails there, not in a reader.
 */
export const AccountabilityRecordStruct = union([
  object({
    ...base,
    kind: literal('introduction'),
    kref: KRefStruct,
    endpoint: EndpointIdStruct,
    sender: nullable(SenderStruct),
    via: enums(['message', 'notify', 'ocap-url', 'unknown']),
  }),
  object({
    ...base,
    ...traced,
    kind: literal('delivery'),
    target: KRefStruct,
    targetEndpoint: union([EndpointIdStruct, literal('kernel')]),
    sender: SenderStruct,
    cause: CauseStruct,
    method: string(),
    slots: array(KRefStruct),
    result: nullable(KRefStruct),
    args: exactOptional(object({ body: string(), slots: array(KRefStruct) })),
    wallClock: number(),
    onBehalfOf: exactOptional(PartyRefStruct),
    intent: exactOptional(IntentStruct),
  }),
  object({
    ...base,
    ...traced,
    kind: literal('conveyance'),
    kref: KRefStruct,
    sender: SenderStruct,
    to: union([EndpointIdStruct, literal('kernel')]),
    via: enums(['message', 'notify', 'declared']),
    carrier: KRefStruct,
    cause: exactOptional(CauseStruct),
  }),
  object({
    ...base,
    ...traced,
    kind: literal('conveyance'),
    kref: KRefStruct,
    sender: literal(null),
    to: union([EndpointIdStruct, literal('kernel')]),
    via: literal('ocap-url'),
    carrier: literal(null),
  }),
  object({
    ...base,
    kind: literal('resolution'),
    kpid: KRefStruct,
    endpoint: EndpointIdStruct,
    sender: SenderStruct,
    rejected: boolean(),
    slots: array(KRefStruct),
    traceId: string(),
    hop: integer(),
    hopLimit: integer(),
  }),
  object({
    ...base,
    kind: literal('incorporation'),
    witness: literal('liveslots'),
    kref: KRefStruct,
    endpoint: VatIdStruct,
    object: ERefStruct,
    objectKref: exactOptional(KRefStruct),
  }),
  object({
    ...base,
    ...traced,
    kind: literal('exercise'),
    witness: literal('vat'),
    kref: KRefStruct,
    endpoint: VatIdStruct,
    method: string(),
    cause: CauseStruct,
  }),
]);

type Satisfies<Check extends true> = Check;

/** Fails to compile if the struct and the record types disagree. */
export type AccountabilityRecordStructIsComplete = Satisfies<
  [Infer<typeof AccountabilityRecordStruct>] extends [AccountabilityRecord]
    ? [AccountabilityRecord] extends [Infer<typeof AccountabilityRecordStruct>]
      ? true
      : false
    : false
>;

export const AccountabilityExportStruct = object({
  payload: object({
    /** What the records were selected by. */
    filter: AccountabilityRecordFilterStruct,
    records: array(AccountabilityRecordStruct),
    attestations: array(StoredAttestationStruct),
  }),
  signer: string(),
  incarnationId: string(),
  signature: string(),
});

/**
 * What `exportAccountabilityRecords` produces: the records and the
 * attestations that resolve their endpoints to parties, signed by the kernel.
 */
export type AccountabilityExport = Infer<typeof AccountabilityExportStruct>;
