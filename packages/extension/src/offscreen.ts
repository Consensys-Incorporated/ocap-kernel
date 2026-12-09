import {
  makeIframeVatWorker,
  PlatformServicesServer,
  createCommsQueryString,
  setupConsoleForwarding,
  isConsoleForwardMessage,
  isIframeWindow,
} from '@consensys/kernel-browser-runtime';
import { delay, isJsonRpcMessage } from '@consensys/kernel-utils';
import type { JsonRpcMessage } from '@consensys/kernel-utils';
import { Logger } from '@consensys/logger';
import type { DuplexStream } from '@consensys/streams';
import {
  initializeMessageChannel,
  ChromeRuntimeDuplexStream,
  MessagePortDuplexStream,
} from '@consensys/streams/browser';
import type { PostMessageTarget } from '@consensys/streams/browser';

import { LMS_BASE_URL } from './language-model.ts';

const logger = new Logger('offscreen');

main().catch(logger.error);

/**
 * Main function to initialize the offscreen document.
 */
async function main(): Promise<void> {
  // Without this delay, sending messages via the chrome.runtime API can fail.
  await delay(50);

  // Create stream for CapTP messages from the background script
  const backgroundStream = await ChromeRuntimeDuplexStream.make<
    JsonRpcMessage,
    JsonRpcMessage
  >(chrome.runtime, 'offscreen', 'background', isJsonRpcMessage);

  setupConsoleForwarding({
    source: 'offscreen',
    onMessage: (message) => {
      backgroundStream.write(message).catch(() => undefined);
    },
  });

  // Listen for console messages from vat iframes and forward to background
  window.addEventListener('message', (event) => {
    if (isIframeWindow(event.source) && isConsoleForwardMessage(event.data)) {
      backgroundStream.write(event.data).catch(() => undefined);
    }
  });

  const kernelStream = await makeKernelWorker();

  // Handle messages from the background script / kernel
  await Promise.all([
    kernelStream.pipe(backgroundStream),
    backgroundStream.pipe(kernelStream),
  ]);
}

/**
 * Creates and initializes the kernel worker.
 *
 * @returns The message port stream for worker communication
 */
async function makeKernelWorker(): Promise<
  DuplexStream<JsonRpcMessage, JsonRpcMessage>
> {
  // `OCAP_RELAY` and `OCAP_ALLOWED_WS_HOSTS` at build time, else the relay
  // `ocap relay start` runs on this machine.
  const allowedWsHosts = (process.env.OCAP_ALLOWED_WS_HOSTS ?? '')
    .split(',')
    .filter(Boolean);
  const workerUrlParams = createCommsQueryString({
    relays: [
      process.env.OCAP_RELAY ??
        '/ip4/127.0.0.1/tcp/9001/ws/p2p/12D3KooWJBDqsyHQF2MWiCdU4kdqx4zTsSTLRdShg7Ui6CRWB4uc',
    ],
    ...(allowedWsHosts.length > 0 && { allowedWsHosts }),
  });
  workerUrlParams.set('reset-storage', process.env.RESET_STORAGE ?? 'false');
  workerUrlParams.set('lms-base-url', LMS_BASE_URL);

  const workerUrl = new URL(
    /* @vite-ignore */ 'kernel-worker.js',
    import.meta.url,
  );
  workerUrl.search = workerUrlParams.toString();

  const worker = new Worker(workerUrl, {
    type: 'module',
  });

  const port = await initializeMessageChannel((message, transfer) =>
    worker.postMessage(message, transfer),
  );

  const kernelStream = await MessagePortDuplexStream.make<
    JsonRpcMessage,
    JsonRpcMessage
  >(port, isJsonRpcMessage);

  await PlatformServicesServer.make(worker as PostMessageTarget, (vatId) =>
    makeIframeVatWorker({
      id: vatId,
      iframeUri: 'iframe.html',
      getPort: initializeMessageChannel,
      logger: logger.subLogger({
        tags: ['iframe-vat-worker', vatId],
      }),
    }),
  );

  return kernelStream;
}
