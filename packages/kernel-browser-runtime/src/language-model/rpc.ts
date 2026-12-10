import type { Handler, MethodSpec } from '@consensys/kernel-rpc-methods';
import { EmptyJsonArray } from '@consensys/kernel-utils';
import {
  array,
  exactOptional,
  nullable,
  object,
  string,
} from '@metamask/superstruct';

import {
  LanguageModelConfigStruct,
  LanguageModelStateStruct,
} from './settings.ts';
import type {
  LanguageModelConfig,
  LanguageModelSettings,
  LanguageModelState,
} from './settings.ts';

export type LanguageModelHooks = { languageModel: LanguageModelSettings };

export const getLanguageModelConfigSpec: MethodSpec<
  'getLanguageModelConfig',
  EmptyJsonArray,
  LanguageModelState
> = {
  method: 'getLanguageModelConfig',
  params: EmptyJsonArray,
  result: LanguageModelStateStruct,
};

export const setLanguageModelConfigSpec: MethodSpec<
  'setLanguageModelConfig',
  { config: LanguageModelConfig | null },
  Promise<LanguageModelState>
> = {
  method: 'setLanguageModelConfig',
  params: object({ config: nullable(LanguageModelConfigStruct) }),
  result: LanguageModelStateStruct,
};

export const listLanguageModelsSpec: MethodSpec<
  'listLanguageModels',
  { config?: LanguageModelConfig },
  Promise<string[]>
> = {
  method: 'listLanguageModels',
  params: object({ config: exactOptional(LanguageModelConfigStruct) }),
  result: array(string()),
};

export const languageModelMethodSpecs = {
  getLanguageModelConfig: getLanguageModelConfigSpec,
  setLanguageModelConfig: setLanguageModelConfigSpec,
  listLanguageModels: listLanguageModelsSpec,
} as const;

export const languageModelHandlers = {
  getLanguageModelConfig: {
    ...getLanguageModelConfigSpec,
    hooks: { languageModel: true },
    implementation: ({ languageModel }) => languageModel.get(),
  } satisfies Handler<
    'getLanguageModelConfig',
    EmptyJsonArray,
    LanguageModelState,
    LanguageModelHooks
  >,
  setLanguageModelConfig: {
    ...setLanguageModelConfigSpec,
    hooks: { languageModel: true },
    implementation: async ({ languageModel }, { config }) =>
      languageModel.set(config),
  } satisfies Handler<
    'setLanguageModelConfig',
    { config: LanguageModelConfig | null },
    Promise<LanguageModelState>,
    LanguageModelHooks
  >,
  listLanguageModels: {
    ...listLanguageModelsSpec,
    hooks: { languageModel: true },
    implementation: async ({ languageModel }, { config }) =>
      languageModel.listModels(config),
  } satisfies Handler<
    'listLanguageModels',
    { config?: LanguageModelConfig },
    Promise<string[]>,
    LanguageModelHooks
  >,
} as const;
