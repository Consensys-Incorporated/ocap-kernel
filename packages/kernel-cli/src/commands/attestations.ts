import { StoredAttestationStruct } from '@consensys/ocap-kernel/accountability';
import type {
  AttestationFilter,
  StoredAttestation,
} from '@consensys/ocap-kernel/accountability';
import { array, assert } from '@metamask/superstruct';
import { isJsonRpcFailure } from '@metamask/utils';

import { sendCommand, writeRpcError } from './daemon-client.ts';
import { formatTable } from '../table.ts';

const columns = ['Kind', 'Subject', 'Party', 'Countersigned by'] as const;

/**
 * Lay attestations out as a text table.
 *
 * @param attestations - The attestations.
 * @returns The table.
 */
export const formatAttestations = (attestations: StoredAttestation[]): string =>
  formatTable(
    columns,
    attestations.map((attestation) => [
      attestation.kind,
      attestation.subject,
      attestation.party,
      attestation.countersignature?.signer ?? '',
    ]),
  );

/**
 * Print the attestations the kernel holds.
 *
 * @param socketPath - The daemon socket path.
 * @param options - Which attestations and how to print them.
 * @param options.filter - Which attestations.
 * @param options.json - Whether to print the attestations themselves, one per line.
 * @param options.timeoutMs - Read timeout in milliseconds.
 */
export async function handleDaemonAttestations(
  socketPath: string,
  {
    filter,
    json = false,
    timeoutMs,
  }: {
    filter: AttestationFilter;
    json?: boolean;
    timeoutMs?: number | undefined;
  },
): Promise<void> {
  const response = await sendCommand({
    socketPath,
    method: 'getAttestations',
    params: filter,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  if (isJsonRpcFailure(response)) {
    writeRpcError(response);
    return;
  }
  const { result: attestations } = response;
  assert(attestations, array(StoredAttestationStruct));
  process.stdout.write(
    json
      ? attestations.map((item) => `${JSON.stringify(item)}\n`).join('')
      : formatAttestations(attestations),
  );
}
