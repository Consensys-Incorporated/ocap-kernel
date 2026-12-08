import { E } from '@endo/eventual-send';
import type { ERef } from '@endo/eventual-send';
import { makeChatStreamClient } from '@consensys/kernel-language-model-service';
import type {
  ChatStreamChunk,
  ChatStreamReader,
  ChatStreamService,
} from '@consensys/kernel-language-model-service';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import { makeRefIterator } from '@consensys/kernel-utils/iterators';

const request = {
  model: 'test',
  messages: [{ role: 'user' as const, content: 'Write a plan.' }],
};

/**
 * @param chunks - One batch of chunks.
 * @returns Their content, joined.
 */
const contentOf = (chunks: ChatStreamChunk[]): string =>
  chunks.map((chunk) => chunk.choices[0]?.delta.content ?? '').join('');

/**
 * Build function for a vat that streams chat completions from the language
 * model service.
 *
 * @returns The root object for the new vat.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject() {
  let service: ERef<ChatStreamService>;
  // Holds a reader open until the subcluster is terminated.
  let kept: ChatStreamReader | undefined;

  /**
   * @returns The batches of a new stream, as an async iterable.
   */
  const stream = async (): Promise<AsyncIterable<ChatStreamChunk[]>> =>
    makeRefIterator(await E(service).chatStream(request));

  /**
   * @returns The text of each chunk of a new stream until it ends, read with
   * `makeChatStreamClient`.
   */
  const readAll = async (): Promise<string[]> => {
    const reads: string[] = [];
    for await (const text of makeChatStreamClient(service).text(request)) {
      reads.push(text);
    }
    return reads;
  };

  return makeDefaultExo('root', {
    async bootstrap(
      _vats: unknown,
      services: { languageModelService: ERef<ChatStreamService> },
    ) {
      service = services.languageModelService;
    },
    readAll,
    /**
     * @returns The message of the error the stream fails with.
     */
    async readUntilError(): Promise<string> {
      try {
        await readAll();
        return 'no error';
      } catch (error) {
        return (error as Error).message;
      }
    },
    /**
     * @returns The text of the first batch, after which it closes the stream.
     */
    async readFirstAndClose(): Promise<string> {
      for await (const chunks of await stream()) {
        // Leaving the loop early is the point: it calls the reader's
        // `return()`, which aborts the request and releases the reader.
        return contentOf(chunks);
      }
      return '';
    },
    /**
     * @returns The text of the first batch, keeping the stream open.
     */
    async readFirstAndKeep(): Promise<string> {
      kept = await E(service).chatStream(request);
      const first = await E(kept).next();
      return first.done ? '' : contentOf(first.value);
    },
  });
}
