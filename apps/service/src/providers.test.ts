import {
  chmodSync,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { Machine, Provider } from '@agent-kit/protocol';
import {
  boot,
  call,
  codex,
  connect,
  fake,
  home,
  items,
  lines,
  log,
  raw,
  say,
  service,
  settle,
  start,
  thread,
  until,
} from './harness.ts';
import { socketFile } from './system.ts';

// The owner's settings for the agents of one machine.

const SECRET = 'very-secret-value-123';
const secretsFile = () => join(home, 'provider-secrets.json');
const change = (body: object, kind = 'fake') =>
  call<Machine>('PATCH', `providers/${kind}`, body);
const variable = (body: object, kind = 'fake') =>
  call<Machine>('POST', `providers/${kind}/variables`, body);
const provider = async (kind: 'fake' | 'codex' = 'fake') =>
  (await call<Machine>('GET', 'machine')).providers![kind]!;
const restart = async (withCodex = false) => {
  await service.close();
  await boot(undefined, withCodex);
};
const last = () => fake.opened.at(-1)!;

test('begins as before: everything on and nothing set', async () => {
  const machine = await call<Machine>('GET', 'machine');
  expect(machine.providers!.fake).toMatchObject({
    enabled: true,
    usage: true,
    args: '',
    variables: [],
    path: null,
    home: null,
    compactAfter: null,
    compactIdle: 'never',
    signIn: 'google',
    keySet: false,
    waits: false,
  });
  expect(machine.checkedAt).toBeGreaterThan(0);
  expect(machine.agents[0]).not.toHaveProperty('off');
  expect(existsSync(secretsFile())).toBe(false);
  const { id } = await start('hello');
  await until(id, 'idle');
  expect(last().setup).toMatchObject({ args: [], env: {}, path: null });
});

test('gives the settings to new sessions and keeps them over a restart', async () => {
  const { id } = await start('hello');
  await until(id, 'idle');
  await change({ args: '--ide', compactAfter: 200_000, home });
  await variable({ name: 'PLAIN', value: 'one two' });
  await variable({ name: 'TOKEN', value: SECRET, sensitive: true });
  // A thread that is open gets them with its next turn.
  await say(id, 'again');
  await until(id, 'idle');
  const wanted = {
    args: ['--ide'],
    compactAfter: 200_000,
    home,
    env: { PLAIN: 'one two', TOKEN: SECRET },
  };
  expect(fake.opened).toHaveLength(2);
  expect(last().setup).toMatchObject(wanted);
  await restart();
  await start('hello');
  await expect.poll(() => fake.opened.length).toBe(1);
  expect(last().setup).toMatchObject(wanted);
});

test('a change does not touch a turn that runs', async () => {
  const { id } = await start('wait 100\ndone');
  await expect.poll(() => fake.opened.length).toBe(1);
  await change({ args: '--ide' });
  await until(id, 'idle');
  expect(lines(await items(id))).toEqual(['user:wait 100\ndone', 'text:done']);
  expect(fake.opened).toHaveLength(1);
});

test('only the app can change them', async () => {
  // Another machine.
  const peer = service.auth.addDevice('other', 'machine').token;
  // An agent, with the token of its thread.
  const agent = service.auth.grantSession('t_1');
  for (const [method, path] of [
    ['PATCH', 'providers/fake'],
    ['POST', 'providers'],
    ['POST', 'providers/fake/variables'],
    ['POST', 'providers/fake/key'],
    ['DELETE', 'providers/fake/key'],
    // What was used is also only for the app.
    ['POST', 'usage'],
  ] as const) {
    const body = method === 'DELETE' ? undefined : '{"args":"--ide"}';
    const headers = { 'x-agent-kit-protocol': '4' };
    const refused = async (bearer: string) =>
      (await raw(path, { method, body, headers }, bearer)).status;
    expect(await refused(peer)).toBe(403);
    expect(await refused(agent)).toBe(401);
    expect(await refused('wrong')).toBe(401);
    // The command `agent-kit`, also in a thread.
    const socket = await new Promise<number>((resolve, reject) => {
      const req = request(
        { socketPath: socketFile(home), method, path: `/api/v1/${path}` },
        (res) => resolve(res.resume().statusCode!)
      );
      req.on('error', reject).end(body);
    });
    expect(socket).toBe(403);
  }
  expect((await provider()).args).toBe('');
  const app = service.auth.addDevice('phone', 'app').token;
  const init = { method: 'PATCH', body: '{"args":"--ide"}' };
  expect((await raw('providers/fake', init, app)).status).toBe(200);
});

test('never gives a secret back', async () => {
  log.length = 0;
  const { events, socket } = await connect();
  const answers = [
    await variable({ name: 'TOKEN', value: SECRET, sensitive: true }),
    await call<Machine>('POST', 'providers/fake/key', {
      value: `${SECRET}-key`,
    }),
    await call<Machine>('GET', 'machine?refresh'),
  ];
  expect(answers.at(-1)!.providers!.fake).toMatchObject({
    keySet: true,
    variables: [{ name: 'TOKEN', sensitive: true, set: true }],
  });
  expect(statSync(secretsFile()).mode & 0o777).toBe(0o600);
  expect(service.db.getMeta('providers')).not.toContain(SECRET);

  // The agent says it, a command prints it, and an error has it.
  const { id } = await start(`env TOKEN\nrun echo ${SECRET}\nfail ${SECRET}`);
  const t = await until(id, 'failed');
  const { id: second } = await start('hello', { title: SECRET });
  await until(second, 'idle');
  expect(last().setup.env).toEqual({ TOKEN: SECRET });
  expect(t.statusReason).toBe('•••');
  const texts = lines(await items(id));
  expect(texts).toContain('text:•••');
  expect(texts).toContain('error:•••');
  await settle();
  const seen = JSON.stringify([
    answers,
    log,
    await items(id),
    events.filter((e) => e.type === 'item' || e.type === 'machine'),
  ]);
  expect(seen).not.toContain(SECRET);
  socket.close();

  const wrong = await raw('providers/fake/variables', {
    method: 'POST',
    body: JSON.stringify({ name: 'A B', value: SECRET, sensitive: true }),
  });
  expect(wrong.status).toBe(400);
  expect(await wrong.text()).not.toContain(SECRET);
});

test('a sensitive value is not shown while it is being written', async () => {
  const value = 'river stone window';
  await variable({ name: 'TOKEN', value, sensitive: true });
  const { events, socket } = await connect();
  // The agent writes it word by word. The last word could have been a beginning.
  const t = await start(`env TOKEN\nsay on the river\nenv TOKEN`);
  await until(t.id, 'idle');
  await settle();
  socket.close();
  const written = new Map<string, string>();
  for (const e of events)
    if (e.type === 'delta')
      written.set(e.itemId, `${written.get(e.itemId) ?? ''}${e.text}`);
  expect([...written.values()]).toEqual(['•••', 'say on the ', '•••']);
  expect(lines(await items(t.id)).slice(1)).toEqual([
    'text:•••',
    'text:say on the river',
    'text:•••',
  ]);
});

test('a stop in the middle of a sensitive value keeps its beginning hidden', async () => {
  const value = 'river stone window';
  await variable({ name: 'TOKEN', value, sensitive: true });
  await service.close();
  await boot(undefined, false, undefined, 100);
  const t = await start('env TOKEN');
  await settle(150);
  await call('POST', `threads/${t.id}/stop`);
  await until(t.id, 'idle');
  expect(JSON.stringify(await items(t.id))).not.toContain('river');
});

test('a variable can be changed, made sensitive and removed', async () => {
  await variable({ name: 'A', value: '1' });
  await variable({ name: 'B', value: '2' });
  await variable({ name: 'A', value: SECRET, sensitive: true });
  expect((await provider()).variables).toEqual([
    { name: 'A', sensitive: true, set: true },
    { name: 'B', value: '2' },
  ]);
  await variable({ name: 'A', value: 'plain' });
  expect(readFileSync(secretsFile(), 'utf8')).not.toContain(SECRET);
  await call('DELETE', 'providers/fake/variables/A');
  expect((await provider()).variables).toEqual([{ name: 'B', value: '2' }]);
});

test.each([
  [{ path: '/no/such/program' }, 'There is no program at /no/such/program'],
  [{ path: 'claude' }, 'Write the whole path'],
  [{ home: '/no/such/folder' }, 'There is no folder'],
  [{ compactAfter: 99_999 }, 'from 100,000 to 1,000,000'],
  [{ compactAfter: '200000' }, 'from 100,000 to 1,000,000'],
  [{ compactIdle: 'always' }, 'never or return'],
  [{ signIn: 'magic' }, 'google or key or platform'],
  [{ args: '--dangerously-skip-permissions' }, 'cannot be used here'],
  [{ ownModels: ['a b'] }, 'The model is not valid'],
  [{ enabled: 'no' }, 'on or off'],
  [{ project: 'a b' }, 'The project is not valid'],
  [{ keySet: true }, 'There is no setting keySet'],
] as const)('refuses %j and says why', async (body, reason) => {
  await expect(change(body)).rejects.toThrow(reason);
  // Not even the good part is taken.
  await expect(change({ usage: false, ...body })).rejects.toThrow(reason);
  expect((await provider()).usage).toBe(true);
});

test('takes a program only if it can run', async () => {
  const path = join(home, 'tool');
  writeFileSync(path, '#!/bin/sh\n', { mode: 0o600 });
  await expect(change({ path })).rejects.toThrow('There is no program');
  chmodSync(path, 0o700);
  expect((await change({ path })).providers!.fake!.path).toBe(path);
  expect((await change({ path: '' })).providers!.fake!.path).toBeNull();
});

test.each([
  ['AGENT_KIT_HOME', 'belong to Agent Kit'],
  ['CODEX_HOME', 'has its own field'],
  ['1A', 'is not valid'],
  ['__proto__x y', 'is not valid'],
])('refuses a variable %s', async (name, reason) => {
  await expect(variable({ name, value: '1' })).rejects.toThrow(reason);
});

test('starts with settings and secrets that cannot be read', async () => {
  await variable({ name: 'TOKEN', value: SECRET, sensitive: true });
  service.db.setMeta('providers', '{"fake":');
  await service.close();
  writeFileSync(secretsFile(), 'broken');
  log.length = 0;
  await boot();
  expect((await provider()).variables).toEqual([]);
  expect(log.filter((l) => l.includes('could not be read'))).toHaveLength(2);
  const { id } = await start('hello');
  await until(id, 'idle');
});

test('shows the models the owner wants', async () => {
  const machine = await change({
    hiddenModels: ['small'],
    ownModels: ['mine'],
  });
  expect(machine.agents[0]!.models.map((m) => m.id)).toEqual(['large', 'mine']);
  expect(machine.providers!.fake!.found.map((m) => m.id)).toEqual([
    'small',
    'large',
  ]);
});

test('off: the turn that runs ends, new ones are refused and nothing is lost', async () => {
  const { id } = await start('wait 150\ndone');
  await say(id, 'kept');
  const machine = await change({ enabled: false });
  expect(machine.agents[0]).toMatchObject({
    off: true,
    signedIn: true,
    problem: 'Fake is turned off on test. Turn it on in Settings, Providers.',
  });
  await expect(start('hello')).rejects.toThrow('Fake is turned off on test');
  await expect(say(id, 'more')).rejects.toThrow('Fake is turned off on test');
  await call('POST', `threads/${id}/schedules`, {
    text: 'on time',
    when: { kind: 'once', at: Date.now() + 200 },
  });
  await expect.poll(async () => (await thread(id)).queued).toBe(2);
  await until(id, 'idle');
  // The turn had time to end, and it can be read.
  expect(lines(await items(id))).toContain('text:done');
  expect(fake.opened).toHaveLength(1);

  // Also a restart loses nothing.
  await restart();
  await settle();
  expect((await thread(id)).queued).toBe(2);
  expect(fake.opened).toHaveLength(0);
  await change({ enabled: true });
  await expect.poll(async () => (await thread(id)).queued).toBe(0);
  await until(id, 'idle');
  const said = lines(await items(id)).filter((l) => l.startsWith('text'));
  expect(said.slice(0, 2)).toEqual(['text:done', 'text:kept']);
  expect(said.at(-1)).toBe('text:on time');
});

test('turning it on does not wake a thread that a person stopped', async () => {
  const { id } = await start('wait 60000');
  await say(id, 'later');
  await call('POST', `threads/${id}/stop`, {});
  await until(id, 'idle');
  await change({ enabled: false });
  await change({ enabled: true });
  await settle();
  expect((await thread(id)).queued).toBe(1);
});

test('Codex starts again only when none of its threads works', async () => {
  await restart(true);
  const { id } = await start('wait 250', { agent: 'codex' });
  await expect.poll(() => codex.opened.length).toBe(1);
  await change({ args: '--enable x' }, 'codex');
  expect((await provider('codex')).waits).toBe(true);
  const { id: second } = await start('hello', { agent: 'codex' });
  await until(second, 'idle');
  expect(codex.opened.at(-1)!.setup.args).toEqual([]);
  await until(id, 'idle');
  await expect.poll(async () => (await provider('codex')).waits).toBe(false);
  // The open session was started with the old settings.
  await say(second, 'again');
  await until(second, 'idle');
  expect(codex.opened).toHaveLength(3);
  expect(codex.opened.at(-1)!.setup.args).toEqual(['--enable=x']);
});

test('compacts a long thread when a message comes after a break', async () => {
  const { id } = await start('full 250000');
  await until(id, 'idle');
  await settle();
  const notices = async () =>
    lines(await items(id)).filter((l) => l.startsWith('notice'));
  await say(id, 'full 250000');
  await until(id, 'idle');
  expect(await notices()).toEqual([]);
  await change({ compactIdle: 'return' });
  await settle();
  await say(id, 'short');
  await until(id, 'idle');
  expect(await notices()).toEqual(['notice:Conversation compacted']);
  // It is short now.
  await settle();
  await say(id, 'again');
  await until(id, 'idle');
  expect(await notices()).toHaveLength(1);
});

test('takes over the settings of another machine, without what belongs to it', async () => {
  await change({ home, args: '--ide' });
  await call('POST', 'providers/fake/key', { value: 'here-api-key' });
  await variable({ name: 'ONLY_HERE', value: 'x' });
  await variable({ name: 'OLD_TOKEN', value: 'old-token', sensitive: true });
  await variable({ name: 'BOTH', value: 'both-here', sensitive: true });
  await variable({ name: 'WAS_PLAIN', value: 'plain-here' });
  const shared = {
    enabled: true,
    usage: false,
    args: '--max-turns 5',
    compactAfter: 300_000,
    compactIdle: 'return',
    hiddenModels: ['small'],
    ownModels: [],
    signIn: 'key',
    project: 'p',
    location: 'l',
    variables: [
      { name: 'NEW', value: '1' },
      { name: 'BOTH', value: 'plain-there' },
      { name: 'WAS_PLAIN', sensitive: true, set: true },
      { name: 'NAME_ONLY', sensitive: true, set: true, value: 'never-taken' },
    ],
    // Not for other machines, even when they are sent.
    path: '/no/such/program',
    home: '/no/such/folder',
  };
  const { providers } = await call<Machine>('POST', 'providers', {
    fake: shared,
  });
  expect(providers!.fake).toMatchObject({
    usage: false,
    args: '--max-turns 5',
    compactAfter: 300_000,
    home,
    path: null,
    keySet: true,
    variables: [
      { name: 'OLD_TOKEN', sensitive: true, set: true },
      { name: 'BOTH', sensitive: true, set: true },
      { name: 'NEW', value: '1' },
      { name: 'WAS_PLAIN', sensitive: true, set: true },
      { name: 'NAME_ONLY', sensitive: true, set: false },
    ],
  });
  await start('hello');
  await expect.poll(() => fake.opened.length).toBe(1);
  expect(last().setup.env).toEqual({
    OLD_TOKEN: 'old-token',
    BOTH: 'both-here',
    NEW: '1',
    WAS_PLAIN: 'plain-here',
  });
});

test('takes over all providers or none', async () => {
  await restart(true);
  const good: Partial<Provider> = { usage: false };
  await expect(
    call('POST', 'providers', { fake: good, codex: { args: '--listen x' } })
  ).rejects.toThrow('cannot be used here');
  await expect(
    call('POST', 'providers', { fake: good, other: good })
  ).rejects.toThrow('other is not available on test');
  expect((await provider()).usage).toBe(true);
});
