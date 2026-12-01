import { makeAgent, makeSampleQuery } from '../agent.ts';
import type { MakeAgentArgs } from '../agent.ts';
import type { Agent } from '../types.ts';
import type { State, Action, Observation } from './repl/messages.ts';
import { prepareAttempt } from './repl/prepare-attempt.ts';

export const makeReplAgent = ({
  languageModel,
  ...args
}: MakeAgentArgs): Agent =>
  makeAgent<State, Action, Observation>(
    { ...args, query: makeSampleQuery(languageModel) },
    prepareAttempt,
  );
