import type {
  Machine,
  Member,
  Project,
  ProjectHistory,
  Thread,
} from '@agent-kit/protocol';
import { expect, it } from 'vitest';
import {
  boot,
  call,
  home,
  items,
  raw,
  say,
  service,
  start,
  thread,
  until,
} from './harness.ts';
import { HOW_IT_WORKS, startText } from './projects.ts';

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
      'You are the head of staff of this project.\n\nBuilds the parser.',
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
  const now = startText({
    project: changed,
    member: changed.members[0]!,
    summary: null,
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
