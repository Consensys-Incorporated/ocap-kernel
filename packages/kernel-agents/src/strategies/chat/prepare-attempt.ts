import type { ChatResult } from '@consensys/kernel-language-model-service';
import type { Logger } from '@consensys/logger';

import { makeEvaluator } from './evaluator.ts';
import { ChatTurn } from './messages.ts';
import type { Action, ChatPrompt, Observation, State } from './messages.ts';
import { makePrinter } from './printer.ts';
import { makePrompter } from './prompter.ts';
import { makeReader } from './reader.ts';
import type {
  Context,
  Objective,
  PrepareAttempt,
  PREP,
  Progress,
} from '../../types.ts';
import { ifDefined } from '../../utils.ts';

export const prepareAttempt: PrepareAttempt<
  State,
  Action,
  Observation,
  ChatPrompt,
  ChatResult
> = <Result>({
  objective: { intent, judgment },
  context: { capabilities },
  options = {},
}: {
  objective: Objective<Result>;
  context: Context;
  options?: {
    taskLogger?: Logger;
    printLogger?: Logger;
  };
}): [
  PREP<State, Action, Observation, ChatPrompt, ChatResult>,
  Progress<Result, State>,
] => {
  const { taskLogger, printLogger } = options;

  const history: State = [new ChatTurn({ role: 'user', content: intent })];
  let answer: { content: string | null } | undefined;

  const progress: Progress<Result, State> = {
    history,
    isDone: () => {
      if (answer === undefined) {
        return false;
      }
      const result = answer.content as unknown as Result;
      if (!judgment(result)) {
        throw new Error(`Invalid result: ${JSON.stringify(result)}`);
      }
      Object.assign(progress, { result });
      return true;
    },
  };

  const evalLogger = taskLogger?.subLogger({ tags: ['eval'] });

  return [
    [
      makePrompter({ capabilities }),
      makeReader(),
      makeEvaluator({
        capabilities,
        onAnswer: (content) => {
          answer = { content };
        },
        ...ifDefined({ logger: evalLogger }),
      }),
      makePrinter({ history, ...ifDefined({ logger: printLogger }) }),
    ],
    progress,
  ];
};
