import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Folders } from '@agent-kit/protocol';
import { call, home, raw, service, start } from './harness.ts';

// Somewhere else than the service's own data, which is not shown.
let at: string;
beforeEach(() => {
  at = mkdtempSync(join(tmpdir(), 'agent-kit-place-'));
});
afterEach(() => {
  chmodSync(at, 0o755);
  rmSync(at, { recursive: true, force: true });
});

const list = (path?: string) =>
  call<Folders>(
    'GET',
    `folders${path === undefined ? '' : `?path=${encodeURIComponent(path)}`}`
  );

it('lists the folders in a folder, without its files', async () => {
  const work = join(at, 'work');
  for (const name of ['site 10', 'site 9', '.git'])
    mkdirSync(join(work, name), { recursive: true });
  writeFileSync(join(work, 'notes.md'), '');
  symlinkSync(join(work, 'site 9'), join(work, 'linked'));
  symlinkSync(join(work, 'gone'), join(work, 'broken'));
  expect(await list(`${work}/`)).toEqual({
    path: work,
    home: homedir(),
    folders: ['.git', 'linked', 'site 9', 'site 10'],
  });
});

it('takes every name a folder can have', async () => {
  for (const name of ['a b', '100%', 'c#', 'x?y&z=1', '%20', 'über', '~']) {
    const path = join(at, name);
    await call('POST', 'folders', { path });
    expect(await list(path)).toMatchObject({ path, folders: [] });
  }
});

it("never shows or makes folders in Agent Kit's own data", async () => {
  mkdirSync(join(home, 'folders', 't_one'), { recursive: true });
  const own = `Agent Kit keeps its own data in ${home}. Choose another folder.`;
  await expect(list(home)).rejects.toThrow(own);
  await expect(list(join(home, 'folders'))).rejects.toThrow(own);
  await expect(
    call('POST', 'folders', { path: join(home, 'folders', 'mine') })
  ).rejects.toThrow(own);
  // Nor beside the other folders where it is.
  expect((await list(join(home, '..'))).folders).not.toContain(
    home.split('/').at(-1)
  );
});

it('begins in the home folder', async () => {
  expect((await list()).path).toBe(homedir());
  expect((await list('~')).path).toBe(homedir());
});

it('says why a folder cannot be shown', async () => {
  writeFileSync(join(at, 'file'), '');
  await expect(list(join(at, 'none'))).rejects.toThrow(
    `There is no folder ${join(at, 'none')} on test.`
  );
  await expect(list('~/no such folder')).rejects.toThrow(
    'There is no folder ~/no such folder on test.'
  );
  await expect(list(join(at, 'file'))).rejects.toThrow('is a file');
  const closed = join(at, 'closed');
  mkdirSync(closed);
  chmodSync(closed, 0o000);
  await expect(list(closed)).rejects.toThrow('not allowed');
  await expect(
    call('POST', 'folders', { path: join(closed, 'new') })
  ).rejects.toThrow('not allowed');
  chmodSync(closed, 0o700);
});

it('makes a folder', async () => {
  const path = join(at, 'new one');
  expect(await call('POST', 'folders', { path })).toMatchObject({
    path,
    folders: [],
  });
  await expect(call('POST', 'folders', { path })).rejects.toThrow('already');
  await expect(
    call('POST', 'folders', { path: join(at, 'a/b') })
  ).rejects.toThrow('There is no folder');
  await expect(call('POST', 'folders', {})).rejects.toThrow('needs a name');
});

it('shows folders to the apps only, not to other machines', async () => {
  const { token } = service.auth.addDevice('other', 'machine');
  const answer = await raw(
    'folders',
    { headers: { 'x-agent-kit-protocol': '4' } },
    token
  );
  expect(answer.ok).toBe(false);
});

