import { describe, it, expect } from 'vitest';

import { verifyAccountabilityExport } from './export.ts';
import type { AccountabilityExport } from './record-struct.ts';
import { makeKernelSigner } from './signing.ts';
import type { KernelSigner } from './signing.ts';
import { asKRef, asVatId } from '../../test/branded.ts';
import { seedIdentity } from '../../test/identity.ts';
import { makeMapKernelDatabase } from '../../test/storage.ts';
import { makeKernelStore } from '../store/index.ts';

type Payload = AccountabilityExport['payload'];

const record = (seq: number): Payload['records'][number] => ({
  seq,
  kind: 'exercise',
  witness: 'vat',
  crankNumber: seq,
  kref: asKRef('ko1'),
  endpoint: asVatId('v1'),
  method: 'use',
  cause: seq,
});

const makeSigner = async (seedByte: number): Promise<KernelSigner> => {
  const kdb = makeMapKernelDatabase();
  await seedIdentity(kdb.kernelKVStore, seedByte);
  return makeKernelSigner({
    kernelStore: makeKernelStore(kdb),
    ensureIdentity: async () => undefined,
  });
};

/**
 * An export of three records in pages of two, as a kernel signs one.
 *
 * @param signer - The kernel.
 * @param edits - What to change about each page's payload before signing.
 * @returns The pages.
 */
const makePages = async (
  signer: KernelSigner,
  edits: Partial<Payload>[] = [],
): Promise<AccountabilityExport[]> => {
  const first = await signer.sign({
    filter: { kind: 'exercise', limit: 2 },
    records: [record(1), record(2)],
    attestations: [],
    previous: null,
    complete: false,
    ...edits[0],
  });
  const second = await signer.sign({
    filter: { kind: 'exercise', limit: 2, afterSeq: 2 },
    records: [record(3)],
    attestations: [],
    previous: first.signature,
    complete: true,
    ...edits[1],
  });
  return [first, second];
};

describe('verifyAccountabilityExport', () => {
  it.each([
    [
      'one complete page',
      async (signer: KernelSigner) =>
        (await makePages(signer, [{ complete: true }])).slice(0, 1),
      true,
    ],
    ['pages each naming the one before', makePages, true],
    ['no pages', async () => [], false],
    [
      'a page after the first on its own',
      async (signer: KernelSigner) => (await makePages(signer)).slice(1),
      false,
    ],
    [
      'the pages out of order',
      async (signer: KernelSigner) => (await makePages(signer)).reverse(),
      false,
    ],
    [
      'a page after one that was complete',
      async (signer: KernelSigner) => makePages(signer, [{ complete: true }]),
      false,
    ],
    [
      'a last page that is not complete',
      async (signer: KernelSigner) =>
        makePages(signer, [{}, { complete: false }]),
      false,
    ],
    [
      'a page not selected from where the one before left off',
      async (signer: KernelSigner) =>
        makePages(signer, [
          {},
          { filter: { kind: 'exercise', limit: 2, afterSeq: 1 } },
        ]),
      false,
    ],
    [
      'a page selected by another filter',
      async (signer: KernelSigner) =>
        makePages(signer, [
          {},
          { filter: { kind: 'delivery', limit: 2, afterSeq: 2 } },
        ]),
      false,
    ],
    [
      'a page naming the wrong page before it',
      async (signer: KernelSigner) =>
        makePages(signer, [{}, { previous: 'aa' }]),
      false,
    ],
    [
      'a page from another incarnation of the same kernel',
      async (signer: KernelSigner) => {
        const [first] = await makePages(signer);
        const [, second] = await makePages(await makeSigner(1));
        return [first, second];
      },
      false,
    ],
    [
      'a page signed by another kernel',
      async (signer: KernelSigner) => {
        const [first] = await makePages(signer);
        const [, second] = await makePages(await makeSigner(2));
        return [first, second];
      },
      false,
    ],
    [
      'a record changed after signing',
      async (signer: KernelSigner) => {
        const [first, second] = (await makePages(signer)) as [
          AccountabilityExport,
          AccountabilityExport,
        ];
        return [
          {
            ...first,
            payload: { ...first.payload, records: [record(1), record(9)] },
          },
          second,
        ];
      },
      false,
    ],
    [
      'something that is not a page',
      async () => [{ payload: {}, signer: 'x', incarnationId: 'i' }],
      false,
    ],
  ])('checks %s', async (_what, pages, ok) => {
    const signer = await makeSigner(1);
    expect(
      await verifyAccountabilityExport(
        (await pages(signer)) as AccountabilityExport[],
      ),
    ).toBe(ok);
  });
});
