// Which parts of a reply are formulas. Only what is surely one: a price or a
// variable of a shell stays text. Code is never touched.

/** Code blocks and code in a line, which keep what is written in them. */
const CODE =
  /(^|\n)(```|~~~)[^\n]*\n[\s\S]*?(?:\n\2[^\n]*(?=\n|$)|$)|`[^`\n]*`/g;

/** What a `$…$` needs inside, besides no space at its edges. */
const LOOKS_LIKE_MATH = /[\\^_=]|(^|[^A-Za-z])[A-Za-z]([^A-Za-z]|$)/;

/** The text for Markdown with formulas, and whether there is one. */
export function prepareMath(text: string): { text: string; found: boolean } {
  let found = false;
  let out = '';
  let at = 0;
  for (const match of text.matchAll(CODE)) {
    out += prose(text.slice(at, match.index));
    const code = match[0];
    if (/^\n?(```|~~~)math\s*\n/.test(code)) found = true;
    out += code;
    at = match.index + code.length;
  }
  out += prose(text.slice(at));
  return { text: found ? out : text, found };

  function prose(part: string) {
    if (!/[$\\]/.test(part)) return part;
    let result = '';
    let i = 0;
    while (i < part.length) {
      const rest = part.slice(i);
      // \[ … \] and \( … \): always meant as a formula.
      const block = /^\\\[([\s\S]+?)\\\]/.exec(rest);
      if (block) {
        found = true;
        result += `\n$$\n${block[1]!.trim()}\n$$\n`;
        i += block[0].length;
        continue;
      }
      const inline = /^\\\(([\s\S]+?)\\\)/.exec(rest);
      if (inline && !inline[1]!.includes('$')) {
        found = true;
        result += `$$${inline[1]!.trim()}$$`;
        i += inline[0].length;
        continue;
      }
      if (rest[0] === '\\') {
        // An escape stays as it is, with what it escapes.
        result += rest.slice(0, 2);
        i += 2;
        continue;
      }
      if (rest[0] !== '$') {
        result += rest[0];
        i++;
        continue;
      }
      if (rest.startsWith('$$')) {
        const end = rest.indexOf('$$', 2);
        if (end > 2) {
          found = true;
          result += rest.slice(0, end + 2);
          i += end + 2;
        } else {
          // Not closed yet, or nothing in it.
          result += '\\$\\$';
          i += 2;
        }
        continue;
      }
      const end = closing(rest);
      if (end > 0) {
        found = true;
        result += rest.slice(0, end + 1);
        i += end + 1;
      } else {
        result += '\\$';
        i++;
      }
    }
    return result;
  }
}

/** Where a `$…$` that starts `rest` ends, or -1 when it is no formula. */
function closing(rest: string) {
  if (/^\$\s/.test(rest)) return -1;
  for (let end = 1; end < rest.length; end++) {
    const char = rest[end];
    if (char === '\\') {
      end++;
      continue;
    }
    // A formula does not go over an empty line.
    if (char === '\n' && rest[end + 1] === '\n') return -1;
    if (char !== '$') continue;
    const inside = rest.slice(1, end);
    if (
      !inside ||
      /\s$/.test(inside) ||
      /^\d/.test(rest[end + 1] ?? '') ||
      rest[end + 1] === '$' ||
      !LOOKS_LIKE_MATH.test(inside)
    )
      return -1;
    return end;
  }
  return -1;
}

/** For KaTeX: a formula from an agent loads nothing and does not grow without end. */
export const KATEX_OPTIONS = {
  trust: false,
  throwOnError: false,
  maxSize: 20,
  maxExpand: 1000,
  // A mistake shows what was written, in the colour of the text.
  errorColor: 'inherit',
  strict: 'ignore',
} as const;
