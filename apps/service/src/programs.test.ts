import { rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { Machine } from '@agent-kit/protocol';
import {
  boot,
  call,
  codex,
  home,
  log,
  raw,
  say,
  service,
  settle,
  start,
  until,
} from './harness.ts';
import { commandFor, SOURCES } from './programs.ts';
import { socketFile } from './system.ts';

// Installing and updating, with small scripts in place of the programs.

type Kind = 'fake' | 'codex';
const file = (name: string) => join(home, 'programs', name);
const offer = async (version: string) => {
  writeFileSync(
    file('newest.json'),
    JSON.stringify({ fake: version, codex: version })
  );
  await call('GET', 'machine?refresh');
};
const state = async (kind: Kind = 'fake') => {
  const { agents, providers } = await call<Machine>('GET', 'machine');
  return {
    version: agents.find((a) => a.kind === kind)!.version,
    ...providers![kind]!.program,
  };
};
const go = (kind: Kind = 'fake') => call('POST', `providers/${kind}/program`);
const cancel = (kind: Kind = 'fake') =>
  call('DELETE', `providers/${kind}/program`);
const how = (value: string) =>
  call('POST', 'providers/fake/variables', { name: 'FAKE_UPDATE', value });

test('says the newest version, and updates after a click', async () => {
  expect(await state()).toEqual({ version: '1.0.0' });
  await offer('1.1.0');
  expect(await state()).toEqual({ version: '1.0.0', newest: '1.1.0' });
  await how('seen');
  await go();
  expect((await state()).job).toEqual({
    kind: 'update',
    state: 'running',
    version: '1.1.0',
  });
  // The update takes its time on a busy machine.
  await expect
    .poll(() => state(), { timeout: 10_000 })
    .toEqual({ version: '1.1.0', newest: '1.1.0' });
}, 20_000);

test('waits for the threads of that provider, and can be taken back', async () => {
  await offer('1.1.0');
  const { id } = await start('wait 80\ndone');
  await go();
  expect((await state()).job?.state).toBe('waiting');
  await cancel();
  expect(await state()).toEqual({ version: '1.0.0', newest: '1.1.0' });
  await go();
  await settle();
  expect((await state()).version).toBe('1.0.0');
  await until(id, 'idle');
  await expect.poll(async () => (await state()).version).toBe('1.1.0');
});

test('the one program of all Codex threads starts again after it', async () => {
  await service.close();
  await boot(undefined, true);
  await offer('1.1.0');
  const { id } = await start('hello', { agent: 'codex' });
  await until(id, 'idle');
  await go('codex');
  await expect.poll(async () => (await state('codex')).version).toBe('1.1.0');
  await say(id, 'again');
  await until(id, 'idle');
  expect(codex.opened.map((o) => o.setup.start)).toEqual([undefined, 1]);
});

test('installs what is not there', async () => {
  rmSync(file('fake'));
  // Also a thread says where it is missing.
  const { id } = await start('hello');
  expect((await until(id, 'failed')).statusReason).toBe(
    'Fake is not installed on test.'
  );
  await offer('1.2.0');
  expect(await state()).toEqual({ version: null, newest: '1.2.0' });
  await how('seen');
  await go();
  expect((await state()).job).toMatchObject({ kind: 'install' });
  await expect.poll(async () => (await state()).version).toBe('1.2.0');
});

test('a cancelled one ends the program and leaves the old version', async () => {
  await offer('1.1.0');
  await how('slow');
  await go();
  await settle(100);
  await cancel();
  await expect.poll(async () => (await state()).job).toBeUndefined();
  expect(await state()).toEqual({ version: '1.0.0', newest: '1.1.0' });
});

test('says why it did not work', async () => {
  await offer('1.1.0');
  await how('disk');
  await go();
  await expect.poll(async () => (await state()).failed).toBe('disk');
  expect(log.join('\n')).toContain('No space left');
  // It said that all is well, and the version is the old one.
  await how('same');
  await go();
  await expect.poll(async () => (await state()).failed).toBe('same');
  await cancel();
  expect(await state()).not.toHaveProperty('failed');
});

test('a program that came another way is left alone', async () => {
  await offer('1.1.0');
  writeFileSync(file('fake.other'), '');
  expect((await state()).command).toBe('fake update');
  await expect(go()).rejects.toThrow('installed another way');
  expect((await state()).version).toBe('1.0.0');
});

test('only an app may do it', async () => {
  const status = await new Promise((resolve) =>
    request(
      {
        socketPath: socketFile(home),
        method: 'POST',
        path: '/api/v1/providers/fake/program',
      },
      (res) => resolve(res.resume().statusCode)
    ).end()
  );
  expect(status).toBe(403);
  const { token } = service.auth.addDevice('peer', 'machine');
  const init = { method: 'POST' };
  expect((await raw('providers/fake/program', init, token)).ok).toBe(false);
  expect((await state()).job).toBeUndefined();
});

test('knows how the real programs were installed', () => {
  const own = (kind: 'claude' | 'codex' | 'antigravity', path: string) =>
    SOURCES[kind]!.own(path);
  expect(own('claude', '/home/me/.local/share/claude/versions/2.1.0')).toBe(
    true
  );
  expect(
    own('codex', '/home/me/.codex/packages/standalone/releases/1/bin/codex')
  ).toBe(true);
  expect(own('antigravity', join(homedir(), '.local/bin/agy'))).toBe(true);
  expect(own('antigravity', '/usr/local/bin/agy')).toBe(false);

  const npm =
    '/home/me/.nvm/versions/node/v24.0.0/lib/node_modules/@openai/codex/bin/codex.js';
  expect(own('codex', npm)).toBe(false);
  expect(commandFor(npm, 'codex')).toBe(
    '/home/me/.nvm/versions/node/v24.0.0/bin/npm install -g @openai/codex@latest'
  );
  const cask = '/opt/homebrew/Caskroom/claude-code/2.1.0/claude';
  expect(own('claude', cask)).toBe(false);
  expect(commandFor(cask, 'claude')).toBe('brew upgrade --cask claude-code');
  expect(commandFor('/opt/homebrew/Cellar/codex/1/bin/codex', 'codex')).toBe(
    'brew upgrade codex'
  );
  expect(commandFor('/usr/bin/codex', 'codex')).toBe('codex update');
});
