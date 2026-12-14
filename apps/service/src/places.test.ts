import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { isInside, isWorktreeOf } from './places.ts';

let home: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'agent-kit-')));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const make = (...path: string[]) => {
  const folder = join(home, ...path);
  mkdirSync(folder, { recursive: true });
  return folder;
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=A', '-c', 'user.email=a@example.com', ...args],
    { cwd, stdio: 'ignore' }
  );

it('knows what is inside a folder, and where a link leads', () => {
  const a = make('a');
  const inner = make('a', 'b');
  const other = make('ab');
  symlinkSync(other, join(a, 'link'));
  symlinkSync(a, join(home, 'same'));
  expect(isInside(a, a)).toBe(true);
  expect(isInside(inner, a)).toBe(true);
  expect(isInside(join(home, 'same', 'b'), a)).toBe(true);
  expect(isInside(a, inner)).toBe(false);
  expect(isInside(other, a)).toBe(false);
  expect(isInside(join(a, 'link'), a)).toBe(false);
  expect(isInside(join(a, 'none'), a)).toBe(false);
  expect(isInside(a, '/')).toBe(true);
});

it('knows the worktrees of a repository', () => {
  const repo = make('repo');
  git(repo, 'init');
  git(repo, 'commit', '--allow-empty', '-m', 'First');
  const tree = join(home, 'tree');
  git(repo, 'worktree', 'add', tree);
  const inRepo = make('repo', 'packages', 'a');
  const inTree = make('tree', 'packages', 'a');
  expect(isWorktreeOf(tree, repo)).toBe(true);
  expect(isWorktreeOf(inTree, inRepo)).toBe(true);
  expect(isWorktreeOf(repo, tree)).toBe(true);
  // The same files are no other worktree.
  expect(isWorktreeOf(repo, inRepo)).toBe(false);

  const other = make('other');
  expect(isWorktreeOf(other, repo)).toBe(false);
  git(other, 'init');
  expect(isWorktreeOf(other, repo)).toBe(false);
  // A file that says so is not enough.
  const made = make('made');
  const link = `gitdir: ${join(repo, '.git', 'worktrees', 'tree')}\n`;
  writeFileSync(join(made, '.git'), link);
  expect(isWorktreeOf(made, repo)).toBe(false);
  const own = make('made', 'own');
  writeFileSync(join(own, 'commondir'), join(repo, '.git'));
  writeFileSync(join(own, 'gitdir'), join(made, '.git'));
  writeFileSync(join(made, '.git'), `gitdir: ${own}\n`);
  expect(isWorktreeOf(made, repo)).toBe(false);
});
