import type { RunQueueItem, RunQueueItemSend } from '../../types.ts';

/**
 * Read a run queue item as written now, with its provenance, or as a kernel
 * from before provenance was kept wrote a send: target and message alone.
 * The kernel answers for such a send as its sender, with no cause.
 *
 * @param item - The item, as stored.
 * @returns The item, with its provenance.
 */
export const asRunQueueItem = (item: RunQueueItem): RunQueueItem => {
  if (item.type !== 'send') {
    return item;
  }
  const { sender } = item as Partial<RunQueueItemSend>;
  return sender === undefined
    ? { ...item, sender: 'kernel', cause: 'async' }
    : item;
};
