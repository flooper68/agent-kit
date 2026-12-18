import type {
  Feed,
  Machine,
  Member,
  Project,
  ProjectHistory,
  SummaryVersions,
  Thread,
} from '@agent-kit/protocol';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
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
  start,
  thread,
  until,
} from './harness.ts';
import { HOW_IT_WORKS, KEPT_VERSIONS, startText } from './projects.ts';
import { entryLine, outline } from './feed.ts';

const builder = (more: Partial<Member> = {}): Member => ({
  id: 'm_builder',
  name: 'Builder',
  role: 'Builds the parser.',
  machine: 'test',
  folder: home,
  agent: 'fake',
  model: 'large',
  effort: null,
  permission: 'edits',
  ...more,
});
const project = (more: Partial<Project> = {}): Project => ({
  id: 'p_parser',
  name: 'Parser',
  description: 'A parser for invented files.',
  head: 'm_builder',
  members: [builder()],
  updated: 1_000,
  ...more,
});
const put = (p: Project) => call<Project>('PUT', `projects/${p.id}`, p);
const projects = async () =>
  (await call<Machine>('GET', 'machine')).projects ?? [];
const history = (id = 'p_parser') =>
  call<ProjectHistory>('GET', `projects/${id}/history`);
const status = async (method: string, path: string, body?: unknown) => {
  const res = await raw(path, { method, body: JSON.stringify(body) });
  return { status: res.status, ...((await res.json()) as { error?: string }) };
};

it('keeps a project over a restart, and a newer record wins', async () => {
  await put(project());
  expect(await projects()).toEqual([project()]);
  await service.close();
  await boot();
  expect(await projects()).toEqual([project()]);

  const older = project({ name: 'Old name', updated: 500 });
  expect(await put(older)).toEqual(project());
  expect(await projects()).toEqual([project()]);
  const newer = project({ name: 'Parser 2', updated: 2_000 });
  await put(newer);
  expect(await projects()).toEqual([newer]);
});

it('removes a project only when it has no agents', async () => {
  await put(project());
  expect(await status('DELETE', 'projects/p_parser')).toEqual({
    status: 409,
    error: 'Remove the agents of the project first.',
  });
  await put(project({ members: [], head: null, updated: 2_000 }));
  await call('DELETE', 'projects/p_parser');
  expect(await projects()).toEqual([]);
  // Removing it again changes nothing.
  await call('DELETE', 'projects/p_parser');
  // The app removes it on the other machines too, and none brings it back.
  expect((await call<Machine>('GET', 'machine')).removedProjects).toEqual([
    'p_parser',
  ]);
  expect(
    await status('PUT', 'projects/p_parser', project({ updated: 3_000 }))
  ).toEqual({ status: 410, error: 'This project was removed.' });
});

it('refuses a record it cannot use, and says why', async () => {
  const refused = async (p: unknown, path = 'projects/p_parser') =>
    (await status('PUT', path, p)).error;
  expect(await refused(project(), 'projects/p_other')).toBe(
    'The id of the project is not its address.'
  );
  expect(await refused(project({ name: ' ' }))).toBe(
    'The name of a project is empty.'
  );
  expect(await refused(project({ head: 'm_nobody' }))).toBe(
    'The head of staff is not an agent of the project.'
  );
  expect(await refused(project({ members: [builder(), builder()] }))).toBe(
    'Two agents have the same id.'
  );
  expect(
    await refused(
      project({ members: [builder({ permission: 'all' as 'full' })] })
    )
  ).toBe('"permission" must be one of: ask, edits, auto, full.');
  expect(await projects()).toEqual([]);
});

it('starts a topic with the choices of the agent, whatever else is sent', async () => {
  await put(project());
  const t = await start('Hello', {
    member: 'm_builder',
    agent: 'codex' as 'fake',
    model: null,
    permission: 'full',
    folder: '/elsewhere',
  });
  expect(t).toMatchObject({
    project: 'p_parser',
    member: 'm_builder',
    agent: 'fake',
    model: 'large',
    permission: 'edits',
    folder: home,
  });
  // A thread of a person has neither.
  expect(await start('Hi')).not.toHaveProperty('member');
});

