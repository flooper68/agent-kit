import type { ReactNode } from 'react';

/** The names that Prism gives to words, by the colour they get. */
const NAMES = {
  grey: 'comment prolog cdata',
  plain: 'doctype punctuation entity',
  green: 'selector string char builtin inserted regex attr-value',
  orange: 'attr-name class-name boolean constant number atrule',
  purple: 'keyword',
  red: 'property tag symbol deleted important',
  blue: 'variable operator function',
  cyan: 'url',
};
const COLOUR = new Map(
  Object.entries(NAMES).flatMap(([colour, names]) =>
    names.split(' ').map((name) => [name, colour])
  )
);

/**
 * The classes of a word with these names, from the outermost to the innermost.
 * The last one that has a colour counts. Undefined for an ordinary word.
 */
export function classOf(names: string[]) {
  const colour = names
    .map((name) => COLOUR.get(name))
    .filter(Boolean)
    .at(-1);
  const classes = [
    colour && colour !== 'plain' && `code-${colour}`,
    names.some((name) => name === 'comment' || name === 'italic') &&
      'code-italic',
    names.includes('bold') && 'code-bold',
  ].filter(Boolean);
  return classes.length ? classes.join(' ') : undefined;
}

interface Node {
  type: 'element' | 'text';
  value?: string | number;
  properties?: { className?: string[] };
  children?: Node[];
}

const draw = (nodes: Node[], path = ''): ReactNode[] =>
  nodes.map((node, i) => {
    if (node.type === 'text') return node.value;
    const inside = draw(node.children ?? [], `${path}${i}.`);
    const className = classOf(node.properties?.className ?? []);
    return className ? (
      <span key={`${path}${i}`} className={className}>
        {inside}
      </span>
    ) : (
      inside
    );
  });

/** Draws the lines of `react-syntax-highlighter` without a style for each word. */
export const drawCode = ({ rows }: { rows: unknown[] }) => draw(rows as Node[]);
