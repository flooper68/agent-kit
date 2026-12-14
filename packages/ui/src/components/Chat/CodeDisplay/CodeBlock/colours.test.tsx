import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createElement } from 'react-syntax-highlighter';
import { oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { CodeBlock } from './CodeBlock';
import { classOf } from './colours';

const words = (code: string, language: string) => {
  const html = renderToStaticMarkup(
    <CodeBlock language={language} isDark={false}>
      {code}
    </CodeBlock>
  );
  return [...html.matchAll(/<span class="(code-[^"]*)">([^<]*)<\/span>/g)].map(
    ([, name, text]) => `${text}: ${name}`
  );
};

describe('the colours of code', () => {
  it('gives each word one colour, and none to ordinary ones', () => {
    expect(words('const a = "x"; // why', 'ts')).toEqual([
      'const: code-purple',
      '=: code-blue',
      '&quot;x&quot;: code-green',
      '// why: code-grey code-italic',
    ]);
    expect(words('just text', 'text')).toEqual([]);
  });

  it('takes the innermost of names that lie in each other', () => {
    expect(words('<a href="x">', 'html')).toEqual([
      'a: code-red',
      ' : code-red',
      'href: code-orange',
      'x: code-green',
    ]);
  });

  it('means the same as the theme it was taken from', () => {
    const { color: plain } = oneLight['code[class*="language-"]']!;
    const colours = new Map<string | undefined, string | undefined>();
    for (const name of Object.keys(oneLight).filter((k) =>
      /^[\w-]+$/.test(k)
    )) {
      const { props } = createElement({
        node: {
          type: 'element',
          tagName: 'span',
          properties: { className: ['token', name] },
          children: [],
        },
        stylesheet: oneLight,
        useInlineStyles: true,
        key: name,
      }) as unknown as { props: { style: React.CSSProperties } };
      const { color = plain, fontStyle, fontWeight } = props.style;
      const classes = classOf(['token', name])?.split(' ') ?? [];
      expect([name, classes.includes('code-italic')]).toEqual([
        name,
        fontStyle === 'italic',
      ]);
      expect([name, classes.includes('code-bold')]).toEqual([
        name,
        fontWeight === 'bold',
      ]);
      const own = classes.find((c) => !/italic|bold/.test(c));
      if (colours.has(own))
        expect([name, color]).toEqual([name, colours.get(own)]);
      colours.set(own, color as string);
    }
    expect(new Set(colours.values()).size).toBe(8);
  });
});
