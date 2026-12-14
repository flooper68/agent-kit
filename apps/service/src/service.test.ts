import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type {
  Item,
  ItemList,
  ServerEvent,
  StartThread,
  Thread,
  ThreadList,
} from '@agent-kit/protocol';
import { createFakeAdapter } from './adapters/fake.ts';
import { tokenFile } from './auth.ts';
import { startService, type Service } from './service.ts';
import { RESTARTED, titleFrom } from './threads.ts';

let home: string;
let service: Service;
let fake: ReturnType<typeof createFakeAdapter>;

const boot = async (idleMs?: number) => {
  fake = createFakeAdapter();
  service = await startService({
    home,
    port: 0,
    machineName: 'test',
    adapters: [fake],
    idleMs,
  });
  await service.ready;
};
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'agent-kit-'));
  await boot();
});
afterEach(async () => {
  await service.close();
  rmSync(home, { recursive: true, force: true });
});

const token = () => readFileSync(tokenFile(home), 'utf8');
const raw = (path: string, init: RequestInit = {}, bearer = token()) =>
  fetch(`http://127.0.0.1:${service.port}/api/v1/${path}`, {
    ...init,
    headers: { authorization: `Bearer ${bearer}`, ...init.headers },
  });
const call = async <T>(
  method: string,
  path: string,
  body?: unknown
): Promise<T> => {
  const res = await raw(path, {
    method,
    body: body ? JSON.stringify(body) : undefined,
  });
  const value = await res.json();
  if (!res.ok) throw new Error((value as { error: string }).error);
  return value as T;
};
const start = (text: string, extra: Partial<StartThread> = {}) =>
  call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    folder: home,
    message: { text },
    ...extra,
  });
const say = (id: string, text: string, how = 'queue') =>
  call<{ delivery: string }>('POST', `threads/${id}/messages`, { text, how });
const thread = (id: string) => call<Thread>('GET', `threads/${id}`);
const items = async (id: string) =>
  (await call<ItemList>('GET', `threads/${id}/items`)).items;
const until = async (id: string, ...status: Thread['status'][]) => {
  for (let i = 0; i < 400; i++) {
    const t = await thread(id);
    if (status.includes(t.status)) return t;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`${id} never became ${status.join(' or ')}`);
};
const lines = (list: Item[]) =>
  list.map((i) => {
    const c = i.content;
    return c.kind === 'tool'
      ? `tool:${c.name}`
      : `${c.kind}:${'text' in c ? c.text : ''}`;
  });

/** A connected client that keeps what it receives. */
const connect = async (after?: number) => {
  const events: ServerEvent[] = [];
  const socket = new WebSocket(
    `ws://127.0.0.1:${service.port}/api/v1/events${after === undefined ? '' : `?after=${after}`}`,
    ['agent-kit', `token.${token()}`]
  );
  socket.on('message', (data) => events.push(JSON.parse(String(data))));
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  return { events, socket };
};
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

it('runs a turn and stores what the agent said', async () => {
  const t = await start('think hm\nrun ls\nAll done.');
  await until(t.id, 'idle');
  const list = await items(t.id);
  expect(lines(list)).toEqual([
    'user:think hm\nrun ls\nAll done.',
    'reasoning:hm',
    'tool:Bash',
    'text:All done.',
  ]);
  expect(list.every((i) => i.state === 'done')).toBe(true);
  expect(await thread(t.id)).toMatchObject({
    title: 'think hm',
    unread: true,
    usage: { used: 40_000, total: 100_000 },
  });
});

it('queues messages for a working thread and runs them in order', async () => {
  const t = await start('wait 60\none');
  expect((await say(t.id, 'two')).delivery).toBe('queued');
  expect((await say(t.id, 'three')).delivery).toBe('queued');
  expect((await thread(t.id)).queued).toBe(2);
  await until(t.id, 'idle');
  const list = await items(t.id);
  expect(lines(list)).toEqual([
    'user:wait 60\none',
    'text:one',
    'user:two',
    'text:two',
    'user:three',
    'text:three',
  ]);
  expect(list.map((i) => i.turn)).toEqual([1, 1, 2, 2, 3, 3]);
  expect((await thread(t.id)).queued).toBe(0);
});

