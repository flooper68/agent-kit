import type {
  Channel,
  Member,
  Project,
  ProjectColor,
  ProjectIcon,
} from '@agent-kit/protocol';
import { newId, UserError } from './common.ts';
import { readProject } from './projects.ts';

// The changes that the app, the agents and `agent-kit` make to a project. Each
// gives the whole new record, which the service checks and keeps when newer.

export type MemberFields = Partial<Omit<Member, 'id' | 'icon'>> & {
  icon?: ProjectIcon | null;
};

const later = (project: Project, now: number) =>
  Math.max(now, project.updated + 1);
/** Checked as the route checks what an app sends. */
const checked = (project: Project) => readProject(project, project.id);

export const newProject = (
  name: string,
  description = '',
  now = Date.now(),
  appearance?: { color?: ProjectColor; icon?: ProjectIcon }
): Project =>
  checked({
    id: newId('p'),
    name,
    description,
    head: null,
    members: [],
    updated: now,
    ...(appearance?.color !== undefined && { color: appearance.color }),
    ...(appearance?.icon !== undefined && { icon: appearance.icon }),
  });

export const changeProject = (
  project: Project,
  change: {
    name?: string;
    description?: string;
    head?: string;
    paused?: boolean;
    archived?: boolean;
    notesBudget?: number;
    color?: ProjectColor;
    icon?: ProjectIcon;
  },
  now = Date.now()
) =>
  checked({
    ...project,
    ...(change.name !== undefined && { name: change.name }),
    ...(change.description !== undefined && {
      description: change.description,
    }),
    ...(change.head !== undefined && { head: change.head }),
    ...(change.paused !== undefined && { paused: change.paused }),
    ...(change.archived !== undefined && { archived: change.archived }),
    ...(change.notesBudget !== undefined && {
      notesBudget: change.notesBudget,
    }),
    ...(change.color !== undefined && { color: change.color }),
    ...(change.icon !== undefined && { icon: change.icon }),
    updated: later(project, now),
  });

