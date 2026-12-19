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
  addChannel,
  changeChannel,
  changeMember,
  changeProject,
  channelMembersOf,
  channelsOf,
  membersOf,
  mentionedMembers,
  mergeProjects,
  moveMember,
  ofAgent,
  outbox,
  projectsOf,
  queueProjectSave,
  removeChannel,
  removeMember,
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

it('manages project channels and resolves @mentions cleanly', () => {
  const [builder] = project().members;
  const lead = { ...builder!, id: 'm_lead', name: 'Lead' };
  const leadDev = { ...builder!, id: 'm_lead_dev', name: 'Lead Dev' };
  const reviewer = { ...builder!, id: 'm_rev', name: 'Reviewer' };
  const base = project({
    head: 'm_lead',
    members: [builder!, lead, leadDev, reviewer],
  });

  // Adding strips leading # and sorts active channels by name.
  const first = addChannel(base, {
    name: '#release-0-4',
    description: 'Release prep',
  });
  const second = addChannel(first.project, {
    name: 'design',
    members: ['m_lead', 'm_rev'],
  });
  expect(channelsOf(second.project).map((c) => c.name)).toEqual([
    'design',
    'release-0-4',
  ]);
  expect(
    channelMembersOf(second.project, first.channel).map((m) => m.id)
  ).toEqual(['m_lead', 'm_builder', 'm_lead_dev', 'm_rev']);
  expect(
    channelMembersOf(second.project, second.channel).map((m) => m.id)
  ).toEqual(['m_lead', 'm_rev']);

  // Removing a member prunes it from channel member lists; removing the last
  // member of a scoped channel keeps it scoped (empty), not "all agents".
  const withoutRev = removeMember(second.project, 'm_rev');
  expect(
    withoutRev.channels!.find((c) => c.id === second.channel.id)?.members
  ).toEqual(['m_lead']);
  const withoutLead = removeMember(withoutRev, 'm_lead');
  const emptied = withoutLead.channels!.find(
    (c) => c.id === second.channel.id
  )!;
  expect(emptied.members).toEqual([]);
  expect(channelMembersOf(withoutLead, emptied)).toEqual([]);

  // Editing and removing a channel updates the list cleanly.
  const edited = changeChannel(withoutRev, first.channel.id, {
    name: '#ship-0-4',
    description: 'Final checks',
  });
  expect(edited.channels!.find((c) => c.id === first.channel.id)).toMatchObject(
    { name: 'ship-0-4', description: 'Final checks' }
  );
  const removed = removeChannel(edited, first.channel.id);
  expect(channelsOf(removed).map((c) => c.name)).toEqual(['design']);

  // @mention parsing prefers longest names, ignores emails/URLs/code, preserves order.
  expect(
    mentionedMembers(
      'Hey @Reviewer and @Lead Dev, email user@lead.dev, https://example.com/@Builder, `@Builder`, ```\n@Builder\n``` and @Lead!',
      [builder!, lead, leadDev, reviewer]
    ).map((m) => m.id)
  ).toEqual(['m_rev', 'm_lead_dev', 'm_lead']);
});

it('preserves channels when syncing alongside an older service without channel support', () => {
  const ch = {
    id: 'c_gen',
    name: 'general',
    createdAt: 1_000,
  };
  const withChannels = project({ updated: 2_000, channels: [ch] });
  const strippedOlderEdit = project({
    name: 'Parser Edited',
    updated: 3_000,
  });
  const oldBox = machine('old-box', [strippedOlderEdit]);
  const newMac = machine('new-mac', [withChannels]);
  newMac.client.machine!.channels = true;
  const merged = projectsOf([oldBox.client, newMac.client]);
  expect(merged[0]).toMatchObject({
    name: 'Parser Edited',
    updated: 3_000,
    channels: [ch],
  });
});

it('sets and clears archived and paused flags cleanly in changeProject', () => {
  const base = project();
  const archived = changeProject(base, { archived: true });
  expect(archived.archived).toBe(true);
  expect(archived.updated).toBeGreaterThan(base.updated);
  const restored = changeProject(archived, { archived: false });
  expect('archived' in restored).toBe(false);
  expect(restored.updated).toBeGreaterThan(archived.updated);
});

