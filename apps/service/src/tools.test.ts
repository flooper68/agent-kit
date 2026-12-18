import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type {
  Machine,
  Thread,
  ThreadList,
  ItemList,
} from '@agent-kit/protocol';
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
    'thread_unsend',
    'thread_schedule',
    'thread_unschedule',
    'thread_read',
    'thread_list',
    'thread_stop',
    'thread_settle',
    'show_visual',
    'port_forward',
    'port_unforward',
    'project_list',
    'project_create',
    'project_update',
    'agent_add',
    'agent_update',
    'summary_read',
    'thread_search',
    'project_history',
    'project_lately',
    'agent_feed',
    'app_shortcut',
    'thread_update',
    'service_update',
    'thread_context',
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

const restarts = async (id: string) =>
  (await items(id)).flatMap(({ content: c }) =>
    c.kind === 'user' && c.from.kind === 'restart' ? [c.text] : []
  );
const again = async () => {
  await service.close();
  await boot();
  await quiet();
};

it('reports one child that a restart interrupted', async () => {
  const me = await idle();
  await tool(me.id, 'thread_start', { title: 'A', message: 'wait 60000' });
  await again();
  expect(await reports(me.id)).toEqual([
    'A failed: The service restarted during this turn.',
  ]);
  expect(await restarts(me.id)).toEqual([]);
});

it('tells the parent in one message what a restart interrupted', async () => {
  const me = await idle();
  await tool(me.id, 'thread_start', { title: 'A', message: 'wait 60000' });
  await tool(me.id, 'thread_start', { title: 'B', message: 'wait 60000' });
  await again();
  expect(await reports(me.id)).toEqual([]);
  const [text, ...more] = await restarts(me.id);
  expect(more).toEqual([]);
  expect(text).toMatch(/^The service restarted\.\n/);
  expect(text).toMatch(/- @A \(test\/t_\w+\)\n- @B \(test\/t_\w+\)/);
});

it('wakes the top thread when only that was interrupted', async () => {
  const me = await idle();
  await tool(me.id, 'thread_start', { title: 'A', message: 'hi' });
  await quiet();
  await say(me.id, 'wait 60000');
  await settle();
  await again();
  expect(await restarts(me.id)).toEqual([
    expect.stringContaining('interrupted you'),
  ]);
  expect(await thread(me.id)).toMatchObject({ status: 'idle' });
});

it('lets a thread in the middle go on, and reports it when it stops', async () => {
  const me = await idle();
  await tool(me.id, 'thread_start', { title: 'Middle', message: 'hi' });
  await quiet();
  const [middle] = await childrenOf(me.id);
  await tool(middle!.id, 'thread_start', { title: 'C', message: 'wait 60000' });
  await say(middle!.id, 'wait 60000');
  await settle();
  const before = (await reports(me.id)).length;
  await again();
  const text = (await restarts(middle!.id)).join();
  expect(text).toContain('interrupted you');
  expect(text).toContain('this thread, which waits for you:\n- @C (');
  const { items } = await call<ItemList>('GET', `threads/${middle!.id}/items`);
  expect(items.map((i) => i.content)).toContainEqual(
    expect.objectContaining({ from: { kind: 'restart', own: true, others: 1 } })
  );
  const after = (await reports(me.id)).slice(before);
  expect(after).toEqual([expect.stringMatching(/^Middle completed/)]);
});

it('says that a child still runs something, and reports again after it', async () => {
  const me = await idle();
  // Long enough to be still running when the first report is written, also
  // on a busy Mac.
  const a = { title: 'A', message: 'background 3000 All good.' };
  await tool(me.id, 'thread_start', a);
  await expect.poll(() => reports(me.id)).toHaveLength(1);
  const [child] = await childrenOf(me.id);
  expect(child).toMatchObject({ status: 'idle', background: true });
  const ref = { thread: child!.id };
  const runs = 'idle · still runs something in the background';
  expect(await tool(me.id, 'thread_list')).toContain(runs);
  expect(await tool(me.id, 'thread_read', ref)).toContain(runs);
  await expect
    .poll(async () => lines(await items(me.id)).join(), { timeout: 5_000 })
    .toContain('ended its turn, but is not finished');
  await expect.poll(() => reports(me.id), { timeout: 10_000 }).toHaveLength(2);
  expect((await reports(me.id))[1]).toBe('A completed: All good.');
  expect(await thread(child!.id)).toMatchObject({ background: false });
  expect(await tool(me.id, 'thread_read', ref)).not.toContain(runs);
}, 20_000);

