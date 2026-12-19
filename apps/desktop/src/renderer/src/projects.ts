import { createContext, useContext } from 'react';
import {
  LEGACY_PROJECT_ICONS,
  mentionedMembers,
  type Channel,
  type Member,
  type Project,
  type ProjectIcon,
  type Summary,
} from '@agent-kit/protocol';
export { mentionedMembers };
import { Signal, type Client } from './client.ts';
import { readStored } from './hooks.ts';
import type { Entry } from './world.ts';

// Projects live on every machine. The app writes each change to all of them,
// keeps it for the ones that are away, and brings a newer record from one
// machine to the others. Of two records the one with the newest `updated` wins.

const WRITTEN = 'projects-written';
const REMOVED = 'projects-removed';

/** Changes that some machine may not have yet, kept while the app is closed. */
class Outbox {
  written = readStored<Project[]>(WRITTEN, []);
  removed = readStored<string[]>(REMOVED, []);
  readonly changed = new Signal();

  write(project: Project) {
    this.written = [
      ...this.written.filter((p) => p.id !== project.id),
      project,
    ];
    this.save();
  }
  remove(id: string) {
    this.written = this.written.filter((p) => p.id !== id);
    if (!this.removed.includes(id)) this.removed = [...this.removed, id];
    this.save();
  }
  /** What every machine has now, or what a machine refused. */
  forget(ids: { written?: string[]; removed?: string[] }) {
    const before = this.written.length + this.removed.length;
    this.written = this.written.filter((p) => !ids.written?.includes(p.id));
    this.removed = this.removed.filter((id) => !ids.removed?.includes(id));
    if (this.written.length + this.removed.length !== before) this.save();
  }
  private save() {
    localStorage.setItem(WRITTEN, JSON.stringify(this.written));
    localStorage.setItem(REMOVED, JSON.stringify(this.removed));
    this.changed.bump();
  }
}
export const outbox = new Outbox();

const LEGACY_ICON_SET = new Set<string>(LEGACY_PROJECT_ICONS);
const isLegacyIcon = (icon: ProjectIcon | undefined) =>
  icon !== undefined && LEGACY_ICON_SET.has(icon);
const isExpandedIcon = (icon: ProjectIcon | undefined) =>
  icon !== undefined && !LEGACY_ICON_SET.has(icon);

/** Strips 0.7.0+ icon fields before PUTting to a 0.6.1 or older service. */
function projectForClient(client: Client, project: Project): Project {
  if (client.machine?.expandedIcons) return project;
  const stripProjectIcon = isExpandedIcon(project.icon);
  const stripMemberIcons = project.members.some((m) => m.icon !== undefined);
  if (!stripProjectIcon && !stripMemberIcons) return project;
  const next: Project = {
    ...project,
    ...(stripMemberIcons && {
      members: project.members.map((m) => {
        if (m.icon === undefined) return m;
        const { icon: _icon, ...rest } = m;
        return rest;
      }),
    }),
  };
  if (stripProjectIcon) delete next.icon;
  return next;
}

const richness = (p: Project) =>
  (p.channels !== undefined ? 1 : 0) +
  (p.archived ? 1 : 0) +
  (p.notesBudget !== undefined ? 1 : 0) +
  (p.color !== undefined ? 1 : 0) +
  (p.icon !== undefined ? 1 : 0) +
  p.members.filter((m) => m.color !== undefined).length +
  p.members.filter((m) => m.icon !== undefined).length +
  p.members.filter((m) => m.elasticMachine !== undefined).length;

