import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  PROTOCOL_VERSION,
  type Diagnostics,
  type FindResult,
  type Item,
  type Machine,
  type Thread,
  type ThreadList,
} from '@agent-kit/protocol';
import { socketFile } from './system.ts';
import { titleFrom } from './common.ts';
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
import { middleCut, RESTARTED } from './threads.ts';

it('answers 400 to an address with a broken % sign', async () => {
  for (const path of ['threads/%E0%A4%A', 'threads/%', 'files/%zz/x']) {
    const res = await raw(path);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'The address has a broken % sign.',
    });
  }
});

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

it('keeps when the person last read a thread', async () => {
  const t = await start('one');
  await until(t.id, 'idle');
  expect((await thread(t.id)).readAt).toBeUndefined();
  const before = Date.now();
  await call('PATCH', `threads/${t.id}`, { unread: false });
  const read = await thread(t.id);
  expect(read.unread).toBe(false);
  expect(read.readAt).toBeGreaterThanOrEqual(before);
  // Read once more, it stays when it was first read.
  await call('PATCH', `threads/${t.id}`, { unread: false });
  expect((await thread(t.id)).readAt).toBe(read.readAt);
});

it('queues messages for a working thread and runs them in order', async () => {
  // Long enough for the next messages to come in, also on a busy computer.
  const t = await start('wait 500\none');
  expect((await say(t.id, 'two')).delivery).toBe('queued');
  expect((await say(t.id, 'three')).delivery).toBe('queued');
  expect((await thread(t.id)).queued).toBe(2);
  await until(t.id, 'idle');
  const list = await items(t.id);
  expect(lines(list)).toEqual([
    'user:wait 500\none',
    'text:one',
    'user:two',
    'text:two',
    'user:three',
    'text:three',
  ]);
  expect(list.map((i) => i.turn)).toEqual([1, 1, 1, 2, 2, 2, 3, 3, 3]);
  expect((await thread(t.id)).queued).toBe(0);
});

it('takes the same message and the same start only once', async () => {
  const body = { agent: 'fake', permission: 'full', folder: home, id: 'one' };
  const first = { ...body, message: { text: 'wait 100' } };
  const [t, again] = await Promise.all([
    call<Thread>('POST', 'threads', first),
    call<Thread>('POST', 'threads', first),
  ]);
  expect(again.id).toBe(t.id);
  expect((await call<ThreadList>('GET', 'threads')).threads).toHaveLength(1);
  const path = `threads/${t.id}/messages`;
  const message = { text: 'more', id: 'two' };
  await Promise.all([call('POST', path, message), call('POST', path, message)]);
  await until(t.id, 'idle');
  await call('POST', path, message);
  // What was refused did not arrive, so it can come again.
  const lost = { text: 'image', id: 'three', attachments: ['f_gone'] };
  await expect(call('POST', path, lost)).rejects.toThrow('no uploaded file');
  await call('POST', path, { text: 'image', id: 'three' });
  await until(t.id, 'idle');
  expect(
    lines(await items(t.id)).filter((line) => line.startsWith('user:'))
  ).toEqual(['user:wait 100', 'user:more', 'user:image']);
});

it('starts no thread when its message cannot be sent', async () => {
  await expect(
    start('look', { message: { text: 'look', attachments: ['f_gone'] } })
  ).rejects.toThrow('There is no uploaded file f_gone.');
  await expect(start(' ')).rejects.toThrow('The message is empty.');
  expect((await call<ThreadList>('GET', 'threads')).threads).toHaveLength(0);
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

it('queues a command that comes to steer, so that it runs as a command', async () => {
  const t = await start('wait 5000');
  await settle();
  expect((await say(t.id, '/compact', 'steer')).delivery).toBe('queued');
  expect(lines(await items(t.id))).not.toContain('text:Steered: /compact');
  await call('POST', `threads/${t.id}/stop`);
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
    'notice:You stopped this turn',
    'user:queued',
    'text:queued',
    'user:new',
    'text:new',
  ]);
});

it('marks where each turn began, how long it took and how it ended', async () => {
  const t = await start('wait 60\nfail no luck', { model: 'small' });
  await settle();
  const running = await thread(t.id);
  expect(running.startedAt).toBeGreaterThan(t.createdAt - 1);
  await until(t.id, 'failed');
  const [, turn] = await items(t.id);
  expect(turn).toMatchObject({
    state: 'done',
    content: { kind: 'turn', model: 'small', outcome: 'failed' },
  });
  const { content, createdAt } = turn!;
  expect(
    content.kind === 'turn' && content.endedAt! - createdAt
  ).toBeGreaterThan(50);
  expect((await thread(t.id)).startedAt).toBeNull();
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
  // One that the owner added, which is not checked.
  await call('PATCH', 'providers/fake', { ownModels: ['broken'] });
  const broken = await start('x', { model: 'broken' });
  expect((await until(broken.id, 'failed')).statusReason).toContain(
    'could not start'
  );
});

