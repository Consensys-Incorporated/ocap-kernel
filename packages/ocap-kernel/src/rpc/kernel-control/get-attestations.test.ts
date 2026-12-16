import { is } from '@metamask/superstruct';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  getAttestationsHandler,
  getAttestationsSpec,
} from './get-attestations.ts';
import type { StoredAttestation } from '../../accountability/types.ts';
import type { Kernel } from '../../Kernel.ts';

describe('getAttestationsHandler', () => {
  let mockKernel: Kernel;

  beforeEach(() => {
    mockKernel = { getAttestations: vi.fn() } as unknown as Kernel;
  });

  it('returns the attestations the kernel holds for the filter', async () => {
    const attestations: StoredAttestation[] = [
      {
        kind: 'operator',
        subject: '12D3KooW',
        party: 'ed25519:00',
        payload: {},
        signature: 'ff',
        countersignature: {
          signer: '12D3KooW',
          incarnationId: 'i',
          signature: 'ee',
        },
      },
    ];
    vi.mocked(mockKernel.getAttestations).mockResolvedValue(attestations);
    const result = await getAttestationsHandler.implementation(
      { kernel: mockKernel },
      { kind: 'operator' },
    );
    expect(mockKernel.getAttestations).toHaveBeenCalledWith({
      kind: 'operator',
    });
    expect(result).toStrictEqual(attestations);
  });

  it.each([
    ['a kind it does not know', { kind: 'witness' }, false],
    ['a subject', { subject: 'sha256:00' }, true],
    ['nothing', {}, true],
  ])('takes a filter with %s: %s', (_what, filter, ok) => {
    expect(is(filter, getAttestationsSpec.params)).toBe(ok);
  });

  it('propagates errors from the kernel', async () => {
    const error = new Error('read failed');
    vi.mocked(mockKernel.getAttestations).mockRejectedValue(error);
    await expect(
      getAttestationsHandler.implementation({ kernel: mockKernel }, {}),
    ).rejects.toThrow(error);
  });

  it.each([
    ['a filter', {}, true],
    ['an array, which the daemon passes for no params', [], false],
  ])('takes %s', (_what, params, taken) => {
    expect(is(params, getAttestationsSpec.params)).toBe(taken);
  });
});
