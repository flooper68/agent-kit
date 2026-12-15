import { readdirSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { AgentKind, Machine, SignIn } from '@agent-kit/protocol';
import {
  boot,
  call,
  codex,
  connect,
  fake,
  home,
  log,
  raw,
  say,
  service,
  settle,
  start,
  until,
} from './harness.ts';
import { socketFile } from './system.ts';

// Signing in to a provider from the app, with a scripted program.

const path = (kind: string, id = '') => `providers/${kind}/signin/${id}`;
const begin = (kind: AgentKind = 'fake') =>
  call<SignIn>('POST', `providers/${kind}/signin`);
const get = ({ id }: SignIn, kind: AgentKind = 'fake') =>
  call<SignIn>('GET', path(kind, id));
const paste = ({ id }: SignIn, code: string) =>
  call<SignIn>('POST', path('fake', id), { code });
const becomes = (open: SignIn, kind: AgentKind = 'fake') =>
  expect.poll(() => get(open, kind));
const agent = async (kind: AgentKind = 'fake') =>
  (await call<Machine>('GET', 'machine')).agents.find((a) => a.kind === kind)!;
const scripted = (value: string, kind: AgentKind = 'fake') =>
  call('POST', `providers/${kind}/variables`, { name: 'FAKE_SIGN_IN', value });
const restart = async (signInMs?: number) => {
  await service.close();
  await boot(undefined, true, signInMs);
};
/** As another computer. */
const other = async <T>(method: string, path: string, body?: object) => {
  const { token } = service.auth.addDevice('Other', 'app');
  const res = await raw(path, { method, body: JSON.stringify(body) }, token);
  return (await res.json()) as T;
};

test('signs in with a link and a code, and out again', async () => {
  await call('DELETE', 'providers/fake/account');
  expect(await agent()).toMatchObject({ signedIn: false });
  const open = await begin();
  expect(open).toMatchObject({
    state: 'waiting',
    url: 'https://fake.example.com/sign-in',
  });
  expect(open).not.toHaveProperty('code');
  expect(open.until).toBeGreaterThan(Date.now());

  // A piece of the code: the page is still good.
  expect((await paste(open, 'good')).state).toBe('checking');
  await becomes(open).toMatchObject({ state: 'waiting', problem: 'code' });
  await paste(open, ' good#code\n');
  await becomes(open).toEqual({
    id: open.id,
    state: 'done',
    startedAt: open.startedAt,
  });
  expect(await agent()).toMatchObject({ signedIn: true, problem: null });
});

test('a code that is refused ends it, and the old account stays', async () => {
  const open = await begin();
  await paste(open, 'bad#code');
  await becomes(open).toMatchObject({ state: 'ended', problem: 'code' });
  expect(await get(open)).not.toHaveProperty('url');
  expect(await agent()).toMatchObject({ signedIn: true });
  await expect(paste(open, 'two words')).rejects.toThrow('not a code');
});

test('shows the code of Codex, and notices the end by itself', async () => {
  await restart();
  const open = await begin('codex');
  expect(open).toMatchObject({ code: 'TEST-CODE' });
  await becomes(open, 'codex').toMatchObject({ state: 'done' });
  await scripted('devices', 'codex');
  expect(await begin('codex')).toMatchObject({
    state: 'ended',
    problem: 'devices',
  });
});

test('running threads take the new account with their next start', async () => {
  await restart();
  // They still run after the sign-in, also on a busy machine.
  const { id } = await start('wait 1500\ndone');
  const other = await start('wait 1500\ndone', { agent: 'codex' });
  await expect.poll(() => fake.opened.length + codex.opened.length).toBe(2);
  await paste(await begin(), 'good#code');
  await becomes(await begin('codex'), 'codex').toMatchObject({ state: 'done' });
  const { providers } = await call<Machine>('GET', 'machine');
  expect(providers!.codex!.waits).toBe(true);
  await until(id, 'idle');
  await until(other.id, 'idle');
  await say(id, 'again');
  await say(other.id, 'again');
  await until(id, 'idle');
  await until(other.id, 'idle');
  expect(fake.opened).toHaveLength(2);
  expect(codex.opened.map((o) => o.setup.start)).toEqual([undefined, 1]);
});

test('one at a time: another computer is asked first', async () => {
  const open = await begin();
  const taken = await other<SignIn>('POST', 'providers/fake/signin');
  expect(taken).toEqual({
    id: '',
    state: 'taken',
    startedAt: open.startedAt,
  });
  expect((await get(open)).state).toBe('waiting');
  const body = { replace: true };
  const theirs = await other<SignIn>('POST', 'providers/fake/signin', body);
  expect(theirs.state).toBe('waiting');
  await expect(get(open)).rejects.toThrow('This sign-in is over.');
  // The same app does not wait for itself, for example after a reload.
  const mine = await begin();
  expect(mine.state).toBe('taken');
});

test('ends when it is cancelled, too old, or its app is gone', async () => {
  const cancelled = await begin();
  expect(
    await call<SignIn>('DELETE', path('fake', cancelled.id))
  ).toMatchObject({ state: 'ended', problem: 'cancelled' });

  const { socket } = await connect();
  const left = await begin();
  await settle(40);
  expect((await get(left)).state).toBe('waiting');
  // A short break is no reason.
  socket.close();
  const again = await connect();
  await settle(40);
  expect((await get(left)).state).toBe('waiting');
  again.socket.close();
  await becomes(left).toMatchObject({ state: 'ended', problem: 'cancelled' });

  await restart(30);
  const old = await begin();
  await becomes(old).toMatchObject({ state: 'ended', problem: 'old' });
});

test('only an app may do it', async () => {
  const status = (method: string, path: string) =>
    new Promise((resolve) =>
      request(
        { socketPath: socketFile(home), method, path: `/api/v1/${path}` },
        (res) => resolve(res.resume().statusCode)
      ).end()
    );
  expect(await status('POST', 'providers/fake/signin')).toBe(403);
  expect(await status('DELETE', 'providers/fake/account')).toBe(403);
  const { token } = service.auth.addDevice('peer', 'machine');
  const init = { method: 'POST' };
  expect((await raw('providers/fake/signin', init, token)).status).not.toBe(
    200
  );
  expect((await raw('providers/fake/signin', init, 'no')).status).toBe(401);
  expect(await agent()).toMatchObject({ signedIn: true });
});

test('the link and the codes are kept nowhere', async () => {
  await restart();
  const { events } = await connect();
  await begin('codex');
  await paste(await begin(), 'bad#code');
  await settle();
  const everything = [
    JSON.stringify(events),
    JSON.stringify(await call('GET', 'machine')),
    log.join('\n'),
    ...readdirSync(home)
      .filter((name) => /\.(db|db-wal|json|log)$/.test(name))
      .map((name) => readFileSync(join(home, name), 'latin1')),
  ].join('\n');
  for (const secret of ['example.com', 'TEST-CODE', 'bad#code'])
    expect(everything).not.toContain(secret);
});
