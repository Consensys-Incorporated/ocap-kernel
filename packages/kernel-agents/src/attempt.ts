import { SampleGenerationError } from '@consensys/kernel-errors';
import type { Logger } from '@consensys/logger';

import type { Message, MessageTypeBase } from './types/messages.ts';
import type { PREP, Progress, Query, SampleResponse } from './types.ts';
import { withRetries } from './utils.ts';

export const doAttempt = async <
  Result,
  State extends Message<MessageTypeBase>[],
  Action extends Message<MessageTypeBase>,
  Observation extends Message<MessageTypeBase>,
  Prompt = string,
  Response extends object = SampleResponse,
>(
  [prompter, reader, evaluator, printer]: PREP<
    State,
    Action,
    Observation,
    Prompt,
    Response
  >,
  progress: Progress<Result, State>,
  query: Query<Prompt, Response>,
  {
    maxSteps = 10,
    maxRetries = 3,
    logger,
  }: {
    maxSteps?: number;
    maxRetries?: number;
    logger?: Logger;
  },
): Promise<Result> => {
  const { history } = progress;

  for (let step = 1; step <= maxSteps; step++) {
    logger?.info(`Step ${step} of ${maxSteps}`);

    const actionAndOutcome = await withRetries(
      async () => {
        // Observe
        const { prompt, readerArgs } = prompter(history);

        // Act
        const response = await query(prompt);
        const action = await reader({ ...response, ...readerArgs });

        // Step
        const outcome = await evaluator(history, action);
        return [action, outcome];
      },
      maxRetries,
      (error) => error instanceof SampleGenerationError,
    );

    // If done, exit
    if (progress.isDone()) {
      const { result } = progress;
      logger?.info('done:', result);
      return result as Result;
    }

    // Render
    printer(...actionAndOutcome);
  }
  throw new Error('Invocation budget exceeded');
};