it('lets an interrupted thread go on once, and never runs its turn again', async () => {
  const t = await start('wait 60000', { permission: 'ask' });
  const asking = await start('run x', { permission: 'ask' });
  await until(asking.id, 'needs_you');
  await say(t.id, 'queued');
  await service.close();
  await boot();
  for (const id of [t.id, asking.id]) await until(id, 'idle');
  expect(
    (await items(asking.id)).filter((i) => i.state === 'open')
  ).toHaveLength(0);
  // The conversation goes on with the agent's own session.
  expect(fake.opened[0]!.sessionId).toMatch(/^fake-/);
  const list = await items(t.id);
  expect(lines(list)).toEqual([
    'user:wait 60000',
    `error:${RESTARTED}`,
    expect.stringMatching(/^user:The service restarted and interrupted you\./),
    expect.stringMatching(/^text:\[Agent Kit\] The service restarted/),
    'user:queued',
    'text:queued',
  ]);
  expect(list.find((i) => i.content.kind === 'turn')!.content).toMatchObject({
    outcome: 'failed',
  });
});

/** The next turn takes so long that a restart can interrupt it. */
const slowly = async () => {
  await service.close();
  await boot(undefined, false, undefined, 1_000);
};

it('waits for a person when the restart interrupts it again', async () => {
  const t = await start('wait 60000');
  await settle();
  await slowly();
  await until(t.id, 'working');
  await service.close();
  await boot();
  await settle();
  expect(await thread(t.id)).toMatchObject({
    status: 'failed',
    statusReason: RESTARTED,
    unread: true,
  });
  expect(fake.opened).toHaveLength(0);
  // A new message begins a new turn, which may go on once again.
  await say(t.id, 'wait 60000');
  await settle();
  await service.close();
  await boot();
  await until(t.id, 'idle');
  expect(
    lines(await items(t.id)).filter((l) => /^user:The s/.test(l))
  ).toHaveLength(2);
});

it('does not go on with what a person had stopped', async () => {
  const t = await start('wait 60000');
  await settle();
  // The agent does not react before the service ends.
  fake.deaf = true;
  await call('POST', `threads/${t.id}/stop`);
  expect(await thread(t.id)).toMatchObject({ status: 'working' });
  await service.close();
  await boot();
  await settle();
  expect(await thread(t.id)).toMatchObject({ status: 'idle' });
  expect(fake.opened).toHaveLength(0);
});

it('holds a lower permission while something runs in the background', async () => {
  const t = await start('background 60000');
  await until(t.id, 'idle');
  expect(await thread(t.id)).toMatchObject({
    permission: 'full',
    background: true,
  });
  await call('PATCH', `threads/${t.id}`, { permission: 'ask' });
  // It went on with the same session, and what runs there was not ended.
  expect(await thread(t.id)).toMatchObject({ background: true });
  await say(t.id, 'run touch new');
  await until(t.id, 'needs_you');
  expect(fake.opened).toHaveLength(1);
});

it('refuses a permission that cannot hold yet, and says what has to end', async () => {
  fake.fixed = true;
  const t = await start('background 60000');
  await until(t.id, 'idle');
  const change = (body: object) => call('PATCH', `threads/${t.id}`, body);
  // The same is no change, and a model may count later.
  await change({ permission: 'full' });
  await change({ model: 'large' });
  await expect(change({ permission: 'edits', title: 'New' })).rejects.toThrow(
    'Fake cannot change the permission now. This has to end first: “sleep 60000”.'
  );
  // Nothing was ended, and nothing was changed.
  expect(await thread(t.id)).toMatchObject({
    background: true,
    permission: 'full',
    title: 'background 60000',
  });
});

it('refuses a lower permission for a running turn that cannot take it', async () => {
  fake.fixed = true;
  const t = await start('wait 200');
  await settle();
  await expect(
    call('PATCH', `threads/${t.id}`, { permission: 'ask' })
  ).rejects.toThrow('This has to end first: the running turn.');
  await until(t.id, 'idle');
  await call('PATCH', `threads/${t.id}`, { permission: 'ask' });
  await say(t.id, 'run touch new');
  await until(t.id, 'needs_you');
  expect(fake.opened.map((o) => o.permission)).toEqual(['full', 'ask']);
});

it('takes more permission during a turn, for the next one', async () => {
  fake.fixed = true;
  const t = await start('wait 100', { permission: 'ask' });
  await settle();
  await call('PATCH', `threads/${t.id}`, { permission: 'edits' });
  // Less again, but not less than the turn has.
  await call('PATCH', `threads/${t.id}`, { permission: 'ask' });
  await call('PATCH', `threads/${t.id}`, { permission: 'full' });
  await until(t.id, 'idle');
  await say(t.id, 'run touch new');
  await until(t.id, 'idle');
  expect(fake.opened.map((o) => o.permission)).toEqual(['ask', 'full']);
});

it('gives a new effort to a session that its background work keeps open', async () => {
  const t = await start('background 60000');
  await until(t.id, 'idle');
  await call('PATCH', `threads/${t.id}`, { model: 'small', effort: 'high' });
  expect(fake.changes).toEqual([{ model: 'small', effort: 'high' }]);
});

/** Each tool call, with what became of it. */
const calls = async (id: string) =>
  (await items(id)).flatMap(({ state, content: c }) =>
    c.kind === 'tool'
      ? [
          `${c.parentCall ? 'in ' : ''}${c.name} ${c.isError ? 'failed' : state}`,
        ]
      : []
  );