it('knows only the agents of this machine', async () => {
  const other = builder({ id: 'm_other', machine: 'linux-box' });
  await put(project({ members: [builder(), other] }));
  for (const member of ['m_nobody', 'm_other'])
    expect(
      await status('POST', 'threads', { member, message: { text: 'Hi' } })
    ).toEqual({ status: 404, error: 'This machine does not know the agent.' });
  // After a rename the agent is still here.
  await call('PATCH', 'machine', { name: 'test-2' });
  expect(
    (await call<Thread>('POST', 'threads', { member: 'm_builder' })).member
  ).toBe('m_builder');
});

it('keeps the earlier descriptions and roles, with when and who', async () => {
  await put(project());
  for (let i = 1; i <= 21; i++)
    await put(
      project({
        description: `Description ${i}`,
        members: [
          builder({ role: i === 21 ? 'Builds the parser.' : `Role ${i}` }),
        ],
        updated: 1_000 + i,
      })
    );
  const { description, roles } = await history();
  // The current text and the 20 before it.
  expect(description).toHaveLength(21);
  expect(description[0]).toEqual({
    text: 'Description 21',
    at: 1_021,
    by: 'owner',
  });
  expect(description.at(-1)?.text).toBe('Description 1');
  // Using an earlier text again is a new change, and removes none.
  expect(roles.m_builder?.[0]).toEqual({
    text: 'Builds the parser.',
    at: 1_021,
    by: 'owner',
  });
  expect(roles.m_builder?.[1]?.text).toBe('Role 20');
  // The same text again is no new version.
  await put(project({ description: 'Description 21', updated: 3_000 }));
  expect((await history()).description[0]?.at).toBe(1_021);
  expect((await status('GET', 'projects/p_nothing/history')).status).toBe(404);
});

const reviewer = builder({
  id: 'm_reviewer',
  name: 'Reviewer',
  role: 'Reads every change.\nSays what is wrong.',
});

it('writes the text a thread of an agent starts with', () => {
  const p = project({ members: [builder(), reviewer] });
  expect(startText({ project: p, member: builder(), summary: null })).toBe(
    [
      '# The project: Parser',
      'A parser for invented files.',
      '# Your role: you are Builder',
      'You are the head of staff. What the person writes to the project comes to you. Your summary is what the person reads about the whole project. You can give work to the other agents with `agent_send`.\n\nBuilds the parser.',
      '# The other agents of the project',
      '- Reviewer: Reads every change.',
      '# Your summary',
      'You have no summary yet.',
      '# How this works',
      HOW_IT_WORKS,
    ].join('\n\n')
  );
  const entries = Array.from({ length: 8 }, (_, i) => `Entry ${i + 1}`);
  entries[7] = `Long ${'word '.repeat(100)}`;
  const text = startText({
    project: p,
    member: reviewer,
    summary: 'The lexer is done.',
    entries,
  });
  expect(text).toContain(
    '# The other agents of the project\n\n- Builder, the head of staff: Builds the parser.'
  );
  expect(text).toContain('# Your summary\n\nThe lexer is done.');
  // The last six, each cut.
  const feed = text.split('# The latest entries of your feed\n\n')[1]!;
  const lines = feed.split('\n\n')[0]!.split('\n');
  expect(lines.slice(0, 5)).toEqual([
    '- Entry 3',
    '- Entry 4',
    '- Entry 5',
    '- Entry 6',
    '- Entry 7',
  ]);
  expect(lines[5]).toHaveLength(2 + 300);
  expect(lines[5]).toMatch(/^- Long word .*…$/);
  // Alone in a project without a description.
  const alone = startText({
    project: project({ description: '', head: null }),
    member: builder(),
    summary: null,
  });
  expect(alone).toContain('The project has no description yet.');
  expect(alone).toContain('You are the only agent of this project.');
  expect(alone).not.toContain('head of staff');
});

const said = async (id: string) =>
  (await items(id))
    .flatMap(({ content: c }) => (c.kind === 'text' ? c.text : []))
    .at(-1);
const starts = async (id: string) =>
  (await items(id)).flatMap(({ content: c }) =>
    c.kind === 'notice' && c.start ? c.text : []
  );