/** Finds a channel in a project by id or name (preferring active over archived). */
export const findChannel = (project: Project, which: string): Channel => {
  const clean = which.trim().replace(/^#+/, '').trim();
  const list = project.channels ?? [];
  const found =
    list.find((c) => c.id === clean) ??
    list.find((c) => !c.archived && same(c.name, clean)) ??
    list.find((c) => same(c.name, clean));
  if (!found)
    throw new UserError(
      `Channel "${clean || '(none)'}" was not found in ${project.name}.`,
      404
    );
  return found;
};

export const addChannel = (
  project: Project,
  fields: { name: string; description?: string; members?: string[] },
  now = Date.now()
) => {
  const channel: Channel = {
    id: newId('c'),
    name: fields.name,
    ...(fields.description !== undefined
      ? { description: fields.description }
      : {}),
    ...(fields.members !== undefined ? { members: fields.members } : {}),
    createdAt: now,
  };
  const next = checked({
    ...project,
    channels: [...(project.channels ?? []), channel],
    updated: later(project, now),
  });
  return { project: next, channel: next.channels!.at(-1)! };
};

export const changeChannel = (
  project: Project,
  channelId: string,
  fields: {
    name?: string;
    description?: string;
    members?: string[] | null;
    archived?: boolean;
  },
  now = Date.now()
) => {
  const channels = (project.channels ?? []).map((c) => {
    if (c.id !== channelId) return c;
    const next: Channel = {
      ...c,
      ...(fields.name !== undefined ? { name: fields.name } : {}),
      ...(fields.description !== undefined
        ? { description: fields.description }
        : {}),
      ...(fields.archived !== undefined
        ? fields.archived
          ? { archived: true }
          : { archived: false }
        : {}),
    };
    if (fields.members === null) delete next.members;
    else if (fields.members !== undefined) next.members = fields.members;
    if (!next.archived) delete next.archived;
    return next;
  });
  const next = checked({
    ...project,
    channels,
    updated: later(project, now),
  });
  return {
    project: next,
    channel: next.channels!.find((c) => c.id === channelId)!,
  };
};

export const removeChannel = (
  project: Project,
  channelId: string,
  now = Date.now()
) =>
  checked({
    ...project,
    channels: (project.channels ?? []).filter((c) => c.id !== channelId),
    updated: later(project, now),
  });

/** The first agent of a project is its head of staff. */
export const addMember = (
  project: Project,
  fields: Omit<Member, 'id'>,
  now = Date.now()
) => {
  const member: Member = { id: newId('m'), ...fields };
  if (
    project.members.some(
      (m) => m.name.toLowerCase() === member.name.trim().toLowerCase()
    )
  )
    throw new UserError(`${project.name} already has an agent ${member.name}.`);
  const next = checked({
    ...project,
    head: project.head ?? member.id,
    members: [...project.members, member],
    updated: later(project, now),
  });
  return { project: next, member: next.members.at(-1)! };
};

export const changeMember = (
  project: Project,
  id: string,
  fields: MemberFields,
  now = Date.now()
) =>
  checked({
    ...project,
    members: project.members.map((m) => {
      if (m.id !== id) return m;
      const next: Member = {
        ...m,
        ...(Object.fromEntries(
          Object.entries(fields).filter(
            ([k, v]) => v !== undefined && !(k === 'icon' && v === null)
          )
        ) as Partial<Member>),
      };
      if (fields.icon === null) delete next.icon;
      return next;
    }),
    updated: later(project, now),
  });

/** Its threads stay. A removed head of staff hands over to the next agent. */
export const removeMember = (
  project: Project,
  id: string,
  now = Date.now()
) => {
  const members = project.members.filter((m) => m.id !== id);
  const channels = project.channels?.map((c) =>
    c.members === undefined
      ? c
      : { ...c, members: c.members.filter((m) => m !== id) }
  );
  return checked({
    ...project,
    members,
    ...(channels !== undefined && { channels }),
    head: project.head === id ? (members[0]?.id ?? null) : project.head,
    updated: later(project, now),
  });
};

export const same = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/** By its id or its name. */
export const findProject = (projects: Project[], which: string) => {
  const found =
    projects.find((p) => p.id === which) ??
    projects.filter((p) => same(p.name, which));
  if (!Array.isArray(found)) return found;
  if (found.length === 1) return found[0]!;
  throw new UserError(
    found.length
      ? `${found.length} projects are called ${which}. Use the id.`
      : `There is no project ${which}. Projects: ${projects.map((p) => `${p.name} (${p.id})`).join(', ') || 'none yet'}.`,
    found.length ? 400 : 404
  );
};

/** An agent by its id, its name, or "Project/Name". */
export const findMember = (projects: Project[], which: string) => {
  const slash = which.lastIndexOf('/');
  const within =
    slash > 0 ? [findProject(projects, which.slice(0, slash))] : projects;
  const name = slash > 0 ? which.slice(slash + 1) : which;
  const all = within.flatMap((project) =>
    project.members.map((member) => ({ project, member }))
  );
  const found =
    all.find(({ member }) => member.id === which) ??
    all.filter(({ member }) => same(member.name, name));
  if (!Array.isArray(found)) return found;
  if (found.length === 1) return found[0]!;
  throw new UserError(
    found.length
      ? `${found.length} agents are called ${name}. Write "Project/${name}" or use the id.`
      : `There is no agent ${which}.`,
    found.length ? 400 : 404
  );
};

/** One line for each agent, for people and agents alike. */
export const describe = (projects: Project[]) =>
  projects.length
    ? projects
        .map((p) => {
          const activeChannels = (p.channels ?? []).filter((c) => !c.archived);
          return [
            `${p.name} (${p.id})${p.paused ? ', paused' : ''}${p.archived ? ', archived' : ''}${p.description.trim() ? `: ${p.description.trim().split('\n')[0]}` : ''}`,
            ...(activeChannels.length
              ? [
                  `  Channels: ${activeChannels.map((c) => `#${c.name} (${c.id})`).join(', ')}`,
                ]
              : []),
            ...p.members.map(
              (m) =>
                `  - ${m.name} (${m.id})${p.head === m.id ? ', head of staff' : ''}${m.paused ? ', paused' : ''}: ${m.agent}${m.model ? ` ${m.model}` : ''}, ${m.permission}, on ${m.machine} in ${m.folder}`
            ),
          ].join('\n');
        })
        .join('\n')
    : 'There is no project yet.';