it('counts background work from its real start, also when it is listed a turn later', async () => {
  const t = await start('late');
  await until(t.id, 'idle');
  await new Promise((r) => setTimeout(r, 50));
  await say(t.id, 'one');
  await until(t.id, 'idle');
  const [task] = (await thread(t.id)).tasks!;
  const bash = (await items(t.id)).find((i) => i.content.kind === 'tool')!;
  expect(task).toMatchObject({ kind: 'command', title: 'sleep 60' });
  expect(task!.startedAt).toBe(bash.createdAt);
});

it('keeps a helper in the background over later turns, with its real end', async () => {
  const t = await start('behind 400 Look around');
  await until(t.id, 'idle');
  const [task] = (await thread(t.id)).tasks!;
  expect(task).toMatchObject({ kind: 'helper', title: 'Look around' });
  const first = (await items(t.id)).find((i) => i.content.kind === 'tool')!;
  expect(task!.startedAt).toBe(first.createdAt);
  expect(await calls(t.id)).toEqual(['Agent open', 'in Read open']);
  for (const text of ['wait 60\none', 'wait 60\ntwo']) {
    await say(t.id, text);
    // Also while a turn runs. The status is only about a turn that has ended.
    expect(await thread(t.id)).toMatchObject({
      status: 'working',
      background: false,
      tasks: [task],
    });
    await until(t.id, 'idle');
    expect(await thread(t.id)).toMatchObject({ background: true });
    expect(await calls(t.id)).toEqual(['Agent open', 'in Read open']);
  }
  await expect.poll(async () => (await thread(t.id)).tasks).toBeUndefined();
  expect(await thread(t.id)).toMatchObject({ background: false });
  expect(await calls(t.id)).toEqual(['Agent done', 'in Read done']);
  const list = await items(t.id);
  expect(list.filter((i) => i.state === 'open')).toEqual([]);
  expect(
    list.flatMap(({ content: c }) =>
      c.kind === 'text' && c.parentCall
        ? c.text
        : c.kind === 'tool' && c.parentCall
          ? c.output
          : []
    )
  ).toEqual(['I look around.', 'The notes.']);
});

it('says when a helper in the background failed, also during a turn', async () => {
  const t = await start('behind 50 fail Look around\nwait 300');
  await expect
    .poll(() => calls(t.id))
    .toEqual(['Agent failed', 'in Read done']);
  expect(await thread(t.id)).toMatchObject({ status: 'working' });
  await until(t.id, 'idle');
});

it('shows a command in the background also while a turn runs', async () => {
  const t = await start('background 60000');
  await until(t.id, 'idle');
  await say(t.id, 'wait 200');
  const { status, tasks } = await thread(t.id);
  expect(status).toBe('working');
  expect(tasks).toMatchObject([{ kind: 'command', title: 'sleep 60000' }]);
});

it('stops a turn, and not what runs in the background', async () => {
  const t = await start('behind 60000 Look around\nrun ls\nwait 60000', {
    permission: 'ask',
  });
  await until(t.id, 'needs_you');
  await call('POST', `threads/${t.id}/stop`);
  expect(await until(t.id, 'idle')).toMatchObject({ background: true });
  expect(await calls(t.id)).toEqual([
    'Agent open',
    'in Read open',
    'Bash cancelled',
  ]);
  // That has an order of its own.
  await call('POST', `threads/${t.id}/stop`, { background: true });
  const ended = await thread(t.id);
  expect(ended).toMatchObject({ background: false });
  expect(ended.tasks).toBeUndefined();
  expect(await calls(t.id)).toEqual([
    'Agent cancelled',
    'in Read cancelled',
    'Bash cancelled',
  ]);
});

it('asks for a helper in the background after the turn, and in the next one', async () => {
  const t = await start('behind 50 ask Look around');
  await expect
    .poll(() => thread(t.id))
    .toMatchObject({ status: 'needs_you', startedAt: null, background: true });
  await say(t.id, 'wait 300');
  expect(await thread(t.id)).toMatchObject({ status: 'needs_you' });
  await expect.poll(async () => (await thread(t.id)).startedAt).toBeNull();
  const open = (await items(t.id)).find((i) => i.content.kind === 'approval')!;
  expect(open.state).toBe('open');
  await call('POST', `threads/${t.id}/requests/${open.id}`, {
    kind: 'approval',
    approved: true,
  });
  expect(await thread(t.id)).toMatchObject({ status: 'idle' });
  await expect.poll(() => calls(t.id)).toEqual(['Agent done', 'in Read done']);
});

it('ends what ran in the background when the agent’s process ends', async () => {
  const t = await start('behind 60000 ask Look around');
  await until(t.id, 'needs_you');
  await say(t.id, 'crash');
  const { status, background, tasks } = await until(t.id, 'failed');
  expect({ status, background, tasks }).toEqual({
    status: 'failed',
    background: false,
  });
  const list = await items(t.id);
  expect(list.filter((i) => i.state === 'open')).toEqual([]);
  expect(await calls(t.id)).toEqual(['Agent cancelled', 'in Read cancelled']);
});

