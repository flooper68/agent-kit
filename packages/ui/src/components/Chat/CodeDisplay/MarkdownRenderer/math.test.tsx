import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { describe, expect, it } from 'vitest';
import { KATEX_OPTIONS, prepareMath } from './math';

/** The formulas that a reply has, as KaTeX got them. */
const formulas = (text: string) => {
  const { text: prepared, found } = prepareMath(text);
  // The app draws formulas only when the text has one.
  if (!found) return [];
  const html = renderToStaticMarkup(
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[[rehypeKatex, KATEX_OPTIONS]]}
    >
      {prepared}
    </ReactMarkdown>
  );
  return [
    ...html.matchAll(/<annotation encoding="application\/x-tex">([^<]*)</g),
  ].map(([, tex]) => tex!.trim());
};
const html = (text: string) =>
  renderToStaticMarkup(
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[[rehypeKatex, KATEX_OPTIONS]]}
    >
      {prepareMath(text).text}
    </ReactMarkdown>
  );

describe('formulas', () => {
  it.each([
    ['$$\\frac{a}{b}$$', ['\\frac{a}{b}']],
    ['\\[\\sum_i x_i\\]', ['\\sum_i x_i']],
    ['```math\nE = mc^2\n```', ['E = mc^2']],
    ['Then \\(x^2\\) grows.', ['x^2']],
    ['Let $x$ be one.', ['x']],
    ['So $a = b$ holds.', ['a = b']],
    ['And $\\alpha$ too.', ['\\alpha']],
    ['It costs $5 and $10.', []],
    ['Use $HOME and $PATH.', []],
    ['Use $HOME/$PATH.', []],
    ['A $ sign alone, and $ x$.', []],
    ['$x$5 is no formula.', []],
    ['Run `echo $x$` and `$HOME`.', []],
    ['```sh\necho $a = $b\n```', []],
    ['Still written: $$\\frac{a', []],
    ['Two lines $x\n\ny$ apart.', []],
  ])('case %#', (text, expected) => {
    expect(formulas(text)).toEqual(expected);
  });

  it('leaves a reply without formulas as it was', () => {
    for (const text of ['It costs $5.', 'a \\( b', 'No dollars at all'])
      expect(prepareMath(text)).toEqual({ text, found: false });
  });

  it('keeps prices as text next to a formula', () => {
    const shown = html('It costs $5, and $x^2$ is more.');
    expect(shown).toContain('It costs $5, and');
    expect(formulas('It costs $5, and $x^2$ is more.')).toEqual(['x^2']);
  });

  it('shows a broken formula as it was written, and follows no link', () => {
    const broken = html('$$\\frac{a$$');
    expect(broken).toContain('\\frac{a');
    expect(broken).toContain('color:inherit');
    const link = html('$$\\href{javascript:alert(1)}{x}$$');
    expect(link).not.toMatch(/<a[\s>]/);
    expect(link).not.toContain('href="javascript');
  });
});
