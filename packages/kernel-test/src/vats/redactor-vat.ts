import type { ERef } from '@endo/eventual-send';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import {
  makeIteratorRef,
  makeRefIterator,
} from '@consensys/kernel-utils/iterators';

import { makeStreamingReplacer } from '../stream-redact/streaming-replacer.ts';

/** A reader of text in another vat. */
type TextReader = ERef<AsyncIterator<string>>;

/**
 * @param pieces - Text, a piece at a time.
 * @yields The text with Alice and Bob replaced, as soon as no piece to come
 * could change it.
 */
async function* redactText(
  pieces: AsyncIterable<string>,
): AsyncGenerator<string> {
  const replacer = makeStreamingReplacer({
    Alice: 'Party A',
    Bob: 'Party B',
  });
  for await (const text of pieces) {
    // Empty when the text could still be the start of a name.
    const redacted = replacer.push(text);
    if (redacted) {
      yield redacted;
    }
  }
  const tail = replacer.end();
  if (tail) {
    yield tail;
  }
}

/**
 * Build function for the redactor vat of the split stream demo. It holds no
 * service: it reads the text it is handed, and hands out the text with the
 * names replaced.
 *
 * @returns The root object for the new vat.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject() {
  return makeDefaultExo('root', {
    /**
     * @param reader - A reader of text.
     * @returns A reader of the text with the names replaced. Returning it
     * returns `reader`.
     */
    async redact(reader: TextReader) {
      return makeIteratorRef(redactText(makeRefIterator(reader)));
    },
  });
}
