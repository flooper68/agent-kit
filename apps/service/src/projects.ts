import type {
  AgentKind,
  Channel,
  HistorySearch,
  Lately,
  LatelyEntry,
  Member,
  PermissionLevel,
  Project,
  ProjectHistory,
  StartThread,
  Summary,
  SummaryVersions,
  Version,
} from '@agent-kit/protocol';
import { LEVELS, UserError } from './common.ts';
import type { Db } from './db.ts';
import type { createFeed } from './feed.ts';

// Projects and their agents. The app writes the same record to every machine;
// each machine keeps it whole and starts the threads of its own agents.

const KINDS: AgentKind[] = ['claude', 'codex', 'antigravity', 'fake'];
const ID = /^[\w-]{1,64}$/;
/** Earlier texts of a description or a role that are kept, beside the current one. */
export const KEPT_VERSIONS = 20;
const LONGEST = {
  name: 100,
  text: 20_000,
  members: 50,
  channels: 50,
  channelName: 60,
  channelDescription: 1_000,
};

const text = (value: unknown, what: string, longest = LONGEST.text) => {
  if (typeof value !== 'string') throw new UserError(`${what} must be a text.`);
  if (value.length > longest)
    throw new UserError(`${what} can have ${longest} characters.`);
  return value;
};
const name = (value: unknown, what: string) => {
  const found = text(value, what, LONGEST.name).trim();
  if (!found) throw new UserError(`${what} is empty.`);
  return found;
};
const id = (value: unknown, what: string) => {
  if (typeof value !== 'string' || !ID.test(value))
    throw new UserError(`${what} must be letters, digits, _ or -.`);
  return value;
};
const textOrNull = (value: unknown, what: string) =>
  value === null || value === undefined ? null : text(value, what);

const readMember = (input: unknown): Member => {
  const m = (input ?? {}) as Record<string, unknown>;
  const agent = m.agent as AgentKind;
  if (!KINDS.includes(agent))
    throw new UserError(`"agent" must be one of: ${KINDS.join(', ')}.`);
  const permission = m.permission as Member['permission'];
  if (!LEVELS.includes(permission))
    throw new UserError(`"permission" must be one of: ${LEVELS.join(', ')}.`);
  return {
    id: id(m.id, 'The id of an agent'),
    name: name(m.name, 'The name of an agent'),
    role: text(m.role, 'A role'),
    machine: name(m.machine, 'The machine of an agent'),
    folder: name(m.folder, 'The folder of an agent'),
    agent,
    model: textOrNull(m.model, '"model"'),
    effort: textOrNull(m.effort, '"effort"'),
    permission,
    ...(m.paused === true && { paused: true }),
  };
};