it('gives the agent the text, the same after a restart, and a new one after /clear', async () => {
  await put(project());
  const t = await call<Thread>('POST', 'threads', {
    member: 'm_builder',
    message: { text: 'role' },
  });
  const text = startText({
    project: project(),
    member: builder(),
    summary: null,
  });
  expect(t.instructions).toBe(text);
  await until(t.id, 'idle');
  expect(await said(t.id)).toBe(text);
  expect(await starts(t.id)).toEqual([text]);

  // A changed role reaches the next thread, not this one.
  const changed = project({
    members: [builder({ role: 'Builds the lexer.' })],
    updated: 2_000,
  });
  await put(changed);
  await service.close();
  await boot();
  await say(t.id, 'role');
  await until(t.id, 'idle');
  expect(await said(t.id)).toBe(text);

  // A fresh start takes the text of this moment, and no turn runs for it.
  const turns = (await items(t.id)).filter((i) => i.content.kind === 'turn');
  await say(t.id, '/clear');
  await until(t.id, 'idle');
  // What happened before /clear in this thread is now its feed.
  const entries = outline(await items(t.id)).flatMap(
    (e) => entryLine(e, 'Builder') ?? []
  );
  expect(entries[0]).toBe('The person to you: role');
  expect(entries.at(-1)).toBe(`You (Builder): ${entries.at(-1)!.slice(15)}`);
  expect(entries.join('\n')).not.toContain('/clear');
  const now = startText({
    project: changed,
    member: changed.members[0]!,
    summary: null,
    entries,
  });
  expect((await thread(t.id)).instructions).toBe(now);
  expect(await starts(t.id)).toEqual([text, now]);
  expect((await items(t.id)).filter((i) => i.content.kind === 'turn')).toEqual(
    turns
  );
  await say(t.id, 'role');
  await expect.poll(() => said(t.id), { timeout: 5_000 }).toBe(now);
});

it('passes /clear to the agent in a thread of a person', async () => {
  const t = await start('/clear');
  await until(t.id, 'idle');
  expect(await starts(t.id)).toEqual([]);
  expect((await thread(t.id)).instructions).toBeNull();
});

/** One MCP message with the token of a thread's open session. */
const mcp = async (id: string, method: string, params?: unknown) => {
  const { url, token } = fake.opened.findLast((c) => c.threadId === id)!.tools!;
  const res = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return ((await res.json()) as { result: Record<string, unknown> }).result;
};
const tool = async (id: string, name: string, args: object = {}) => {
  const result = await mcp(id, 'tools/call', { name, arguments: args });
  const [{ text }] = result.content as [{ text: string }];
  return result.isError ? `error: ${text}` : text;
};
const toolNames = async (id: string) =>
  ((await mcp(id, 'tools/list')).tools as { name: string }[]).map(
    (t) => t.name
  );
const summaryOf = (member = 'm_builder') =>
  call<SummaryVersions>('GET', `members/${member}/summary`);
const topic = async (text = 'hi') => {
  const t = await call<Thread>('POST', 'threads', {
    member: 'm_builder',
    message: { text },
  });
  return until(t.id, 'idle');
};

it('lets an agent write its summary, and starts the next thread with it', async () => {
  await put(project());
  const first = await topic();
  expect(await toolNames(first.id)).toContain('summary_write');
  expect((await summaryOf()).current).toBeNull();

  expect(
    await tool(first.id, 'summary_write', { text: 'The lexer is done.' })
  ).toBe('Saved. Your next thread starts with it.');
  const written = (await summaryOf()).current!;
  expect(written).toMatchObject({
    text: 'The lexer is done.',
    by: 'agent',
    thread: first.id,
  });
  expect((await call<Machine>('GET', 'machine')).summaries?.m_builder).toEqual(
    written
  );

  await tool(first.id, 'summary_write', { text: 'The parser is next.' });
  expect(await summaryOf()).toMatchObject({
    current: { text: 'The parser is next.' },
    earlier: [written],
  });
  const long = 'x'.repeat(6_001);
  expect(await tool(first.id, 'summary_write', { text: long })).toBe(
    'error: A summary can have 6,000 characters. This one has 6,001. Shorten it and write it again.'
  );
  expect((await summaryOf()).current?.text).toBe('The parser is next.');

  const second = await topic('role');
  expect(second.instructions).toContain(
    '# Your summary\n\nThe parser is next.'
  );

  // A thread of a person has no summary.
  const own = await start('hi');
  await until(own.id, 'idle');
  expect(await toolNames(own.id)).not.toContain('summary_write');
  expect(await tool(own.id, 'summary_write', { text: 'Mine.' })).toBe(
    'error: Only a thread of an agent has a summary.'
  );
});