it('steers a running turn instead of starting another', async () => {
  const t = await start('wait 60\nend');
  await settle();
  expect((await say(t.id, 'left', 'steer')).delivery).toBe('steered');
  await until(t.id, 'idle');
  const list = await items(t.id);
  expect(lines(list)).toContain('text:Steered: left');
  expect(new Set(list.map((i) => i.turn))).toEqual(new Set([1]));
});

it('stops a turn, keeps the queue, and goes on with the next message', async () => {
  const t = await start('wait 5000');
  await settle();
  await say(t.id, 'queued');
  await call('POST', `threads/${t.id}/stop`);
  expect(await until(t.id, 'idle')).toMatchObject({ queued: 1, unread: false });
  await say(t.id, 'new');
  await settle();
  await until(t.id, 'idle');
  expect(lines(await items(t.id)).slice(1)).toEqual([
    'user:queued',
    'text:queued',
    'user:new',
    'text:new',
  ]);
});

it('waits for an approval and passes the answer on', async () => {
  const t = await start('run rm\nafter', { permission: 'ask' });
  expect((await until(t.id, 'needs_you')).statusReason).toBe('Run a command');
  const request = (await items(t.id)).find(
    (i) => i.content.kind === 'approval'
  )!;
  const answer = { kind: 'approval', approved: false };
  await call('POST', `threads/${t.id}/requests/${request.id}`, answer);
  await until(t.id, 'idle');
  const list = await items(t.id);
  expect(list.find((i) => i.content.kind === 'tool')!.content).toMatchObject({
    isError: true,
    output: 'Declined.',
  });
  await expect(
    call('POST', `threads/${t.id}/requests/${request.id}`, answer)
  ).rejects.toThrow('already answered');
});

it('asks a question and passes the choice on', async () => {
  const t = await start('ask Drink?');
  await until(t.id, 'needs_you');
  const request = (await items(t.id)).find(
    (i) => i.content.kind === 'question'
  )!;
  await call('POST', `threads/${t.id}/requests/${request.id}`, {
    kind: 'question',
    answers: { 'Drink?': 'Tea' },
  });
  await until(t.id, 'idle');
  expect(lines(await items(t.id)).at(-1)).toBe('text:You chose Tea.');
});

it('marks a failed turn with the reason and accepts the next message', async () => {
  const t = await start('fail No luck');
  expect((await until(t.id, 'failed')).statusReason).toBe('No luck');
  await say(t.id, 'again');
  await until(t.id, 'idle');
  const broken = await start('x', { model: 'broken' });
  expect((await until(broken.id, 'failed')).statusReason).toContain(
    'could not start'
  );
});

it('marks working threads as failed after a restart and re-runs nothing', async () => {
  const t = await start('wait 5000', { permission: 'ask' });
  const asking = await start('run x', { permission: 'ask' });
  await until(asking.id, 'needs_you');
  await say(t.id, 'queued');
  const sessionId = fake.opened.length && (await items(t.id)).length;
  expect(sessionId).toBe(2);
  await service.close();
  await boot();
  for (const id of [t.id, asking.id])
    expect(await thread(id)).toMatchObject({
      status: 'failed',
      statusReason: RESTARTED,
    });
  expect(
    (await items(asking.id)).filter((i) => i.state === 'open')
  ).toHaveLength(0);
  expect(fake.opened).toHaveLength(0);
  await say(t.id, 'next');
  await settle();
  await until(t.id, 'idle');
  // The conversation goes on with the agent's own session.
  expect(fake.opened[0]!.sessionId).toMatch(/^fake-/);
  expect(lines(await items(t.id)).slice(-4)).toEqual([
    'user:queued',
    'text:queued',
    'user:next',
    'text:next',
  ]);
});

it('never wakes an archived thread', async () => {
  const t = await start('hi');
  await until(t.id, 'idle');
  await call('PATCH', `threads/${t.id}`, { archived: true, unread: false });
  expect((await say(t.id, 'psst')).delivery).toBe('queued');
  await settle();
  expect(await thread(t.id)).toMatchObject({ status: 'idle', unread: true });
});