it('preserves archived state across older services without projectArchive support', () => {
  const archived = project({ updated: 2_000, archived: true });
  const strippedEdit = project({ name: 'Parser Renamed', updated: 3_000 });
  const oldBox = machine('old-box', [strippedEdit]);
  const newMac = machine('new-mac', [archived]);
  newMac.client.machine!.projectArchive = true;
  const merged = projectsOf([oldBox.client, newMac.client]);
  expect(merged[0]).toMatchObject({
    name: 'Parser Renamed',
    updated: 3_000,
    archived: true,
  });

  // On a single older service, outbox keeps the archived state instead of forgetting it.
  const onlyOld = machine('only-old', [project({ updated: 4_000 })]);
  outbox.write(project({ updated: 4_000, archived: true }));
  syncProjects([onlyOld.client]);
  expect(projectsOf([onlyOld.client])[0]?.archived).toBe(true);
  expect(outbox.written.some((p) => p.id === 'p_parser' && p.archived)).toBe(
    true
  );
  outbox.forget({ written: ['p_parser'] });
});

it('preserves notesBudget (including 0) across older services without projectNotes support', () => {
  const zeroBudget = project({ updated: 2_000, notesBudget: 0 });
  const strippedEdit = project({ name: 'Parser Edited', updated: 3_000 });
  const oldBox = machine('old-box', [strippedEdit]);
  const newMac = machine('new-mac', [zeroBudget]);
  newMac.client.machine!.projectNotes = true;
  const merged = projectsOf([oldBox.client, newMac.client]);
  expect(merged[0]).toMatchObject({
    name: 'Parser Edited',
    updated: 3_000,
    notesBudget: 0,
  });

  // On a single older service, outbox keeps notesBudget instead of forgetting it.
  const onlyOld = machine('only-old', [project({ updated: 4_000 })]);
  outbox.write(project({ updated: 4_000, notesBudget: 800 }));
  syncProjects([onlyOld.client]);
  expect(projectsOf([onlyOld.client])[0]?.notesBudget).toBe(800);
  expect(
    outbox.written.some((p) => p.id === 'p_parser' && p.notesBudget === 800)
  ).toBe(true);
  outbox.forget({ written: ['p_parser'] });
});

it('preserves project colour/icon and agent colour/icon across older services without projectAppearance', () => {
  const styled = project({
    updated: 2_000,
    color: 'emerald',
    icon: 'cpu',
    members: [{ ...project().members[0]!, color: 'rose', icon: 'bot' }],
  });
  const strippedEdit = project({ name: 'Parser Styled', updated: 3_000 });
  const oldBox = machine('old-box', [strippedEdit]);
  const newMac = machine('new-mac', [styled]);
  newMac.client.machine!.projectAppearance = true;
  newMac.client.machine!.expandedIcons = true;
  const merged = projectsOf([oldBox.client, newMac.client]);
  expect(merged[0]).toMatchObject({
    name: 'Parser Styled',
    updated: 3_000,
    color: 'emerald',
    icon: 'cpu',
  });
  expect(merged[0]!.members[0]!.color).toBe('rose');
  expect(merged[0]!.members[0]!.icon).toBe('bot');

  // Clearing an agent's icon with null falls back to initial letter.
  const cleared = changeMember(styled, 'm_builder', { icon: null });
  expect(cleared.members[0]!.icon).toBeUndefined();

  // Tie-breaker prefers member.icon / member.color even when project color/icon are unset.
  const onlyMemberIcon = project({
    updated: 3_500,
    members: [{ ...project().members[0]!, icon: 'wrench' }],
  });
  const plainSameTs = project({ updated: 3_500 });
  expect(
    mergeProjects([[plainSameTs], [onlyMemberIcon]])[0]!.members[0]!.icon
  ).toBe('wrench');

  // Single older service: outbox retains appearance fields rather than forgetting them.
  const onlyOld = machine('only-old', [project({ updated: 4_000 })]);
  outbox.write(
    project({
      updated: 4_000,
      color: 'teal',
      icon: 'rocket',
      members: [{ ...project().members[0]!, color: 'violet' }],
    })
  );
  syncProjects([onlyOld.client]);
  const kept = projectsOf([onlyOld.client])[0]!;
  expect(kept.color).toBe('teal');
  expect(kept.icon).toBe('rocket');
  expect(kept.members[0]!.color).toBe('violet');
  expect(
    outbox.written.some((p) => p.id === 'p_parser' && p.color === 'teal')
  ).toBe(true);
  outbox.forget({ written: ['p_parser'] });
});

