import { describe, it, expect } from 'vitest';

import { describeError } from './describe-error.ts';

describe('describeError', () => {
  it.each([
    ['an Error', new Error('boom'), 'boom'],
    [
      'a JSON-RPC error',
      { code: -32603, message: 'Internal error' },
      'Internal error',
    ],
    [
      'a JSON-RPC error with data',
      { code: -32603, message: 'Internal error', data: { cause: 'no relay' } },
      'Internal error ({"cause":"no relay"})',
    ],
    ['a string', 'plain', 'plain'],
    ['anything else', { odd: true }, '{"odd":true}'],
  ])('describes %s', (_name, error, expected) => {
    expect(describeError(error)).toBe(expected);
  });
});
