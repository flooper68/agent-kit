const get = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;
const all = (selector: string) => [
  ...document.querySelectorAll<HTMLElement>(selector),
];
const sidebar = get('#sidebar');
const opener = get('#open');
const shade = get('#shade');
const close = get('#close');
const dialog = get<HTMLDialogElement>('dialog');
const field = get<HTMLInputElement>('dialog input');
const results = get('#results');
const phone = matchMedia('(max-width: 720px)');

function drawer(open: boolean) {
  sidebar.classList.toggle('visible', open);
  opener.setAttribute('aria-expanded', String(open));
  shade.hidden = !open;
  get('.top').inert = get('main').inert = open;
  (open ? close : opener).focus();
}
opener.onclick = () => drawer(true);
close.onclick = shade.onclick = () => drawer(false);
phone.onchange = () => {
  if (!shade.hidden) drawer(false);
};

for (const button of all('.entry button')) {
  const list = document.getElementById(button.getAttribute('aria-controls')!)!;
  list.hidden = button.getAttribute('aria-expanded') !== 'true';
  button.onclick = () => {
    list.hidden = !list.hidden;
    button.setAttribute('aria-expanded', String(!list.hidden));
  };
}
const current = get('.current');
if (current.getBoundingClientRect().bottom > innerHeight)
  sidebar.scrollTop = current.offsetTop - sidebar.offsetHeight / 2;

function dismiss(target?: EventTarget | null) {
  for (const pop of document.querySelectorAll('details[open]')) {
    if (target instanceof Node && pop.contains(target)) continue;
    pop.removeAttribute('open');
    if (!target) pop.querySelector('summary')?.focus();
  }
}
document.addEventListener('click', (e) => dismiss(e.target));
const sectionLinks = all('.contents a').map((link) => ({
  link,
  heading: document.getElementById(
    decodeURIComponent((link as HTMLAnchorElement).hash.slice(1))
  ),
}));
function highlight() {
  const bottom =
    scrollY + innerHeight >= document.documentElement.scrollHeight - 1;
  const visible = sectionLinks.filter(
    (entry) => entry.heading && entry.heading.getBoundingClientRect().top <= 96
  );
  const selected = (bottom ? sectionLinks : visible).at(-1) ?? sectionLinks[0];
  for (const item of sectionLinks) {
    if (item === selected) item.link.setAttribute('aria-current', 'location');
    else item.link.removeAttribute('aria-current');
  }
}
highlight();
window.addEventListener('scroll', highlight, { passive: true });

function copy(button: HTMLElement, read: () => Promise<string>) {
  const label = button.lastChild!;
  const initial = label.textContent;
  let timer: number;
  button.onclick = async () => {
    try {
      // Safari requires the clipboard call during the click, before fetch resolves.
      if (typeof ClipboardItem === 'function' && navigator.clipboard.write) {
        const value = read().then(
          (text) => new Blob([text], { type: 'text/plain' })
        );
        await navigator.clipboard.write([
          new ClipboardItem({ 'text/plain': value }),
        ]);
      } else {
        await navigator.clipboard.writeText(await read());
      }
      label.textContent = 'Copied';
    } catch {
      label.textContent = 'Copy failed';
    }
    clearTimeout(timer);
    timer = window.setTimeout(() => (label.textContent = initial), 1800);
  };
}
copy(get('#copy'), async () => {
  const response = await fetch(get<HTMLAnchorElement>('.copy a').href);
  if (!response.ok) throw new Error('Page unavailable');
  return response.text();
});
for (const pre of all('.prose pre')) {
  const wrapper = document.createElement('div');
  wrapper.className = 'code';
  const button = document.createElement('button');
  button.textContent = 'Copy';
  button.setAttribute('aria-live', 'polite');
  button.setAttribute('data-pagefind-ignore', '');
  pre.replaceWith(wrapper);
  wrapper.append(pre, button);
  copy(button, async () => pre.innerText);
}
const panels = new Map<string, () => void>();
for (const group of all('.variants')) {
  const controls = document.createElement('div');
  controls.className = 'controls';
  const buttons = [...group.querySelectorAll<HTMLElement>('.variant')].map(
    (panel) => {
      const heading = panel.querySelector('h3')!;
      const button = document.createElement('button');
      button.textContent = heading.textContent;
      heading.hidden = true;
      button.onclick = () => {
        if (buttons.some((pair) => '#' + pair.heading.id === location.hash)) {
          history.replaceState(history.state, '', '#' + heading.id);
        }
        for (const pair of buttons) {
          pair.panel.hidden = pair.panel !== panel;
          pair.button.setAttribute(
            'aria-pressed',
            String(pair.panel === panel)
          );
        }
      };
      controls.append(button);
      return { button, panel, heading };
    }
  );
  group.prepend(controls);
  // Pagefind uses the panel heading as its section link. It is hidden
  // once the controls are available, so scroll to the group instead.
  for (const { heading, button } of buttons) {
    panels.set('#' + heading.id, () => {
      button.click();
      group.scrollIntoView();
    });
  }
  if (!buttons.some(({ heading }) => '#' + heading.id === location.hash))
    buttons[0]?.button.click();
}
const reveal = () => panels.get(location.hash)?.();
reveal();
window.addEventListener('hashchange', reveal);

