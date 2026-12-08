import { describe, it, expect, vi } from 'vitest';

import { stripLanguageModelOrigin } from './language-model.ts';

describe('stripLanguageModelOrigin', () => {
  it.each([
    ['http://localhost:11434', '|http://localhost:11434/'],
    ['http://localhost:11434/', '|http://localhost:11434/'],
  ])(
    'replaces the session rule removing Origin from requests to %s',
    async (baseUrl, urlFilter) => {
      const updateSessionRules = vi.fn(async () => undefined);

      await stripLanguageModelOrigin({
        declarativeNetRequest: { updateSessionRules },
        baseUrl,
      });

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
              urlFilter,
              tabIds: [-1],
              resourceTypes: ['xmlhttprequest'],
            },
          },
        ],
      });
    },
  );
});
