// Check the tree that Wrangler will serve, including generated docs links.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { checkNarration } from './narration.mjs';

const dist = join(import.meta.dirname, 'dist');
const origin = 'https://agent-kit.flooper.me';
const files = readdirSync(dist, { recursive: true });
const pages = new Map(
  files
    .filter((name) => name.endsWith('.html'))
    .map((name) => [
      '/' + name.replaceAll('\\', '/'),
      readFileSync(join(dist, name), 'utf8'),
    ])
);
const videos = files.filter((name) => name.endsWith('.mp4'));
for (const video of videos) {
  const media = join(dist, video.slice(0, -4));
  checkNarration(
    video,
    readFileSync(media + '.mp4'),
    readFileSync(media + '.vtt', 'utf8'),
    readFileSync(media + '.txt', 'utf8')
  );
}
console.log(
  'Checked audio tracks, captions and transcripts for ' +
    videos.length +
    ' videos.'
);
const index = readFileSync(join(dist, 'llms.txt'), 'utf8');
let count = 0;
function check(ref, from) {
  const url = new URL(ref, origin + from);
  if (url.origin !== origin) return;
  const path = decodeURIComponent(url.pathname);
  const target = path.endsWith('/') ? path + 'index.html' : path;
  const file = statSync(join(dist, target), { throwIfNoEntry: false });
  if (!file?.isFile() || file.size === 0)
    throw new Error(`Missing ${ref} linked by ${from}`);
  if (
    url.hash &&
    !pages
      .get(target)
      ?.includes(`id="${decodeURIComponent(url.hash.slice(1))}"`)
  )
    throw new Error(`Broken fragment ${ref} linked by ${from}`);
  count++;
}
for (const [path, html] of pages) {
  for (const [, ref] of html.matchAll(
    /\b(?:src|href|poster|data-dark)="([^"]+)"/g
  ))
    check(ref, path);
  for (const [, clip] of html.matchAll(/data-clip="([^"]+)"/g))
    check('/media/' + clip + '-loop.mp4', path);
  if (path.startsWith('/docs/')) {
    const md =
      path === '/docs/index.html'
        ? '/docs/index.md'
        : path.replace(/\/index\.html$/, '.md');
    if (
      !index.includes('(' + origin + md + ')') ||
      !html.includes(`href="${md}"`)
    )
      throw new Error(`Missing Markdown link for ${path}`);
  }
}
check('/docs/pagefind/pagefind.js', '/docs/');
for (const [, ref] of index.matchAll(/\]\(([^)]+)\)/g)) check(ref, '/llms.txt');
console.log(
  `Checked ${count} local references across ${pages.size} pages and llms.txt.`
);
