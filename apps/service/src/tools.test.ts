import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { Thread, ThreadList } from '@agent-kit/protocol';
import {
  boot,
  call,
  fake,
  home,
  items,
  lines,
  raw,
  say,
  service,
  settle,
  start,
  thread,
  until,
} from './harness.ts';

const list = async () => (await call<ThreadList>('GET', 'threads')).threads;
const childrenOf = async (id: string) =>
  (await list())
    .filter((t) => t.parent === id)
    .sort((a, b) => a.createdAt - b.createdAt);

/** One MCP message with the token of a thread's open session. */
const mcp = async (id: string, method: string, params?: unknown) => {
  const { url, token } = fake.opened.findLast((c) => c.threadId === id)!.tools!;
  const res = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!res.ok) throw new Error(String(res.status));
  return ((await res.json()) as { result: Record<string, unknown> }).result;
};
const tool = async (id: string, name: string, args: object = {}) => {
  const result = await mcp(id, 'tools/call', { name, arguments: args });
  const [{ text }] = result.content as [{ text: string }];
  return result.isError ? `error: ${text}` : text;
};
/** An idle thread whose session is open. */
const idle = async (extra: Parameters<typeof start>[1] = {}) => {
  const t = await start('hi', extra);
  return until(t.id, 'idle');
};
/** Waits until no thread works and no message can still start a turn. */
const quiet = async () => {
  for (let calm = 0, i = 0; calm < 3 && i < 400; i++) {
    await settle(10);
    const busy = (await list()).some((t) => t.status === 'working');
    calm = busy ? 0 : calm + 1;
  }
};
const reports = async (id: string) =>
  (await items(id)).flatMap(({ content: c }) =>
    c.kind === 'user' && c.from.kind === 'report'
      ? [`${c.from.title} ${c.from.outcome}: ${c.text}`]
      : []
  );

it('describes the tools', async () => {
  const me = await idle();
  expect(await mcp(me.id, 'initialize', {})).toMatchObject({
    serverInfo: { name: 'agent-kit' },
  });
  const { tools } = await mcp(me.id, 'tools/list');
  expect((tools as { name: string }[]).map((t) => t.name)).toEqual([
    'thread_start',
    'thread_send',
    'thread_read',
    'thread_list',
    'thread_stop',
  ]);
});

it('starts a child like its parent and reports every time it stops', async () => {
  const me = await idle({ model: 'small', effort: 'high', permission: 'auto' });
  const text = await tool(me.id, 'thread_start', {
    title: 'Helper',
    message: 'First result.',
  });
  const [child] = await childrenOf(me.id);
  expect(text).toContain(`Started test/${child!.id}.`);
  expect(child).toMatchObject({
    title: 'Helper',
    model: 'small',
    effort: 'high',
    permission: 'auto',
    folder: me.folder,
  });
  await quiet();
  expect(await reports(me.id)).toEqual([
    expect.stringMatching(/^Helper completed: .*First result\.$/s),
  ]);
  // The parent was woken and read it.
  expect(lines(await items(me.id)).join()).toContain(
    `[Agent Kit] Thread "Helper" (test/${child!.id}) finished.`
  );
  expect(lines(await items(child!.id)).join()).toContain(
    'It gets your final reply by itself'
  );
  await tool(me.id, 'thread_send', {
    thread: `test/${child!.id}`,
    message: 'More.',
  });
  await quiet();
  expect(await reports(me.id)).toHaveLength(2);
  expect(await thread(child!.id)).toMatchObject({ unread: false });
});

it('reports failures, and starts that were not possible', async () => {
  const me = await idle();
  expect(
    await tool(me.id, 'thread_start', { message: 'hi', folder: 'nope' })
  ).toBe(`error: There is no folder ${join(home, 'nope')} on test.`);
  expect(
    await tool(me.id, 'thread_start', { message: 'hi', model: 'huge' })
  ).toContain('It has: small, large.');
  expect(
    await tool(me.id, 'thread_start', { message: 'hi', agent: 'codex' })
  ).toBe('error: codex is not available on test.');
  await tool(me.id, 'thread_start', { title: 'Bad', message: 'fail No luck' });
  await quiet();
  expect(await reports(me.id)).toEqual(['Bad failed: No luck']);
});

