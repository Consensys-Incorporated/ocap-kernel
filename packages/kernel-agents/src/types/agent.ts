import type { Logger } from '@consensys/logger';

import type { Message, MessageTypeBase } from './messages.ts';
import type { Context, Experience, Objective } from './task.ts';

export type Agent = {
  task: <Result>(
    intent: string,
    judgment?: (result: unknown) => result is Result,
    options?: { invocationBudget?: number; logger?: Logger },
  ) => Promise<Result>;
  get experiences(): AsyncIterable<Experience>;
};

export type SampleCollector<Result = unknown> = (
  delta: string,
) => Result | null;

/**
 * What a sampling language model answers a prompt with: the completion as it
 * streams in, and a way to stop it.
 */
export type SampleResponse = {
  stream: AsyncIterable<{ response: string }>;
  abort: () => Promise<void>;
};

/**
 * Ask the agent's language model: send it the prompter's prompt and resolve
 * to the response the reader reads.
 */
export type Query<Prompt, Response> = (prompt: Prompt) => Promise<Response>;

export type Prompter<
  State extends Message<MessageTypeBase>[],
  Prompt = string,
> = (state: State) => {
  prompt: Prompt;
  readerArgs?: Record<string, unknown>;
};

export type Reader<
  Action extends Message<MessageTypeBase>,
  Response extends object = SampleResponse,
> = (args: Response) => Promise<Action>;

export type Evaluator<
  State extends Message<MessageTypeBase>[],
  Action extends Message<MessageTypeBase>,
  Observation extends Message<MessageTypeBase>,
> = (state: State, action: Action) => Promise<Observation | null>;

export type Printer<
  Action extends Message<MessageTypeBase>,
  Observation extends Message<MessageTypeBase>,
> = (action: Action, observation: Observation | null) => void;

export type PREP<
  State extends Message<MessageTypeBase>[],
  Action extends Message<MessageTypeBase>,
  Observation extends Message<MessageTypeBase>,
  Prompt = string,
  Response extends object = SampleResponse,
> = [
  Prompter<State, Prompt>,
  Reader<Action, Response>,
  Evaluator<State, Action, Observation>,
  Printer<Action, Observation>,
];

export type Progress<Result, History extends Message<MessageTypeBase>[]> = {
  history: History;
  isDone: () => boolean;
  result?: Result;
};

export type PrepareAttempt<
  // The agent's environment.
  State extends Message<MessageTypeBase>[],
  Action extends Message<MessageTypeBase>,
  Observation extends Message<MessageTypeBase>,
  // How the agent asks its language model.
  Prompt = string,
  Response extends object = SampleResponse,
  // The user's expectation.
> = <Result>(args: {
  objective: Objective<Result>;
  context: Context;
  options?: {
    taskLogger?: Logger;
    printLogger?: Logger;
  };
}) => [
  PREP<State, Action, Observation, Prompt, Response>,
  Progress<Result, State>,
];