const readChannel = (input: unknown, memberIds: Set<string>): Channel => {
  const c = (input ?? {}) as Record<string, unknown>;
  const rawName = text(c.name, 'The name of a channel', LONGEST.channelName)
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .replace(/^#+/, '')
    .trim();
  if (!rawName) throw new UserError('The name of a channel is empty.');
  const description =
    c.description === undefined
      ? undefined
      : text(
          c.description,
          'The description of a channel',
          LONGEST.channelDescription
        ).trim();
  let members: string[] | undefined;
  if (c.members !== undefined) {
    if (!Array.isArray(c.members))
      throw new UserError('"members" of a channel must be a list.');
    const seen = new Set<string>();
    const kept: string[] = [];
    for (const entry of c.members) {
      const mid = id(entry, 'The id of a channel member');
      if (memberIds.has(mid) && !seen.has(mid)) {
        seen.add(mid);
        kept.push(mid);
      }
    }
    members = kept;
  }
  if (typeof c.createdAt !== 'number' || !Number.isFinite(c.createdAt))
    throw new UserError('"createdAt" of a channel must be a time.');
  return {
    id: id(c.id, 'The id of a channel'),
    name: rawName,
    ...(description ? { description } : {}),
    ...(members !== undefined ? { members } : {}),
    createdAt: c.createdAt,
    ...(c.archived === true && { archived: true }),
  };
};

/** What an app may send as a project. Anything else is refused with a reason. */
export const readProject = (input: unknown, at: string): Project => {
  const p = (input ?? {}) as Record<string, unknown>;
  if (p.id !== at)
    throw new UserError('The id of the project is not its address.');
  if (!Array.isArray(p.members))
    throw new UserError('"members" must be a list.');
  if (p.members.length > LONGEST.members)
    throw new UserError(`A project can have ${LONGEST.members} agents.`);
  const members = p.members.map(readMember);
  const memberIds = new Set(members.map((m) => m.id));
  if (memberIds.size < members.length)
    throw new UserError('Two agents have the same id.');
  let channels: Channel[] | undefined;
  if (p.channels !== undefined) {
    if (!Array.isArray(p.channels))
      throw new UserError('"channels" must be a list.');
    if (p.channels.length > LONGEST.channels)
      throw new UserError(`A project can have ${LONGEST.channels} channels.`);
    channels = p.channels.map((c) => readChannel(c, memberIds));
    if (new Set(channels.map((c) => c.id)).size < channels.length)
      throw new UserError('Two channels have the same id.');
    const activeNames = channels
      .filter((c) => !c.archived)
      .map((c) => c.name.toLowerCase());
    if (new Set(activeNames).size < activeNames.length)
      throw new UserError('Two channels have the same name.');
  }
  const head = p.head ?? null;
  if (head !== null && !members.some((m) => m.id === head))
    throw new UserError('The head of staff is not an agent of the project.');
  if (typeof p.updated !== 'number' || !Number.isFinite(p.updated))
    throw new UserError('"updated" must be a time.');
  return {
    id: id(p.id, 'The id of a project'),
    name: name(p.name, 'The name of a project'),
    description: text(p.description ?? '', 'A description'),
    head: head as string | null,
    members,
    ...(channels !== undefined && { channels }),
    updated: p.updated,
    ...(p.paused === true && { paused: true }),
    ...(p.archived === true && { archived: true }),
  };
};

/** A paused agent, or an agent of a paused project, starts nothing. */
export const isPaused = (project: Project, member: Member) =>
  Boolean(project.paused || member.paused);

/** Rows of Lately for each call. */
export const LATELY = 30;

/** The longest summary, in characters. */
export const SUMMARY_LONGEST = 6_000;

/** The latest entries of the feed that a thread starts with, and their length. */
export const ENTRIES = 6;
export const ENTRY_LONGEST = 300;

/** The part from the app, the same for every agent. The place to tune. */
export const HOW_IT_WORKS =
  'You are one agent of this project. This thread is one topic. Your earlier topics are not in this thread: search them with `history_search` when you need what was said or decided. When the topic is done, or when you learned something that your next thread must know, write your summary again with `summary_write`. It replaces the old one, so write all of it. Your next thread starts with it and with nothing else from this one. When you need the person, ask with `ask_owner` and end your turn: the answer comes into this thread, and meanwhile you take your next message. To give work to another agent of the project, or to ask it something, use `agent_send` with its name: its answer comes into this thread too.';

const cut = (text: string, longest: number) =>
  text.length > longest ? `${text.slice(0, longest - 1)}…` : text;
const firstLine = (text: string) => text.trim().split('\n')[0]?.trim() ?? '';

/**
 * What a thread of an agent starts with: the description, the role, the other
 * agents, the summary and the latest entries of its feed, then the app's part.
 */
export function startText({
  project,
  member,
  summary,
  entries = [],
  channel,
}: Found & { summary: string | null; entries?: string[]; channel?: Channel }) {
  const others = project.members.filter((m) => m.id !== member.id);
  const latest = entries.slice(-ENTRIES);
  return [
    `# The project: ${project.name}`,
    project.description.trim() || 'The project has no description yet.',
    ...(channel
      ? [
          `# Channel: #${channel.name}`,
          [
            channel.description?.trim(),
            `This topic is in the shared project channel #${channel.name}. Messages you send with \`agent_send\` stay in #${channel.name} automatically.`,
          ]
            .filter(Boolean)
            .join('\n\n'),
        ]
      : []),
    `# Your role: you are ${member.name}`,
    [
      project.head === member.id &&
        'You are the head of staff. What the person writes to the project comes to you. Your summary is what the person reads about the whole project. You can give work to the other agents with `agent_send`.',
      member.role.trim() || 'You have no role yet.',
    ]
      .filter(Boolean)
      .join('\n\n'),
    '# The other agents of the project',
    others.length
      ? others
          .map((m) => {
            const line = firstLine(m.role);
            return `- ${m.name}${project.head === m.id ? ', the head of staff' : ''}${line ? `: ${cut(line, ENTRY_LONGEST)}` : ''}`;
          })
          .join('\n')
      : 'You are the only agent of this project.',
    '# Your summary',
    summary?.trim() || 'You have no summary yet.',
    ...(latest.length
      ? [
          '# The latest entries of your feed',
          latest
            .map(
              (e) => `- ${cut(e.replace(/\s+/g, ' ').trim(), ENTRY_LONGEST)}`
            )
            .join('\n'),
        ]
      : []),
    '# How this works',
    HOW_IT_WORKS,
  ].join('\n\n');
}

export interface Found {
  project: Project;
  member: Member;
}

export type Projects = ReturnType<typeof createProjects>;
type Life = ReturnType<typeof createFeed>;

export function createProjects(deps: {
  db: Db;
  /** The names of this machine, now and before. */
  names: () => string[];
  onChange: () => void;
  /** Agents that were paused and may start again. */
  onGoOn?: (members: string[]) => void;
  /** Agents whose permission changed in an updated project record. */
  onPermission?: (
    project: Project,
    changed: { id: string; before: PermissionLevel; after: PermissionLevel }[]
  ) => Promise<void> | void;
  /** The threads of the agents, told as a feed. Asked only after the start. */
  life?: () => Life;
}) {
  const { db } = deps;
  const key = (id: string) => `project/${id}`;
  const descriptionKey = (project: string) => `history/${project}/description`;
  const roleKey = (member: string) => `history/${member}/role`;

  const list = (): Project[] =>
    db
      .metaWith('project/')
      .map(({ value }) => JSON.parse(value) as Project)
      .sort((a, b) => a.name.localeCompare(b.name));
  const get = (id: string) => {
    const value = db.getMeta(key(id));
    return value ? (JSON.parse(value) as Project) : null;
  };

  const versions = (k: string) =>
    JSON.parse(db.getMeta(k) ?? '[]') as Version[];
  /** Keeps the new text when it differs from the one before. */
  const keep = (k: string, text: string, at: number, by: string) => {
    const before = versions(k);
    if (before[0]?.text === text) return;
    const next = [{ text, at, by }, ...before].slice(0, KEPT_VERSIONS + 1);
    db.setMeta(k, JSON.stringify(next));
  };

  /** Remembered, so that no other machine brings them back. */
  const removed = () =>
    JSON.parse(db.getMeta('removed-projects') ?? '[]') as string[];

  /** A newer record replaces the one here. An older one changes nothing. */
  const put = async (project: Project, by = 'owner') => {
    if (removed().includes(project.id))
      throw new UserError('This project was removed.', 410);
    const now = get(project.id);
    if (now && now.updated >= project.updated) return now;
    db.transaction(() => {
      const at = project.updated;
      keep(descriptionKey(project.id), project.description, at, by);
      for (const m of project.members) keep(roleKey(m.id), m.role, at, by);
      db.setMeta(key(project.id), JSON.stringify(project));
    });
    deps.onChange();
    if (now) {
      const perm = project.members.flatMap((m) => {
        const was = now.members.find((w) => w.id === m.id);
        return was && was.permission !== m.permission
          ? [{ id: m.id, before: was.permission, after: m.permission }]
          : [];
      });
      if (perm.length) await deps.onPermission?.(project, perm);
      const goOn = project.members.filter((m) => {
        const was = now.members.find((w) => w.id === m.id);
        return was && isPaused(now, was) && !isPaused(project, m);
      });
      if (goOn.length) deps.onGoOn?.(goOn.map((m) => m.id));
    }
    return project;
  };

  const remove = (id: string) => {
    const now = get(id);
    if (!now) return;
    if (now.members.length)
      throw new UserError('Remove the agents of the project first.', 409);
    db.transaction(() => {
      db.deleteMeta(key(id));
      db.deleteMeta(descriptionKey(id));
      db.setMeta(
        'removed-projects',
        JSON.stringify([...removed(), id].slice(-500))
      );
    });
    deps.onChange();
  };

  const history = (id: string): ProjectHistory => {
    const project = get(id);
    if (!project) throw new UserError('There is no such project here.', 404);
    return {
      description: versions(descriptionKey(id)),
      roles: Object.fromEntries(
        project.members.map((m) => [m.id, versions(roleKey(m.id))])
      ),
    };
  };

  /** An agent whose threads run on this machine. */
  const member = (memberId: string): Found | null => {
    const names = deps.names();
    for (const project of list()) {
      const found = project.members.find((m) => m.id === memberId);
      if (found && names.includes(found.machine))
        return { project, member: found };
    }
    return null;
  };

  /** Whether an agent here is paused, by itself or with its project. */
  const paused = (memberId: string) => {
    const found = member(memberId);
    return found ? isPaused(found.project, found.member) : false;
  };

  const summaryKey = (member: string) => `summary/${member}`;
  const earlierKey = (member: string) => `summary-old/${member}`;
  const current = (memberId: string) => {
    const value = db.getMeta(summaryKey(memberId));
    return value ? (JSON.parse(value) as Summary) : null;
  };
  const known = (memberId: string) => {
    const found = member(memberId);
    if (!found)
      throw new UserError('This machine does not know the agent.', 404);
    return found;
  };

  /** The summary of an agent here, and the ones it replaced. */
  const summary = (memberId: string): SummaryVersions => {
    known(memberId);
    return {
      current: current(memberId),
      earlier: JSON.parse(
        db.getMeta(earlierKey(memberId)) ?? '[]'
      ) as Summary[],
    };
  };

  /** Replaces the whole summary. The one before is kept with the earlier ones. */
  const writeSummary = (
    memberId: string,
    text: string,
    by: Summary['by'],
    thread?: string
  ) => {
    known(memberId);
    if (text.length > SUMMARY_LONGEST)
      throw new UserError(
        `A summary can have ${SUMMARY_LONGEST.toLocaleString('en')} characters. This one has ${text.length.toLocaleString('en')}. Shorten it and write it again.`
      );
    const now = current(memberId);
    const next: Summary = {
      text,
      at: Math.max(Date.now(), (now?.at ?? 0) + 1),
      by,
      ...(thread && { thread }),
    };
    db.transaction(() => {
      if (now) {
        const { earlier } = summary(memberId);
        db.setMeta(
          earlierKey(memberId),
          JSON.stringify([now, ...earlier].slice(0, KEPT_VERSIONS))
        );
      }
      db.setMeta(summaryKey(memberId), JSON.stringify(next));
    });
    deps.onChange();
    return next;
  };

  /** The current summaries of the agents of this machine. */
  const summaries = () => {
    const all: Record<string, Summary> = {};
    for (const { value, key: k } of db.metaWith('summary/')) {
      const id = k.slice('summary/'.length);
      if (member(id)) all[id] = JSON.parse(value) as Summary;
    }
    return all;
  };

  /** Built once, when a thread starts or starts fresh. */
  const textFor = (found: Found, channel?: Channel) =>
    startText({
      ...found,
      channel,
      summary: current(found.member.id)?.text ?? null,
      entries:
        deps.life?.().latest(found.member.id, found.member.name, ENTRIES) ?? [],
    });

  /**
   * Who wrote to whom in the topics of the project here, and what its agents
   * changed, the newest first. Older than `before` when given.
   */
  const lately = (id: string, before?: number): Lately => {
    const project = get(id);
    if (!project) throw new UserError('There is no such project here.', 404);
    const names = deps.names();
    const here = project.members.filter((m) => names.includes(m.machine));
    // Only what an agent of the project changed; the person's own changes and
    // those of other programs are not news to the person.
    const nameOf = (by: string) =>
      project.members.find((m) => m.id === by)?.name;
    const changes = (
      k: string,
      what: 'role' | 'description',
      member?: string
    ) =>
      versions(k).flatMap((v, i, all): LatelyEntry[] => {
        const by = v.by === 'owner' ? undefined : nameOf(v.by);
        // The first text is how it began, no change, unless older ones were cut.
        return by && (i < all.length - 1 || all.length > KEPT_VERSIONS)
          ? [{ kind: 'change', by, what, ...(member && { member }), at: v.at }]
          : [];
      });
    const all = [
      ...(deps.life?.().messages(here, before, LATELY + 1) ?? []),
      ...changes(descriptionKey(id), 'description'),
      ...project.members.flatMap((m) => changes(roleKey(m.id), 'role', m.name)),
    ]
      .filter((e) => before === undefined || e.at < before)
      .sort((a, b) => b.at - a.at);
    // Rows of the same time as the last one all come, or `before` loses some.
    let end = Math.min(all.length, LATELY);
    while (end > 0 && end < all.length && all[end]!.at === all[end - 1]!.at)
      end++;
    return { entries: all.slice(0, end), more: all.length > end };
  };

  /** The topics of an agent here, the newest first. */
  const feed = (memberId: string, before?: number) => {
    known(memberId);
    return deps.life?.().feed(memberId, before) ?? { topics: [], more: false };
  };

  /** The topics of a project channel on this machine, the newest first. */
  const channelFeed = (
    projectId: string,
    channelId: string,
    before?: number
  ) => {
    const project = get(projectId);
    if (!project) throw new UserError('There is no such project here.', 404);
    if (!project.channels?.some((c) => c.id === channelId))
      throw new UserError('This project has no such channel.', 404);
    return (
      deps.life?.().channelFeed(projectId, channelId, before) ?? {
        topics: [],
        more: false,
      }
    );
  };

  /** The lines of the topics of an agent here that have the words. */
  const search = (
    memberId: string,
    words: string,
    options: { skip?: string; limit: number; size?: number }
  ): HistorySearch => {
    const { member } = known(memberId);
    return (
      deps.life?.().history(memberId, member.name, words, options) ?? {
        hits: [],
        more: false,
      }
    );
  };

  /** A topic of an agent starts with the agent's choices, whatever was sent. */
  const forStart = (input: StartThread): StartThread & { of?: Found } => {
    if (input.member === undefined) return input;
    const found = member(input.member);
    if (!found)
      throw new UserError('This machine does not know the agent.', 404);
    let channel: Channel | undefined;
    if (input.channel !== undefined) {
      channel = found.project.channels?.find((c) => c.id === input.channel);
      if (!channel)
        throw new UserError('This project has no such channel.', 404);
    }
    const { agent, model, effort, permission, folder } = found.member;
    return {
      ...input,
      instructions: textFor(found, channel),
      agent,
      model,
      effort,
      permission,
      folder,
      fast: false,
      of: found,
    };
  };

  /** The text for a fresh start of a thread of this agent, while it is here. */
  const freshText = (memberId: string, channelId?: string) => {
    const found = member(memberId);
    if (!found) return null;
    const channel = channelId
      ? found.project.channels?.find((c) => c.id === channelId)
      : undefined;
    return textFor(found, channel);
  };

  return {
    list,
    get,
    put,
    remove,
    history,
    member,
    forStart,
    freshText,
    summary,
    writeSummary,
    summaries,
    removed,
    feed,
    channelFeed,
    search,
    paused,
    lately,
  };
}