it('reports a stop by a person, but not by the parent', async () => {
  const me = await idle();
  for (const title of ['A', 'B'])
    await tool(me.id, 'thread_start', { title, message: 'wait 60000' });
  const [a, b] = await childrenOf(me.id);
  expect(await tool(me.id, 'thread_stop', { thread: a!.id })).toBe(
    'Stopped "A".'
  );
  await call('POST', `threads/${b!.id}/stop`);
  await settle();
  expect(await reports(me.id)).toEqual([
    expect.stringMatching(/^B interrupted/),
  ]);
});

it('stops a thread with everything it started', async () => {
  const me = await idle();
  await tool(me.id, 'thread_start', { message: 'wait 60000' });
  const [child] = await childrenOf(me.id);
  await settle();
  await tool(child!.id, 'thread_start', { message: 'wait 60000' });
  await say(me.id, 'wait 60000');
  await settle();
  await call('POST', `threads/${me.id}/stop`, { children: true });
  await settle();
  expect((await list()).map((t) => t.status)).toEqual(['idle', 'idle', 'idle']);
  expect(await reports(me.id)).toEqual([]);
});

it('tells the parent about children a restart interrupted', async () => {
  const me = await idle();
  await tool(me.id, 'thread_start', { title: 'A', message: 'wait 60000' });
  await tool(me.id, 'thread_start', { title: 'B', message: 'background' });
  // The scripted agent says one word at a time, so this takes a while.
  await expect.poll(() => reports(me.id)).toHaveLength(1);
  await service.close();
  await boot();
  await settle();
  expect(await reports(me.id)).toEqual([
    expect.stringMatching(/^B completed/),
    'A failed: The service restarted during this turn.',
    'B failed: The service restarted during this turn.',
  ]);
});

it('does not wake an archived parent', async () => {
  const me = await idle();
  await tool(me.id, 'thread_start', { message: 'wait 50' });
  await call('PATCH', `threads/${me.id}`, { archived: true });
  await settle(100);
  const [child] = await childrenOf(me.id);
  expect(child!.status).toBe('idle');
  expect(await reports(me.id)).toEqual([]);
});

it('never gives a child more permission than its parent', async () => {
  const me = await idle({ permission: 'ask' });
  expect(
    await tool(me.id, 'thread_start', { message: 'hi', permission: 'full' })
  ).toContain('Its permission is "ask", not "full".');
  expect((await childrenOf(me.id))[0]!.permission).toBe('ask');
});

it('warns about two threads at work in one folder', async () => {
  const me = await idle();
  const first = { title: 'A', message: 'wait 60000' };
  expect(await tool(me.id, 'thread_start', first)).not.toContain('Warning');
  expect(await tool(me.id, 'thread_start', { message: 'hi' })).toContain(
    'Warning: "A"'
  );
  const own = join(home, 'own');
  mkdirSync(own);
  expect(
    await tool(me.id, 'thread_start', { message: 'hi', folder: own })
  ).not.toContain('Warning');
  const [, second] = await childrenOf(me.id);
  expect(lines(await items(second!.id))[0]).toBe(
    'notice:“A” is also working in this folder.'
  );
});

it('gives the answer to whoever asked', async () => {
  const me = await idle();
  await tool(me.id, 'thread_start', {
    title: 'Reviewer',
    instructions: 'Be strict.',
    message: 'hi',
  });
  await quiet();
  const [reviewer] = await childrenOf(me.id);
  expect(reviewer).toMatchObject({ title: 'Reviewer', pinned: false });

  const other = await idle();
  await tool(other.id, 'thread_send', {
    thread: `@test/${reviewer!.id}`,
    message: 'wait 40\nLooks good.',
  });
  // Waits in the queue, for someone else.
  await tool(me.id, 'thread_send', { thread: reviewer!.id, message: 'Mine.' });
  await quiet();
  const session = fake.opened.find((o) => o.threadId === reviewer!.id);
  expect(session!.instructions).toBe('Be strict.');
  expect(await reports(other.id)).toEqual([
    expect.stringMatching(/^Reviewer completed: .*Looks good\.$/s),
  ]);
  expect(await reports(me.id)).toEqual([
    expect.stringMatching(/^Reviewer completed: /),
    expect.stringMatching(/^Reviewer completed: .*Mine\.$/s),
  ]);
  // Only a reference finds a thread, not its title.
  expect(
    await tool(me.id, 'thread_send', { thread: 'Reviewer', message: 'x' })
  ).toContain('There is no thread "Reviewer"');
});

