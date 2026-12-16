import type {
  Feed,
  Item,
  Member,
  Project,
  SignIn,
  Thread,
} from '@agent-kit/protocol';
import { expect, it } from 'vitest';
import {
  boot,
  call,
  home,
  items,
  lines,
  say,
  service,
  settle,
  thread,
  until,
} from './harness.ts';

// One topic of an agent works at a time. The others wait, and the oldest
// waiting message of the agent starts when the turn ends (0.3 step 2).

const builder = (more: Partial<Member> = {}): Member => ({
  id: 'm_builder',
  name: 'Builder',
  role: 'Builds the parser.',
  machine: 'test',
  folder: home,
  agent: 'fake',
  model: null,
  effort: null,
  permission: 'full',
  ...more,
});
const put = (more: Partial<Member> = {}) =>
  call<Project>('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_builder',
    members: [builder(more)],
    updated: 1_000,
  });
const topic = (text: string) =>
  call<Thread>('POST', 'threads', {
    agent: 'fake',
    member: 'm_builder',
    message: { text },
  });
/** When each turn of a thread began. */
const turns = async (id: string) =>
  (await items(id)).flatMap((i) =>
    i.content.kind === 'turn' ? i.createdAt : []
  );
const said = async (id: string) =>
  lines(await items(id)).filter((l) => l.startsWith('text:'));
const waiting = async (id: string) =>
  (await items(id)).filter((i: Item) => i.state === 'queued');

it('lets one topic work, and starts the next one when its turn ends', async () => {
  await put();
  const a = await topic('wait 200\na done');
  const b = await topic('b done');
  expect(a.status).toBe('working');
  expect(b).toMatchObject({ status: 'idle', queued: 1 });
  await until(a.id, 'idle');
  await until(b.id, 'idle');
  expect(await said(b.id)).toEqual(['text:b done']);
  const ended = (await items(a.id)).find((i) => i.content.kind === 'turn')!;
  expect(
    ended.content.kind === 'turn' && ended.content.endedAt
  ).toBeLessThanOrEqual((await turns(b.id))[0]!);
});

it('does not say that another topic of the agent works beside a waiting one', async () => {
  await put();
  const a = await topic('wait 1500\na done');
  const b = await topic('b done');
  await expect
    .poll(async () => (await said(b.id)).length, { timeout: 5_000 })
    .toBe(1);
  expect(lines(await items(b.id)).join('\n')).not.toContain(
    'also working in this folder'
  );
  expect(await said(a.id)).toHaveLength(1);
});

it('does not say that another agent of the project works in its folder', async () => {
  await call<Project>('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_builder',
    members: [builder(), builder({ id: 'm_checker', name: 'Checker' })],
    updated: 1_000,
  });
  const a = await topic('wait 1500\na done');
  const b = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    member: 'm_checker',
    message: { text: 'b done' },
  });
  await until(b.id, 'idle');
  expect((await thread(a.id)).status).toBe('working');
  expect(lines(await items(b.id)).join('\n')).not.toContain(
    'also working in this folder'
  );
  await until(a.id, 'idle');
});

it('still says that a thread of another project works in its folder', async () => {
  await put();
  const other = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    folder: home,
    title: 'Elsewhere',
    message: { text: 'wait 1500\nother done' },
  });
  await until(other.id, 'working');
  const b = await topic('b done');
  await until(b.id, 'idle');
  expect(lines(await items(b.id)).join('\n')).toContain(
    '“Elsewhere” was also working in this folder'
  );
  await until(other.id, 'idle');
});

it('starts waiting messages in the order they were written, over all topics', async () => {
  await put();
  const a = await topic('wait 200\nfirst');
  const b = await topic('second');
  await say(a.id, 'third');
  await say(b.id, 'fourth');
  await expect
    .poll(
      async () => (await thread(a.id)).queued + (await thread(b.id)).queued,
      {
        timeout: 5_000,
      }
    )
    .toBe(0);
  await until(a.id, 'idle');
  await until(b.id, 'idle');
  const order = [
    ...(await turns(a.id)).map((at, i) => [at, `a${i}`] as const),
    ...(await turns(b.id)).map((at, i) => [at, `b${i}`] as const),
  ]
    .sort((x, y) => x[0] - y[0])
    .map(([, name]) => name);
  // a0 first; then "second" (b0), "third" (a1), "fourth" (b1).
  expect(order).toEqual(['a0', 'b0', 'a1', 'b1']);
});

