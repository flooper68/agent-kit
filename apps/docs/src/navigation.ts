export const origin = 'https://agent-kit.flooper.me';
export const tabs = [
  { title: 'Guide', groups: ['Overview', 'Get started', 'Work with an agent'] },
  { title: 'Features', groups: ['Projects', 'Threads', 'Machines'] },
  { title: 'Build and deploy', groups: ['Develop', 'Install', 'Maintain'] },
  { title: 'Resources', groups: ['Reference', 'Help'] },
] as const;
export const groups = tabs.flatMap((tab) => [...tab.groups]);
export type Topic = {
  id: string;
  data: {
    title: string;
    description: string;
    group: string;
    order: number;
    parent?: string;
  };
};
export const href = (id: string) =>
  id === 'index' ? '/docs/' : `/docs/${id}/`;
export const markdown = (id: string) => `/docs/${id}.md`;

export function navigation(pages: Topic[]) {
  const byId = new Map(pages.map((page) => [page.id, page]));
  function ancestors(page: Topic): Topic[] {
    const result: Topic[] = [];
    const seen = new Set([page.id]);
    let parent = page.data.parent;
    while (parent) {
      const current = byId.get(parent);
      if (
        !current ||
        seen.has(parent) ||
        current.data.group !== page.data.group
      )
        throw new Error(`Invalid parent ${parent} of ${page.id}`);
      result.unshift(current);
      seen.add(parent);
      parent = current.data.parent;
    }
    return result;
  }
  pages.forEach(ancestors);
  function children(group: string, parent?: string) {
    return pages
      .filter((p) => p.data.group === group && p.data.parent === parent)
      .sort((a, b) => a.data.order - b.data.order || a.id.localeCompare(b.id));
  }
  function branch(page: Topic): Topic[] {
    return [page, ...children(page.data.group, page.id).flatMap(branch)];
  }
  const sections = tabs.map((tab) => {
    const groups = tab.groups.map((name) => ({ name, roots: children(name) }));
    const articles = groups.flatMap((group) => group.roots.flatMap(branch));
    return { title: tab.title, groups, articles };
  });
  return { sections, children, ancestors };
}