it('reads a file that a conversation names', async () => {
  const folder = join(home, 'work');
  mkdirSync(join(folder, 'docs'), { recursive: true });
  writeFileSync(join(folder, 'docs/a b.md'), 'Ahoj, ž');
  writeFileSync(join(home, 'outside.sh'), 'echo');
  writeFileSync(join(folder, 'empty'), '');
  symlinkSync(join(home, 'outside.sh'), join(folder, 'link'));
  const { id } = await start('one', { folder });
  const read = (path: string, init?: RequestInit, bearer?: string) =>
    raw(
      `threads/${id}/file?path=${encodeURIComponent(path)}`,
      init,
      ...(bearer === undefined ? [] : [bearer])
    );
  const said = async (path: string) => {
    const response = await read(path);
    const { error } = (await response.json()) as { error: string };
    return `${response.status} ${error}`;
  };

  const response = await read('docs/a b.md');
  expect(await response.text()).toBe('Ahoj, ž');
  expect(Object.fromEntries(response.headers)).toMatchObject({
    'content-type': 'application/octet-stream',
    'content-length': '8',
    'x-content-type-options': 'nosniff',
  });
  for (const path of ['../outside.sh', join(home, 'outside.sh'), 'link'])
    expect(await (await read(path)).text()).toBe('echo');
  expect(await (await read('empty')).text()).toBe('');

  // Not 404: that is what a service says that does not know this yet.
  for (const path of ['none.md', 'empty/none.md'])
    expect(await said(path)).toBe(
      `400 There is no file ${join(folder, path)} on test.`
    );
  expect(await said('~/no such file')).toBe(
    '400 There is no file ~/no such file on test.'
  );
  expect(await said('docs')).toBe(
    `400 ${join(folder, 'docs')} is a folder on test. Only files can be opened from another machine.`
  );
  expect(await said('')).toBe('400 The path of a file is missing.');
  truncateSync(join(folder, 'empty'), 100_000_001);
  expect(await said('empty')).toBe(
    '413 empty is larger than 100 MB. Open it on test.'
  );
  // Nobody writes to it, and it answers all the same.
  execFileSync('mkfifo', [join(folder, 'pipe')]);
  expect(await said('pipe')).toBe(
    `400 ${join(folder, 'pipe')} is not an ordinary file.`
  );
  chmodSync(join(folder, 'docs/a b.md'), 0o000);
  expect(await said('docs/a b.md')).toContain('not allowed');

  for (const bearer of ['none', service.auth.grantSession(id)])
    expect((await read('docs/a b.md', {}, bearer)).status).toBe(401);
  const { token } = service.auth.addDevice('other', 'machine');
  const headers = { 'x-agent-kit-protocol': '4' };
  expect((await read('docs/a b.md', { headers }, token)).ok).toBe(false);
});

it('searches workspace files and folders while skipping build dirs and symlinks', async () => {
  const work = join(at, 'repo');
  mkdirSync(join(work, 'src/components'), { recursive: true });
  mkdirSync(join(work, 'node_modules/pkg'), { recursive: true });
  mkdirSync(join(work, '.git/objects'), { recursive: true });
  writeFileSync(join(work, 'README.md'), '# Repo');
  writeFileSync(join(work, 'src/index.ts'), 'export {};');
  writeFileSync(join(work, 'src/components/Button.tsx'), 'export {};');
  writeFileSync(join(work, 'node_modules/pkg/index.js'), '');
  writeFileSync(join(work, '.git/HEAD'), 'ref: refs/heads/main');
  symlinkSync(join(at), join(work, 'escape-link'));

  const search = (path: string, q = '') =>
    call<{
      entries: { path: string; kind: 'file' | 'folder' }[];
      truncated: boolean;
    }>(
      'GET',
      `workspace?path=${encodeURIComponent(path)}&q=${encodeURIComponent(q)}`
    );

  const all = await search(work);
  expect(all.entries.map((e) => e.path)).toEqual(
    expect.arrayContaining([
      'README.md',
      'src',
      'src/index.ts',
      'src/components',
      'src/components/Button.tsx',
    ])
  );
  expect(
    all.entries.some(
      (e) =>
        e.path.startsWith('node_modules') ||
        e.path.startsWith('.git') ||
        e.path.includes('escape-link')
    )
  ).toBe(false);

  const button = await search(work, 'btn');
  expect(button.entries[0]).toEqual({
    path: 'src/components/Button.tsx',
    kind: 'file',
  });

  // Security & error handling: own data dir (including symlink), null byte,
  // unreadable root, and non-app tokens are all rejected.
  await expect(search(home, 'a')).rejects.toThrow('keeps its own data');
  const linkToOwn = join(at, 'link-to-own');
  symlinkSync(home, linkToOwn);
  await expect(search(linkToOwn, 'a')).rejects.toThrow('keeps its own data');
  await expect(search(`${work}\0bad`, 'a')).rejects.toThrow('missing');

  const closed = join(at, 'closed-workspace');
  mkdirSync(closed);
  chmodSync(closed, 0o000);
  await expect(search(closed, 'a')).rejects.toThrow('not allowed');
  chmodSync(closed, 0o700);

  const peer = service.auth.addDevice('other-ws', 'machine');
  const peerRes = await raw(
    `workspace?path=${encodeURIComponent(work)}`,
    { headers: { 'x-agent-kit-protocol': '4' } },
    peer.token
  );
  expect(peerRes.ok).toBe(false);
  const { id } = await start('ws-auth');
  const sessionRes = await raw(
    `workspace?path=${encodeURIComponent(work)}`,
    {},
    service.auth.grantSession(id)
  );
  expect(sessionRes.status).toBe(401);
});