it('tells the life of an agent, and starts its next thread with the latest of it', async () => {
  await put(project());
  expect(await status('GET', 'members/m_nobody/feed')).toEqual({
    status: 404,
    error: 'This machine does not know the agent.',
  });
  const first = await topic('first words');
  const second = await topic('second words');
  const feed = await call<Feed>('GET', 'members/m_builder/feed');
  expect(feed.more).toBe(false);
  expect(feed.topics.map((t) => t.thread.id)).toEqual([second.id, first.id]);
  expect(feed.topics[1]!.entries[0]).toMatchObject({
    kind: 'in',
    from: null,
    text: 'first words',
  });
  expect(feed.topics[1]!.entries.map((e) => e.kind)).toContain('out');
  const older = await call<Feed>(
    'GET',
    `members/m_builder/feed?before=${second.createdAt}`
  );
  expect(older.topics.map((t) => t.thread.id)).toEqual([first.id]);

  const third = await topic('role');
  expect(third.instructions).toContain(
    '# The latest entries of your feed\n\n- The person to you: first words'
  );
  expect(third.instructions).toContain('- The person to you: second words');
});

it('lets the owner write a summary, and keeps the earlier ones', async () => {
  await put(project());
  expect(await status('GET', 'members/m_nobody/summary')).toEqual({
    status: 404,
    error: 'This machine does not know the agent.',
  });
  const put21 = async (n: number) =>
    call<SummaryVersions>('PUT', 'members/m_builder/summary', {
      text: `Version ${n}.`,
    });
  for (let n = 1; n <= KEPT_VERSIONS + 1; n++) await put21(n);
  const { current, earlier } = await summaryOf();
  expect(current).toMatchObject({ text: 'Version 21.', by: 'owner' });
  expect(current).not.toHaveProperty('thread');
  expect(earlier).toHaveLength(KEPT_VERSIONS);
  expect(earlier[0]!.text).toBe('Version 20.');
  expect(earlier.at(-1)!.text).toBe('Version 1.');
  expect(
    await status('PUT', 'members/m_builder/summary', {
      text: 'y'.repeat(7_312),
    })
  ).toEqual({
    status: 400,
    error:
      'A summary can have 6,000 characters. This one has 7,312. Shorten it and write it again.',
  });
  expect((await topic('role')).instructions).toContain('Version 21.');
});

