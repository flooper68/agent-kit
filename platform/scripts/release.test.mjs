import process from 'node:process';
import { URL } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { releaseSource } from './release.mjs';

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'ak-release-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      { cwd, encoding: 'utf8' }
    ).trim();
  git('init', '--quiet', '-b', 'main');
  writeFileSync(join(cwd, 'app'), 'initial');
  git('add', 'app');
  git('commit', '--quiet', '-m', 'test: fixture');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return { cwd, git };
}

test('releases require the upstream revision and a stable HEAD', (t) => {
  const { cwd, git } = fixture(t);
  const head = git('rev-parse', 'HEAD');
  assert.equal(releaseSource(cwd), head);
  git('commit', '--quiet', '--allow-empty', '-m', 'test: local only');
  assert.throws(() => releaseSource(cwd), /differs/);
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.throws(() => releaseSource(cwd, head), /changed during/);
});
test('untracked, unstaged and staged files each stop a release', (t) => {
  const { cwd, git } = fixture(t);
  writeFileSync(join(cwd, 'guest.mjs'), 'new source');
  assert.throws(() => releaseSource(cwd), /Uncommitted/);
  rmSync(join(cwd, 'guest.mjs'));
  writeFileSync(join(cwd, 'app'), 'modified');
  assert.throws(() => releaseSource(cwd), /Uncommitted/);
  git('add', 'app');
  assert.throws(() => releaseSource(cwd), /Uncommitted/);
});

test('the CLI rejects extra options instead of ignoring a dry-run request', (t) => {
  const { cwd } = fixture(t);
  const scripts = join(cwd, 'scripts');
  mkdirSync(scripts);
  const script = join(scripts, 'release.mjs');
  copyFileSync(new URL('./release.mjs', import.meta.url), script);
  const result = spawnSync(process.execPath, [script, 'compute', '--dry-run'], {
    cwd,
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unsupported release arguments/);
});
