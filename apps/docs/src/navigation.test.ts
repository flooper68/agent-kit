import { describe, expect, it } from 'vitest';
import { navigation, type Topic } from './navigation';
import { index, source } from './markdown';
function topic(
  id: string,
  order = 1,
  parent?: string,
  group = 'Overview'
): Topic {
  return {
    id,
    data: { title: id, description: 'An example.', order, group, parent },
  };
}
describe('Documentation', () => {
  it('orders siblings within their section and keeps the family together', () => {
    const pages = [
      topic('b', 2),
      topic('part', 1, 'index'),
      topic('index'),
      topic('cli', 1, undefined, 'Reference'),
    ];
    const nav = navigation(pages);
    expect(nav.sections[0]!.articles.map((p) => p.id)).toEqual([
      'index',
      'part',
      'b',
    ]);
    expect(index(pages)).toContain(
      'https://agent-kit.flooper.me/docs/index.md'
    );
  });
  it('rejects dangling, cyclic and cross-group parents', () => {
    const sub = topic('part', 1, 'index');
    for (const other of [
      topic('missing'),
      topic('index', 1, 'part'),
      topic('index', 1, undefined, 'Threads'),
    ]) {
      expect(() => navigation([sub, other])).toThrow('Invalid parent');
    }
  });
  it('makes links absolute without rewriting commands and preserves alternatives', () => {
    const result = source(
      topic('index'),
      '<Tabs>\n<Tab label="Mac">\n\n[Guide](/docs/) `/foo`\n\n</Tab>\n</Tabs>'
    );
    expect(result).toContain('### Mac');
    expect(result).toContain('https://agent-kit.flooper.me/docs/');
    expect(result).toContain('`/foo`');
    expect(() => source(topic('other'), '<Unsupported />')).toThrow(
      'Unsupported'
    );
  });
});
