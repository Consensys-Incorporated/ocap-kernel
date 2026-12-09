import { AgentConsole } from '@consensys/kernel-ui';
import type { AppTab } from '@consensys/kernel-ui';
import type { ClusterConfig } from '@consensys/ocap-kernel';
import { createElement } from 'react';

/**
 * The Agent tab's console subcluster: one vat that connects to a harness by
 * its ocap URL and introduces it to a model by its.
 */
export const agentConsoleConfig: ClusterConfig = {
  bootstrap: 'console',
  services: ['ocapURLRedemptionService'],
  vats: {
    console: { bundleSpec: 'console-vat.bundle' },
  },
};

/**
 * The panel's Agent tab.
 */
export const agentTab: AppTab = {
  label: 'Agent',
  value: 'agent',
  component: createElement(AgentConsole, { consoleConfig: agentConsoleConfig }),
};
