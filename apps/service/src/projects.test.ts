import type {
  Machine,
  Member,
  Project,
  ProjectHistory,
  Thread,
} from '@agent-kit/protocol';
import { expect, it } from 'vitest';
import { boot, call, home, raw, service, start } from './harness.ts';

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
