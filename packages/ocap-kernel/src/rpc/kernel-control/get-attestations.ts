import type { MethodSpec, Handler } from '@consensys/kernel-rpc-methods';
import { array } from '@metamask/superstruct';

import {
  AttestationFilterStruct,
  StoredAttestationStruct,
} from '../../accountability/types.ts';
import type {
  AttestationFilter,
  StoredAttestation,
} from '../../accountability/types.ts';
import type { Kernel } from '../../Kernel.ts';

/**
 * Read the attestations the kernel holds.
 */
export const getAttestationsSpec: MethodSpec<
  'getAttestations',
  AttestationFilter,
  StoredAttestation[]
> = {
  method: 'getAttestations',
  params: AttestationFilterStruct,
  result: array(StoredAttestationStruct),
};

export type GetAttestationsHooks = {
  kernel: Pick<Kernel, 'getAttestations'>;
};

export const getAttestationsHandler: Handler<
  'getAttestations',
  AttestationFilter,
  Promise<StoredAttestation[]>,
  GetAttestationsHooks
> = {
  ...getAttestationsSpec,
  hooks: { kernel: true },
  implementation: async ({ kernel }, filter): Promise<StoredAttestation[]> => {
    return kernel.getAttestations(filter);
  },
};
