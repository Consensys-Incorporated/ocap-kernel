import { describe, it, expect, vi } from 'vitest';

import { agentConsoleConfig, agentTab } from './agent-console.ts';

vi.mock('@consensys/kernel-ui', () => ({
  AgentConsole: vi.fn(() => null),
}));

describe('agentTab', () => {
  it('runs the console vat, with the URL redemption service', () => {
    expect({ agentConsoleConfig, agentTab }).toStrictEqual({
      agentConsoleConfig: {
        bootstrap: 'console',
        services: ['ocapURLRedemptionService'],
        vats: { console: { bundleSpec: 'console-vat.bundle' } },
      },
      agentTab: {
        label: 'Agent',
        value: 'agent',
        component: expect.anything(),
      },
    });
  });
});
