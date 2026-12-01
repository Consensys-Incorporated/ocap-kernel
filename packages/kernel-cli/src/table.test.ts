import { describe, expect, it } from 'vitest';

import { formatTable } from './table.ts';

describe('formatTable', () => {
  it.each([
    [
      'rows padded to the widest cell of each column',
      [
        ['a', 'bb'],
        ['ccc', 'd'],
      ],
      {},
      'One  Two\na    bb\nccc  d\n',
    ],
    ['the column names alone, for no rows', [], {}, 'One  Two\n'],
    [
      'the rows alone, when told to',
      [['a', 'b']],
      { header: false },
      'a    b\n',
    ],
    [
      'a short row, and a trailing blank cell trimmed',
      [['a'], ['b', '']],
      {},
      'One  Two\na\nb\n',
    ],
    [
      'a cell with control characters, each replaced',
      [['a\u001b[31m', 'b\nc']],
      {},
      'One     Two\na�[31m  b�c\n',
    ],
  ])('lays out %s', (_what, rows, options, table) => {
    expect(formatTable(['One', 'Two'], rows, options)).toBe(table);
  });
});