it('lets an agent create a project and add and change its agents, never with more permission', async () => {
  const mine = join(home, 'mine');
  mkdirSync(mine);
  const me = await start('hi', {
    permission: 'edits',
    title: 'Lead',
    folder: mine,
  });
  await until(me.id, 'idle');
  expect(await toolNames(me.id)).toEqual(
    expect.arrayContaining([
      'project_list',
      'project_create',
      'project_update',
      'agent_add',
      'agent_update',
    ])
  );
  expect(await tool(me.id, 'project_list')).toBe('There is no project yet.');
  expect(
    await tool(me.id, 'project_create', {
      name: 'Parser',
      description: 'A parser.',
    })
  ).toMatch(/^Created Parser \(p_\w+\)\. Add its agents with agent_add\.$/);

  // More than it has itself becomes what it has.
  expect(
    await tool(me.id, 'agent_add', {
      project: 'parser',
      name: 'Builder',
      role: 'Builds it.',
      permission: 'full',
    })
  ).toMatch(/^Added Builder \(m_\w+\): fake, permission "edits", on test in /);
  // In a folder that is not its own, and where nobody allowed more: "ask".
  const elsewhere = join(home, 'elsewhere');
  mkdirSync(elsewhere);
  expect(
    await tool(me.id, 'agent_add', {
      project: 'Parser',
      name: 'Reviewer',
      role: 'Reviews it.',
      folder: elsewhere,
    })
  ).toContain('permission "ask"');
  expect(
    await tool(me.id, 'agent_add', {
      project: 'Parser',
      name: 'reviewer',
      role: 'Again.',
    })
  ).toBe('error: Parser already has an agent reviewer.');

  const [parser] = await projects();
  expect(parser!.head).toBe(parser!.members[0]!.id);
  expect(
    await tool(me.id, 'agent_update', {
      agent: 'Parser/Builder',
      role: 'Builds the lexer.',
      permission: 'full',
    })
  ).toContain('permission "edits"');
  expect(
    await tool(me.id, 'agent_update', { agent: 'Reviewer', head: true })
  ).toContain('Changed Reviewer');
  expect((await projects())[0]!.head).toBe(parser!.members[1]!.id);
  expect(
    await tool(me.id, 'project_update', {
      project: 'Parser',
      description: 'A parser for invented files.',
    })
  ).toBe('Changed Parser.');

  // Each change shows who made it.
  const ref = `test/${me.id}`;
  const { description, roles } = await history(parser!.id);
  expect(description.map((v) => [v.text, v.by])).toEqual([
    ['A parser for invented files.', ref],
    ['A parser.', ref],
  ]);
  expect(roles[parser!.members[0]!.id]!.map((v) => v.by)).toEqual([ref, ref]);
  expect(
    lines(await items(me.id)).filter((l) => l.startsWith('notice:'))
  ).toEqual([
    'notice:Fake created the project “Parser”.',
    'notice:Fake added the agent “Builder” to “Parser”.',
    'notice:Fake added the agent “Reviewer” to “Parser”.',
    'notice:Fake changed the agent “Builder”: role, permission.',
    'notice:Fake changed the agent “Reviewer”: now head of staff.',
    'notice:Fake changed the project “Parser”: description.',
  ]);
  expect(await tool(me.id, 'project_list')).toContain('  - Builder (m_');
  // Removing asks the person, and agents write to agents with step 4.
  const names = await toolNames(me.id);
  for (const name of ['agent_remove', 'project_remove', 'agent_send'])
    expect(names).not.toContain(name);
  expect(await tool(me.id, 'agent_remove', { agent: 'Builder' })).toBe(
    'error: Only the person removes projects and agents, in the app or with `agent-kit`. Ask them.'
  );
  expect((await projects())[0]!.members).toHaveLength(2);
});

it('takes an effort alone, and "default" as the model of the program', async () => {
  const mine = join(home, 'effort');
  mkdirSync(mine);
  const me = await start('hi', { permission: 'edits', folder: mine });
  await until(me.id, 'idle');
  await tool(me.id, 'project_create', { name: 'Lexer' });
  expect(
    await tool(me.id, 'agent_add', {
      project: 'Lexer',
      name: 'Tokens',
      role: 'Splits the text.',
      effort: 'low',
    })
  ).toMatch(/^Added Tokens/);
  expect(
    await tool(me.id, 'agent_add', {
      project: 'Lexer',
      name: 'Other',
      role: 'Nothing.',
      effort: 'medium',
    })
  ).toBe('error: Fake has no effort "medium". It has: low, high.');
  await tool(me.id, 'agent_update', { agent: 'Tokens', model: 'small' });
  await tool(me.id, 'agent_update', { agent: 'Tokens', model: 'default' });
  const lexer = (await projects()).find((p) => p.name === 'Lexer')!;
  expect(lexer.members[0]).toMatchObject({ model: null, effort: 'low' });
});