interface Hit {
  title: string;
  url: string;
  excerpt: string;
}
interface Search {
  search(query: string): Promise<{
    results: {
      data: () => Promise<{ sub_results: Hit[]; meta: { title: string } }>;
    }[];
  }>;
}
const modulePath = '/docs/pagefind/pagefind.js';
let engine: Promise<Search> | undefined;
let revision = 0;
async function search() {
  const term = field.value.trim();
  const request = ++revision;
  results.replaceChildren();
  if (!term) return;
  try {
    engine ??= import(/* @vite-ignore */ modulePath);
    const hits = await (await engine).search(term);
    const pages = await Promise.all(
      hits.results.slice(0, 5).map((hit) => hit.data())
    );
    if (request !== revision) return;
    for (const page of pages) {
      for (const hit of page.sub_results) {
        if (results.childElementCount === 8) return;
        const link = document.createElement('a');
        link.href = hit.url;
        link.textContent =
          page.meta.title +
          (page.meta.title === hit.title ? '' : ' › ' + hit.title);
        const excerpt = document.createElement('small');
        // Pagefind marks matches with <mark>. Never insert arbitrary article HTML.
        const fragments = hit.excerpt.split(/<\/?mark>/);
        fragments.forEach((s, i) => {
          const span = document.createElement(i % 2 ? 'mark' : 'span');
          span.textContent = s;
          excerpt.append(span);
        });
        link.append(excerpt);
        results.append(link);
      }
    }
    if (!results.childElementCount)
      results.textContent = `No matches for “${term}”.`;
  } catch {
    engine = undefined;
    if (request === revision)
      results.textContent = import.meta.env.DEV
        ? 'Build the site to use search.'
        : 'Could not load the index. Try again.';
  }
}
const openSearch = () => {
  if (!dialog.open) dialog.showModal();
  field.select();
};
get('#search').onclick = openSearch;
if (/Mac|iPhone|iPad/.test(navigator.userAgent))
  get('#search kbd').textContent = '⌘ K';
field.oninput = search;
// Keyboard activation also dispatches a click. A fragment on this page
// won't reload the document, so dismiss both overlays before navigation.
results.onclick = (event) => {
  const link =
    event.target instanceof Element ? event.target.closest('a') : null;
  if (!link) return;
  dialog.close();
  if (!shade.hidden) drawer(false);
  // Reopening the same search hit won't trigger hashchange.
  if (link.href === location.href) reveal();
};
dialog.onclick = (e) => {
  if (e.target === dialog) dialog.close();
};
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (dialog.open) dialog.close();
    else openSearch();
  } else if (dialog.open) {
    const links = all('#results a');
    if (e.key === 'Enter' && e.target === field) {
      e.preventDefault();
      links[0]?.click();
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const i =
        links.indexOf(document.activeElement as HTMLElement) +
        (e.key === 'ArrowDown' ? 1 : -1);
      (links[Math.min(i, links.length - 1)] ?? field).focus();
    }
  } else if (e.key === 'Escape') {
    if (document.querySelector('details[open]')) dismiss();
    else if (!shade.hidden) drawer(false);
  }
});
