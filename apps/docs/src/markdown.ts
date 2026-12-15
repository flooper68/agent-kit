import { unified } from 'unified';
import parse from 'remark-parse';
import mdx from 'remark-mdx';
import gfm from 'remark-gfm';
import stringify from 'remark-stringify';
import type { RootContent, Parent } from 'mdast';
import { origin, markdown, navigation, type Topic } from './navigation';

const processor = unified()
  .use(parse)
  .use(mdx)
  .use(gfm)
  .use(stringify, { bullet: '-', fences: true });
export function source(page: Topic, body: string) {
  const tree = processor.parse(body);
  // Only a small set of block components is allowed. Fail closed if a page
  // would lose content in the downloadable version.
  function expand(node: Parent) {
    node.children = node.children.flatMap((item): RootContent[] => {
      if ('children' in item) expand(item);
      if (item.type === 'link' || item.type === 'image') {
        if (item.url.startsWith('/')) item.url = new URL(item.url, origin).href;
      }
      if (item.type === 'mdxJsxFlowElement') {
        const { name, children, attributes } = item;
        if (name === 'Steps' || name === 'Cards' || name === 'Tabs')
          return children;
        const label = attributes.find(
          (a) => a.type === 'mdxJsxAttribute' && a.name === 'label'
        );
        if (
          name === 'Tab' &&
          label &&
          'value' in label &&
          typeof label.value === 'string'
        )
          return [
            {
              type: 'heading',
              depth: 3,
              children: [{ type: 'text', value: label.value }],
            },
            ...children,
          ];
        if (name === 'Callout') return [{ type: 'blockquote', children }];
      }
      if (item.type.startsWith('mdx'))
        throw new Error(`Unsupported MDX in ${page.id}`);
      return [item];
    });
  }
  expand(tree);
  return `# ${page.data.title}\n\n${page.data.description}\n\n${processor.stringify(tree)}`;
}

export function index(pages: Topic[]) {
  const lines = [
    '# Agent Kit',
    '',
    '> Manage your agent fleet across machines and providers. Organize agents into projects with their own roles, summaries and topics.',
    '',
  ];
  for (const section of navigation(pages).sections) {
    lines.push('## ' + section.title, '');
    for (const p of section.articles)
      lines.push(
        `- [${p.data.title}](${origin}${markdown(p.id)}): ${p.data.description}`
      );
    lines.push('');
  }
  return lines.join('\n');
}