it('opens a new agent session after the model changed', async () => {
  const t = await start('hi');
  await until(t.id, 'idle');
  await call('PATCH', `threads/${t.id}`, { model: 'large' });
  await say(t.id, 'hi');
  await settle();
  expect(fake.opened.map((c) => c.model)).toEqual([null, 'large']);
  expect(fake.opened[1]!.sessionId).not.toBeNull();
});

it('closes idle agent sessions', async () => {
  await service.close();
  await boot(20);
  const t = await start('hi');
  await until(t.id, 'idle');
  await settle(80);
  await say(t.id, 'hi');
  await settle();
  expect(fake.opened).toHaveLength(2);
});

it('renames, pins and deletes', async () => {
  const t = await start('hi', { folder: null });
  await until(t.id, 'idle');
  expect(statSync(t.folder).isDirectory()).toBe(true);
  expect(
    await call('PATCH', `threads/${t.id}`, { title: 'New', pinned: true })
  ).toMatchObject({ title: 'New', pinned: true });
  await call('DELETE', `threads/${t.id}`);
  expect(statSync(t.folder, { throwIfNoEntry: false })).toBeUndefined();
  expect((await call<ThreadList>('GET', 'threads')).threads).toEqual([]);
  await expect(thread(t.id)).rejects.toThrow('no thread');
});

it('refuses a folder that does not exist', () =>
  expect(start('hi', { folder: '/nope' })).rejects.toThrow('no folder /nope'));

it('keeps uploaded images and refuses other files', async () => {
  const upload = (type: string) =>
    raw('files', {
      method: 'POST',
      body: 'bytes',
      headers: { 'content-type': type, 'x-file-name': 'p%20q.png' },
    });
  const file = (await (await upload('image/png')).json()) as { id: string };
  const t = await start('look', {
    message: { text: 'look', attachments: [file.id] },
  });
  await until(t.id, 'idle');
  expect(lines(await items(t.id))).toContain('text:I see 1 image(s).');
  expect(await (await raw(`files/${file.id}`)).text()).toBe('bytes');
  expect((await upload('text/html')).status).toBe(400);
});

it('rejects every call without a valid token', async () => {
  for (const [method, path] of [
    ['GET', 'machine'],
    ['GET', 'threads'],
    ['POST', 'threads'],
    ['POST', 'files'],
    ['DELETE', 'threads/t_x'],
  ])
    for (const bearer of ['', 'wrong'])
      expect((await raw(path!, { method }, bearer)).status).toBe(401);
  const socket = new WebSocket(`ws://127.0.0.1:${service.port}/api/v1/events`, [
    'agent-kit',
    'token.wrong',
  ]);
  const error = await new Promise<Error>((r) => socket.once('error', r));
  expect(error.message).toContain('401');
  expect(statSync(tokenFile(home)).mode & 0o777).toBe(0o600);
  expect(statSync(home).mode & 0o777).toBe(0o700);
});

it('streams live and replays what a client missed', async () => {
  const a = await connect();
  const t = await start('one two three');
  await until(t.id, 'idle');
  await settle();
  expect(a.events[0]).toMatchObject({ type: 'hello', protocol: 1 });
  const text = a.events
    .filter((e) => e.type === 'delta')
    .map((e) => e.text)
    .join('');
  expect(text).toBe('one two three');
  const seen = Math.max(...a.events.map((e) => ('seq' in e ? e.seq : 0)));
  a.socket.close();

  const gone = await start('bye');
  await until(gone.id, 'idle');
  await call('DELETE', `threads/${gone.id}`);
  await say(t.id, 'missed');
  await settle();
  const b = await connect(seen);
  await settle();
  const replayed = b.events.filter((e) => e.type === 'item');
  expect(lines(replayed.map((e) => e.item))).toEqual([
    'user:missed',
    'text:missed',
  ]);
  expect(b.events.some((e) => e.type === 'thread_deleted')).toBe(true);
  const numbers = b.events.slice(1).flatMap((e) => ('seq' in e ? e.seq : []));
  expect(numbers).toEqual([...numbers].sort((x, y) => x - y));
  b.socket.close();
});

it('shortens the first line into a title', () => {
  expect(titleFrom('\n  Fix it \nmore')).toBe('Fix it');
  expect(titleFrom('word '.repeat(30))).toMatch(/^(word ){11}word…$/);
  expect(titleFrom('')).toBe('New thread');
});
