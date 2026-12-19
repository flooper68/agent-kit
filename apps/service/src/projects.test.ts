import type {
  ContextDetail,
  Feed,
  Machine,
  Member,
  Project,
  ProjectHistory,
  ProjectNote,
  ProjectNotesList,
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

const reviewer = () =>
  builder({
    id: 'm_reviewer',
    name: 'Reviewer',
    role: 'Reads every change.\nSays what is wrong.',
  });

it('writes the compact T-11 start context with budgeted project notes', () => {
  const p = project({ members: [builder(), reviewer()] });
  expect(startText({ project: p, member: builder() })).toBe(
    [
      '# The project: Parser',
      'A parser for invented files.',
      '# Your role: you are Builder',
      'You are the head of staff. You coordinate the project, can delegate to other agents, and can remove outdated project notes with `note_remove`.\n\nBuilds the parser.',
      '# The other agents of the project',
      '- Reviewer: Reads every change.',
      '# Project notes',
      'No project notes yet.',
      '# How this works',
      HOW_IT_WORKS,
    ].join('\n\n')
  );

  // Notes are ordered newest first and trimmed to the token budget with a count of omitted notes.
  const notes: ProjectNote[] = [
    {
      id: 'pn_old',
      projectId: p.id,
      text: 'Old note '.repeat(25).trim(),
      by: 'm_builder',
      byName: 'Builder',
      at: Date.UTC(2026, 0, 1),
    },
    {
      id: 'pn_new',
      projectId: p.id,
      text: 'The lexer uses UTF-8 byte offsets.',
      by: 'm_reviewer',
      byName: 'Reviewer',
      at: Date.UTC(2026, 0, 2),
    },
    {
      id: 'pn_removed',
      projectId: p.id,
      text: 'Deleted note should never appear.',
      by: 'm_builder',
      byName: 'Builder',
      at: Date.UTC(2026, 0, 3),
      removed: true,
      removedAt: Date.UTC(2026, 0, 4),
      removedBy: 'owner',
    },
  ];
  const text = startText({
    project: { ...p, notesBudget: 30 },
    member: reviewer(),
    notes,
  });
  expect(text).toContain(
    '# The other agents of the project\n\n- Builder, the head of staff: Builds the parser.'
  );
  expect(text).toContain(
    '# Project notes\n\n- [2026-01-02, Reviewer, pn_new] The lexer uses UTF-8 byte offsets.'
  );
  expect(text).toContain('… and 1 older note');
  expect(text).toContain('note_list');
  expect(text).not.toContain('Old note');
  expect(text).not.toContain('Deleted note');
  expect(text).not.toContain('The latest entries of your feed');

  // Legacy 0.5 summary is only shown as a fallback when the project has no active notes yet.
  const migrated = startText({
    project: p,
    member: reviewer(),
    notes: [],
    legacySummary: 'The lexer is done.',
  });
  expect(migrated).toContain(
    'Legacy summary (migrating to project notes):\nThe lexer is done.'
  );

  // Alone in a project without instructions.
  const alone = startText({
    project: project({ description: '', head: null }),
    member: builder(),
  });
  expect(alone).toContain('The project has no instructions yet.');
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
  const now = startText({
    project: changed,
    member: changed.members[0]!,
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
const notesOf = (projectId = 'p_parser', all = false) =>
  call<ProjectNotesList>(
    'GET',
    `projects/${projectId}/notes${all ? '?all=1' : ''}`
  );
const topic = async (text = 'hi', member = 'm_builder') => {
  const t = await call<Thread>('POST', 'threads', {
    member,
    message: { text },
  });
  return until(t.id, 'idle');
};

it('lets project agents append notes, restricts note_remove to head of staff/owner, retires summary_write, and syncs notes', async () => {
  await put(project({ members: [builder(), reviewer()] }));
  const headThread = await topic();
  const revThread = await topic('hi', 'm_reviewer');

  // summary_write is retired; head gets note_list + note_add + note_remove, non-head gets note_list + note_add only.
  const headTools = await toolNames(headThread.id);
  const revTools = await toolNames(revThread.id);
  expect(headTools).not.toContain('summary_write');
  expect(headTools).toContain('note_list');
  expect(headTools).toContain('note_add');
  expect(headTools).toContain('note_remove');
  expect(revTools).toContain('note_list');
  expect(revTools).toContain('note_add');
  expect(revTools).not.toContain('note_remove');

  // Non-head agent can add a note, list notes with IDs, and future sessions of all agents include it.
  const addedRes = await tool(revThread.id, 'note_add', {
    text: 'All public APIs return JSON.',
  });
  expect(addedRes).toContain('Added project note (pn_');
  const list1 = await notesOf();
  expect(list1.notes).toHaveLength(1);
  expect(list1.notes[0]).toMatchObject({
    text: 'All public APIs return JSON.',
    by: 'm_reviewer',
    byName: 'Reviewer',
  });
  const noteId = list1.notes[0]!.id;
  const listedTool = await tool(headThread.id, 'note_list');
  expect(listedTool).toContain(noteId);
  expect(listedTool).toContain('All public APIs return JSON.');

  // Cross-project isolation: agent cannot add/list/remove notes of another project, and note IDs cannot collide across projects.
  await put(
    project({
      id: 'p_other',
      name: 'Other',
      head: null,
      members: [],
      updated: 2_000,
    })
  );
  expect(
    await tool(revThread.id, 'note_add', {
      project: 'p_other',
      text: 'Sneaky note.',
    })
  ).toBe('error: You can only add notes to your own project.');
  expect(
    await tool(headThread.id, 'note_remove', {
      project: 'p_other',
      note: noteId,
    })
  ).toBe('error: You can only remove notes in your own project.');
  expect(
    await status('POST', 'projects/p_other/notes', {
      id: noteId,
      text: 'Collision.',
    })
  ).toEqual({ status: 409, error: 'Note id belongs to another project.' });

  // Out-of-range timestamps are rejected instead of crashing Date formatting.
  expect(
    await status('POST', 'projects/p_parser/notes', {
      text: 'Bad time.',
      at: 1e20,
    })
  ).toMatchObject({ status: 400 });
  expect(
    await status('GET', 'projects/p_parser/context-budget?member=m_nobody')
  ).toEqual({ status: 404, error: 'This project has no such agent.' });

  // Oversized note (> 500 chars) is rejected.
  expect(
    await tool(headThread.id, 'note_add', { text: 'x'.repeat(501) })
  ).toContain('error: A note can have 500 characters.');

  // Next session starts with the project note (and NOT legacy feed entries).
  const nextSession = await topic('role');
  expect(nextSession.instructions).toContain('All public APIs return JSON.');

  // Non-head agent cannot remove notes.
  expect(await tool(revThread.id, 'note_remove', { note: noteId })).toBe(
    'error: Only the person or the head of staff can remove a project note.'
  );

  // Head of staff CAN remove notes (recorded as tombstone for activity/sync).
  expect(await tool(headThread.id, 'note_remove', { note: noteId })).toBe(
    `Removed project note ${noteId}.`
  );
  expect((await notesOf()).notes).toEqual([]);
  expect((await notesOf('p_parser', true)).notes[0]).toMatchObject({
    id: noteId,
    removed: true,
    removedBy: 'm_builder',
  });

  // Owner HTTP API adds, syncs idempotently, and survives restart.
  const ownerNote = await call<ProjectNote>('POST', 'projects/p_parser/notes', {
    text: 'Release freezes on Fridays.',
  });
  expect(ownerNote).toMatchObject({
    text: 'Release freezes on Fridays.',
    by: 'owner',
    byName: 'Owner',
  });
  const synced = await call<{ applied: number; notes: ProjectNote[] }>(
    'POST',
    'projects/p_parser/notes/sync',
    {
      notes: [
        {
          id: 'pn_remote1',
          projectId: 'p_parser',
          text: 'Synced from peer machine.',
          by: 'm_builder',
          byName: 'Builder',
          at: Date.now() + 10,
        },
      ],
    }
  );
  expect(synced.applied).toBe(1);
  const syncedAgain = await call<{ applied: number }>(
    'POST',
    'projects/p_parser/notes/sync',
    { notes: synced.notes }
  );
  expect(syncedAgain.applied).toBe(0);

  // Restart preserves notes, machine advertises projectNotes, and changesAfter replays projectNotes.
  const beforeSeq = service.db.seq();
  const wsNote = await call<ProjectNote>('POST', 'projects/p_parser/notes', {
    text: 'Replayed over WebSocket.',
  });
  expect(
    service.db
      .changesAfter(beforeSeq)
      .projectNotes.map((entry) => entry.note.id)
  ).toContain(wsNote.id);

  await service.close();
  await boot();
  expect((await call<Machine>('GET', 'machine')).projectNotes).toBe(true);
  expect((await notesOf()).notes.map((n) => n.text)).toContain(
    'Synced from peer machine.'
  );
  expect((await notesOf()).notes.map((n) => n.text)).toContain(
    'Release freezes on Fridays.'
  );
  expect((await notesOf()).notes.map((n) => n.text)).toContain(
    'Replayed over WebSocket.'
  );

  // Context budget endpoint reports token estimates.
  const budget = await call<{
    instructionsTokens: number;
    notesTokens: number;
    notesIncluded: number;
    notesOmitted: number;
    notesBudget: number;
    totalTokens: number;
  }>('GET', 'projects/p_parser/context-budget?member=m_builder');
  expect(budget.notesIncluded).toBe(3);
  expect(budget.notesOmitted).toBe(0);
  expect(budget.notesBudget).toBe(1500);
  expect(budget.totalTokens).toBeGreaterThan(budget.notesTokens);

  // A non-project thread has neither note_add nor note_remove.
  const own = await start('hi');
  await until(own.id, 'idle');
  expect(await toolNames(own.id)).not.toContain('note_add');
  expect(await toolNames(own.id)).not.toContain('note_remove');
  expect(await tool(own.id, 'note_add', { text: 'Mine.' })).toBe(
    'error: Only an agent of a project can add project notes.'
  );
});

it('tells the life of an agent via feed without bloating future thread start context', async () => {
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

  // Feed entries are no longer dumped into startText (kept lean under T-11).
  const third = await topic('role');
  expect(third.instructions).not.toContain('# The latest entries of your feed');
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

it('persists and validates project colour, project icon, agent colour, and machine kind', async () => {
  const info = await call<Machine>('GET', 'machine');
  expect(info.projectAppearance).toBe(true);
  expect(info.expandedIcons).toBe(true);
  expect(['desktop', 'laptop', 'server']).toContain(info.kind);

  const refused = async (p: unknown) =>
    (await status('PUT', 'projects/p_parser', p)).error;
  expect(
    await refused(project({ color: 'neon' as Project['color'] }))
  ).toContain('"color" of a project must be one of:');
  expect(
    await refused(project({ icon: 'unicorn' as Project['icon'] }))
  ).toContain('"icon" of a project must be one of:');
  expect(
    await refused(
      project({ members: [builder({ color: 'gold' as Member['color'] })] })
    )
  ).toContain('"color" of an agent must be one of:');
  expect(
    await refused(
      project({ members: [builder({ icon: 'unicorn' as Member['icon'] })] })
    )
  ).toContain('"icon" of an agent must be one of:');

  const saved = await put(
    project({
      color: 'teal',
      icon: 'cpu',
      members: [builder({ color: 'violet', icon: 'bot' })],
    })
  );
  expect(saved.color).toBe('teal');
  expect(saved.icon).toBe('cpu');
  expect(saved.members[0]?.color).toBe('violet');
  expect(saved.members[0]?.icon).toBe('bot');

  const me = await start('Appearance check');
  await until(me.id, 'idle');

  const updatedProject = await tool(me.id, 'project_update', {
    project: 'Parser',
    color: 'rose',
    icon: 'palette',
  });
  expect(updatedProject).toContain('Changed Parser');
  const afterProject = (await projects())[0]!;
  expect(afterProject.color).toBe('rose');
  expect(afterProject.icon).toBe('palette');

  const updatedAgent = await tool(me.id, 'agent_update', {
    agent: 'Builder',
    color: 'amber',
    icon: 'wrench',
  });
  expect(updatedAgent).toContain('Builder');
  expect((await projects())[0]?.members[0]?.color).toBe('amber');
  expect((await projects())[0]?.members[0]?.icon).toBe('wrench');

  await tool(me.id, 'agent_update', {
    agent: 'Builder',
    icon: null,
  });
  expect((await projects())[0]?.members[0]?.icon).toBeUndefined();

  await tool(me.id, 'agent_add', {
    project: 'Parser',
    name: 'Designer',
    role: 'Owns the visuals.',
    color: 'rose',
    icon: 'pen-tool',
  });
  const designer = (await projects())[0]?.members.find(
    (m) => m.name === 'Designer'
  );
  expect(designer?.color).toBe('rose');
  expect(designer?.icon).toBe('pen-tool');

  const created = await tool(me.id, 'project_create', {
    name: 'Widgets',
    description: 'UI components',
    color: 'indigo',
    icon: 'blocks',
  });
  expect(created).toContain('Widgets');
  const widgets = (await projects()).find((p) => p.name === 'Widgets')!;
  expect(widgets.color).toBe('indigo');
  expect(widgets.icon).toBe('blocks');
});

it('captures and returns actual injected session context on GET /threads/:id/context', async () => {
  await put(
    project({
      description: 'Standing parser rules and architecture notes.',
      notesBudget: 35,
      channels: [
        {
          id: 'c_gen',
          name: 'general',
          description: 'Coordination channel.',
          createdAt: 1_000,
        },
      ],
    })
  );
  // Seed two notes where the small 35-token budget keeps only the newest one.
  await call('POST', 'projects/p_parser/notes', {
    text: 'Older note that should be omitted once the budget fills up with newer facts about the parser.',
  });
  await call('POST', 'projects/p_parser/notes', {
    text: 'Newest note: grammar tests run in 12s.',
  });

  const thread = await call<Thread>('POST', 'threads', {
    member: 'm_builder',
    channel: 'c_gen',
    message: { text: 'Check the lexer edge cases.' },
  });
  await until(thread.id, 'idle');

  const detail = await call<ContextDetail>(
    'GET',
    `threads/${thread.id}/context`
  );
  expect(detail.injected).toBeDefined();
  expect(detail.injected!.project).toMatchObject({
    id: 'p_parser',
    name: 'Parser',
    instructions: 'Standing parser rules and architecture notes.',
  });
  expect(detail.injected!.channel).toMatchObject({
    id: 'c_gen',
    name: 'general',
    description: 'Coordination channel.',
  });
  expect(detail.injected!.role).toMatchObject({
    memberId: 'm_builder',
    memberName: 'Builder',
    isHead: true,
    text: 'Builds the parser.',
  });
  expect(detail.injected!.notes?.items.map((n) => n.text)).toEqual([
    'Newest note: grammar tests run in 12s.',
  ]);
  expect(detail.injected!.notes?.omittedCount).toBe(1);
  expect(detail.injected!.messages).toHaveLength(1);
  expect(detail.injected!.messages[0]).toMatchObject({
    from: 'You',
    text: 'Check the lexer edge cases.',
  });
  expect(detail.injected!.totalTokens).toBeGreaterThan(0);

  // /clear refreshes injected context with updated notes & role and excludes pre-/clear messages.
  await put(
    project({
      updated: Date.now() + 100,
      description: 'Updated standing rules.',
      notesBudget: 200,
      channels: [
        {
          id: 'c_gen',
          name: 'general',
          description: 'Coordination channel.',
          createdAt: 1_000,
        },
      ],
      members: [builder({ role: 'Updated builder role.' })],
    })
  );
  await call('POST', `threads/${thread.id}/messages`, { text: '/clear' });
  await until(thread.id, 'idle');
  await call('POST', `threads/${thread.id}/messages`, {
    text: 'Fresh turn after clear.',
  });
  await until(thread.id, 'idle');

  const afterClear = await call<ContextDetail>(
    'GET',
    `threads/${thread.id}/context`
  );
  expect(afterClear.injected?.project?.instructions).toBe(
    'Updated standing rules.'
  );
  expect(afterClear.injected?.role?.text).toBe('Updated builder role.');
  expect(afterClear.injected?.notes?.items).toHaveLength(2);
  expect(afterClear.injected?.messages.map((m) => m.text)).toEqual([
    'Fresh turn after clear.',
  ]);

  // Cancelled queued message is excluded from injected.messages (pause to queue deterministically).
  await put(
    project({
      updated: Date.now() + 200,
      description: 'Updated standing rules.',
      notesBudget: 200,
      channels: [
        {
          id: 'c_gen',
          name: 'general',
          description: 'Coordination channel.',
          createdAt: 1_000,
        },
      ],
      members: [builder({ role: 'Updated builder role.', paused: true })],
    })
  );
  await call('POST', `threads/${thread.id}/messages`, {
    text: 'Queued then cancelled.',
  });
  const queuedItem = (await items(thread.id)).find(
    (i) => i.content.kind === 'user' && i.state === 'queued'
  )!;
  expect(queuedItem).toBeDefined();
  await call('DELETE', `threads/${thread.id}/queue/${queuedItem.id}`);
  const afterCancel = await call<ContextDetail>(
    'GET',
    `threads/${thread.id}/context`
  );
  expect(afterCancel.injected?.messages.map((m) => m.text)).toEqual([
    'Fresh turn after clear.',
  ]);

  // Standalone thread without thread-context meta falls back to thread.instructions + messages.
  const plain = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    folder: home,
    permission: 'edits',
    instructions: 'Standalone custom instructions.',
    message: { text: 'Hello standalone.' },
  });
  await until(plain.id, 'idle');
  const plainCtx = await call<ContextDetail>(
    'GET',
    `threads/${plain.id}/context`
  );
  expect(plainCtx.injected?.instructions).toBe(
    'Standalone custom instructions.'
  );
  expect(plainCtx.injected?.messages.map((m) => m.text)).toEqual([
    'Hello standalone.',
  ]);

  // Deleting the thread cleans up its context metadata cleanly.
  await call('DELETE', `threads/${thread.id}`);
  expect(await status('GET', `threads/${thread.id}/context`)).toMatchObject({
    status: 404,
  });
});
