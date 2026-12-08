/**
 * Async iterators that cross a vat boundary.
 *
 * `makeBatchingIterator` batches a source's items, so that a remote consumer
 * pays one round trip per batch.
 *
 * `makeIteratorRef` and `makeRefIterator` are cribbed from `@endo/daemon`
 * ([reader-ref.js](https://github.com/endojs/endo/blob/master/packages/daemon/reader-ref.js),
 * [ref-reader.js](https://github.com/endojs/endo/blob/master/packages/daemon/ref-reader.js)),
 * which npm does not publish.
 *
 * This module's home is `remote-iterables`, once that package is published:
 * it imports only Endo packages, so the move is an import rename.
 */
export { makeBatchingIterator } from './batching-iterator.ts';
export type { BatchingIterator } from './batching-iterator.ts';
export { makeIteratorRef } from './reader-ref.ts';
export { makeRefIterator } from './ref-reader.ts';
