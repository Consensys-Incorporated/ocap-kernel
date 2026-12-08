import '@consensys/kernel-shims/endoify-node';

import {
  makeKernelLanguageModelServiceRegistration,
  makeOpenV1NodejsService,
} from '@consensys/kernel-language-model-service';
import type {
  ChatParams,
  ChatStreamChunk,
  KernelLanguageModelServiceOptions,
} from '@consensys/kernel-language-model-service';
import { NodejsPlatformServices } from '@consensys/kernel-node-runtime';
import { makeSQLKernelDatabase } from '@consensys/kernel-store/sqlite/nodejs';
import { Logger } from '@consensys/logger';
import { Kernel } from '@consensys/ocap-kernel';

import { makeStreamRedactConfig, readPlan } from './host.ts';

// `yarn demo:stream-redact` asks a model for a plan for Alice and Bob, and
// prints it with their names replaced as the model writes it.
//
// With `LMS_BASE_URL` set, it asks that Open /v1 server for `LMS_MODEL`
// (`LMS_API_KEY` if it needs one). Otherwise a mock model writes a canned plan,
// a few characters at a time.

const mockPlan = [
  '1. Al',
  'ice writes',
  ' the launch',
  ' brief and',
  ' sends it',
  ' to B',
  'ob.\n2. B',
  'ob checks',
  ' the dates',
  ' with Al',
  'ice.\n3. Al',
  'ice and B',
  'ob ship',
  ' it.\n',
];

/**
 * A mock streaming backend that writes `mockPlan`, one piece every 150 ms.
 *
 * @param _params - Ignored.
 * @param options - Options.
 * @param options.signal - Stops the writing.
 * @yields Each piece, as a chunk.
 */
async function* mockChatStream(
  _params: ChatParams & { stream: true },
  { signal }: { signal: AbortSignal },
): AsyncGenerator<ChatStreamChunk> {
  for (const content of mockPlan) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    signal.throwIfAborted();
    yield harden({
      id: 'mock',
      model: 'mock',
      choices: [
        {
          delta: { role: 'assistant', content },
          index: 0,
          finish_reason: null,
        },
      ],
    });
  }
}

type Backend = {
  chatStream: NonNullable<KernelLanguageModelServiceOptions['chatStream']>;
  model: string;
  label: string;
};

/**
 * @returns The streaming backend and model to use, from the environment.
 */
const chooseBackend = (): Backend => {
  // oxlint-disable-next-line node/no-process-env
  const { LMS_BASE_URL: baseUrl, LMS_MODEL, LMS_API_KEY: apiKey } = process.env;
  if (!baseUrl) {
    return { chatStream: mockChatStream, model: 'mock', label: 'a mock model' };
  }
  const model = LMS_MODEL ?? 'default';
  const { chat } = makeOpenV1NodejsService({
    endowments: { fetch: globalThis.fetch.bind(globalThis) },
    baseUrl,
    ...(apiKey === undefined ? {} : { apiKey }),
  });
  return {
    // Calls the streaming overload of `chat`.
    chatStream: (params, options) => chat(params, options),
    model,
    label: `${model} at ${baseUrl}`,
  };
};

const main = async (): Promise<void> => {
  // The kernel's run queue logs each message it enqueues with
  // `console.debug`, which would interleave with the plan.
  globalThis.console = { ...console, debug: () => undefined };
  const { chatStream, model, label } = chooseBackend();
  const logger = new Logger({ transports: [] });
  const platformServices = new NodejsPlatformServices({ logger });
  const kernel = await Kernel.make(
    platformServices,
    await makeSQLKernelDatabase({ dbFilename: ':memory:' }),
    {
      resetStorage: true,
      logger,
      kernelServices: [
        makeKernelLanguageModelServiceRegistration({
          chat: async () => {
            throw new Error('the demo only streams');
          },
          chatStream,
        }),
      ],
    },
  );
  try {
    const { rootKref } = await kernel.launchSubcluster(
      makeStreamRedactConfig(model),
    );
    process.stderr.write(`Asking ${label} for a plan for Alice and Bob…\n\n`);
    for await (const piece of readPlan(kernel, rootKref)) {
      process.stdout.write(piece);
    }
    process.stdout.write('\n');
  } finally {
    await kernel.stop();
    // `stop` ends the vats; this ends their workers.
    await platformServices.terminateAll();
  }
};

main().catch((error: unknown) => {
  process.stderr.write(`demo failed: ${String(error)}\n`);
  process.exitCode = 1;
});