it('settles no thread that works, and one with background work', async () => {
  const t = await start('run ls', { permission: 'ask' });
  await until(t.id, 'needs_you');
  const settled = () => call('PATCH', `threads/${t.id}`, { archived: true });
  await expect(settled()).rejects.toThrow(
    '“run ls” waits for an answer. Stop it first.'
  );
  await call('POST', `threads/${t.id}/stop`);
  await until(t.id, 'idle');
  await say(t.id, 'wait 100\nbackground');
  await expect(settled()).rejects.toThrow('“run ls” works now. Stop it first.');
  await until(t.id, 'idle');
  await settled();
  const now = await thread(t.id);
  expect(now).toMatchObject({ archived: true, background: false });
  expect(now.tasks).toBeUndefined();
});

it('refuses what it does not know, with a reason', async () => {
  const t = await start('hi');
  await until(t.id, 'idle');
  const refused = async (path: string, body: object, method = 'POST') => {
    const res = await raw(path, { method, body: JSON.stringify(body) });
    expect(res.status).toBe(400);
    return ((await res.json()) as { error: string }).error;
  };
  const change = (body: object) => refused(`threads/${t.id}`, body, 'PATCH');
  expect(await change({ permission: 'root' })).toBe(
    '"permission" must be one of: ask, edits, auto, full.'
  );
  expect(await change({ model: 'huge' })).toBe(
    'Fake has no model "huge". It has: small, large.'
  );
  expect(await change({ model: 'large', effort: 'high' })).toBe(
    'Large has no effort setting.'
  );
  expect(await change({ effort: 'extreme' })).toBe(
    'Fake has no effort "extreme". It has: low, high.'
  );
  expect(await change({ title: 7 })).toBe('"title" must be a text.');
  expect(await change({ pinned: 'yes' })).toBe(
    '"pinned" must be true or false.'
  );
  expect(await thread(t.id)).toMatchObject({
    permission: 'full',
    model: null,
    effort: null,
    title: 'hi',
  });

  const message = { text: 'hi' };
  for (const [body, why] of [
    [{ message }, 'Choose an agent.'],
    [{ agent: 'fake', message, permission: 'root' }, '"permission" must be'],
    [{ agent: 'fake', message, model: 'huge' }, 'Fake has no model "huge"'],
    [{ agent: 'fake', message, folder: 3 }, '"folder" must be'],
    [{ agent: 'fake', message: 'hi' }, '"message" must be an object.'],
    [{ agent: 'fake', message: { text: 3 } }, '"text" must be a text.'],
  ] as const)
    expect(await refused('threads', body)).toContain(why);
  expect(
    await refused(`threads/${t.id}/messages`, { text: 'x', attachments: 'y' })
  ).toBe('"attachments" must be a list of texts.');
  expect((await call<ThreadList>('GET', 'threads')).threads).toHaveLength(1);
});

it('says what a restart ended when only background work ran, without a turn', async () => {
  const t = await start('background');
  await until(t.id, 'idle');
  await expect.poll(async () => (await thread(t.id)).tasks).toHaveLength(1);
  await service.close();
  await boot();
  await settle(100);
  expect(await thread(t.id)).toMatchObject({
    status: 'idle',
    statusReason: null,
    background: false,
  });
  // No turn for it, and nothing failed.
  expect(fake.opened).toHaveLength(0);
  const list = await items(t.id);
  expect(lines(list).slice(-1)).toEqual([
    'notice:The restart ended the background command “sleep forever”.',
  ]);
  expect(list.filter((i) => i.content.kind === 'error')).toEqual([]);
  expect(list.find((i) => i.content.kind === 'turn')!.content).toMatchObject({
    outcome: 'completed',
  });
  // The agent hears it with the next message, once.
  await say(t.id, 'hello');
  await until(t.id, 'idle');
  await say(t.id, 'again');
  await expect
    .poll(async () => lines(await items(t.id)).at(-1))
    .toBe('text:again');
  // The fake agent says back each line it gets.
  const said = lines(await items(t.id));
  const told =
    'text:While no turn ran, the service restarted. That ended what you had left running in the background: “sleep forever”. It does not run any more.';
  expect(said.filter((l) => l === told)).toHaveLength(1);
  expect(said.indexOf(told)).toBeGreaterThan(said.indexOf('user:hello'));
  expect(said.slice(-2)).toEqual(['user:again', 'text:again']);
});

it('keeps count of the turns without a person over a restart', async () => {
  await call('PATCH', 'machine', { maxTurnsAlone: 1 });
  const t = await start('wait 60000');
  await settle();
  await slowly();
  await until(t.id, 'working');
  await call('POST', `threads/${t.id}/stop`);
  await service.close();
  await boot();
  expect(
    JSON.parse(String(service.db.one('SELECT secret FROM threads')!.secret))
  ).toMatchObject({ alone: 1 });
});

