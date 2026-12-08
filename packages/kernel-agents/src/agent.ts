import type { LanguageModel } from '@consensys/kernel-language-model-service';
import { mergeDisjointRecords } from '@consensys/kernel-utils';
import type { Logger } from '@consensys/logger';

import { doAttempt } from './attempt.ts';
import { TaskManager } from './task.ts';
import type { Message, MessageTypeBase } from './types/messages.ts';
import type {
  Agent,
  CapabilityRecord,
  PrepareAttempt,
  Query,
  SampleResponse,
  TaskArgs,
} from './types.ts';
import { ifDefined } from './utils.ts';

/**
 * What every agent is made with, besides how it asks its language model.
 */
export type AgentBaseArgs = {
  capabilities: CapabilityRecord;
  /** The logger for the agent's diagnostics. */
  logger?: Logger;
};

/**
 * The arguments of an agent that samples its language model.
 */
export type MakeAgentArgs = AgentBaseArgs & {
  languageModel: LanguageModel<unknown, { response: string }>;
};

/**
 * Make a query that samples a language model, for the strategies that read
 * a raw completion.
 *
 * @param languageModel - The language model.
 * @returns The query.
 */
export const makeSampleQuery =
  (
    languageModel: MakeAgentArgs['languageModel'],
  ): Query<string, SampleResponse> =>
  async (prompt) =>
    languageModel.sample(prompt);

/**
 * Make a capability-augmented agent
 *
 * @param args - The arguments to make the agent.
 * @param args.query - How the agent asks its language model.
 * @param args.capabilities - The agent's capabilities
 * @param args.logger - The logger to use for the agent
 * @param prepareAttempt - A strategy function to prepare the attempt.
 * @returns A kernel agent
 */
export const makeAgent = <
  State extends Message<MessageTypeBase>[],
  Action extends Message<MessageTypeBase>,
  Observation extends Message<MessageTypeBase>,
  Prompt = string,
  Response extends object = SampleResponse,
>(
  {
    query,
    capabilities: agentCapabilities,
    logger: agentLogger,
  }: AgentBaseArgs & { query: Query<Prompt, Response> },
  prepareAttempt: PrepareAttempt<State, Action, Observation, Prompt, Response>,
): Agent => {
  const taskManager = new TaskManager();

  return {
    /**
     * Task the agent to fulfill an objective.
     *
     * @param intent - A string specifying the objective of the task.
     * @param judgment - A function that determines if the task is complete.
     * @param options - The options for the task.
     * @param options.invocationBudget - The maximum number of steps the agent is allowed to take.
     * @param options.seed - The seed for the task. Defaults to the task's
     * index: an agent may run in a vat, which has no clock or entropy, so a
     * caller wanting an unpredictable seed supplies one.
     * @param options.logger - The logger for the task.
     * @param options.capabilities - The capabilities for the task.
     * @param options.nAttempts - The number of attempts the agent is allowed to make.
     * @returns The result of the task.
     */
    task: async <Result>(
      intent: string,
      judgment?: (result: unknown) => result is Result,
      {
        invocationBudget = 10,
        seed = taskManager.tasks.length,
        logger: printLogger,
        capabilities: taskCapabilities = {},
        nAttempts = 1,
      }: TaskArgs = {},
    ) => {
      const capabilities = mergeDisjointRecords(
        agentCapabilities,
        taskCapabilities,
      ) as CapabilityRecord;

      const thisTask = taskManager.makeTask<Result>({
        intent,
        capabilities,
        ...ifDefined({ judgment }),
      });
      const { id: taskId, objective, context } = thisTask;
      const taskLogger = agentLogger?.subLogger({ tags: [taskId] });
      taskLogger?.info('intent:', intent);

      for (let attempt = 0; attempt < nAttempts; attempt++) {
        taskLogger?.info(`Attempt ${attempt + 1} of ${nAttempts}`);

        const [prep, state] = prepareAttempt({
          objective,
          context,
          options: ifDefined({ seed, printLogger, taskLogger }),
        });
        const { history } = state;
        try {
          const result = await doAttempt(
            prep,
            state,
            query,
            ifDefined({ maxSteps: invocationBudget, logger: taskLogger }),
          );
          thisTask.attempts.push({ history, result });
          return result;
        } catch (error) {
          if (error instanceof Error) {
            thisTask.attempts.push({ history, error });
          } else {
            throw new Error(`Unknown error: ${error as string}`, {
              cause: error,
            });
          }
        }
      }
      const howManyAttempts = `${nAttempts} attempt${nAttempts === 1 ? '' : 's'}`;
      throw new Error(
        [
          `Failed to complete task in ${howManyAttempts}`,
          ...thisTask.attempts.map(
            (attempt, index) =>
              `${index + 1}: ${attempt.error?.message ?? 'Unknown'}`,
          ),
        ].join('\n'),
      );
    },
    /**
     * Get the experiences of the agent. Used for learning.
     *
     * @returns An iterator over the experiences.
     */
    get experiences() {
      return (async function* () {
        for (const task of taskManager.tasks) {
          for (const attempt of task.attempts) {
            yield {
              objective: task.objective,
              context: task.context,
              ...attempt,
            };
          }
        }
      })();
    },
  };
};
