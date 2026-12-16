import { createContext, useContext } from 'react';
import type { Member, Project, Summary } from '@agent-kit/protocol';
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
      if (!known || project.updated > known.updated)
        newest.set(project.id, project);
    }
  return [...newest.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const removedOf = (clients: Client[]) => [
  ...outbox.removed,
  ...clients.flatMap((c) => c.machine?.removedProjects ?? []),
];

export const projectsOf = (clients: Client[]) =>
  mergeProjects(
    [...clients.map((c) => c.machine?.projects), outbox.written],
    removedOf(clients)
  );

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
      if (there && there.updated >= project.updated) continue;
      send(`${id}/${project.id}/${project.updated}`, () =>
        client.call('PUT', `projects/${project.id}`, project)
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
      c.machine!.projects!.some((q) => q.id === p.id && q.updated >= p.updated);
    outbox.forget({
      written: outbox.written
        .filter((p) => clients.every((c) => has(c, p)))
        .map((p) => p.id),
      removed: outbox.removed.filter((id) =>
        clients.every((c) => !c.machine!.projects!.some((p) => p.id === id))
      ),
    });
  }
}

/**
 * Writes a project to every machine: now to those that are online, the first
 * of which checks it, and later to the others. Throws when it is refused.
 */
export async function saveProject(clients: Client[], project: Project) {
  const first = clients.find((c) => c.state === 'online');
  if (first) await first.call('PUT', `projects/${project.id}`, project);
  outbox.write(project);
  syncProjects(clients);
}

/** Only a project without agents. Throws when a machine refuses. */
export async function removeProject(clients: Client[], id: string) {
  const first = clients.find((c) => c.state === 'online');
  if (first) await first.call('DELETE', `projects/${id}`);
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
  change: Partial<Pick<Project, 'name' | 'description' | 'head' | 'paused'>>
): Project => ({ ...project, ...change, updated: later(project) });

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
  fields: Partial<Omit<Member, 'id'>>
): Project => ({
  ...project,
  members: project.members.map((m) => (m.id === id ? { ...m, ...fields } : m)),
  updated: later(project),
});

/** Its threads stay. A removed head of staff hands over to the next agent. */
export function removeMember(project: Project, id: string): Project {
  const members = project.members.filter((m) => m.id !== id);
  return {
    ...project,
    members,
    head: project.head === id ? (members[0]?.id ?? null) : project.head,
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

/** A thread of an agent that the app knows lives under the agent. */
export const ofAgent = (projects: Project[]) => {
  const ids = new Set(projects.flatMap((p) => p.members.map((m) => m.id)));
  return (entry: Entry) =>
    entry.thread.member !== undefined && ids.has(entry.thread.member);
};

/** The project, the agent, or the projects as a whole. */
export type Page =
  | { kind: 'home' }
  /** With the key of the thread whose message is open beside the list. */
  | { kind: 'inbox'; key?: string }
  | { kind: 'project'; id: string }
  | { kind: 'member'; id: string };

export interface ProjectWorld {
  clients: Client[];
  projects: Project[];
  page: Page | null;
  showPage: (page: Page) => void;
}
export const ProjectContext = createContext<ProjectWorld>({
  clients: [],
  projects: [],
  page: null,
  showPage: () => {},
});
export const useProjects = () => useContext(ProjectContext);

export type { Summary };
