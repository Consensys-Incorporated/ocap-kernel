import { StreamDemo } from '@consensys/kernel-ui';
import type { AppTab } from '@consensys/kernel-ui';
import type { ClusterConfig } from '@consensys/ocap-kernel';
import { createElement } from 'react';

/**
 * The stream demo's subcluster: one vat that asks `model` for a plan for
 * Alice and Bob, given the language model service.
 *
 * @param model - The model the vat asks.
 * @returns The subcluster's config.
 */
export const makeStreamDemoConfig = (model: string): ClusterConfig => ({
  bootstrap: 'main',
  services: ['languageModelService'],
  vats: {
    main: {
      bundleSpec: 'stream-redact-vat.bundle',
      parameters: { model },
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
      'A vat asks the model for a launch plan for Alice and Bob, and replaces their names with Party A and Party B as the text arrives. A name split across pieces is held back until the vat can tell.',
  }),
};
