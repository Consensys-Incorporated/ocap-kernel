import { makeAgent, makeSampleQuery } from '../agent.ts';
import type { MakeAgentArgs } from '../agent.ts';
import type { Agent } from '../types.ts';
import type { State, Action, Observation } from './json/messages.ts';
import { prepareAttempt } from './json/prepare-attempt.ts';

export const makeJsonAgent = ({
  languageModel,
  ...args
}: MakeAgentArgs): Agent =>
  makeAgent<State, Action, Observation>(
    { ...args, query: makeSampleQuery(languageModel) },
    prepareAttempt,
  );