it('brings a settled thread back with its next message', async () => {
  const t = await start('hi');
  await until(t.id, 'idle');
  await call('PATCH', `threads/${t.id}`, { pinned: true });
  await call('PATCH', `threads/${t.id}`, { archived: true });
  expect(await thread(t.id)).toMatchObject({ archived: true, pinned: false });
  expect((await say(t.id, 'psst')).delivery).toBe('started');
  expect(await until(t.id, 'idle')).toMatchObject({ archived: false });
  expect(lines(await items(t.id)).slice(-2)).toEqual([
    'user:psst',
    'text:psst',
  ]);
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

it('keeps the folder of a thread while another one works there', async () => {
  const t = await start('hi', { folder: null });
  await until(t.id, 'idle');
  const child = await start('hi', { folder: t.folder });
  await until(child.id, 'idle');
  const there = () => Boolean(statSync(t.folder, { throwIfNoEntry: false }));
  await call('DELETE', `threads/${t.id}`);
  expect(there()).toBe(true);
  await call('DELETE', `threads/${child.id}`);
  expect(there()).toBe(false);
});

it('refuses a folder that does not exist', () =>
  expect(start('hi', { folder: '/nope' })).rejects.toThrow('no folder /nope'));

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
  expect(statSync(socketFile(home)).mode & 0o777).toBe(0o600);
  expect(statSync(home).mode & 0o777).toBe(0o700);
});

it('answers on the socket only what the command and the app need', async () => {
  const t = await start('one');
  await until(t.id, 'idle');
  const ask = (method: string, path: string, body?: object) =>
    new Promise<{ status: number; value: Record<string, unknown> }>(
      (resolve, reject) => {
        const req = request(
          { socketPath: socketFile(home), method, path },
          (res) => {
            let text = '';
            res.on('data', (part) => (text += part));
            res.on('end', () =>
              resolve({
                status: res.statusCode!,
                value: JSON.parse(text) as Record<string, unknown>,
              })
            );
          }
        );
        req.on('error', reject).end(body && JSON.stringify(body));
      }
    );
  const api = '/api/v1';
  expect((await ask('GET', `${api}/token`)).value).toEqual({
    token: service.auth.localToken,
  });
  for (const path of ['machine', 'threads', 'devices'])
    expect((await ask('GET', `${api}/${path}`)).status).toBe(200);
  expect((await ask('POST', `${api}/pairing`)).value).toHaveProperty('code');
  const { id } = service.auth.addDevice('phone', 'app');
  expect((await ask('DELETE', `${api}/devices/${id}`)).status).toBe(200);

  const before = await thread(t.id);
  for (const [method, path, body] of [
    ['POST', `${api}/threads`, { agent: 'fake', permission: 'full' }],
    ['GET', `${api}/threads/${t.id}`],
    ['GET', `${api}/threads/${t.id}/items`],
    ['PATCH', `${api}/threads/${t.id}`, { permission: 'ask' }],
    ['POST', `${api}/threads/${t.id}/messages`, { text: 'two' }],
    ['DELETE', `${api}/threads/${t.id}`],
    ['PATCH', `${api}/machine`, { maxTurnsAlone: 0 }],
    ['GET', `${api}/folders`],
    ['GET', `${api}/threads/${t.id}/file?path=a`],
    ['GET', `${api}/search?q=one`],
    ['GET', `${api}/diagnostics`],
    ['GET', `${api}/log`],
    ['POST', `${api}/files`],
    ['POST', `${api}/pair`, { code: 'x' }],
    ['DELETE', `${api}/device`],
    ['GET', `${api}/nothing`],
    ['GET', `${api}//threads/${t.id}`],
    ['POST', '/mcp', {}],
    ['GET', '/'],
  ] as [string, string, object?][])
    expect(`${method} ${path} ${(await ask(method, path, body)).status}`).toBe(
      `${method} ${path} 403`
    );
  expect(await thread(t.id)).toEqual(before);
  expect((await call<ThreadList>('GET', 'threads')).threads).toHaveLength(1);
});

it('streams live and replays what a client missed', async () => {
  const a = await connect();
  const t = await start('one two three');
  await until(t.id, 'idle');
  await settle();
  expect(a.events[0]).toMatchObject({
    type: 'hello',
    protocol: PROTOCOL_VERSION,
  });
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

it('keeps threads that had a name, as ordinary ones', async () => {
  const at = Date.now() + 3_600_000;
  const before = async (title: string, name: string | null) => {
    const { id } = await start('hi', { title, instructions: 'Be strict.' });
    await until(id, 'idle');
    await call('PATCH', `threads/${id}`, { pinned: true });
    await call('POST', `threads/${id}/schedules`, {
      text: 'Look again',
      when: { kind: 'once', at },
    });
    return { name, thread: await thread(id), items: await items(id) };
  };
  const old = [
    await before('Check the parser', 'Žofie'),
    await before('zofie, the strict one', 'Žofie'),
    await before('Ordinary', null),
  ];
  await service.close();
  // As the version before wrote them.
  const db = new DatabaseSync(join(home, 'agent-kit.db'));
  for (const { name, thread } of old)
    db.prepare('UPDATE threads SET data = ? WHERE id = ?').run(
      JSON.stringify({ ...thread, name }),
      thread.id
    );
  db.exec('PRAGMA user_version = 2');
  db.close();

  await boot();
  const titles = ['Žofie', 'zofie, the strict one', 'Ordinary'];
  for (const [i, { thread: was, items: had }] of old.entries()) {
    expect(await thread(was.id)).toEqual({ ...was, title: titles[i] });
    expect(await items(was.id)).toEqual(had);
  }
  // Still the same conversation, with the same instructions.
  await say(old[0]!.thread.id, 'again');
  await until(old[0]!.thread.id, 'idle');
  expect(fake.opened.at(-1)!.instructions).toBe('Be strict.');
});

it('starts a thread for an older app that still gives it a name', async () => {
  const t = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    name: 'Reviewer',
    instructions: 'Be strict.',
  });
  expect(t).toMatchObject({ title: 'New thread', instructions: 'Be strict.' });
  expect(t).not.toHaveProperty('name');
});

