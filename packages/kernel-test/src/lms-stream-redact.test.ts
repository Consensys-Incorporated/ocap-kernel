import { makeOpenV1NodejsService } from '@consensys/kernel-language-model-service';
import { makeMockOpenV1Fetch } from '@consensys/kernel-language-model-service/test-utils';
import { waitUntilQuiescent } from '@consensys/kernel-utils';
import { kunser } from '@consensys/ocap-kernel';
import type { VatId } from '@consensys/ocap-kernel';
import { describe, expect, it } from 'vitest';

import { makeStreamRedactConfig, readPlan } from './stream-redact/host.ts';
import { makeKernelWithStreaming } from './utils.ts';

// The names are split across chunks, as a model's tokens split them.
const chunks = [
  'Step 1: Al',
  'ice drafts the brief and sends it to B',
  'ob.\nStep 2: B',
  'ob reviews it with Al',
  'ice.',
];
const redacted =
  'Step 1: Party A drafts the brief and sends it to Party B.\n' +
  'Step 2: Party B reviews it with Party A.';

/**
 * Run the demo subcluster on the Open /v1 backend, answered by a mock server
 * that streams `chunks`.
 *
 * @returns The kernel, the demo vat's root, its subcluster, and what the
 * service hosted and released.
 */
const launch = async () => {
  const { chat } = makeOpenV1NodejsService({
    endowments: { fetch: makeMockOpenV1Fetch([chunks]) },
    baseUrl: 'http://mock.invalid',
  });
  const events: string[] = [];
  const { kernel } = await makeKernelWithStreaming({
    // Calls the streaming overload of `chat`.
    chatStream: (params, options) => chat(params, options),
    events,
  });
  const { subclusterId, rootKref } = await kernel.launchSubcluster(
    makeStreamRedactConfig('test-model'),
  );
  return { kernel, rootKref, subclusterId, events };
};

describe('stream-redact demo', () => {
  it('streams the plan with the names replaced, then releases the reader', async () => {
    const { kernel, rootKref, subclusterId, events } = await launch();

    const pieces: string[] = [];
    for await (const piece of readPlan(kernel, rootKref)) {
      pieces.push(piece);
    }
    await waitUntilQuiescent(100);

    expect({ text: pieces.join(''), events }).toStrictEqual({
      text: redacted,
      events: [`hosted chat stream of ${subclusterId}`, 'released'],
    });
  });

  it('releases the reader when the host stops reading early', async () => {
    const { kernel, rootKref, subclusterId, events } = await launch();

    let first = '';
    for await (const piece of readPlan(kernel, rootKref)) {
      first = piece;
      break;
    }
    await waitUntilQuiescent(100);

    expect({
      firstIsRedacted: redacted.startsWith(first),
      events,
    }).toStrictEqual({
      firstIsRedacted: true,
      events: [`hosted chat stream of ${subclusterId}`, 'released'],
    });
  });

  it('hands out the whole plan, as written and with the names replaced', async () => {
    const { kernel, rootKref } = await launch();

    expect(
      kunser(await kernel.queueMessage(rootKref, 'plan', [])),
    ).toStrictEqual({ written: chunks.join(''), redacted });
  });

  it('keeps the language model service across a restart', async () => {
    const { kernel, rootKref, subclusterId } = await launch();
    const vatId = kernel.getSubcluster(subclusterId)?.vats.main;

    await kernel.restartVat(vatId as VatId);

    expect(
      kunser(await kernel.queueMessage(rootKref, 'plan', [])),
    ).toStrictEqual({ written: chunks.join(''), redacted });
  });
});
