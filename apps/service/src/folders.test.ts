import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { Folders } from '@agent-kit/protocol';
import { call, home, raw, service } from './harness.ts';

const list = (path?: string) =>
  call<Folders>(
    'GET',
    `folders${path === undefined ? '' : `?path=${encodeURIComponent(path)}`}`
  );

it('lists the folders in a folder, without its files', async () => {
  const at = join(home, 'work');
  for (const name of ['site 10', 'site 9', '.git'])
    mkdirSync(join(at, name), { recursive: true });
  writeFileSync(join(at, 'notes.md'), '');
  symlinkSync(join(at, 'site 9'), join(at, 'linked'));
  symlinkSync(join(at, 'gone'), join(at, 'broken'));
  expect(await list(`${at}/`)).toEqual({
    path: at,
    home: homedir(),
    folders: ['.git', 'linked', 'site 9', 'site 10'],
  });
});

it('takes every name a folder can have', async () => {
  for (const name of ['a b', '100%', 'c#', 'x?y&z=1', '%20', 'über', '~']) {
    const path = join(home, name);
    await call('POST', 'folders', { path });
    expect(await list(path)).toMatchObject({ path, folders: [] });
  }
});

it('begins in the home folder', async () => {
  expect((await list()).path).toBe(homedir());
  expect((await list('~')).path).toBe(homedir());
});

it('says why a folder cannot be shown', async () => {
  writeFileSync(join(home, 'file'), '');
  await expect(list(join(home, 'none'))).rejects.toThrow(
    `There is no folder ${join(home, 'none')} on test.`
  );
  await expect(list('~/no such folder')).rejects.toThrow(
    'There is no folder ~/no such folder on test.'
  );
  await expect(list(join(home, 'file'))).rejects.toThrow('is a file');
  const closed = join(home, 'closed');
  mkdirSync(closed);
  chmodSync(closed, 0o000);
  await expect(list(closed)).rejects.toThrow('not allowed');
  await expect(
    call('POST', 'folders', { path: join(closed, 'new') })
  ).rejects.toThrow('not allowed');
  chmodSync(closed, 0o700);
});

it('makes a folder', async () => {
  const path = join(home, 'new one');
  expect(await call('POST', 'folders', { path })).toMatchObject({
    path,
    folders: [],
  });
  await expect(call('POST', 'folders', { path })).rejects.toThrow('already');
  await expect(
    call('POST', 'folders', { path: join(home, 'a/b') })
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