it('packs a long answer for whoever can unpack it', async () => {
  const long = 'word'.repeat(20_000);
  const t = await start(long);
  await until(t.id, 'idle');
  const packed = await raw(`threads/${t.id}/items`, {
    headers: { 'accept-encoding': 'gzip' },
  });
  expect(packed.headers.get('content-encoding')).toBe('gzip');
  const { items: list } = (await packed.json()) as { items: unknown[] };
  expect(JSON.stringify(list)).toContain(long);
  // Short answers, and those who do not ask, get it plain.
  const plain = await raw(`threads/${t.id}/items`, {
    headers: { 'accept-encoding': 'identity' },
  });
  expect(plain.headers.get('content-encoding')).toBeNull();
  const short = await raw(`threads/${t.id}`, {
    headers: { 'accept-encoding': 'gzip' },
  });
  expect(short.headers.get('content-encoding')).toBeNull();
});

it('cuts the long texts of a tool until the step is asked for', async () => {
  const command = `echo ${'x'.repeat(3000)}`;
  const t = await start(`run ${command}\nDone.`);
  await until(t.id, 'idle');
  const { items: cut } = await call<{ items: Item[] }>(
    'GET',
    `threads/${t.id}/items?short`
  );
  const tool = cut.find((i) => i.content.kind === 'tool')!;
  expect(tool.content).toMatchObject({ short: true });
  const { input, output } = tool.content as { input: object; output?: string };
  expect(input).toEqual({ command: command.slice(0, 2000) });
  expect(output?.length ?? 0).toBeLessThanOrEqual(2000);
  // The rest stays as it is.
  expect(cut.find((i) => i.content.kind === 'user')!.content).toMatchObject({
    text: `run ${command}\nDone.`,
  });
  const whole = await call<Item>('GET', `threads/${t.id}/items/${tool.id}`);
  expect(whole.content).toMatchObject({ input: { command } });
  expect(whole.content).not.toHaveProperty('short');
  // Who does not ask gets all, as before.
  const all = await items(t.id);
  expect(all.find((i) => i.id === tool.id)!.content).toMatchObject({
    input: { command },
  });
  await expect(call('GET', `threads/${t.id}/items/i_none`)).rejects.toThrow(
    'This step is not there.'
  );
});

it('sends a running command now and then, and its whole end at once', async () => {
  const { events, socket } = await connect();
  const t = await start('print 60 20');
  await until(t.id, 'idle');
  socket.close();
  const tool = events.flatMap((e) =>
    e.type === 'item' && e.item.content.kind === 'tool' ? [e.item] : []
  );
  // 60 pieces in about 1.2 s: a few saves, not sixty.
  expect(tool.length).toBeGreaterThan(1);
  expect(tool.length).toBeLessThan(8);
  const last = tool.at(-1)!;
  expect(last.state).toBe('done');
  expect(last.content).toMatchObject({
    output: Array.from({ length: 60 }, (_, i) => `line ${i + 1}\n`).join(''),
  });
});

it('keeps the beginning and the end of a very long result', () => {
  const cut = middleCut(`${'a'.repeat(60_000)}${'b'.repeat(60_000)}`);
  expect(cut).toBe(
    `${'a'.repeat(50_000)}\n… 20,000 characters left out …\n${'b'.repeat(50_000)}`
  );
  expect(middleCut('short')).toBe('short');
});

it('finds the places in a thread, also in commands', async () => {
  const t = await start('run grep trailing\nThe trailing comma is gone.');
  await until(t.id, 'idle');
  const found = await call<FindResult>(
    'GET',
    `threads/${t.id}/find?q=${encodeURIComponent('TRAILING')}`
  );
  // The message, the command (once, though in its input and output), the reply.
  expect(found.found.map((f) => f.in)).toEqual(['text', 'input', 'text']);
  expect(found.helpers).toBe(0);
});

const RESTARTED_AGENT =
  'notice:You restarted the agent. It starts again with your next message.';

it('restarts the agent of a thread that works, and goes on with the next message', async () => {
  const t = await start('wait 60000');
  await settle();
  await say(t.id, 'queued');
  const restarted = await call<Thread>('POST', `threads/${t.id}/restart`);
  expect(restarted).toMatchObject({ status: 'idle', queued: 1, unread: false });
  // Not also the notice of a stop.
  expect(lines(await items(t.id)).slice(1)).toEqual([
    RESTARTED_AGENT,
    'user:queued',
  ]);
  await say(t.id, 'new');
  await until(t.id, 'idle');
  expect(lines(await items(t.id)).slice(2)).toEqual([
    'user:queued',
    'text:queued',
    'user:new',
    'text:new',
  ]);
});

