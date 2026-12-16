/**
 * Returns a fetch implementation that answers Open /v1 chat completion requests
 * in order, one response per request. A request with `stream: true` gets an SSE
 * body with one event per chunk; any other request gets the chunks joined in a
 * single JSON response.
 *
 * @param responses - Each response's content: a string, or its chunks.
 * @param model - Model name to include in the response (default `'test-model'`).
 * @returns A fetch function suitable for use as an endowment.
 */
export const makeMockOpenV1Fetch = (
  responses: (string | string[])[],
  model = 'test-model',
): typeof globalThis.fetch => {
  let idx = 0;
  return async (_url, init) => {
    const response = responses[idx] ?? '';
    const chunks = typeof response === 'string' ? [response] : response;
    idx += 1;
    const id = `chat-${idx}`;
    const ok = { ok: true, status: 200, statusText: 'OK' };

    const streaming =
      typeof init?.body === 'string' &&
      (JSON.parse(init.body) as { stream?: boolean }).stream === true;
    if (streaming) {
      const makeEvent = (delta: object, finishReason: string | null): string =>
        `data: ${JSON.stringify({
          id,
          model,
          choices: [{ delta, index: 0, finish_reason: finishReason }],
        })}\n\n`;
      const events = [
        ...chunks.map((content) => makeEvent({ content }, null)),
        makeEvent({}, 'stop'),
        'data: [DONE]\n\n',
      ];
      const encoder = new TextEncoder();
      return {
        ...ok,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            for (const event of events) {
              controller.enqueue(encoder.encode(event));
            }
            controller.close();
          },
        }),
      } as unknown as globalThis.Response;
    }

    const result = {
      id,
      model,
      choices: [
        {
          message: { role: 'assistant', content: chunks.join('') },
          index: 0,
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    };
    const bodyText = JSON.stringify(result);
    return {
      ...ok,
      text: async () => bodyText,
      json: async () => JSON.parse(bodyText),
    } as unknown as globalThis.Response;
  };
};
