import { makeOpenV1NodejsService } from '@consensys/kernel-language-model-service';
import { makeMockOpenV1Fetch } from '@consensys/kernel-language-model-service/test-utils';
import { waitUntilQuiescent } from '@consensys/kernel-utils';
import { describe, expect, it } from 'vitest';

import {
  makeSplitStreamConfig,
  readSplitPlan,
} from './stream-redact/split-host.ts';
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
 * Run the split demo subcluster on the Open /v1 backend, answered by a mock
 * server that streams `chunks`.
 *
 * @returns The kernel, the writer vat's root, its subcluster, and what the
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
    makeSplitStreamConfig('test-model'),
  );
  return { kernel, rootKref, subclusterId, events };
};

const drain = async (reading: AsyncIterable<string>): Promise<string> => {
  let text = '';
  for await (const piece of reading) {
    text += piece;
  }
  return text;
};

describe('split stream demo', () => {
  it('streams the plan from the writer, and its redaction from the redactor, on one request', async () => {
    const { kernel, rootKref, subclusterId, events } = await launch();

    const readings = await readSplitPlan(kernel, rootKref);
    const [raw, redactedText] = await Promise.all([
      drain(readings.raw),
      drain(readings.redacted),
    ]);
    await waitUntilQuiescent(100);

    expect({ raw, redacted: redactedText, events }).toStrictEqual({
      raw: chunks.join(''),
      redacted,
      events: [`hosted chat stream of ${subclusterId}`, 'released'],
    });
  });

  it('releases the service reader once both readings stop early', async () => {
    const { kernel, rootKref, subclusterId, events } = await launch();

    const readings = await readSplitPlan(kernel, rootKref);
    await readings.raw.next();
    await readings.redacted.next();
    await readings.raw.return(undefined);
    await readings.redacted.return(undefined);
    await waitUntilQuiescent(100);

    expect(events).toStrictEqual([
      `hosted chat stream of ${subclusterId}`,
      'released',
    ]);
  });
});