it('reports once more when background work ends without a turn', async () => {
  const me = await idle();
  const a = { title: 'A', message: 'Wait for it.\nbackground 100' };
  await tool(me.id, 'thread_start', a);
  await expect.poll(() => reports(me.id)).toHaveLength(2);
  const senders = (await items(me.id)).flatMap(({ content: c }) =>
    c.kind === 'user' && c.from.kind === 'report' ? c.from : []
  );
  expect(senders.map((f) => f.background)).toEqual([true, undefined]);
});

it('tells who asked about both ends of the work', async () => {
  const me = await idle();
  const other = await idle({ title: 'Other' });
  await tool(me.id, 'thread_send', {
    thread: other.id,
    message: 'background 100 All good.',
  });
  await expect.poll(() => reports(me.id)).toHaveLength(2);
  expect((await reports(me.id))[1]).toBe('Other completed: All good.');
});

it('reports a child whose background work ended because it was settled or deleted', async () => {
  const me = await idle();
  for (const title of ['A', 'B'])
    await tool(me.id, 'thread_start', { title, message: 'background' });
  await expect.poll(() => reports(me.id)).toHaveLength(2);
  const [a, b] = await childrenOf(me.id);
  await call('PATCH', `threads/${a!.id}`, { archived: true });
  await call('DELETE', `threads/${b!.id}`);
  await expect.poll(() => reports(me.id)).toHaveLength(4);
  expect((await reports(me.id)).slice(2)).toEqual([
    expect.stringMatching(/^A interrupted/),
    expect.stringMatching(/^B interrupted/),
  ]);
  expect(await thread(a!.id)).toMatchObject({ background: false });
});

it('brings a settled parent back with a report', async () => {
  const me = await idle();
  await tool(me.id, 'thread_start', { title: 'A', message: 'wait 50\nDone.' });
  await call('PATCH', `threads/${me.id}`, { archived: true });
  await quiet();
  expect(await reports(me.id)).toEqual(['A completed: Done.']);
  expect(await thread(me.id)).toMatchObject({ archived: false });
});

it('settles the threads of its own tree, and no others', async () => {
  const me = await idle({ title: 'Me' });
  const other = await idle({ title: 'Other' });
  const settled = (by: string, id: string) =>
    tool(by, 'thread_settle', { thread: id });
  await tool(me.id, 'thread_start', { title: 'Child', message: 'hi' });
  await quiet();
  const [child] = await childrenOf(me.id);
  await tool(child!.id, 'thread_start', { title: 'Grandchild', message: 'hi' });
  await quiet();
  const [grandchild] = await childrenOf(child!.id);

  expect(await settled(me.id, me.id)).toContain('cannot settle yourself');
  for (const [by, id] of [
    [me.id, other.id],
    [other.id, child!.id],
    [child!.id, me.id],
    [grandchild!.id, child!.id],
  ] as const)
    expect(await settled(by, id)).toContain('not yours to settle');
  expect((await list()).some((t) => t.archived)).toBe(false);

  expect(await settled(me.id, grandchild!.id)).toBe('Settled "Grandchild".');
  expect(await settled(me.id, child!.id)).toBe('Settled "Child".');
  // Again is no mistake.
  expect(await settled(me.id, child!.id)).toBe('Settled "Child".');
  expect(await tool(me.id, 'thread_list')).not.toContain('Child');
  expect(await tool(me.id, 'thread_read', { thread: child!.id })).toContain(
    'idle · settled'
  );
  await tool(me.id, 'thread_send', { thread: child!.id, message: 'again' });
  await quiet();
  expect(await thread(child!.id)).toMatchObject({ archived: false });
  expect((await reports(me.id)).at(-1)).toBe('Child completed: again');
});

it('does not settle a thread that still does something', async () => {
  const me = await idle();
  const begin = async (title: string, message: string) => {
    await tool(me.id, 'thread_start', { title, message });
    return (await childrenOf(me.id)).at(-1)!.id;
  };
  const settled = (id: string) => tool(me.id, 'thread_settle', { thread: id });
  const works = await begin('Works', 'wait 60000');
  const asks = await begin('Asks', 'ask What?');
  const runs = await begin('Runs', 'background');
  await until(works, 'working');
  await until(asks, 'needs_you');
  await until(runs, 'idle');
  expect(await settled(works)).toContain('is working');
  expect(await settled(asks)).toContain('waits for a person');
  expect(await settled(runs)).toContain('runs something in the background');
  expect((await list()).some((t) => t.archived)).toBe(false);
  await tool(me.id, 'thread_stop', { thread: works });
  await until(works, 'idle');
  expect(await settled(works)).toBe('Settled "Works".');
});