it('restarts an agent that waits for an answer, or runs something in the background', async () => {
  const asks = await start('run ls', { permission: 'ask' });
  await until(asks.id, 'needs_you');
  await call('POST', `threads/${asks.id}/restart`);
  expect(await thread(asks.id)).toMatchObject({ status: 'idle' });
  expect(lines(await items(asks.id))).toContain(RESTARTED_AGENT);

  const behind = await start('background\nStarted.');
  expect(await until(behind.id, 'idle')).toMatchObject({ background: true });
  await call('POST', `threads/${behind.id}/restart`);
  const ended = await thread(behind.id);
  expect(ended).toMatchObject({ background: false });
  expect(ended.tasks).toBeUndefined();

  // Twice in a row, and with nothing to end.
  await call('POST', `threads/${behind.id}/restart`);
  expect(
    lines(await items(behind.id)).filter((l) => l === RESTARTED_AGENT)
  ).toHaveLength(2);
});

it('says fast or not to each session, and only the person turns it on', async () => {
  const t = await start('speed', { fast: true, model: 'small' });
  await until(t.id, 'idle');
  expect(await thread(t.id)).toMatchObject({ fast: true });
  expect(fake.opened.map((o) => o.fast)).toEqual([true]);
  // Off counts from the next turn, with a session that is told so.
  await call('PATCH', `threads/${t.id}`, { fast: false });
  await say(t.id, 'speed');
  await until(t.id, 'idle');
  expect(fake.opened.map((o) => o.fast)).toEqual([true, false]);
  expect(lines(await items(t.id)).filter((l) => l.startsWith('text:'))).toEqual(
    ['text:Fast.', 'text:Normal speed.']
  );
  // Without the choice it is off, and said so.
  const other = await start('speed');
  await until(other.id, 'idle');
  expect((await thread(other.id)).fast).toBeUndefined();
  expect(fake.opened.at(-1)!.fast).toBe(false);
  await expect(
    call('PATCH', `threads/${t.id}`, { fast: 'yes' })
  ).rejects.toThrow('"fast" must be true or false.');
});

const withCodex = async () => {
  await service.close();
  await boot(undefined, true);
};
const notices = async (id: string) =>
  lines(await items(id)).filter((l) => l.startsWith('notice:'));

it('hands a thread to another agent and back, each with what it missed', async () => {
  await withCodex();
  const t = await start('one', { model: 'small', fast: true });
  await until(t.id, 'idle');
  await say(t.id, 'two');
  await until(t.id, 'idle');
  const own = fake.opened[0]!;

  const changed = await call<Thread>('PATCH', `threads/${t.id}`, {
    agent: 'codex',
  });
  expect(changed).toMatchObject({
    agent: 'codex',
    model: null,
    fast: false,
    usage: null,
    permission: 'full',
  });
  await say(t.id, 'three');
  await until(t.id, 'idle');
  expect(codex.opened[0]!.sessionId).toBeNull();
  const given = codex.sent[0]!;
  expect(given).toContain('Until now Fake worked in this thread');
  expect(given).toContain('The person:\none');
  expect(given).toContain('Fake, another agent:\ntwo');
  expect(given.endsWith('The new message:\n\nthree')).toBe(true);
  expect(lines(await items(t.id)).slice(4)).toEqual([
    "notice:Codex works here now. It got all messages, without Fake's thoughts and commands.",
    'user:three',
    'text:Read 4 earlier.',
    'text:three',
  ]);
  const turns = (await items(t.id)).flatMap((i) =>
    i.content.kind === 'turn' ? [i.content.agent] : []
  );
  expect(turns).toEqual(['fake', 'fake', 'codex']);

  // Back again: its own conversation, and only what it missed.
  await call('PATCH', `threads/${t.id}`, { agent: 'fake' });
  await say(t.id, 'four');
  await until(t.id, 'idle');
  expect(fake.opened.at(-1)!.sessionId).toBe(own.sessionId ?? 'fake-1');
  expect(fake.sent.at(-1)).toContain('While you were away, Codex worked');
  expect(fake.sent.at(-1)).not.toContain('two');
  expect((await notices(t.id)).at(-1)).toBe(
    'notice:Fake works here again. It got the 2 messages since then.'
  );

  // And there again: nothing is given twice.
  await call('PATCH', `threads/${t.id}`, { agent: 'codex' });
  await say(t.id, 'five');
  await until(t.id, 'idle');
  expect(codex.opened.at(-1)!.sessionId).toBe(
    codex.opened[0]!.sessionId ?? 'fake-1'
  );
  expect(codex.sent.at(-1)).toMatch(/four[^]*The new message:\n\nfive$/);
  expect(codex.sent.at(-1)).not.toContain('three');

  // Chosen and taken back before a message: as if nothing happened.
  await call('PATCH', `threads/${t.id}`, { agent: 'fake' });
  await call('PATCH', `threads/${t.id}`, { agent: 'codex' });
  const before = (await notices(t.id)).length;
  await say(t.id, 'six');
  await until(t.id, 'idle');
  expect(codex.sent.at(-1)).toBe('six');
  expect(await notices(t.id)).toHaveLength(before);
});