it('goes on with the next topic after a stop or a failure, and the queue of that topic stands', async () => {
  await put();
  const a = await topic('wait 60000');
  await say(a.id, 'after the stop');
  const b = await topic('b done');
  await call('POST', `threads/${a.id}/stop`);
  await until(b.id, 'idle');
  expect(await said(b.id)).toEqual(['text:b done']);
  await settle(100);
  expect((await thread(a.id)).queued).toBe(1);

  const c = await topic('wait 50\nfail It broke.');
  const d = await topic('d done');
  await until(c.id, 'failed');
  await until(d.id, 'idle');
  expect(await said(d.id)).toEqual(['text:d done']);
  // The stopped topic goes on with its next message.
  await say(a.id, 'go on');
  await until(a.id, 'idle');
  expect((await said(a.id)).slice(-2)).toEqual([
    'text:after the stop',
    'text:go on',
  ]);
});

it('holds the agent while a turn waits for an approval', async () => {
  await put({ permission: 'ask' });
  const a = await topic('run rm\nafter');
  await until(a.id, 'needs_you');
  const b = await topic('b done');
  await settle(100);
  expect((await thread(b.id)).queued).toBe(1);
  const request = (await items(a.id)).find(
    (i) => i.content.kind === 'approval'
  )!;
  await call('POST', `threads/${a.id}/requests/${request.id}`, {
    kind: 'approval',
    approved: false,
  });
  await until(a.id, 'idle');
  await until(b.id, 'idle');
  expect(await said(b.id)).toEqual(['text:b done']);
});

it('lets a person steer the topic that works; into another topic a message waits', async () => {
  await put();
  const a = await topic('wait 300\na done');
  const b = await topic('b first');
  expect((await say(a.id, 'look left', 'steer')).delivery).toBe('steered');
  expect((await say(b.id, 'b second', 'steer')).delivery).toBe('queued');
  const [first] = await waiting(b.id);
  const res = await call<{ delivery: string }>(
    'POST',
    `threads/${b.id}/queue/${first!.id}`
  ).catch((e: Error) => e.message);
  expect(res).toContain('The agent works on another topic.');
  await until(a.id, 'idle');
  await until(b.id, 'idle');
  await expect.poll(async () => (await said(b.id)).length).toBe(2);
});

it('starts one of two topics that come at the same moment', async () => {
  await put();
  const [a, b] = await Promise.all([
    topic('wait 100\na'),
    topic('wait 100\nb'),
  ]);
  expect([a.status, b.status].sort()).toEqual(['idle', 'working']);
  await until(a.id, 'idle');
  await until(b.id, 'idle');
  await expect
    .poll(async () => (await said(a.id)).length + (await said(b.id)).length)
    .toBe(2);
});

it('starts the waiting topic once after a restart of the service', async () => {
  await put();
  const a = await topic('wait 300\na done');
  const b = await topic('b done');
  await service.close();
  await boot();
  await until(b.id, 'idle');
  await expect
    .poll(async () => await said(b.id), { timeout: 5_000 })
    .toEqual(['text:b done']);
  await until(a.id, 'idle');
  expect((await turns(b.id)).length).toBe(1);
});

it('keeps messages to an agent whose program is off, and starts the oldest when it is on', async () => {
  await put();
  await call('PATCH', 'providers/fake', { enabled: false });
  const a = await topic('a done');
  const b = await topic('b done');
  expect(a).toMatchObject({ status: 'idle', queued: 1 });
  expect(b).toMatchObject({ status: 'idle', queued: 1 });
  await call('PATCH', 'providers/fake', { enabled: true });
  await until(a.id, 'idle');
  await expect.poll(async () => (await said(b.id)).length).toBe(1);
  expect((await turns(a.id))[0]).toBeLessThan((await turns(b.id))[0]!);
});

it('keeps messages to an agent whose program is signed out, and starts the oldest after the sign-in', async () => {
  await put();
  await call('DELETE', 'providers/fake/account');
  const a = await topic('a done');
  const b = await topic('b done');
  expect(a).toMatchObject({ status: 'idle', queued: 1 });
  expect(b).toMatchObject({ status: 'idle', queued: 1 });
  const open = await call<SignIn>('POST', 'providers/fake/signin');
  await call('POST', `providers/fake/signin/${open.id}`, { code: 'good#code' });
  await until(a.id, 'idle');
  await expect.poll(async () => (await said(b.id)).length).toBe(1);
  expect(await said(a.id)).toHaveLength(1);
  expect((await turns(a.id))[0]).toBeLessThan((await turns(b.id))[0]!);
});

it('gives the queue of the agent with its feed', async () => {
  await put();
  const a = await topic('wait 300\na done');
  const b = await topic('Second matter\nmore lines');
  await say(a.id, 'and then');
  const { queue } = await call<Feed>('GET', 'members/m_builder/feed');
  expect(queue).toEqual([
    expect.objectContaining({
      thread: b.id,
      topic: b.title,
      from: null,
      sender: 'person',
      text: 'Second matter',
    }),
    expect.objectContaining({ thread: a.id, text: 'and then' }),
  ]);
  await until(a.id, 'idle');
  await until(b.id, 'idle');
  await expect
    .poll(async () => (await call<Feed>('GET', 'members/m_builder/feed')).queue)
    .toEqual([]);
});