it('tells whoever asked again when the helpers are done', async () => {
  const me = await idle();
  const lead = await idle();
  await tool(me.id, 'thread_send', {
    thread: lead.id,
    message: 'call thread_start {"message":"wait 60"}',
  });
  await quiet();
  expect((await childrenOf(lead.id)).length).toBe(1);
  expect(await reports(me.id)).toHaveLength(2);
});

it('lets two threads that write to each other come to an end', async () => {
  const me = await idle();
  await tool(me.id, 'thread_start', { title: 'Child', message: 'hi' });
  await quiet();
  const [child] = await childrenOf(me.id);
  const other = await idle();
  await tool(child!.id, 'thread_send', { thread: me.id, message: 'fyi' });
  await tool(me.id, 'thread_send', { thread: other.id, message: 'hi' });
  await tool(other.id, 'thread_send', { thread: me.id, message: 'hi' });
  await quiet();
  expect((await list()).every((t) => !t.paused && !t.queued)).toBe(true);
  expect((await items(me.id)).length).toBeLessThan(40);
});

it('reads and lists threads', async () => {
  const me = await idle({ title: 'Me' });
  const other = await idle({ title: 'Other' });
  await say(other.id, 'run ls\nDone.');
  await settle();
  const text = await tool(me.id, 'thread_read', { thread: other.id });
  expect(text).toContain(`test/${other.id} · "Other" · fake · idle`);
  expect(text).toContain('A person:\nrun ls\nDone.');
  expect(text).toContain('The agent:\nDone.');
  expect(
    await tool(me.id, 'thread_read', { thread: other.id, messages: 1 })
  ).toContain('Showing the last 1 of 4 messages.');
  expect(await tool(me.id, 'thread_list')).toContain('"Me" · fake · idle');
  expect(await tool(me.id, 'thread_list', { children: true })).toBe(
    'There are none.'
  );
  expect(await tool(me.id, 'thread_read', { thread: 'nobody' })).toContain(
    'error: There is no thread "nobody" on test.'
  );
  expect(await tool(me.id, 'thread_read', {})).toContain('error:');
});

it('keeps session tokens and app tokens apart', async () => {
  const me = await idle();
  const { url, token } = fake.opened[0]!.tools!;
  expect((await raw('threads', {}, token)).status).toBe(401);
  const post = (bearer: string) =>
    fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${bearer}` },
      body: '{"id":1,"method":"ping"}',
    });
  expect((await post('wrong')).status).toBe(401);
  expect((await post(token)).status).toBe(200);
  // A new session gets a new token, and the old one ends.
  await call('PATCH', `threads/${me.id}`, { model: 'large' });
  await say(me.id, 'hi');
  await settle();
  expect((await post(token)).status).toBe(401);
  await call('DELETE', `threads/${me.id}`);
  expect((await post(fake.opened.at(-1)!.tools!.token)).status).toBe(401);
});

it('pauses a tree that runs on without a person', async () => {
  await call('PATCH', 'machine', { maxTurnsAlone: 3 });
  const me = await idle({ title: 'Top' });
  // Each report makes the parent start the next child.
  const line = 'call thread_start {"message":"hi"}';
  const turns = async () => (await list()).filter((t) => t.parent).length;
  for (let i = 0; i < 4; i++)
    await tool(me.id, 'thread_start', { message: line });
  await quiet();
  const top = await thread(me.id);
  expect(top).toMatchObject({ paused: true, status: 'needs_you' });
  expect(top.statusReason).toContain('without you');
  const before = await turns();
  expect((await list()).some((t) => t.queued > 0)).toBe(true);
  await call('PATCH', 'machine', { maxTurnsAlone: 0 });
  await quiet();
  expect(await turns()).toBe(before);
  await call('POST', `threads/${me.id}/continue`);
  await quiet();
  const after: Thread[] = await list();
  expect(after.every((t) => t.queued === 0 && !t.paused)).toBe(true);
  expect(await thread(me.id)).toMatchObject({ status: 'idle' });
});
