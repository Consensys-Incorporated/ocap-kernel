import { StreamDemo } from '@consensys/kernel-ui';
import type { AppTab } from '@consensys/kernel-ui';
import type { ClusterConfig } from '@consensys/ocap-kernel';
import { createElement } from 'react';

/**
 * The stream demo's subcluster: the writer vat, which bootstraps it and alone
 * is given the language model service, and the redactor vat.
 *
 * @param model - The model the writer asks.
 * @returns The subcluster's config.
 */
export const makeStreamDemoConfig = (model: string): ClusterConfig => ({
  bootstrap: 'writer',
  services: ['languageModelService'],
  vats: {
    writer: {
      bundleSpec: 'plan-writer-vat.bundle',
      parameters: { model },
    },
    redactor: {
      bundleSpec: 'redactor-vat.bundle',
    },
  },
});

/**
 * The panel's Stream Demo tab.
 */
export const streamDemoTab: AppTab = {
  label: 'Stream Demo',
  value: 'stream-demo',
  component: createElement(StreamDemo, {
    makeClusterConfig: makeStreamDemoConfig,
    defaultModel: process.env.LMS_MODEL ?? '',
    description:
      'The writer vat asks the model for a launch plan for Alice and Bob, and splits the text between its own box and the redactor vat, which replaces the names with Party A and Party B as the text arrives. Only the writer can reach the model; the redactor sees only the text it is handed, and holds back a name split across pieces until it can tell.',
  }),
};