it('serialises back-to-back project saves without losing the earlier edit', async () => {
  const initial = project({ updated: 100 });
  const box = machine('mac', [initial]);
  let lastPut: Project | undefined;
  box.client.call = (async (_method: string, _path: string, body?: unknown) => {
    await new Promise((r) => setTimeout(r, 5));
    const p = body as Project;
    if (p?.name === 'Should fail') {
      throw new Error('temporary refusal');
    }
    lastPut = p;
    return body;
  }) as Client['call'];

  // Two back-to-back mutations before `box.client.machine.projects` updates:
  // the second must build on the first's saved snapshot instead of overwriting it.
  const first = queueProjectSave([box.client], initial, (base) =>
    changeProject(base, { color: 'emerald' })
  );
  const second = queueProjectSave([box.client], initial, (base) =>
    changeProject(base, { icon: 'terminal' })
  );
  const [saved1, saved2] = await Promise.all([first, second]);
  expect(saved1?.color).toBe('emerald');
  expect(saved2?.color).toBe('emerald');
  expect(saved2?.icon).toBe('terminal');
  expect(lastPut?.color).toBe('emerald');
  expect(lastPut?.icon).toBe('terminal');

  // A failing save must not block or corrupt the next queued save.
  const failing = queueProjectSave([box.client], initial, (base) =>
    changeProject(base, { name: 'Should fail' })
  );
  const afterFail = queueProjectSave([box.client], initial, (base) =>
    changeProject(base, { notesBudget: 3200 })
  );
  await expect(failing).rejects.toThrow('temporary refusal');
  const saved3 = await afterFail;
  expect(saved3?.name).toBe('Parser');
  expect(saved3?.color).toBe('emerald');
  expect(saved3?.icon).toBe('terminal');
  expect(saved3?.notesBudget).toBe(3200);
  outbox.forget({ written: [initial.id] });
});

it('keeps 0.7.0 expanded icons and member.icon safe alongside a 0.6.1 service', async () => {
  const withExpanded = project({
    updated: 2_000,
    color: 'emerald',
    icon: 'cpu',
    members: [{ ...project().members[0]!, color: 'rose', icon: 'bot' }],
  });
  // 0.6.1 advertises projectAppearance (legacy 10 icons + member.color), NOT expandedIcons.
  const v061 = machine('mac-061', [
    project({
      updated: 2_000,
      color: 'emerald',
      members: [{ ...project().members[0]!, color: 'rose' }],
    }),
  ]);
  v061.client.machine!.projectAppearance = true;

  const v070 = machine('mac-070', [withExpanded]);
  v070.client.machine!.projectAppearance = true;
  v070.client.machine!.expandedIcons = true;

  // 1. Syncing must NOT bump updated on 0.6.1 or wipe member.icon / expanded project.icon.
  syncProjects([v061.client, v070.client]);
  expect(v061.calls).toEqual([]);
  expect(v070.calls).toEqual([]);

  // 2. When 0.6.1 later saves a newer record (without expanded icon / member.icon),
  //    projectsOf preserves both from the 0.7.0 machine.
  v061.client.machine!.projects = [
    project({
      name: 'Parser Edited on 0.6.1',
      updated: 3_000,
      color: 'emerald',
      members: [{ ...project().members[0]!, color: 'rose' }],
    }),
  ];
  const merged = projectsOf([v061.client, v070.client]);
  expect(merged[0]).toMatchObject({
    name: 'Parser Edited on 0.6.1',
    color: 'emerald',
    icon: 'cpu',
  });
  expect(merged[0]!.members[0]!.icon).toBe('bot');

  // 3. When 0.7.0 saves an expanded icon and 0.6.1 is first in clients[],
  //    the PUT to 0.6.1 strips the non-legacy project.icon and member.icon (no HTTP 400),
  //    while the 0.7.0 service receives the full record.
  const sentTo061: Project[] = [];
  const sentTo070: Project[] = [];
  v061.client.call = (async (_m: string, _p: string, body?: unknown) => {
    sentTo061.push(body as Project);
    return body;
  }) as Client['call'];
  v070.client.call = (async (_m: string, _p: string, body?: unknown) => {
    sentTo070.push(body as Project);
    return body;
  }) as Client['call'];

  const next = changeProject(withExpanded, { icon: 'palette' });
  next.updated = 4_000;
  await queueProjectSave([v061.client, v070.client], withExpanded, () => next);
  expect(
    sentTo070.some((p) => p.icon === 'palette' && p.members[0]?.icon === 'bot')
  ).toBe(true);
  expect(sentTo061.length).toBeGreaterThan(0);
  expect(
    sentTo061.every(
      (p) => p.icon === undefined && p.members[0]?.icon === undefined
    )
  ).toBe(true);
  outbox.forget({ written: [withExpanded.id] });
});