it('keeps channels, feeds channel topics, and propagates channel across agent_send', async () => {
  const lead = builder({ id: 'm_lead', name: 'Lead', permission: 'auto' });
  const worker = builder({
    id: 'm_worker',
    name: 'Worker',
    permission: 'auto',
  });
  await put(
    project({
      head: 'm_lead',
      members: [lead, worker],
      channels: [
        {
          id: 'c_rewrite',
          name: '#parser-rewrite',
          description: 'Rewrite the expression parser.',
          members: ['m_lead', 'm_worker', 'm_gone'],
          createdAt: 1_000,
        },
      ],
    })
  );
  // Leading # stripped and unknown member id pruned on readProject.
  const saved = (await projects())[0]!;
  expect(saved.channels).toEqual([
    {
      id: 'c_rewrite',
      name: 'parser-rewrite',
      description: 'Rewrite the expression parser.',
      members: ['m_lead', 'm_worker'],
      createdAt: 1_000,
    },
  ]);

  // Refuses invalid channel payloads cleanly.
  expect(
    (
      await status(
        'PUT',
        'projects/p_parser',
        project({
          updated: 2_000,
          channels: [
            { id: 'c_dup', name: 'one', createdAt: 1 },
            { id: 'c_dup', name: 'two', createdAt: 2 },
          ],
        })
      )
    ).error
  ).toBe('Two channels have the same id.');

  // Unknown channel fails on start.
  expect(
    await status('POST', 'threads', {
      agent: 'fake',
      member: 'm_lead',
      channel: 'c_missing',
      message: { text: 'hello' },
    })
  ).toEqual({
    status: 404,
    error: 'This project has no such channel.',
  });

  // Topic started in a channel gets channel context and propagates via agent_send.
  const leadTopic = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    member: 'm_lead',
    channel: 'c_rewrite',
    message: { text: 'Plan the AST changes.' },
  });
  await until(leadTopic.id, 'idle');
  expect(leadTopic.channel).toBe('c_rewrite');
  expect(leadTopic.instructions).toContain('# Channel: #parser-rewrite');
  expect(leadTopic.instructions).toContain('Rewrite the expression parser.');

  // agent_send from inside the channel automatically tags Worker's topic with the same channel.
  const sent = await tool(leadTopic.id, 'agent_send', {
    agent: 'Worker',
    message: 'Check the lexer spans.',
  });
  expect(sent).toContain('Worker got it');
  const allThreads = (await call<{ threads: Thread[] }>('GET', 'threads'))
    .threads;
  const workerTopic = allThreads.find((t) => t.member === 'm_worker')!;
  await until(workerTopic.id, 'idle');
  expect(workerTopic.channel).toBe('c_rewrite');
  expect(workerTopic.instructions).toContain('# Channel: #parser-rewrite');

  // Channel feed returns both Lead's and Worker's topics together.
  const feed = await call<Feed>('GET', 'projects/p_parser/channels/c_rewrite');
  expect(feed.topics.map((t) => t.thread.id).sort()).toEqual(
    [leadTopic.id, workerTopic.id].sort()
  );

  // project_list includes active channels.
  expect(await tool(leadTopic.id, 'project_list')).toContain(
    'Channels: #parser-rewrite (c_rewrite)'
  );

  // /clear keeps channel context on fresh start.
  await say(leadTopic.id, '/clear');
  await until(leadTopic.id, 'idle');
  const freshNotice = (await items(leadTopic.id))
    .filter((i) => i.content.kind === 'notice' && i.content.start)
    .at(-1);
  expect(
    freshNotice?.content.kind === 'notice' ? freshNotice.content.text : ''
  ).toContain('# Channel: #parser-rewrite');
});

it('archives and restores a project via PUT and project_update', async () => {
  await put(project());
  const archived = await put(project({ archived: true, updated: 2_000 }));
  expect(archived.archived).toBe(true);
  expect((await projects())[0]?.archived).toBe(true);

  const restored = await put(project({ archived: false, updated: 3_000 }));
  expect(restored.archived).toBeUndefined();
  expect((await projects())[0]?.archived).toBeUndefined();

  const me = await start('Archive check');
  await until(me.id, 'idle');
  expect(
    await tool(me.id, 'project_update', { project: 'Parser', archived: true })
  ).toContain('Moved to Archived.');
  expect((await projects())[0]?.archived).toBe(true);
  expect(await tool(me.id, 'project_list')).toContain(
    'Parser (p_parser), archived'
  );

  expect(
    await tool(me.id, 'project_update', { project: 'Parser', archived: false })
  ).toContain('Restored from Archived.');
  expect((await projects())[0]?.archived).toBeUndefined();
  const notices = (await items(me.id))
    .filter((i) => i.content.kind === 'notice')
    .map((i) => (i.content.kind === 'notice' ? i.content.text : ''));
  expect(notices).toContain('Fake changed the project “Parser”: archived it.');
  expect(notices).toContain('Fake changed the project “Parser”: restored it.');
});
