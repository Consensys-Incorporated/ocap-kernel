import { describe, it, expect, vi } from 'vitest';

import { stripLocalOrigin } from './local-origin.ts';

describe('stripLocalOrigin', () => {
  it("replaces the session rule removing Origin from the extension's requests to this machine", async () => {
    const updateSessionRules = vi.fn(async () => undefined);

    await stripLocalOrigin({ updateSessionRules });

    expect(updateSessionRules).toHaveBeenCalledWith({
      removeRuleIds: [1],
      addRules: [
        {
          id: 1,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'origin', operation: 'remove' }],
          },
          condition: {
            requestDomains: ['localhost', '127.0.0.1'],
            tabIds: [-1],
            resourceTypes: ['xmlhttprequest'],
          },
        },
      ],
    });
  });
});