/** Of each project the newest record, without the removed ones, by name. */
export function mergeProjects(
  lists: (Project[] | undefined)[],
  removed: Iterable<string> = []
): Project[] {
  const gone = new Set(removed);
  const newest = new Map<string, Project>();
  for (const list of lists)
    for (const project of list ?? []) {
      if (gone.has(project.id)) continue;
      const known = newest.get(project.id);
      if (
        !known ||
        project.updated > known.updated ||
        (project.updated === known.updated &&
          richness(project) > richness(known))
      )
        newest.set(project.id, project);
    }
  return [...newest.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const removedOf = (clients: Client[]) => [
  ...outbox.removed,
  ...clients.flatMap((c) => c.machine?.removedProjects ?? []),
];

export function projectsOf(clients: Client[]): Project[] {
  const removed = removedOf(clients);
  const merged = mergeProjects(
    [...clients.map((c) => c.machine?.projects), outbox.written],
    removed
  );
  // Older services (without `machine.channels`) strip `channels` on save.
  // Keep the newest channel list from channel-capable machines / outbox so an
  // older machine's edit never wipes channels.
  const channelCapable = mergeProjects(
    [
      ...clients
        .filter((c) => c.machine?.channels)
        .map((c) => c.machine?.projects),
      outbox.written,
    ],
    removed
  );
  const knownChannels = new Map(
    channelCapable
      .filter((p) => p.channels !== undefined)
      .map((p) => [p.id, p.channels!])
  );
  // Older services (without `machine.projectArchive`) strip `archived` on save.
  // Keep `archived` from archive-capable machines / outbox so an older
  // machine's edit never silently un-archives a project.
  const archiveCapable = mergeProjects(
    [
      ...clients
        .filter((c) => c.machine?.projectArchive)
        .map((c) => c.machine?.projects),
      outbox.written,
    ],
    removed
  );
  const knownArchived = new Map(
    archiveCapable.map((p) => [p.id, Boolean(p.archived)])
  );
  // Older services (without `machine.projectNotes`) strip `notesBudget` on save.
  // Keep `notesBudget` from notes-capable machines / outbox so an older
  // machine's edit never silently resets a custom notes budget.
  const notesCapable = mergeProjects(
    [
      ...clients
        .filter((c) => c.machine?.projectNotes)
        .map((c) => c.machine?.projects),
      outbox.written,
    ],
    removed
  );
  const knownNotesBudget = new Map(
    notesCapable
      .filter((p) => p.notesBudget !== undefined)
      .map((p) => [p.id, p.notesBudget!])
  );
  // Older services (without `machine.projectAppearance`) strip colour/icon on save.
  const appearanceCapable = mergeProjects(
    [
      ...clients
        .filter((c) => c.machine?.projectAppearance)
        .map((c) => c.machine?.projects),
      outbox.written,
    ],
    removed
  );
  const knownAppearance = new Map(
    appearanceCapable.map((p) => [
      p.id,
      {
        color: p.color,
        icon: p.icon,
        memberColors: new Map(
          p.members.filter((m) => m.color).map((m) => [m.id, m.color!])
        ),
      },
    ])
  );
  // 0.6.1 services advertise `projectAppearance` but reject the 30 expanded
  // project icons and strip `member.icon`. Preserve those separately from
  // `expandedIcons`-capable machines and outbox.
  const expandedCapable = mergeProjects(
    [
      ...clients
        .filter((c) => c.machine?.expandedIcons)
        .map((c) => c.machine?.projects),
      outbox.written,
    ],
    removed
  );
  const knownExpanded = new Map(
    expandedCapable.map((p) => [
      p.id,
      {
        icon: p.icon,
        memberIcons: new Map(
          p.members.filter((m) => m.icon).map((m) => [m.id, m.icon!])
        ),
      },
    ])
  );
  // Older services (without `machine.elastic`) strip `member.elasticMachine` on save.
  const elasticCapable = mergeProjects(
    [
      ...clients
        .filter((c) => c.machine?.elastic)
        .map((c) => c.machine?.projects),
      outbox.written,
    ],
    removed
  );
  const knownElastic = new Map(
    elasticCapable.map((p) => [
      p.id,
      new Map(
        p.members
          .filter((m) => m.elasticMachine)
          .map((m) => [m.id, m.elasticMachine!])
      ),
    ])
  );
  return merged.map((p) => {
    let next = p;
    if (next.channels === undefined) {
      const preserved = knownChannels.get(next.id);
      if (preserved) {
        const memberIds = new Set(next.members.map((m) => m.id));
        next = {
          ...next,
          channels: preserved.map((c) =>
            c.members === undefined
              ? c
              : { ...c, members: c.members.filter((id) => memberIds.has(id)) }
          ),
        };
      }
    }
    if (!next.archived && knownArchived.get(next.id)) {
      next = { ...next, archived: true };
    }
    if (next.notesBudget === undefined && knownNotesBudget.has(next.id)) {
      next = { ...next, notesBudget: knownNotesBudget.get(next.id)! };
    }
    const app = knownAppearance.get(next.id);
    if (app) {
      if (next.color === undefined && app.color !== undefined) {
        next = { ...next, color: app.color };
      }
      if (next.icon === undefined && isLegacyIcon(app.icon)) {
        next = { ...next, icon: app.icon };
      }
      if (
        app.memberColors.size > 0 &&
        next.members.some(
          (m) => m.color === undefined && app.memberColors.has(m.id)
        )
      ) {
        next = {
          ...next,
          members: next.members.map((m) =>
            m.color === undefined && app.memberColors.has(m.id)
              ? { ...m, color: app.memberColors.get(m.id)! }
              : m
          ),
        };
      }
    }
    const exp = knownExpanded.get(next.id);
    if (exp) {
      if (next.icon === undefined && exp.icon !== undefined) {
        next = { ...next, icon: exp.icon };
      }
      if (
        exp.memberIcons.size > 0 &&
        next.members.some(
          (m) => m.icon === undefined && exp.memberIcons.has(m.id)
        )
      ) {
        next = {
          ...next,
          members: next.members.map((m) =>
            m.icon === undefined && exp.memberIcons.has(m.id)
              ? { ...m, icon: exp.memberIcons.get(m.id)! }
              : m
          ),
        };
      }
    }
    const elMap = knownElastic.get(next.id);
    if (
      elMap &&
      elMap.size > 0 &&
      next.members.some(
        (m) => m.elasticMachine === undefined && elMap.has(m.id)
      )
    ) {
      next = {
        ...next,
        members: next.members.map((m) =>
          m.elasticMachine === undefined && elMap.has(m.id)
            ? { ...m, elasticMachine: elMap.get(m.id)! }
            : m
        ),
      };
    }
    return next;
  });
}

/** Sent once each while the app runs. */
const sent = new Set<string>();

/** Brings every machine that is online up to the newest records. */
export function syncProjects(clients: Client[]) {
  const projects = projectsOf(clients);
  const removed = new Set(removedOf(clients));
  for (const client of clients) {
    const { machine } = client;
    if (client.state !== 'online' || !machine?.projects) continue;
    const id = client.connection.id;
    const send = (key: string, run: () => Promise<unknown>) => {
      if (sent.has(key)) return;
      sent.add(key);
      // Without an answer it goes again. A refusal stays one.
      run().catch((error: { status?: number }) => {
        if (!error.status) sent.delete(key);
      });
    };
    for (const project of projects) {
      const there = machine.projects.find((p) => p.id === project.id);
      const missingChannels =
        Boolean(machine.channels) &&
        project.channels !== undefined &&
        there?.channels === undefined;
      const missingArchived =
        Boolean(machine.projectArchive) &&
        Boolean(there) &&
        Boolean(project.archived) !== Boolean(there?.archived);
      const missingNotesBudget =
        Boolean(machine.projectNotes) &&
        project.notesBudget !== undefined &&
        there?.notesBudget !== project.notesBudget;
      const missingAppearance =
        Boolean(machine.projectAppearance) &&
        Boolean(there) &&
        there!.updated >= project.updated &&
        ((project.color !== undefined && there!.color !== project.color) ||
          (isLegacyIcon(project.icon) && there!.icon !== project.icon) ||
          project.members.some((m) => {
            const tm = there!.members.find((x) => x.id === m.id);
            return m.color !== undefined && tm?.color !== m.color;
          }));
      const missingExpandedIcons =
        Boolean(machine.expandedIcons) &&
        Boolean(there) &&
        there!.updated >= project.updated &&
        ((project.icon !== undefined && there!.icon !== project.icon) ||
          project.members.some((m) => {
            const tm = there!.members.find((x) => x.id === m.id);
            return m.icon !== undefined && tm?.icon !== m.icon;
          }));
      const missingElastic =
        Boolean(machine.elastic) &&
        Boolean(there) &&
        there!.updated >= project.updated &&
        project.members.some((m) => {
          const tm = there!.members.find((x) => x.id === m.id);
          return (
            m.elasticMachine !== undefined &&
            tm?.elasticMachine !== m.elasticMachine
          );
        });
      if (
        there &&
        there.updated >= project.updated &&
        !missingChannels &&
        !missingArchived &&
        !missingNotesBudget &&
        !missingAppearance &&
        !missingExpandedIcons &&
        !missingElastic
      )
        continue;
      const payload =
        missingChannels ||
        missingArchived ||
        missingNotesBudget ||
        missingAppearance ||
        missingExpandedIcons ||
        missingElastic
          ? {
              ...project,
              updated: Math.max(project.updated, there?.updated ?? 0) + 1,
            }
          : project;
      const wire = projectForClient(client, payload);
      send(`${id}/${wire.id}/${wire.updated}`, () =>
        client.call('PUT', `projects/${wire.id}`, wire)
      );
    }
    for (const project of machine.projects)
      if (removed.has(project.id))
        send(`${id}/${project.id}/removed`, () =>
          client.call('DELETE', `projects/${project.id}`)
        );
  }
  // Once every machine has them, nothing needs to be kept.
  if (clients.every((c) => c.state === 'online' && c.machine?.projects)) {
    const has = (c: Client, p: Project) =>
      c.machine!.projects!.some(
        (q) =>
          q.id === p.id &&
          q.updated >= p.updated &&
          (!c.machine!.channels ||
            p.channels === undefined ||
            q.channels !== undefined) &&
          (!c.machine!.projectArchive ||
            Boolean(q.archived) === Boolean(p.archived)) &&
          (!c.machine!.projectNotes ||
            p.notesBudget === undefined ||
            q.notesBudget === p.notesBudget) &&
          (!c.machine!.projectAppearance ||
            ((p.color === undefined || q.color === p.color) &&
              (!isLegacyIcon(p.icon) || q.icon === p.icon) &&
              p.members.every(
                (m) =>
                  m.color === undefined ||
                  q.members.find((x) => x.id === m.id)?.color === m.color
              ))) &&
          (!c.machine!.expandedIcons ||
            ((p.icon === undefined || q.icon === p.icon) &&
              p.members.every(
                (m) =>
                  m.icon === undefined ||
                  q.members.find((x) => x.id === m.id)?.icon === m.icon
              ))) &&
          (!c.machine!.elastic ||
            p.members.every(
              (m) =>
                m.elasticMachine === undefined ||
                q.members.find((x) => x.id === m.id)?.elasticMachine ===
                  m.elasticMachine
            ))
      );
    const anyChannelCapable = clients.some((c) => c.machine?.channels);
    const anyArchiveCapable = clients.some((c) => c.machine?.projectArchive);
    const anyNotesCapable = clients.some((c) => c.machine?.projectNotes);
    const anyAppearanceCapable = clients.some(
      (c) => c.machine?.projectAppearance
    );
    const anyExpandedCapable = clients.some((c) => c.machine?.expandedIcons);
    const anyElasticCapable = clients.some((c) => c.machine?.elastic);
    const hasAppearance = (p: Project) =>
      p.color !== undefined ||
      isLegacyIcon(p.icon) ||
      p.members.some((m) => m.color !== undefined);
    const hasExpandedIcons = (p: Project) =>
      isExpandedIcon(p.icon) || p.members.some((m) => m.icon !== undefined);
    const hasElastic = (p: Project) =>
      p.members.some((m) => m.elasticMachine !== undefined);
    outbox.forget({
      written: outbox.written
        .filter(
          (p) =>
            (p.channels === undefined || anyChannelCapable) &&
            (!p.archived || anyArchiveCapable) &&
            (p.notesBudget === undefined || anyNotesCapable) &&
            (!hasAppearance(p) || anyAppearanceCapable) &&
            (!hasExpandedIcons(p) || anyExpandedCapable) &&
            (!hasElastic(p) || anyElasticCapable) &&
            clients.every((c) => has(c, p))
        )
        .map((p) => p.id),
      removed: outbox.removed.filter((id) =>
        clients.every((c) => !c.machine!.projects!.some((p) => p.id === id))
      ),
    });
  }
}

const projectQueues = new Map<string, Promise<void>>();
const latestSaved = new Map<string, Project>();

/**
 * Most recent known snapshot of `project`, preferring a locally completed save
 * from `queueProjectSave` when it is at least as new as the prop (before the
 * WebSocket echo triggers a React re-render).
 */
export function latestProjectOf(project: Project): Project {
  const saved = latestSaved.get(project.id);
  return saved && saved.updated >= project.updated ? saved : project;
}

/**
 * Serialises writes to the same project so back-to-back autosaves (e.g. colour
 * then icon, or text blur immediately followed by budget/pause/archive) always
 * build on the latest saved snapshot instead of overwriting each other.
 */
export function queueProjectSave(
  clients: Client[],
  fallback: Project,
  mutate: (base: Project) => Project | null
): Promise<Project | null> {
  const id = fallback.id;
  const prev = projectQueues.get(id) ?? Promise.resolve();
  const run = prev.then(async () => {
    let base = latestProjectOf(fallback);
    const live = projectsOf(clients).find((p) => p.id === id);
    if (live && live.updated > base.updated) base = live;
    const next = mutate(base);
    if (!next) return null;
    await saveProject(clients, next);
    latestSaved.set(id, next);
    return next;
  });
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  projectQueues.set(id, tail);
  void tail.finally(() => {
    if (projectQueues.get(id) === tail) projectQueues.delete(id);
  });
  return run;
}

/**
 * Writes a project to every machine: now to those that are online, the first
 * of which checks it, and later to the others. Throws when it is refused.
 */
export async function saveProject(clients: Client[], project: Project) {
  const first =
    clients.find((c) => c.state === 'online' && c.machine?.expandedIcons) ??
    clients.find((c) => c.state === 'online');
  if (first) {
    await first.call(
      'PUT',
      `projects/${project.id}`,
      projectForClient(first, project)
    );
  }
  outbox.write(project);
  syncProjects(clients);
}

/** Only a project without agents. Throws when a machine refuses. */
export async function removeProject(clients: Client[], id: string) {
  const first = clients.find((c) => c.state === 'online');
  if (first) await first.call('DELETE', `projects/${id}`);
  latestSaved.delete(id);
  outbox.remove(id);
  syncProjects(clients);
}

// The changes, as the service makes them for the agents and `agent-kit`.

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const newId = (prefix: string) =>
  `${prefix}_${Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => ALPHABET[n % ALPHABET.length]).join('')}`;
const later = (project: Project) => Math.max(Date.now(), project.updated + 1);

export const newProject = (name: string, description: string): Project => ({
  id: newId('p'),
  name: name.trim(),
  description: description.trim(),
  head: null,
  members: [],
  updated: Date.now(),
});

export const changeProject = (
  project: Project,
  change: Partial<
    Pick<
      Project,
      | 'name'
      | 'description'
      | 'head'
      | 'paused'
      | 'archived'
      | 'notesBudget'
      | 'color'
      | 'icon'
    >
  >
): Project => {
  const next: Project = { ...project, ...change, updated: later(project) };
  if (!next.paused) delete next.paused;
  if (!next.archived) delete next.archived;
  if (next.color === undefined) delete next.color;
  if (next.icon === undefined) delete next.icon;
  return next;
};

/** A paused agent, or one of a paused project, finishes its turn and starts nothing. */
export const pausedOf = (project: Project, member: Member) =>
  Boolean(project.paused || member.paused);

/** The first agent of a project is its head of staff. */
export function addMember(
  project: Project,
  fields: Omit<Member, 'id'>,
  head: boolean
): Project {
  const member = { id: newId('m'), ...fields, name: fields.name.trim() };
  return {
    ...project,
    members: [...project.members, member],
    head: head || !project.head ? member.id : project.head,
    updated: later(project),
  };
}

export const changeMember = (
  project: Project,
  id: string,
  fields: Partial<Omit<Member, 'id' | 'icon' | 'elasticMachine'>> & {
    icon?: ProjectIcon | null;
    elasticMachine?: string | null;
  }
): Project => {
  const defined = Object.fromEntries(
    Object.entries(fields).filter(
      ([k, v]) =>
        v !== undefined &&
        !(k === 'icon' && v === null) &&
        !(k === 'elasticMachine' && v === null)
    )
  ) as Partial<Omit<Member, 'id'>>;
  return {
    ...project,
    members: project.members.map((m) => {
      if (m.id !== id) return m;
      const next: Member = { ...m, ...defined };
      if (fields.icon === null) delete next.icon;
      if (fields.elasticMachine === null) delete next.elasticMachine;
      return next;
    }),
    updated: later(project),
  };
};

/** Its threads stay. A removed head of staff hands over to the next agent. */
export function removeMember(project: Project, id: string): Project {
  const members = project.members.filter((m) => m.id !== id);
  const channels = project.channels?.map((c) =>
    c.members === undefined
      ? c
      : { ...c, members: c.members.filter((m) => m !== id) }
  );
  return {
    ...project,
    members,
    ...(channels !== undefined && { channels }),
    head: project.head === id ? (members[0]?.id ?? null) : project.head,
    updated: later(project),
  };
}

const cleanChannelName = (value: string) =>
  value
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .replace(/^#+/, '')
    .trim();

/** Active channels of a project, sorted by name. */
export const channelsOf = (project: Project): Channel[] =>
  (project.channels ?? [])
    .filter((c) => !c.archived)
    .sort((a, b) => a.name.localeCompare(b.name));

export const channelById = (project: Project, id: string | undefined) =>
  id ? project.channels?.find((c) => c.id === id) : undefined;

/** The project and channel for a channel page, when the app knows it. */
export function channelOf(
  projects: Project[],
  projectId: string,
  channelId: string
) {
  const project = projects.find((p) => p.id === projectId);
  const channel = project?.channels?.find((c) => c.id === channelId);
  return project && channel ? { project, channel } : undefined;
}

/** Agents participating in a channel, head of staff first. */
export const channelMembersOf = (
  project: Project,
  channel: Channel
): Member[] => {
  const all = membersOf(project);
  if (channel.members === undefined) return all;
  const set = new Set(channel.members);
  return all.filter((m) => set.has(m.id));
};

export function addChannel(
  project: Project,
  fields: { name: string; description?: string; members?: string[] }
): { project: Project; channel: Channel } {
  const description = fields.description?.trim();
  const members =
    fields.members !== undefined ? [...new Set(fields.members)] : undefined;
  const channel: Channel = {
    id: newId('c'),
    name: cleanChannelName(fields.name),
    ...(description ? { description } : {}),
    ...(members !== undefined ? { members } : {}),
    createdAt: Date.now(),
  };
  return {
    channel,
    project: {
      ...project,
      channels: [...(project.channels ?? []), channel],
      updated: later(project),
    },
  };
}

export function changeChannel(
  project: Project,
  id: string,
  fields: {
    name?: string;
    description?: string;
    members?: string[] | undefined;
    archived?: boolean;
  }
): Project {
  return {
    ...project,
    channels: (project.channels ?? []).map((c) => {
      if (c.id !== id) return c;
      const next: Channel = {
        id: c.id,
        name:
          fields.name !== undefined ? cleanChannelName(fields.name) : c.name,
        createdAt: c.createdAt,
      };
      const description =
        fields.description !== undefined
          ? fields.description.trim()
          : c.description;
      if (description) next.description = description;
      const members =
        'members' in fields
          ? fields.members !== undefined
            ? [...new Set(fields.members)]
            : undefined
          : c.members;
      if (members !== undefined) next.members = members;
      const archived =
        fields.archived !== undefined ? fields.archived : c.archived;
      if (archived) next.archived = true;
      return next;
    }),
    updated: later(project),
  };
}

/** Its threads stay under their agents and All threads. */
export function removeChannel(project: Project, id: string): Project {
  const channels = (project.channels ?? []).filter((c) => c.id !== id);
  return {
    ...project,
    channels,
    updated: later(project),
  };
}

/** The agents in the order the person gave them, the head of staff first. */
export const membersOf = (project: Project): Member[] => {
  const head = project.members.find((m) => m.id === project.head);
  return head
    ? [head, ...project.members.filter((m) => m !== head)]
    : project.members;
};

/**
 * Puts an agent just before another one, or last when `before` is null. The
 * head of staff stays first, and the record keeps it first too.
 */
export function moveMember(
  project: Project,
  id: string,
  before: string | null
): Project {
  const shown = membersOf(project);
  const moved = shown.find((m) => m.id === id);
  if (!moved || id === project.head) return project;
  const rest = shown.filter((m) => m.id !== id);
  const found = rest.findIndex((m) => m.id === before);
  // Never above the head of staff.
  const at = Math.max(
    shown[0]?.id === project.head ? 1 : 0,
    found < 0 ? rest.length : found
  );
  const members = [...rest.slice(0, at), moved, ...rest.slice(at)];
  if (members.every((m, i) => m === project.members[i])) return project;
  return { ...project, members, updated: later(project) };
}

/** The machine an agent works on, by its name now or before. */
export const clientOf = (clients: Client[], member: Member) =>
  clients.find(
    (c) =>
      c.name === member.machine ||
      Boolean(c.machine?.formerNames?.includes(member.machine))
  );

export const summaryOf = (clients: Client[], member: Member) =>
  clientOf(clients, member)?.machine?.summaries?.[member.id] ?? null;

/** The project and the agent of a member id, when the app knows it. */
export function memberOf(projects: Project[], id: string | undefined) {
  if (id === undefined) return undefined;
  for (const project of projects) {
    const member = project.members.find((m) => m.id === id);
    if (member) return { project, member };
  }
  return undefined;
}

/** The threads of an agent, the newest first. */
export const threadsOf = (all: Entry[], member: Member) =>
  all
    .filter((e) => e.thread.member === member.id)
    .sort((a, b) => b.thread.updatedAt - a.thread.updatedAt);

/** The 1:1 threads of an agent (not part of any channel), newest first. */
export const directThreadsOf = (all: Entry[], member: Member) =>
  threadsOf(all, member).filter((e) => !e.thread.channel);

/** The threads belonging to a project channel across all machines, newest first. */
export const threadsOfChannel = (
  all: Entry[],
  project: Project,
  channel: Channel
) =>
  all
    .filter(
      (e) => e.thread.project === project.id && e.thread.channel === channel.id
    )
    .sort((a, b) => b.thread.updatedAt - a.thread.updatedAt);

/** A thread of an agent that the app knows lives under the agent. */
export const ofAgent = (projects: Project[]) => {
  const ids = new Set(projects.flatMap((p) => p.members.map((m) => m.id)));
  return (entry: Entry) =>
    entry.thread.member !== undefined && ids.has(entry.thread.member);
};

/** The project, a channel, an agent, or the projects as a whole. */
export type Page =
  | { kind: 'home' }
  /** With the key of the thread whose message is open beside the list. */
  | { kind: 'inbox'; key?: string }
  | { kind: 'project'; id: string; editInstructions?: boolean }
  | { kind: 'channel'; project: string; id: string }
  | { kind: 'member'; id: string };

export interface ProjectWorld {
  clients: Client[];
  projects: Project[];
  page: Page | null;
  showPage: (page: Page) => void;
  moveProject: (id: string, before: string | null) => void;
}
export const ProjectContext = createContext<ProjectWorld>({
  clients: [],
  projects: [],
  page: null,
  showPage: () => {},
  moveProject: () => {},
});
export const useProjects = () => useContext(ProjectContext);

export type { Summary };