it('says when a scheduled message brings a settled thread back', async () => {
  const me = await idle();
  await tool(me.id, 'thread_start', { title: 'A', message: 'hi' });
  await quiet();
  const [child] = await childrenOf(me.id);
  const at = Date.now() + 3_600_000;
  await call('POST', `threads/${child!.id}/schedules`, {
    text: 'x',
    when: { kind: 'once', at },
  });
  expect(await tool(me.id, 'thread_settle', { thread: child!.id })).toBe(
    `Settled "A". A scheduled message brings it back at ${new Date(at).toISOString()}.`
  );
});

it('never gives a child more permission than its parent', async () => {
  const me = await idle({ permission: 'ask' });
  expect(
    await tool(me.id, 'thread_start', { message: 'hi', permission: 'full' })
  ).toContain('Its permission is "ask", not "full".');
  expect((await childrenOf(me.id))[0]!.permission).toBe('ask');
});

it('gives its permission on only in folders where a person gave it', async () => {
  const folder = (name: string) => {
    const path = join(home, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const mine = folder('mine');
  const me = await idle({ permission: 'edits', folder: mine });
  const began = async (from: string, where?: string, permission?: string) => {
    const said = await tool(from, 'thread_start', {
      message: 'hi',
      folder: where,
      permission,
    });
    const id = /test\/(t_\w+)/.exec(said)![1]!;
    return { said, level: (await thread(id)).permission };
  };
  expect((await began(me.id)).level).toBe('edits');
  expect((await began(me.id, folder('mine/inside'))).level).toBe('edits');
  const other = folder('other');
  const { said, level } = await began(me.id, other);
  expect(level).toBe('ask');
  expect(said).toContain(
    `Its permission is "ask", not "edits", because no person has allowed more in ${other}.`
  );
  expect((await began(me.id, other, 'ask')).said).not.toContain('permission');
  // What a child or a program outside may do there says nothing.
  await service.threads.start(
    {
      agent: 'fake',
      folder: other,
      permission: 'full',
      message: { text: 'x' },
    },
    { kind: 'outside', title: 'A script' }
  );
  expect((await began(me.id, other)).level).toBe('ask');
  const theirs = await idle({ permission: 'edits', folder: other });
  expect((await began(me.id, folder('other/inside'))).level).toBe('edits');
  await call('PATCH', `threads/${theirs.id}`, { permission: 'ask' });
  expect((await began(me.id, other)).level).toBe('ask');
  const all = await idle({ permission: 'full', folder: mine });
  expect((await began(all.id, folder('third'))).level).toBe('full');
});

it('warns about two threads at work in one folder', async () => {
  const me = await idle();
  const first = { title: 'A', message: 'wait 3000' };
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
    'notice:When this thread started, “A” was also working in this folder.'
  );
  // Once A is done, it is not named any more.
  await expect
    .poll(async () => (await childrenOf(me.id))[0]!.startedAt, {
      timeout: 10_000,
    })
    .toBeNull();
  expect(await tool(me.id, 'thread_start', { message: 'hi' })).not.toContain(
    'Warning'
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

it('reads what the program of a thread has, and its session', async () => {
  await call('POST', 'providers/fake/variables', {
    name: 'FAKE_SETUP',
    value: JSON.stringify({
      servers: [
        { name: 'issues', state: 'ready' },
        { name: 'calendar', state: 'sign-in' },
      ],
      skills: ['triage'],
      plugins: [],
      files: ['/work/parser/AGENTS.md'],
    }),
  });
  const me = await idle({ title: 'Me' });
  const t = await thread(me.id);
  expect(t.session).toMatch(/^fake-/);
  expect(t.setup?.skills).toEqual(['triage']);
  const text = await tool(me.id, 'thread_read', { thread: me.id });
  expect(text).toContain(`Session: ${t.session}`);
  expect(text).toContain('MCP servers: issues, calendar (needs sign-in)');
  expect(text).toContain('Skills: triage');
  expect(text).not.toContain('Plugins:');
  expect(text).toContain('Instruction files: /work/parser/AGENTS.md');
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

const WAITS = 'may do less than this thread, so its message waits for you.';
const held = async (id: string) =>
  (await items(id)).flatMap((i) =>
    i.state === 'queued' && i.content.kind === 'user' && i.content.held
      ? [`threads/${id}/queue/${i.id}`]
      : []
  );
const heard = async (id: string) =>
  (await items(id)).flatMap(({ content: c, state }) =>
    c.kind === 'user' && state === 'done' ? [c.text] : []
  );

it('lets a message from less to more wait for a person', async () => {
  const me = await idle({ permission: 'ask', title: 'Reviewer' });
  const other = await idle({ permission: 'full', title: 'Builder' });
  const write = (text: string) =>
    tool(me.id, 'thread_send', { thread: other.id, message: text });
  expect(await write('say one')).toMatch(
    /^"Builder" may do more without asking than you\. A person has to let/
  );
  expect(await thread(other.id)).toMatchObject({
    status: 'needs_you',
    statusReason: `Reviewer ${WAITS}`,
    queued: 1,
  });
  expect(await tool(me.id, 'thread_read', { thread: other.id })).toContain(
    '"Reviewer" (test/' + me.id + '), waits until a person lets it through:'
  );
  expect(await tool(me.id, 'thread_settle', { thread: other.id })).toMatch(
    /^error/
  );
  // It holds up nobody, and still waits after the turn of somebody else.
  await say(other.id, 'mine');
  await until(other.id, 'needs_you');
  expect(await heard(other.id)).toEqual(['hi', 'mine']);
  // Stored as idle: an older service on these data sees no turn that ran.
  const row = service.db.one('SELECT data FROM threads WHERE id = ?', other.id);
  expect(JSON.parse(row!.data as string)).toMatchObject({
    status: 'idle',
    statusReason: null,
    queued: 1,
  });
  // Also after a restart.
  await service.close();
  await boot();
  expect(await thread(other.id)).toMatchObject({
    status: 'needs_you',
    statusReason: `Reviewer ${WAITS}`,
    queued: 1,
  });
  expect(JSON.stringify(await items(other.id))).not.toContain('restarted');
  const [path] = await held(other.id);
  expect(await call('POST', path!)).toEqual({ delivery: 'started' });
  await quiet();
  expect(await thread(other.id)).toMatchObject({
    status: 'idle',
    statusReason: null,
    queued: 0,
  });
  expect(await heard(other.id)).toEqual(['hi', 'mine', 'say one']);
  expect(await reports(me.id)).toEqual(['Builder completed: say one']);
});

it('lets a message through during a turn, and it waits like any other', async () => {
  const me = await idle({ permission: 'edits' });
  const other = await start('wait 150', { permission: 'auto' });
  await settle();
  const write = (text: string) =>
    tool(me.id, 'thread_send', { thread: other.id, message: text });
  await write('say one');
  await write('say two');
  expect(await thread(other.id)).toMatchObject({ status: 'working' });
  const [one] = await held(other.id);
  expect(await call('POST', one!)).toEqual({ delivery: 'queued' });
  expect(await held(other.id)).toHaveLength(1);
  await until(other.id, 'needs_you');
  expect(await heard(other.id)).toEqual(['wait 150', 'say one']);
});

it('tells the thread whose message a person removed', async () => {
  const me = await idle({ permission: 'ask' });
  const other = await idle({ permission: 'full', title: 'Builder' });
  await tool(me.id, 'thread_send', { thread: other.id, message: 'say one' });
  const [path] = await held(other.id);
  await call('DELETE', path!);
  await quiet();
  expect(await thread(other.id)).toMatchObject({ status: 'idle', queued: 0 });
  const { content } = (await items(me.id)).findLast(
    (i) => i.content.kind === 'user'
  )!;
  expect(content).toMatchObject({
    text: 'Your message was not let through. A person removed it.',
    from: { kind: 'report', title: 'Builder', removed: true },
  });
  expect(lines(await items(me.id)).at(-1)).toContain(
    'did not let your message to thread "Builder"'
  );
});

it('lets through what the receiver wanted: replies and its own children', async () => {
  const parent = await idle({ permission: 'full' });
  await tool(parent.id, 'thread_start', { message: 'hi', permission: 'ask' });
  await quiet();
  const [child] = await childrenOf(parent.id);
  expect(child).toMatchObject({ permission: 'ask' });
  await tool(child!.id, 'thread_send', { thread: parent.id, message: 'fyi' });
  await quiet();
  expect(await heard(parent.id)).toEqual(['hi', 'hi', 'fyi']);
  // A parent has no right over a child that a person gave more.
  await call('PATCH', `threads/${parent.id}`, { permission: 'ask' });
  await call('PATCH', `threads/${child!.id}`, { permission: 'full' });
  await say(parent.id, 'hi');
  await quiet();
  await tool(parent.id, 'thread_send', { thread: child!.id, message: 'do' });
  expect(await held(child!.id)).toHaveLength(1);
});

it('gives less to everything below a thread that gets less', async () => {
  const top = await idle({ permission: 'full' });
  await tool(top.id, 'thread_start', { title: 'A', message: 'hi' });
  await tool(top.id, 'thread_start', {
    title: 'B',
    message: 'background 60000',
    permission: 'ask',
  });
  await quiet();
  const [a, b] = await childrenOf(top.id);
  await tool(a!.id, 'thread_start', { title: 'C', message: 'wait 60000' });
  const [c] = await childrenOf(a!.id);
  const levels = async () =>
    Promise.all(
      [top, a!, b!, c!].map(async ({ id }) => (await thread(id)).permission)
    );
  const change = (permission: string) =>
    call('PATCH', `threads/${top.id}`, { permission });
  expect(await levels()).toEqual(['full', 'full', 'ask', 'full']);
  await change('edits');
  expect(await levels()).toEqual(['edits', 'edits', 'ask', 'edits']);
  // More is for this one only, and a person may still raise one by itself.
  await change('full');
  await call('PATCH', `threads/${a!.id}`, { permission: 'auto' });
  expect(await levels()).toEqual(['full', 'auto', 'ask', 'edits']);
  expect(await thread(c!.id)).toMatchObject({ status: 'working' });
});

it('gives less at the end of a turn that cannot take it', async () => {
  const top = await idle({ permission: 'full' });
  fake.fixed = true;
  await tool(top.id, 'thread_start', { title: 'A', message: 'wait 300' });
  await settle();
  const [a] = await childrenOf(top.id);
  await call('PATCH', `threads/${top.id}`, { permission: 'ask' });
  expect(await thread(a!.id)).toMatchObject({
    status: 'working',
    permission: 'full',
    permissionNext: 'ask',
  });
  // Meanwhile it gives no more to others than it keeps.
  await tool(a!.id, 'thread_start', { title: 'C', message: 'hi' });
  expect((await childrenOf(a!.id))[0]!.permission).toBe('ask');
  await say(a!.id, 'run touch new');
  const after = await until(a!.id, 'needs_you');
  expect(after).toMatchObject({ permission: 'ask' });
  expect(after).not.toHaveProperty('permissionNext');
});

it('keeps a command in the background, but begins no turn with more', async () => {
  const top = await idle({ permission: 'full' });
  fake.fixed = true;
  await tool(top.id, 'thread_start', {
    title: 'A',
    message: 'background 60000',
  });
  await quiet();
  const [a] = await childrenOf(top.id);
  // As the app asks for a child on another machine.
  const less = { permission: 'ask', withParent: true };
  expect(await call('PATCH', `threads/${a!.id}`, less)).toMatchObject({
    permission: 'ask',
    background: true,
  });
  await call('PATCH', `threads/${a!.id}`, { ...less, permission: 'full' });
  expect(await thread(a!.id)).toMatchObject({ permission: 'ask' });
  await say(a!.id, 'run touch new');
  await until(a!.id, 'needs_you');
});

it('gives the lower permission also after a restart', async () => {
  const top = await idle({ permission: 'full' });
  fake.fixed = true;
  await tool(top.id, 'thread_start', { title: 'A', message: 'wait 60000' });
  await settle();
  const [a] = await childrenOf(top.id);
  await call('PATCH', `threads/${top.id}`, { permission: 'edits' });
  expect(await thread(a!.id)).toMatchObject({ permissionNext: 'edits' });
  await service.close();
  await boot();
  expect(await thread(a!.id)).toMatchObject({ permission: 'edits' });
});

it('tells an agent its context, and where it compacts from the next session', async () => {
  const me = await idle();
  const context = (input: object = {}) => tool(me.id, 'thread_context', input);
  expect(await context()).toContain('Context: 116.5K of 400K tokens (29%).');
  expect(await context()).toContain(
    '- MCP tools, not loaded: 702.4K (not loaded'
  );
  expect(await context({ compact_at: 200_000 })).toContain(
    '"hi" compacts at 200K tokens from the next start of its session.'
  );
  expect(await thread(me.id)).toMatchObject({ compactAt: 200_000 });
  const notices = (await items(me.id)).flatMap((i) =>
    i.content.kind === 'notice' ? [i.content.text] : []
  );
  expect(notices).toEqual([
    'Auto-compact at 200K tokens, from the next start of the session. Changed by Fake.',
  ]);
  // The open session keeps its window; the next one takes the new one.
  const opened = fake.opened.length;
  await call('POST', `threads/${me.id}/messages`, { text: 'again' });
  await settle();
  expect(fake.opened.length).toBe(opened + 1);
  expect(fake.opened.at(-1)).toMatchObject({ compactAt: 200_000 });
  // A person sets it back, and an agent cannot set it too small.
  await call('PATCH', `threads/${me.id}`, { compactAt: null });
  expect((await thread(me.id)).compactAt).toBeUndefined();
  await expect(
    call('PATCH', `threads/${me.id}`, { compactAt: 5_000 })
  ).rejects.toThrow(/compactAt/);
  expect(await context({ compact_at: 5_000 })).toMatch(/^error: .*100000/);
  // Any thread can be read; only one's own or those below can be changed.
  const other = await idle();
  expect(await context({ thread: other.id })).toContain('Context: 116.5K');
  expect(await context({ thread: other.id, compact_at: 'auto' })).toContain(
    'so it is not yours'
  );
  expect(await context({ compact_at: 1_000_000 })).toContain('at 1M tokens');
});

it('lets an agent rename and pin its own thread, and rename those it started', async () => {
  const me = await idle();
  const before = await thread(me.id);
  const update = (input: object, by = me.id) =>
    tool(by, 'thread_update', input);
  expect(await update({ title: 'Plan the week' })).toBe(
    'Renamed "hi" to "Plan the week".'
  );
  expect(await update({ pinned: true })).toBe('Pinned "Plan the week".');
  const after = await thread(me.id);
  // No activity: the list keeps its order, and nobody is told.
  expect(after).toMatchObject({ pinned: true, unread: before.unread });
  expect(after.updatedAt).toBe(before.updatedAt);
  const notices = (await items(me.id)).flatMap((i) =>
    i.content.kind === 'notice' ? [i.content.text] : []
  );
  expect(notices).toEqual(['Renamed by Fake. It was “hi”.', 'Pinned by Fake']);

  await tool(me.id, 'thread_start', { title: 'Helper', message: 'hi' });
  await quiet();
  const [child] = await childrenOf(me.id);
  expect(
    await update({
      thread: child!.id,
      title: `Read ${'every '.repeat(20)}file`,
    })
  ).toMatch(/^Renamed "Helper" to "Read every .{60,80}…"\.$/);
  expect((await items(child!.id)).at(-1)!.content).toMatchObject({
    text: 'Renamed by “Plan the week”. It was “Helper”.',
  });
  expect(await update({ thread: child!.id, pinned: true })).toBe(
    'error: Only your own thread can be pinned.'
  );
  // A child is not at the top of the list.
  expect(await update({ pinned: true }, child!.id)).toContain(
    'Only a thread at the top of the list has a pin'
  );

  // Others are not its own, and a person's title stays.
  const other = await idle();
  expect(await update({ thread: other.id, title: 'Mine' })).toContain(
    'not yours to change'
  );
  await call('PATCH', `threads/${me.id}`, { title: 'Named by a person' });
  expect(await update({ title: 'Better' })).toBe(
    'error: A person named this thread. Ask them to rename it.'
  );
  expect(await update({})).toBe('error: Give a title, pinned, or both.');
});

it('lets an agent change a shortcut, only when the person asks for it', async () => {
  const me = await idle();
  const set = (command: string, keys: string | null, by = me.id) =>
    tool(by, 'app_shortcut', { command, keys });
  const keys = async () =>
    (await call<Machine>('GET', 'machine')).settings.shortcuts?.keys;
  const notices = async () =>
    (await items(me.id)).flatMap((i) =>
      i.content.kind === 'notice' ? [i.content.text] : []
    );
  // No turn that a person began.
  expect(await set('usage', 'CmdOrCtrl+9')).toBe(
    'error: Only when the person asks you directly.'
  );

  await say(me.id, 'wait 60000');
  await until(me.id, 'working');
  const listed = await tool(me.id, 'app_shortcut');
  expect(listed).toContain('usage (Usage): CmdOrCtrl+U');
  expect(listed).not.toMatch(/^(stop|delete|clear) /m);
  expect(await set('usage', 'Cmd+9')).toBe(
    'Usage: ⌘U → ⌘9. The person can undo it in Settings, Shortcuts.'
  );
  expect(await keys()).toEqual({ usage: 'CmdOrCtrl+9' });
  expect(await notices()).toEqual(['Fake changed a shortcut. Usage: ⌘U → ⌘9.']);

  expect(await set('stop', 'CmdOrCtrl+9')).toBe(
    'error: Only the person can give keys to Stop, in Settings, Shortcuts.'
  );
  expect(await set('approve', 'CmdOrCtrl+9')).toBe(
    'error: There is no command approve.'
  );
  expect(await set('overview', 'CmdOrCtrl+B')).toBe(
    'error: ⌘B is Show or hide the sidebar. Ask the person which one they want, or choose another.'
  );
  expect(await set('overview', 'CmdOrCtrl+Q')).toBe(
    'error: ⌘Q is needed by the system.'
  );
  // Also when the person gave Stop other keys.
  await call('PATCH', 'machine', {
    shortcuts: {
      at: Date.now() + 1,
      keys: { usage: 'CmdOrCtrl+9', stop: 'Shift+CmdOrCtrl+S' },
    },
  });
  expect(await set('overview', 'CmdOrCtrl+.')).toBe(
    'error: ⌘. stops a thread. Choose another.'
  );
  expect(await set('usage', null)).toContain('Usage: ⌘9 → none.');
  expect(await keys()).toEqual({ usage: null, stop: 'Shift+CmdOrCtrl+S' });
  await call('POST', `threads/${me.id}/stop`);
  await until(me.id, 'idle');

  // A turn that another thread began.
  const other = await idle();
  await tool(other.id, 'thread_send', { thread: me.id, message: 'wait 60000' });
  await until(me.id, 'working');
  expect(await set('usage', 'CmdOrCtrl+8')).toBe(
    'error: Only when the person asks you directly.'
  );
  // A person who writes into it does not make it theirs.
  await say(me.id, 'and this', 'steer');
  expect(await set('usage', 'CmdOrCtrl+8')).toBe(
    'error: Only when the person asks you directly.'
  );
  await call('POST', `threads/${me.id}/stop`);
});

it('shows a visual only when it has a title and is not too long', async () => {
  const me = await idle();
  const show = (input: object) => tool(me.id, 'show_visual', input);
  expect(await show({ title: 'Chart', html: '<svg></svg>' })).toBe(
    'Shown to the person.'
  );
  expect(await show({ title: ' ', html: '<svg></svg>' })).toBe(
    'error: Give it a title.'
  );
  expect(await show({ title: 'x'.repeat(81), html: '<b>a</b>' })).toBe(
    'error: The title has more than 80 characters.'
  );
  expect(await show({ title: 'Chart', html: '  ' })).toBe(
    'error: The HTML is empty.'
  );
  expect(await show({ title: 'Chart', html: 'x'.repeat(200_001) })).toContain(
    'more than 200,000'
  );
});

it('takes back a message of yours that still waits, and only yours', async () => {
  const worker = await idle({ permission: 'full' });
  const me = await idle({ permission: 'full' });
  const low = await idle({ permission: 'ask' });
  await tool(me.id, 'thread_send', { thread: worker.id, message: 'wait 5000' });
  await tool(me.id, 'thread_send', { thread: worker.id, message: 'First.' });
  await tool(me.id, 'thread_send', { thread: worker.id, message: 'Second.' });
  await tool(low.id, 'thread_send', { thread: worker.id, message: 'Held.' });
  expect(await tool(me.id, 'thread_unsend', { thread: worker.id })).toBe(
    `Took back your message to "${worker.title}". It was:\nSecond.`
  );
  expect(await tool(me.id, 'thread_unsend', { thread: worker.id })).toBe(
    `Took back your message to "${worker.title}". It was:\nFirst.`
  );
  // The one it works on is no longer in the queue.
  expect(await tool(me.id, 'thread_unsend', { thread: worker.id })).toBe(
    `No message of yours waits in the queue of "${worker.title}".`
  );
  // A held message too, by the thread that sent it, which then hears no more.
  expect(await tool(low.id, 'thread_unsend', { thread: worker.id })).toBe(
    `Took back your message to "${worker.title}". You get no message from it for this one. It was:\nHeld.`
  );
  const left = (await list()).find((t) => t.id === worker.id)!;
  expect(left.queued).toBe(0);
  await tool(me.id, 'thread_stop', { thread: worker.id });
  await quiet();
});

it('lets a thread that waits only for a held message go back to idle', async () => {
  const worker = await idle({ permission: 'full' });
  const low = await idle({ permission: 'ask' });
  await tool(low.id, 'thread_send', { thread: worker.id, message: 'Held.' });
  const status = async () =>
    (await list()).find((t) => t.id === worker.id)!.status;
  expect(await status()).toBe('needs_you');
  await tool(low.id, 'thread_unsend', { thread: worker.id });
  expect(await status()).toBe('idle');
});

it('schedules messages for itself, whose turns count as without a person', async () => {
  const me = await idle({ title: 'Clock' });
  const other = await idle();
  expect(
    await tool(me.id, 'thread_schedule', {
      thread: other.id,
      message: 'x',
      every: 5,
    })
  ).toContain('A thread schedules messages only for itself.');
  expect(await tool(me.id, 'thread_schedule', { message: 'x' })).toContain(
    'Give exactly one of "at", "every" and "days".'
  );
  // A date alone would be midnight somewhere else.
  for (const at of ['2030-12-17', 'tomorrow'])
    expect(
      await tool(me.id, 'thread_schedule', { message: 'x', at })
    ).toContain('is no time. Write it as 2026-12-17T08:30');
  expect(
    await tool(me.id, 'thread_schedule', {
      message: 'x',
      at: '2020-01-01T08:30',
    })
  ).toContain('This time has passed.');
  expect(
    await tool(me.id, 'thread_unschedule', { schedule: 's_none' })
  ).toContain('"Clock" has no schedule s_none.');
  const made = await tool(me.id, 'thread_schedule', {
    message: 'tick',
    days: ['mon', 'fri'],
    time: '08:30',
  });
  expect(made).toMatch(
    /^Scheduled for "Clock" \(s_\w+\): on mon, fri at 08:30, next at \d{4}-\d\d-\d\d 08:30\.$/
  );
  const id = made.match(/\((s_\w+)\)/)![1]!;
  expect(await tool(me.id, 'thread_read', { thread: me.id })).toContain(
    `Scheduled:\n- ${id}, by Clock, on mon, fri at 08:30`
  );
  // What a person scheduled stays theirs.
  const { schedules } = await call<Thread>(
    'POST',
    `threads/${me.id}/schedules`,
    { text: 'mine', when: { kind: 'every', minutes: 60 } }
  );
  const theirs = schedules.find((s) => !s.by)!.id;
  expect(
    await tool(me.id, 'thread_unschedule', { schedule: theirs })
  ).toContain('A person made this schedule');
  expect(await tool(me.id, 'thread_unschedule', { schedule: id })).toMatch(
    /^Removed the schedule of "Clock": on mon, fri at 08:30/
  );
  await call('DELETE', `threads/${me.id}/schedules/${theirs}`);

  // Its own messages do not begin the count again, as a person's do.
  await call('PATCH', 'machine', { maxTurnsAlone: 2 });
  for (let i = 0; i < 3; i++) {
    await tool(me.id, 'thread_schedule', {
      message: `say ${i}`,
      at: new Date().toISOString(),
    });
    await quiet();
  }
  expect(await thread(me.id)).toMatchObject({
    paused: true,
    status: 'needs_you',
  });
  const said = (await items(me.id)).flatMap(({ content: c }) =>
    c.kind === 'user' && c.from.kind === 'schedule' ? [c.from.by] : []
  );
  expect(said).toEqual(['Clock', 'Clock', 'Clock']);
  await call('PATCH', 'machine', { maxTurnsAlone: 0 });
  await call('POST', `threads/${me.id}/continue`);
  await quiet();
});
