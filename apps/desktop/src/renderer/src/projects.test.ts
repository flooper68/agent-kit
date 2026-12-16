import { expect, it } from 'vitest';
import type { Machine, Project, Thread } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import type { Entry } from './world.ts';

const stored = new Map<string, string>();
globalThis.localStorage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, value),
  removeItem: (key: string) => void stored.delete(key),
} as unknown as Storage;
const {
  membersOf,
  mergeProjects,
  moveMember,
  ofAgent,
  outbox,
  projectsOf,
  syncProjects,
} = await import('./projects.ts');

const project = (change: Partial<Project> = {}): Project => ({
  id: 'p_parser',
  name: 'Parser',
  description: 'A parser.',
  head: 'm_builder',
  members: [
    {
      id: 'm_builder',
      name: 'Builder',
      role: 'Builds it.',
      machine: 'studio-mac',
      folder: '/work/parser',
      agent: 'claude',
      model: null,
      effort: null,
      permission: 'edits',
    },
  ],
  updated: 1_000,
  ...change,
});

/** A machine that writes down what the app sends it. */
const machine = (name: string, projects: Project[], removed: string[] = []) => {
  const calls: string[] = [];
  const client = {
    state: 'online',
    name,
    connection: { id: name },
    machine: { name, projects, removedProjects: removed } as Machine,
    call: async (method: string, path: string, body?: Project) => {
      calls.push(`${method} ${path}${body ? ` ${body.updated}` : ''}`);
    },
  } as unknown as Client;
  return { client, calls };
};

it('makes one project of the records of two machines, the newer wins', () => {
  const older = project();
  const newer = project({ name: 'Parser 2', updated: 2_000 });
  expect(mergeProjects([[older], [newer]])).toEqual([newer]);
  expect(mergeProjects([[newer], [older]])).toEqual([newer]);
  expect(mergeProjects([[older], [newer]], ['p_parser'])).toEqual([]);
});

it('brings the newer record to the other machine, and a removal too', () => {
  const newer = project({ name: 'Parser 2', updated: 2_000 });
  const other = project({ id: 'p_old', name: 'Old', updated: 1 });
  const mac = machine('studio-mac', [project(), other]);
  const box = machine('linux-box', [newer], ['p_old']);
  const clients = [mac.client, box.client];
  expect(projectsOf(clients)).toEqual([newer]);
  syncProjects(clients);
  expect(mac.calls).toEqual([
    'PUT projects/p_parser 2000',
    'DELETE projects/p_old',
  ]);
  expect(box.calls).toEqual([]);
  // Sent once, also when it is drawn again before the answer.
  syncProjects(clients);
  expect(mac.calls).toHaveLength(2);
});

it('keeps a change for a machine that is away', () => {
  const away = machine('linux-box', []);
  Object.assign(away.client, { state: 'offline', machine: null });
  const mac = machine('studio-mac', []);
  outbox.write(project({ updated: 3_000 }));
  expect(JSON.parse(stored.get('projects-written')!)).toHaveLength(1);
  syncProjects([mac.client, away.client]);
  expect(mac.calls).toEqual(['PUT projects/p_parser 3000']);
  // The other one has it too, so nothing is kept.
  Object.assign(away.client, {
    state: 'online',
    machine: { projects: [project({ updated: 3_000 })] },
  });
  Object.assign(mac.client, {
    machine: { projects: [project({ updated: 3_000 })] },
  });
  syncProjects([mac.client, away.client]);
  expect(JSON.parse(stored.get('projects-written')!)).toEqual([]);
});

it('takes the threads of a known agent out of the list of threads', () => {
  const thread = (member?: string) =>
    ({ thread: { member } as Thread }) as Entry;
  const hidden = ofAgent([project()]);
  expect(hidden(thread('m_builder'))).toBe(true);
  expect(hidden(thread('m_gone'))).toBe(false);
  expect(hidden(thread())).toBe(false);
});

it('keeps the agents in the order given, the head of staff first', () => {
  const [builder] = project().members;
  const agent = (id: string) => ({ ...builder!, id, name: id });
  const team = project({
    head: 'm_head',
    members: [agent('m_a'), agent('m_b'), agent('m_head'), agent('m_c')],
  });
  const ids = (p: Project) => membersOf(p).map((m) => m.id);
  expect(ids(team)).toEqual(['m_head', 'm_a', 'm_b', 'm_c']);
  const moved = moveMember(team, 'm_c', 'm_a');
  expect(moved.members.map((m) => m.id)).toEqual([
    'm_head',
    'm_c',
    'm_a',
    'm_b',
  ]);
  expect(moved.updated).toBeGreaterThan(team.updated);
  // Never above the head of staff, and the head never moves.
  expect(ids(moveMember(team, 'm_b', 'm_head'))).toEqual([
    'm_head',
    'm_b',
    'm_a',
    'm_c',
  ]);
  expect(moveMember(team, 'm_head', null)).toBe(team);
  expect(ids(moveMember(team, 'm_a', null))).toEqual([
    'm_head',
    'm_b',
    'm_c',
    'm_a',
  ]);
});
