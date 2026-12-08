import { describe, expect, it } from 'vitest';

import { makeStreamingReplacer } from './streaming-replacer.ts';

const names = { Alice: 'Party A', Bob: 'Party B' };
const text = 'Alice and Bob';
const replaced = 'Party A and Party B';

describe('makeStreamingReplacer', () => {
  it.each(Array.from({ length: text.length + 1 }, (_, index) => index))(
    'replaces both names when the text splits at %i',
    (index) => {
      const replacer = makeStreamingReplacer(names);
      const first = replacer.push(text.slice(0, index));
      const output = first + replacer.push(text.slice(index)) + replacer.end();

      // What `push` writes out is final, so it never runs ahead.
      expect(replaced.startsWith(first)).toBe(true);
      expect(output).toBe(replaced);
    },
  );

  it('replaces names split across every character', () => {
    const replacer = makeStreamingReplacer(names);
    const pieces = [...text].map((char) => replacer.push(char));

    expect(pieces.join('') + replacer.end()).toBe(replaced);
  });

  it('holds back the longest suffix that could become a name', () => {
    const replacer = makeStreamingReplacer(names);

    expect(replacer.push('then tell Al')).toBe('then tell ');
    expect(replacer.push('ex')).toBe('Alex');
  });

  it('releases a held suffix at the end', () => {
    const replacer = makeStreamingReplacer(names);

    expect(replacer.push('ask B')).toBe('ask ');
    expect(replacer.end()).toBe('B');
  });

  it('prefers the longer of two names that could match', () => {
    const replacer = makeStreamingReplacer({ Al: 'X', Alice: 'Y' });

    expect(replacer.push('Al')).toBe('');
    expect(replacer.push('ice, Al.')).toBe('Y, X.');
  });

  it('matches names inside words', () => {
    const replacer = makeStreamingReplacer(names);

    expect(replacer.push('Bobby') + replacer.end()).toBe('Party Bby');
  });
});
