export type StreamingReplacer = {
  /** Take the next piece of text; return what can be written out now. */
  push: (text: string) => string;
  /** Return whatever is still held back, with its names replaced. */
  end: () => string;
};

/**
 * Replace names in text that arrives in pieces, where a name may be split
 * across pieces. `push` holds back the longest suffix that could still become
 * a name (a piece ending `…tell Al` holds `Al`) and returns the rest; `end`
 * releases what is held.
 *
 * Names are matched anywhere, not as whole words: `Bobby` becomes `Party Bby`.
 * Where two names could match, the longer wins.
 *
 * @param replacements - Each name and what replaces it.
 * @returns The replacer.
 */
export const makeStreamingReplacer = (
  replacements: Record<string, string>,
): StreamingReplacer => {
  const names = Object.keys(replacements)
    .filter((name) => name.length > 0)
    .sort((a, b) => b.length - a.length);
  let held = '';

  /**
   * @param text - The text to scan.
   * @param final - Whether no more text will follow.
   * @returns What can be written out, and what must still be held.
   */
  const scan = (text: string, final: boolean): [string, string] => {
    let out = '';
    let index = 0;
    while (index < text.length) {
      const rest = text.slice(index);
      if (
        !final &&
        names.some((name) => name.length > rest.length && name.startsWith(rest))
      ) {
        return [out, rest];
      }
      const name = names.find((candidate) => rest.startsWith(candidate));
      if (name === undefined) {
        out += text[index];
        index += 1;
      } else {
        out += replacements[name];
        index += name.length;
      }
    }
    return [out, ''];
  };

  return harden({
    push(text: string): string {
      const [out, rest] = scan(held + text, false);
      held = rest;
      return out;
    },
    end(): string {
      const [out] = scan(held, true);
      held = '';
      return out;
    },
  });
};
