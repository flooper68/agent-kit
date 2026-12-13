import process from 'node:process';
import console from 'node:console';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

process.chdir(fileURLToPath(new URL('../../', import.meta.url)));
const read = (path) => readFileSync(path, 'utf8');
const errors = [];
const files = [
  'README.md',
  'AGENTS.md',
  'CLAUDE.md',
  'CHANGELOG.md',
  'docs/README.md',
  'docs/guides/how-to-record-walkthrough-videos.md',
  'docs/architecture/overview.md',
  'docs/architecture/testing.md',
  '.github/pull_request_template.md',
  'platform/README.md',
  'platform/compute/README.md',
];
const index = read('docs/README.md');
const catalogue = read('docs/processes/agent-skills.md');
for (const folder of [
  'docs/processes',
  'docs/decisions',
  '.claude/agents',
  '.claude/skills',
]) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path =
      folder === '.claude/skills' && entry.isDirectory()
        ? join(folder, entry.name, 'SKILL.md')
        : join(folder, entry.name);
    if (!path.endsWith('.md')) continue;
    files.push(path);
    if (
      folder === 'docs/processes' &&
      !index.includes('](' + path.slice(5) + ')')
    )
      errors.push('Missing from docs index: ' + path);
    if (folder.startsWith('.claude/')) {
      if (!catalogue.includes('](../../' + path + ')'))
        errors.push('Missing from agent catalogue: ' + path);
      const name = entry.name.replace(/\.md$/, '');
      const front = read(path).split(/^---\s*$/m)[1] || '';
      if (
        !front.split('\n').includes('name: ' + name) ||
        !/^description: .+/m.test(front)
      )
        errors.push('Check agent metadata: ' + path);
    }
  }
}
for (const path of files) {
  const source = read(path).replace(/^```[\s\S]*?^```/gm, '');
  for (const [, link] of source.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(https?:|mailto:|#)/.test(link)) continue;
    const target = resolve(dirname(path), link.split('#')[0]);
    if (!target.startsWith(process.cwd() + '/') || !existsSync(target))
      errors.push(path + ' → ' + link);
  }
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else
  console.log(
    'Checked local links and agent catalogue across ' + files.length + ' files.'
  );
