import { E } from '@endo/eventual-send';
import type { ERef } from '@endo/eventual-send';
import type {
  ChatStreamChunk,
  ChatStreamReader,
  ChatStreamService,
} from '@consensys/kernel-language-model-service';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';

const request = {
  model: 'test',
  messages: [{ role: 'user' as const, content: 'Write a plan.' }],
};

/**
 * @param chunks - Chunks from one `read()`.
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
  let kept: ChatStreamReader | undefined;

  return makeDefaultExo('root', {
    async bootstrap(
      _vats: unknown,
      services: { languageModelService: ERef<ChatStreamService> },
    ) {
      service = services.languageModelService;
    },
    /**
     * @returns The text of each `read()` until the stream ends.
     */
    async readAll(): Promise<string[]> {
      const reader = await E(service).chatStream(request);
      const reads: string[] = [];
      for (;;) {
        const chunks = await E(reader).read();
        if (chunks === null) {
          return reads;
        }
        reads.push(contentOf(chunks));
      }
    },
    /**
     * @returns The message of the error a `read()` rejects with.
     */
    async readUntilError(): Promise<string> {
      const reader = await E(service).chatStream(request);
      try {
        while ((await E(reader).read()) !== null) {
          // Drain.
        }
        return 'no error';
      } catch (error) {
        return (error as Error).message;
      }
    },
    /**
     * @returns The text of the first `read()`, after which it closes.
     */
    async readFirstAndClose(): Promise<string> {
      const reader = await E(service).chatStream(request);
      const chunks = await E(reader).read();
      await E(reader).close();
      return contentOf(chunks ?? []);
    },
    /**
     * @returns The text of the first `read()`, keeping the stream open.
     */
    async readFirstAndKeep(): Promise<string> {
      kept = await E(service).chatStream(request);
      return contentOf((await E(kept).read()) ?? []);
    },
  });
}
