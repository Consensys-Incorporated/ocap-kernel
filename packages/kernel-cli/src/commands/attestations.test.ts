import '@consensys/kernel-shims/endoify';
import type { StoredAttestation } from '@consensys/ocap-kernel/accountability';
import type { Json, JsonRpcSuccess } from '@metamask/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  formatAttestations,
  handleDaemonAttestations,
} from './attestations.ts';
import { sendCommand } from './daemon-client.ts';

vi.mock('./daemon-client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./daemon-client.ts')>()),
  sendCommand: vi.fn(),
}));

const socketPath = '/tmp/test.sock';

const attestations: StoredAttestation[] = [
  {
    kind: 'operator',
    subject: '12D3KooWPeer',
    party: 'ed25519:00',
    payload: {},
    signature: 'ff',
    countersignature: {
      signer: '12D3KooWPeer',
      incarnationId: 'i',
      signature: 'ee',
    },
  },
  {
    kind: 'implementer',
    subject: 'sha256:11',
    party: 'ed25519:22',
    payload: { version: 1 },
    signature: 'dd',
  },
];

const success = (result: unknown): JsonRpcSuccess => ({
  jsonrpc: '2.0',
  id: '1',
  result: result as Json,
});

describe('formatAttestations', () => {
  it('lays attestations out under the column names', () => {
    expect(formatAttestations(attestations)).toBe(
      [
        'Kind         Subject       Party       Countersigned by',
        'operator     12D3KooWPeer  ed25519:00  12D3KooWPeer',
        'implementer  sha256:11     ed25519:22',
      ]
        .map((line) => `${line}\n`)
        .join(''),
    );
  });
});

describe('handleDaemonAttestations', () => {
  let stdout: string;
  let stderr: string;

  beforeEach(() => {
    stdout = '';
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it('reads the attestations the filter selects and prints them as a table', async () => {
    vi.mocked(sendCommand).mockResolvedValueOnce(success(attestations));
    await handleDaemonAttestations(socketPath, {
      filter: { kind: 'operator' },
      timeoutMs: 2000,
    });
    expect(sendCommand).toHaveBeenCalledExactlyOnceWith({
      socketPath,
      method: 'getAttestations',
      params: { kind: 'operator' },
      timeoutMs: 2000,
    });
    expect(stdout).toBe(formatAttestations(attestations));
  });

  it('prints the attestations themselves, one per line, as JSON', async () => {
    vi.mocked(sendCommand).mockResolvedValueOnce(success(attestations));
    await handleDaemonAttestations(socketPath, { filter: {}, json: true });
    expect(
      stdout
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    ).toStrictEqual(attestations);
  });

  it('prints the error and sets the exit code when the daemon refuses', async () => {
    vi.mocked(sendCommand).mockResolvedValueOnce({
      jsonrpc: '2.0',
      id: '1',
      error: { code: -32602, message: 'Invalid params' },
    });
    await handleDaemonAttestations(socketPath, { filter: {} });
    expect({ stdout, stderr, exitCode: process.exitCode }).toStrictEqual({
      stdout: '',
      stderr: 'Error: Invalid params (code -32602)\n',
      exitCode: 1,
    });
  });

  it('refuses an attestation the kernel could not hold', async () => {
    vi.mocked(sendCommand).mockResolvedValueOnce(
      success([{ ...attestations[0], kind: 'witness' }]),
    );
    await expect(
      handleDaemonAttestations(socketPath, { filter: {} }),
    ).rejects.toThrow(/kind/u);
  });
});
