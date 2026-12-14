import { expect, it } from 'vitest';
import type { Item } from '@agent-kit/protocol';
import {
  boot,
  call,
  fake,
  items,
  lines,
  say,
  service,
  settle,
  start,
  thread,
  until,
} from './harness.ts';

// What a person can do with a message that waits.

const waiting = async (id: string) =>
  (await items(id)).filter((i) => i.state === 'queued');
const textOf = ({ content }: Item) => ('text' in content ? content.text : '');
const find = async (id: string, text: string) => {
  const item = (await waiting(id)).find((i) => textOf(i) === text);
  if (!item) throw new Error(`“${text}” does not wait.`);
  return `threads/${id}/queue/${item.id}`;
};
const now = async (id: string, text: string) =>
  (await call<{ delivery: string }>('POST', await find(id, text))).delivery;
const remove = async (id: string, text: string) =>
  call<Item>('DELETE', await find(id, text));
const said = async (id: string) =>
  lines(await items(id)).filter((line) => line.startsWith('text:'));
const others = {
  thread: { kind: 'thread', ref: 'test/t_other', title: 'Other' },
  outside: { kind: 'outside', title: 'A script' },
  restart: { kind: 'restart', own: false },
} as const;
const schedule = { kind: 'schedule', id: 's_1' } as const;

const stopped = async (...texts: string[]) => {
  const t = await start('wait 5000');
  await settle();
  for (const text of texts) await say(t.id, text);
  await call('POST', `threads/${t.id}/stop`);
  await until(t.id, 'idle');
  return t.id;
};

it('gives a waiting message of the person to the running turn', async () => {
  const { id } = await start('wait 150\nend');
  await settle();
  await say(id, 'one');
  await say(id, 'two');
  expect(await now(id, 'two')).toBe('steered');
  expect(await thread(id)).toMatchObject({ queued: 1, status: 'working' });
  await until(id, 'idle');
  expect(await said(id)).toEqual(['text:Steered: two', 'text:end', 'text:one']);
  const two = (await items(id)).find((i) => textOf(i) === 'two')!;
  expect(two).toMatchObject({ turn: 1, state: 'done' });
  expect(two.content).toMatchObject({ steered: true });
});

it('starts the message that is wanted, and the others follow', async () => {
  const id = await stopped('one', 'two', 'three');
  expect(await now(id, 'two')).toBe('started');
  await until(id, 'idle');
  expect(await said(id)).toEqual(['text:two', 'text:one', 'text:three']);
});

it('removes a message and gives it back as it was', async () => {
  const id = await stopped('one', 'two');
  const path = await find(id, 'one');
  expect(await call('DELETE', path)).toMatchObject({
    state: 'queued',
    content: { text: 'one', attachments: [] },
  });
  await expect(call('DELETE', path)).rejects.toThrow('already sent');
  await expect(call('POST', path)).rejects.toThrow('already sent');
  expect((await thread(id)).queued).toBe(1);
  // Also after a restart it stays away, and the rest keeps its place.
  await service.close();
  await boot();
  expect((await waiting(id)).map(textOf)).toEqual(['two']);
  await say(id, 'three');
  await settle();
  await until(id, 'idle');
  expect(await said(id)).toEqual(['text:two', 'text:three']);
  expect(
    (await call<{ found: unknown[] }>('GET', 'search?q=one')).found
  ).toEqual([]);
});

it('says when the message was sent already', async () => {
  const { id } = await start('wait 60\nend');
  await say(id, 'one');
  const path = await find(id, 'one');
  await settle();
  await until(id, 'idle');
  await expect(call('DELETE', path)).rejects.toThrow('already sent');
});

it('lets a scheduled message go, but not into a running turn', async () => {
  const { id } = await start('wait 5000');
  await settle();
  await service.threads.send(id, { text: 'look' }, schedule);
  await service.threads.send(id, { text: 'again' }, schedule);
  await expect(now(id, 'look')).rejects.toThrow('Only your own');
  expect(await remove(id, 'again')).toMatchObject({
    content: { text: 'again' },
  });
  await call('POST', `threads/${id}/stop`);
  await until(id, 'idle');
  expect(await now(id, 'look')).toBe('started');
});

it('keeps what others wrote, and starts it when nothing runs', async () => {
  for (const from of Object.values(others)) {
    const { id } = await start('wait 5000');
    await settle();
    await service.threads.send(id, { text: 'hello' }, from);
    await expect(now(id, 'hello')).rejects.toThrow('Only your own');
    await expect(remove(id, 'hello')).rejects.toThrow('Only your own');
    await call('POST', `threads/${id}/stop`);
    await until(id, 'idle');
    await expect(remove(id, 'hello')).rejects.toThrow('Only your own');
    expect(await now(id, 'hello')).toBe('started');
  }
});

it('sends a message once when the turn ends meanwhile', async () => {
  const { id } = await start('wait 60\nend');
  await settle();
  await say(id, 'one');
  let take = () => {};
  fake.steers = () => new Promise((resolve) => (take = resolve));
  const sent = now(id, 'one');
  await until(id, 'idle');
  take();
  expect(await sent).toBe('steered');
  expect(await thread(id)).toMatchObject({ queued: 0, status: 'idle' });
  expect(await waiting(id)).toEqual([]);
  expect(
    lines(await items(id)).filter((line) => line === 'user:one')
  ).toHaveLength(1);
});

it('keeps the place of a message that the agent does not take', async () => {
  const { id } = await start('wait 200\nend');
  await settle();
  for (const text of ['one', 'two', 'three']) await say(id, text);
  fake.steers = () => Promise.reject(new Error('busy'));
  await expect(now(id, 'two')).rejects.toThrow('It still waits.');
  expect((await waiting(id)).map(textOf)).toEqual(['one', 'two', 'three']);
  await until(id, 'idle');
  expect(await said(id)).toEqual([
    'text:end',
    'text:one',
    'text:two',
    'text:three',
  ]);
});

it('starts a message whose turn ended before the agent took it', async () => {
  const { id } = await start('wait 60\nend');
  await settle();
  await say(id, 'one');
  let refuse = () => {};
  fake.steers = () => new Promise((_, no) => (refuse = () => no(new Error())));
  const sent = now(id, 'one');
  await until(id, 'idle');
  refuse();
  expect(await sent).toBe('started');
  await until(id, 'idle');
  expect(await said(id)).toEqual(['text:end', 'text:one']);
});

it('tells the parent when the last waiting message is removed', async () => {
  const parent = await start('hi');
  await until(parent.id, 'idle');
  const child = await service.threads.start(
    {
      agent: 'fake',
      permission: 'full',
      folder: null,
      message: { text: 'wait 80\nend' },
    },
    { kind: 'thread', ref: `test/${parent.id}`, title: 'hi' },
    parent.id
  );
  await say(child.id, 'one');
  await say(child.id, 'two');
  // What waits may not start, so the child is not at its end.
  await call('PATCH', 'providers/fake', { enabled: false });
  await until(child.id, 'idle');
  await expect(now(child.id, 'one')).rejects.toThrow('is turned off');
  const reports = async () =>
    (await items(parent.id)).filter(
      ({ content: c }) => c.kind === 'user' && c.from.kind === 'report'
    ).length;
  await remove(child.id, 'one');
  expect(await reports()).toBe(0);
  await remove(child.id, 'two');
  await settle();
  expect(await reports()).toBe(1);
  expect(await thread(child.id)).toMatchObject({ queued: 0 });
});
