import type { Logger } from '@consensys/logger';

import type { Action, Observation, State } from './messages.ts';

/**
 * Make the chat strategy's printer, which logs each chat message of the
 * transcript. It logs the initial history when made.
 *
 * @param args - The arguments.
 * @param args.history - The initial history.
 * @param args.logger - The logger for the transcript.
 * @returns The printer.
 */
export const makePrinter = ({
  history,
  logger,
}: {
  history: State;
  logger?: Logger;
}) => {
  for (const turn of history) {
    logger?.info(JSON.stringify(turn.messageBody.message));
  }
  return (action: Action, observation: Observation | null): void => {
    logger?.info(JSON.stringify(action.messageBody.message));
    for (const turn of observation?.messageBody.turns ?? []) {
      logger?.info(JSON.stringify(turn.messageBody.message));
    }
  };
};
