import '@metamask/kernel-shims/endoify-node';

import { makeJsonSample } from '@ocap/kernel-test/agent-driver';
import { describe, expect, it } from 'vitest';

import { runAgentVat } from './agent-vat.ts';

describe('runAgentVat', () => {
  it('runs an agent on a kernel and returns what it logged', async () => {
    const { result, logs } = await runAgentVat({
      strategy: 'json',
      parameters: {
        model: 'test-model',
        intent: 'What is 1 plus 2?',
        capabilities: ['add'],
      },
      sample: makeJsonSample([
        '[{"name":"add","args":{"summands":[1,2]}}]',
        '[{"name":"end","args":{"final":"The sum is 3."}}]',
      ]),
    });
    expect(logs).toStrictEqual([
      'add {"summands":[1,2]}',
      'result: The sum is 3.',
    ]);
    expect(result).toBe('The sum is 3.');
  });
});
