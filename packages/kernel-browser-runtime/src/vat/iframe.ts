import { makePlatform } from '@consensys/kernel-platforms/browser';
import type { JsonRpcMessage } from '@consensys/kernel-utils';
import { isJsonRpcMessage } from '@consensys/kernel-utils';
import { Logger } from '@consensys/logger';
import { VatSupervisor } from '@consensys/ocap-kernel';
import type { VatId } from '@consensys/ocap-kernel';
import {
  MessagePortDuplexStream,
  receiveMessagePort,
} from '@consensys/streams/browser';

import { setupConsoleForwarding } from '../utils/console-forwarding.ts';

const logger = new Logger('vat-iframe');

main().catch(logger.error);

/**
 * The main function for the iframe.
 */
async function main(): Promise<void> {
  const kernelStream = await receiveMessagePort(
    (listener) => addEventListener('message', listener),
    (listener) => removeEventListener('message', listener),
  ).then(async (port) =>
    MessagePortDuplexStream.make<JsonRpcMessage, JsonRpcMessage>(
      port,
      isJsonRpcMessage,
    ),
  );

  const urlParams = new URLSearchParams(window.location.search);
  const vatId = (urlParams.get('vatId') ?? 'unknown') as VatId;

  setupConsoleForwarding({
    source: `vat-${vatId}`,
    onMessage: (message) => {
      window.parent.postMessage(message, '*');
    },
  });

  // oxlint-disable-next-line no-new
  new VatSupervisor({
    id: vatId,
    kernelStream,
    logger: logger.subLogger(vatId),
    makePlatform,
  });

  logger.info('VatSupervisor initialized with vatId:', vatId);
}