it('changes the agent only when nothing runs, and gives what was said once it starts', async () => {
  await withCodex();
  const busy = await start('wait 60000');
  await settle();
  await expect(
    call('PATCH', `threads/${busy.id}`, { agent: 'codex' })
  ).rejects.toThrow(
    'Fake works here now. Stop it first, then Codex can go on.'
  );
  await call('POST', `threads/${busy.id}/stop`);

  const behind = await start('background\nStarted.');
  await until(behind.id, 'idle');
  await expect(
    call('PATCH', `threads/${behind.id}`, { agent: 'codex' })
  ).rejects.toThrow(
    'Fake still runs something in the background. Wait for it, or choose Restart agent in the menu of the thread.'
  );
  expect((await thread(behind.id)).agent).toBe('fake');

  // A command goes alone, and a start that fails gives it again.
  const t = await start('one');
  await until(t.id, 'idle');
  await call('PATCH', 'providers/codex', { ownModels: ['broken'] });
  await call('PATCH', `threads/${t.id}`, { agent: 'codex', model: 'broken' });
  await say(t.id, 'two');
  await until(t.id, 'failed');
  await call('PATCH', `threads/${t.id}`, { model: null });
  await say(t.id, '/compact');
  await until(t.id, 'idle');
  expect(codex.sent.at(-1)).toBe('/compact');
  // The service restarts between choosing and sending.
  await withCodex();
  await say(t.id, 'three');
  await until(t.id, 'idle');
  expect(codex.sent.at(-1)).toMatch(
    /^\[Agent Kit\] Until now Fake[^]*The new message:\n\nthree$/
  );
  expect(
    (await notices(t.id)).filter((l) => l.includes('works here'))
  ).toHaveLength(1);
  codex.sent.length = 0;
  await say(t.id, 'four');
  await until(t.id, 'idle');
  expect(codex.sent).toEqual(['four']);
});

it('lets a small model write the title of a new thread, once and only for long first messages', async () => {
  const machine = await call<{ agents: { kind: string; titles?: boolean }[] }>(
    'GET',
    'machine'
  );
  expect(machine.agents[0]).toMatchObject({ kind: 'fake', titles: true });
  const long = 'sidebar jumps when a thread is renamed, please look at it';
  const titled = async (text: string, extra = {}) => {
    const t = await start(text, extra);
    await until(t.id, 'idle');
    await settle(80);
    return (await thread(t.id)).title;
  };
  // At first the first words.
  expect(await titled(long)).toBe(long);

  await call('PATCH', 'machine', {
    titleModel: { agent: 'fake', model: null },
  });
  expect(await titled(long)).toBe('Sidebar jumps when a');
  // Short, a command, or with a title: as it is.
  expect(await titled('fix the list please')).toBe('fix the list please');
  expect(await titled(`/compact ${long}`)).toBe(titleFrom(`/compact ${long}`));
  expect(await titled(long, { title: 'Mine' })).toBe('Mine');
  // It fails, or is too slow: the first words stay, and the log says it.
  const fails = `${long}, the title fails`;
  expect(await titled(fails)).toBe(titleFrom(fails));
  expect(log.at(-1)).toContain('No title by Fake');
  const slow = `${long}, the title is slow`;
  const t = await start(slow);
  // A person was faster.
  await call('PATCH', `threads/${t.id}`, { title: 'Named by me' });
  await settle(700);
  expect((await thread(t.id)).title).toBe('Named by me');

  await expect(
    call('PATCH', 'machine', { titleModel: { agent: 'codex', model: null } })
  ).rejects.toThrow('cannot write titles');
  await call('PATCH', 'machine', { titleModel: null });
  expect(await titled(long)).toBe(long);
});

it('keeps the person’s shortcuts, checks only their form, and lets the newest win', async () => {
  const settings = async () =>
    (await call<Machine>('GET', 'machine')).settings.shortcuts;
  expect(await settings()).toBeNull();
  await call('PATCH', 'machine', {
    shortcuts: { at: 10, keys: { usage: 'Cmd+9', stop: null } },
  });
  expect(await settings()).toEqual({
    at: 10,
    keys: { usage: 'CmdOrCtrl+9', stop: null },
  });
  // An older change from another app does not replace it.
  await call('PATCH', 'machine', { shortcuts: { at: 5, keys: {} } });
  expect((await settings())!.at).toBe(10);
  await expect(
    call('PATCH', 'machine', {
      shortcuts: { at: 11, keys: { usage: 'Hyper+9' } },
    })
  ).rejects.toThrow('are no keys');
  await expect(
    call('PATCH', 'machine', { shortcuts: { at: 11, keys: { 'A B': null } } })
  ).rejects.toThrow('no command');
});

it('reports only facts that may be passed on, and shows the log to the app', async () => {
  const folder = join(home, 'payroll-acme-merger');
  mkdirSync(folder, { recursive: true });
  const t = await start('Read the salaries of Jane Roe', {
    folder,
    title: 'Acme merger salaries',
  });
  await until(t.id, 'idle');
  const report = await call<Diagnostics>('GET', 'diagnostics');
  expect(report).toMatchObject({
    protocol: PROTOCOL_VERSION,
    threads: 1,
    working: 0,
    outbox: 0,
    endedUnexpectedly: null,
  });
  expect(report.events.map((e) => e.kind)).toContain('started');
  expect(report.memory.total).toBeGreaterThan(0);
  const text = JSON.stringify(report);
  for (const word of ['payroll', 'acme', 'merger', 'Jane', 'salaries', home])
    expect(text.toLowerCase()).not.toContain(word.toLowerCase());

  writeFileSync(join(home, 'service.log'), 'one\ntwo\nthree\n');
  expect(await call('GET', 'log?lines=2')).toEqual({ lines: ['two', 'three'] });
});
