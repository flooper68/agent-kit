import {
  AGENT_COLORS,
  DEFAULT_NOTES_BUDGET,
  NOTE_LONGEST,
  PROJECT_COLORS,
  PROJECT_ICONS,
  estimateTokens,
  fold,
  formatProjectNoteLine,
  mergeProjectNote,
  selectNotesForBudget,
  type ActivityEntry,
  type ActivityFilter,
  type AgentColor,
  type AgentKind,
  type Channel,
  type HistorySearch,
  type Lately,
  type LatelyEntry,
  type Member,
  type PermissionLevel,
  type Project,
  type ProjectActivity,
  type ProjectColor,
  type ProjectContextBudget,
  type ProjectHistory,
  type ProjectIcon,
  type ProjectNote,
  type ProjectNotesList,
  type ProjectSearchHit,
  type ProjectSearchResult,
  type ServerEvent,
  type SessionInjectedContext,
  type StartThread,
  type Summary,
  type SummaryVersions,
  type Thread,
  type Version,
} from '@agent-kit/protocol';
import { LEVELS, newId, UserError } from './common.ts';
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
  let color: AgentColor | undefined;
  if (m.color !== undefined) {
    if (
      typeof m.color !== 'string' ||
      !(AGENT_COLORS as readonly string[]).includes(m.color)
    )
      throw new UserError(
        `"color" of an agent must be one of: ${AGENT_COLORS.join(', ')}.`
      );
    color = m.color as AgentColor;
  }
  let icon: ProjectIcon | undefined;
  if (m.icon !== undefined && m.icon !== null) {
    if (
      typeof m.icon !== 'string' ||
      !(PROJECT_ICONS as readonly string[]).includes(m.icon)
    )
      throw new UserError(
        `"icon" of an agent must be one of: ${PROJECT_ICONS.join(', ')}.`
      );
    icon = m.icon as ProjectIcon;
  }
  let elasticMachine: string | undefined;
  if (m.elasticMachine !== undefined && m.elasticMachine !== null) {
    if (typeof m.elasticMachine !== 'string' || !m.elasticMachine.trim()) {
      throw new UserError('"elasticMachine" must be a non-empty id.');
    }
    elasticMachine = m.elasticMachine.trim();
  }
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
    ...(color !== undefined && { color }),
    ...(icon !== undefined && { icon }),
    ...(elasticMachine !== undefined && { elasticMachine }),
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
  let notesBudget: number | undefined;
  if (p.notesBudget !== undefined) {
    if (
      typeof p.notesBudget !== 'number' ||
      !Number.isInteger(p.notesBudget) ||
      p.notesBudget < 0 ||
      p.notesBudget > 20_000
    )
      throw new UserError(
        '"notesBudget" must be an integer between 0 and 20000.'
      );
    notesBudget = p.notesBudget;
  }
  let color: ProjectColor | undefined;
  if (p.color !== undefined) {
    if (
      typeof p.color !== 'string' ||
      !(PROJECT_COLORS as readonly string[]).includes(p.color)
    )
      throw new UserError(
        `"color" of a project must be one of: ${PROJECT_COLORS.join(', ')}.`
      );
    color = p.color as ProjectColor;
  }
  let icon: ProjectIcon | undefined;
  if (p.icon !== undefined) {
    if (
      typeof p.icon !== 'string' ||
      !(PROJECT_ICONS as readonly string[]).includes(p.icon)
    )
      throw new UserError(
        `"icon" of a project must be one of: ${PROJECT_ICONS.join(', ')}.`
      );
    icon = p.icon as ProjectIcon;
  }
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
    ...(notesBudget !== undefined && { notesBudget }),
    ...(color !== undefined && { color }),
    ...(icon !== undefined && { icon }),
  };
};

/** A paused agent, or an agent of a paused project, starts nothing. */
export const isPaused = (project: Project, member: Member) =>
  Boolean(project.paused || member.paused);

/** Rows of Lately for each call. */
export const LATELY = 30;

/** The longest summary, in characters (legacy 0.5 API). */
export const SUMMARY_LONGEST = 6_000;

/** The max length of a single line in the agent roster. */
export const ENTRY_LONGEST = 300;
/** Max notes accepted in one sync batch. */
const MAX_NOTES_SYNC = 500;
/** Upper bound for valid JS Date timestamps (ms since 1970). */
const MAX_DATE_MS = 8.64e15;
const validTime = (value: unknown, fallback: number, what: string) => {
  if (value === undefined) return fallback;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > MAX_DATE_MS
  )
    throw new UserError(`${what} must be a valid timestamp.`);
  return Math.floor(value);
};
const cleanByName = (raw: unknown) =>
  typeof raw === 'string' && raw.trim()
    ? raw.replace(/\s+/g, ' ').trim().slice(0, 100)
    : undefined;

/** The part from the app, the same for every agent. The place to tune. */
export const HOW_IT_WORKS =
  'You are one agent of this project. This session is one topic; earlier topics are not loaded here — use `history_search` when you need past context. When you learn a durable fact or decision the whole project should know in future topics, append a short note with `note_add` (at most 500 characters; notes are append-only and never rewritten). In a channel topic, mention another agent with `@Name` to bring them in; outside a channel, use `agent_send`. When you need the person, ask with `ask_owner` and end your turn.';

const cut = (text: string, longest: number) =>
  text.length > longest ? `${text.slice(0, longest - 1)}…` : text;
const firstLine = (text: string) => text.trim().split('\n')[0]?.trim() ?? '';

export type SessionContextSnapshot = Omit<
  SessionInjectedContext,
  'messages' | 'totalTokens'
>;

/**
 * Builds both the start instructions text and the structured context snapshot
 * actually injected into an agent's session (single source of truth).
 */
export function startContext({
  project,
  member,
  notes = [],
  channel,
  legacySummary,
}: Found & {
  notes?: ProjectNote[];
  channel?: Channel;
  legacySummary?: string | null;
}): { text: string; snapshot: SessionContextSnapshot } {
  const others = project.members.filter((m) => m.id !== member.id);
  const budget = project.notesBudget ?? DEFAULT_NOTES_BUDGET;
  const { included, usedTokens, omittedCount } = selectNotesForBudget(
    notes,
    budget
  );
  let notesSection: string;
  if (included.length) {
    const lines = included.map(formatProjectNoteLine);
    if (omittedCount > 0) {
      lines.push(
        `… and ${omittedCount} older ${omittedCount === 1 ? 'note' : 'notes'} (outside the ${budget}-token budget; use note_list to read them).`
      );
    }
    notesSection = lines.join('\n');
  } else if (omittedCount > 0) {
    notesSection = `No notes fit inside the ${budget}-token budget (${omittedCount} older ${omittedCount === 1 ? 'note' : 'notes'} omitted).`;
  } else if (legacySummary?.trim()) {
    notesSection = `Legacy summary (migrating to project notes):\n${legacySummary.trim()}`;
  } else {
    notesSection = 'No project notes yet.';
  }
  const projectInstructions =
    project.description.trim() || 'The project has no instructions yet.';
  const channelText = channel
    ? [
        channel.description?.trim(),
        `This topic is in the shared project channel #${channel.name}.`,
      ]
        .filter(Boolean)
        .join('\n\n')
    : undefined;
  const isHead = project.head === member.id;
  const roleBody = [
    isHead &&
      'You are the head of staff. You coordinate the project, can delegate to other agents, and can remove outdated project notes with `note_remove`.',
    member.role.trim() || 'You have no role yet.',
  ]
    .filter(Boolean)
    .join('\n\n');
  const text = [
    `# The project: ${project.name}`,
    projectInstructions,
    ...(channel && channelText
      ? [`# Channel: #${channel.name}`, channelText]
      : []),
    `# Your role: you are ${member.name}`,
    roleBody,
    '# The other agents of the project',
    others.length
      ? others
          .map((m) => {
            const line = firstLine(m.role);
            return `- ${m.name}${project.head === m.id ? ', the head of staff' : ''}${line ? `: ${cut(line, ENTRY_LONGEST)}` : ''}`;
          })
          .join('\n')
      : 'You are the only agent of this project.',
    '# Project notes',
    notesSection,
    '# How this works',
    HOW_IT_WORKS,
  ].join('\n\n');

  const snapshot: SessionContextSnapshot = {
    capturedAt: Date.now(),
    instructions: text,
    project: {
      id: project.id,
      name: project.name,
      instructions: project.description.trim(),
      tokens: estimateTokens(project.description.trim()),
    },
    ...(channel &&
      channelText !== undefined && {
        channel: {
          id: channel.id,
          name: channel.name,
          ...(channel.description?.trim() && {
            description: channel.description.trim(),
          }),
          tokens: estimateTokens(channelText),
        },
      }),
    role: {
      memberId: member.id,
      memberName: member.name,
      isHead,
      text: member.role.trim(),
      tokens: estimateTokens(roleBody),
    },
    notes: {
      items: included.map((n) => ({
        id: n.id,
        text: n.text,
        by: n.by,
        ...(n.byName && { byName: n.byName }),
        at: n.at,
        tokens: estimateTokens(formatProjectNoteLine(n)),
      })),
      budgetTokens: budget,
      usedTokens:
        !included.length && !omittedCount && legacySummary?.trim()
          ? estimateTokens(legacySummary.trim())
          : usedTokens,
      omittedCount,
      ...(!included.length &&
        !omittedCount &&
        legacySummary?.trim() && { legacySummary: legacySummary.trim() }),
    },
  };
  return { text, snapshot };
}

/**
 * What a session of an agent starts with: project instructions, optional
 * channel context, the agent's role, the other agents, the newest project
 * notes within the token budget, and how this works.
 */
export function startText(
  args: Found & {
    notes?: ProjectNote[];
    channel?: Channel;
    legacySummary?: string | null;
  }
) {
  return startContext(args).text;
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
  /** Publishes incremental note events over WebSocket. */
  publish?: (event: ServerEvent) => void;
  /** Agents that were paused and may start again. */
  onGoOn?: (members: string[]) => void;
  /** Agents whose permission changed in an updated project record. */
  onPermission?: (
    project: Project,
    changed: { id: string; before: PermissionLevel; after: PermissionLevel }[]
  ) => Promise<void> | void;
  /** The threads of the agents, told as a feed. Asked only after the start. */
  life?: () => Life;
  /** Lists threads on this machine for unified project activity and search. */
  threads?: () => Thread[];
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
      db.deleteProjectNotes(id);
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

  /** Saves a project note and broadcasts it over WebSocket. */
  const saveAndPublishNote = (note: ProjectNote) => {
    const seq = db.saveProjectNote(note);
    deps.publish?.({
      type: 'project_note',
      seq,
      note: structuredClone(note),
    });
    return note;
  };

  /** Lists project notes (newest first) along with budget selection metadata. */
  const notes = (
    projectId: string,
    opts?: { includeRemoved?: boolean }
  ): ProjectNotesList => {
    const project = get(projectId);
    if (!project) throw new UserError('There is no such project here.', 404);
    const all = db.projectNotes(projectId);
    const budgetTokens = project.notesBudget ?? DEFAULT_NOTES_BUDGET;
    const { included, omittedCount, usedTokens } = selectNotesForBudget(
      all,
      budgetTokens
    );
    return {
      notes: opts?.includeRemoved ? all : all.filter((n) => !n.removed),
      budgetTokens,
      includedIds: included.map((n) => n.id),
      usedTokens,
      omittedCount,
    };
  };

  /** Appends a short note to the shared project note log. */
  const addNote = (
    projectId: string,
    input: {
      id?: string;
      text: string;
      by: string;
      byName?: string;
      at?: number;
      thread?: string;
    }
  ): ProjectNote => {
    const project = get(projectId);
    if (!project) throw new UserError('There is no such project here.', 404);
    const body = text(input.text, 'A note', NOTE_LONGEST).trim();
    if (!body) throw new UserError('The note is empty.');
    const noteId = input.id ? id(input.id, 'The note id') : newId('pn', 12);
    const existing = db.projectNote(noteId);
    if (existing && existing.projectId !== projectId)
      throw new UserError('Note id belongs to another project.', 409);
    const by = text(input.by, '"by"', 100).trim();
    if (!by) throw new UserError('"by" is empty.');
    const byName =
      cleanByName(input.byName) ??
      (by === 'owner'
        ? 'Owner'
        : project.members.find((m) => m.id === by)?.name);
    const at = validTime(input.at, Date.now(), '"at"');
    const thread =
      typeof input.thread === 'string' && input.thread.trim()
        ? input.thread.trim().slice(0, 128)
        : undefined;
    const candidate: ProjectNote = {
      id: noteId,
      projectId,
      text: body,
      by,
      ...(byName ? { byName } : {}),
      at,
      ...(thread ? { thread } : {}),
    };
    const { note, changed } = mergeProjectNote(existing, candidate);
    return changed ? saveAndPublishNote(note) : note;
  };

  /** Tombstones a project note (allowed for owner and head of staff). */
  const removeNote = (
    projectId: string,
    noteId: string,
    by: string,
    at?: number
  ): ProjectNote => {
    const project = get(projectId);
    if (!project) throw new UserError('There is no such project here.', 404);
    const existing = db.projectNote(id(noteId, 'The note id'));
    if (!existing || existing.projectId !== projectId)
      throw new UserError('There is no such project note.', 404);
    if (existing.removed) return existing;
    const rawRemovedAt = validTime(at, Date.now(), '"at"');
    const removedAt = Math.min(
      MAX_DATE_MS,
      Math.max(rawRemovedAt, existing.at + 1)
    );
    const updated: ProjectNote = {
      ...existing,
      removed: true,
      removedAt,
      removedBy: text(by, '"by"', 100).trim() || 'owner',
    };
    return saveAndPublishNote(updated);
  };

  /** Idempotently merges a batch of project notes from another machine. */
  const syncNotes = (
    projectId: string,
    incoming: unknown
  ): { applied: number; notes: ProjectNote[] } => {
    const project = get(projectId);
    if (!project) throw new UserError('There is no such project here.', 404);
    if (!Array.isArray(incoming))
      throw new UserError('"notes" must be a list.');
    if (incoming.length > MAX_NOTES_SYNC)
      throw new UserError(`Sync accepts at most ${MAX_NOTES_SYNC} notes.`);
    // Validate the whole batch before mutating SQLite or broadcasting.
    const candidates: ProjectNote[] = [];
    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object') continue;
      const n = raw as Record<string, unknown>;
      const noteId = id(n.id, 'The note id');
      if (n.projectId !== projectId) continue;
      const body = text(n.text, 'A note', NOTE_LONGEST).trim();
      if (!body) continue;
      const by = text(n.by, '"by"', 100).trim();
      if (!by) continue;
      const at = validTime(n.at, Date.now(), '"at"');
      const byName = cleanByName(n.byName);
      const thread =
        typeof n.thread === 'string' && n.thread.trim()
          ? n.thread.trim().slice(0, 128)
          : undefined;
      const removed = n.removed === true;
      const removedAt = removed
        ? validTime(n.removedAt, Math.min(MAX_DATE_MS, at + 1), '"removedAt"')
        : undefined;
      const removedBy =
        removed && typeof n.removedBy === 'string' && n.removedBy.trim()
          ? n.removedBy.trim().slice(0, 100)
          : undefined;
      candidates.push({
        id: noteId,
        projectId,
        text: body,
        by,
        ...(byName ? { byName } : {}),
        at,
        ...(thread ? { thread } : {}),
        ...(removed
          ? {
              removed: true,
              ...(removedAt !== undefined ? { removedAt } : {}),
              ...(removedBy ? { removedBy } : {}),
            }
          : {}),
      });
    }
    const published: { seq: number; note: ProjectNote }[] = [];
    db.transaction(() => {
      for (const candidate of candidates) {
        const existing = db.projectNote(candidate.id);
        if (existing && existing.projectId !== projectId) continue;
        const { note, changed } = mergeProjectNote(existing, candidate);
        if (changed) {
          const seq = db.saveProjectNote(note);
          published.push({ seq, note });
        }
      }
    });
    for (const { seq, note } of published) {
      deps.publish?.({
        type: 'project_note',
        seq,
        note: structuredClone(note),
      });
    }
    return { applied: published.length, notes: db.projectNotes(projectId) };
  };

  /** Built once, when a thread starts or starts fresh. */
  const contextFor = (found: Found, channel?: Channel) => {
    const projectNotes = db.projectNotes(found.project.id);
    const hasActiveNotes = projectNotes.some((n) => !n.removed);
    return startContext({
      ...found,
      channel,
      notes: projectNotes,
      legacySummary: hasActiveNotes
        ? null
        : (current(found.member.id)?.text ?? null),
    });
  };
  const textFor = (found: Found, channel?: Channel) =>
    contextFor(found, channel).text;

  /** Estimated token breakdown of a project's start context. */
  const contextBudget = (
    projectId: string,
    memberId?: string,
    channelId?: string
  ): ProjectContextBudget => {
    const project = get(projectId);
    if (!project) throw new UserError('There is no such project here.', 404);
    let m: Member | undefined;
    if (memberId !== undefined) {
      m = project.members.find((x) => x.id === memberId);
      if (!m) throw new UserError('This project has no such agent.', 404);
    } else {
      m = project.members[0];
    }
    const ch = channelId
      ? project.channels?.find((c) => c.id === channelId)
      : undefined;
    const all = db.projectNotes(projectId);
    const budget = project.notesBudget ?? DEFAULT_NOTES_BUDGET;
    const { included, omittedCount, usedTokens } = selectNotesForBudget(
      all,
      budget
    );
    const instructionsTokens = estimateTokens(project.description.trim());
    const roleTokens = m ? estimateTokens(m.role.trim()) : 0;
    const totalTokens = m
      ? estimateTokens(textFor({ project, member: m }, ch))
      : instructionsTokens + usedTokens;
    return {
      instructionsTokens,
      roleTokens,
      notesTokens: usedTokens,
      notesIncluded: included.length,
      notesOmitted: omittedCount,
      notesBudget: budget,
      totalTokens,
    };
  };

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

  /** Unified project activity log: messages, work sessions, notes, and changes, newest first. */
  const activity = (
    projectId: string,
    opts?: {
      kind?: ActivityFilter;
      before?: number;
      limit?: number;
      allowedChannels?: Set<string>;
    }
  ): ProjectActivity => {
    const project = get(projectId);
    if (!project) throw new UserError('There is no such project here.', 404);
    const kind: ActivityFilter = opts?.kind ?? 'all';
    const rawLimit = opts?.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(100, Math.floor(rawLimit)))
        : LATELY;
    const before =
      typeof opts?.before === 'number' && Number.isFinite(opts.before)
        ? opts.before
        : undefined;
    const names = deps.names();
    const here = project.members.filter((m) => names.includes(m.machine));
    const memberName = (mid: string) =>
      project.members.find((m) => m.id === mid)?.name;
    const channelName = (cid: string) =>
      project.channels?.find((c) => c.id === cid)?.name ?? cid;
    const all: ActivityEntry[] = [];

    if (kind === 'all' || kind === 'messages') {
      for (const m of db.projectChannelMessages(projectId)) {
        if (opts?.allowedChannels && !opts.allowedChannels.has(m.channelId))
          continue;
        all.push({
          kind: 'message',
          at: m.createdAt,
          channel: m.channelId,
          channelName: channelName(m.channelId),
          topicId: m.replyTo ?? m.id,
          messageId: m.id,
          from: m.author.kind === 'person' ? null : m.author.name,
          text: cut(m.text.replace(/\s+/g, ' ').trim(), 240),
        });
      }
      for (const e of deps.life?.().messages(here, before, limit + 1, true) ??
        []) {
        if (e.kind !== 'message' || e.channel) continue;
        all.push({
          kind: 'message',
          at: e.at,
          thread: e.thread,
          from: e.from,
          to: e.to,
          text: e.text,
        });
      }
    }

    if (kind === 'all' || kind === 'work') {
      for (const t of deps.threads?.() ?? []) {
        if (t.project !== projectId || !t.member) continue;
        if (
          t.channel &&
          opts?.allowedChannels &&
          !opts.allowedChannels.has(t.channel)
        )
          continue;
        all.push({
          kind: 'work',
          at: t.updatedAt,
          thread: t.id,
          member: t.member,
          memberName: memberName(t.member) ?? t.member,
          title: t.title,
          status: t.status,
          ...(t.channel ? { channel: t.channel } : {}),
          ...(t.channelReplyTo ? { topicId: t.channelReplyTo } : {}),
        });
      }
    }

    if (kind === 'all' || kind === 'notes') {
      for (const n of db.projectNotes(projectId)) {
        all.push({
          kind: 'note',
          at: n.at,
          action: 'added',
          noteId: n.id,
          by: n.by,
          ...(n.byName ? { byName: n.byName } : {}),
          text: n.text,
        });
        if (n.removed) {
          const remover = n.removedBy ?? 'owner';
          const removerName =
            remover === 'owner' ? 'Owner' : (memberName(remover) ?? remover);
          all.push({
            kind: 'note',
            at: n.removedAt ?? n.at + 1,
            action: 'removed',
            noteId: n.id,
            by: remover,
            byName: removerName,
            text: n.text,
          });
        }
      }
    }

    if (kind === 'all' || kind === 'changes') {
      const addChanges = (
        k: string,
        what: 'instructions' | 'role',
        member?: string
      ) => {
        const list = versions(k);
        list.forEach((v, i) => {
          if (i === list.length - 1 && list.length <= KEPT_VERSIONS) return;
          const by = v.by === 'owner' ? 'Owner' : (memberName(v.by) ?? v.by);
          all.push({
            kind: 'change',
            at: v.at,
            by,
            what,
            ...(member ? { member } : {}),
          });
        });
      };
      addChanges(descriptionKey(projectId), 'instructions');
      for (const m of project.members)
        addChanges(roleKey(m.id), 'role', m.name);
    }

    const filtered = all
      .filter((e) => before === undefined || e.at < before)
      .sort((a, b) => b.at - a.at);
    let end = Math.min(filtered.length, limit);
    while (
      end > 0 &&
      end < filtered.length &&
      filtered[end]!.at === filtered[end - 1]!.at
    )
      end++;
    return { entries: filtered.slice(0, end), more: filtered.length > end };
  };

  /** Unified search across project channels, notes, and local agent threads, newest first. */
  const searchProject = (
    projectId: string,
    query: string,
    opts?: {
      channel?: string;
      limit?: number;
      allowedChannels?: Set<string>;
    }
  ): ProjectSearchResult => {
    const project = get(projectId);
    if (!project) throw new UserError('There is no such project here.', 404);
    const trimmed = query.trim();
    const wanted = fold(trimmed);
    if (!wanted) throw new UserError('Give words to search.');
    const rawLimit = opts?.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(50, Math.floor(rawLimit)))
        : 20;
    const channelNames = new Map(
      (project.channels ?? []).map((c) => [c.id, c.name])
    );
    const snippetOf = (raw: string) => {
      const text = raw.replace(/\s+/g, ' ').trim();
      const idx = fold(text).indexOf(wanted);
      if (idx < 0 || text.length <= 200) return cut(text, 200);
      const start = Math.max(0, idx - 60);
      const end = Math.min(text.length, start + 200);
      return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
    };

    const hits: ProjectSearchHit[] = [];

    // 1. Channel messages
    for (const m of db.projectChannelMessages(projectId)) {
      if (opts?.channel && m.channelId !== opts.channel) continue;
      if (opts?.allowedChannels && !opts.allowedChannels.has(m.channelId))
        continue;
      if (!fold(m.text).includes(wanted)) continue;
      hits.push({
        kind: 'message',
        at: m.createdAt,
        id: m.id,
        snippet: snippetOf(m.text),
        channel: m.channelId,
        channelName: channelNames.get(m.channelId) ?? m.channelId,
        topicId: m.replyTo ?? m.id,
        by: m.author.kind === 'person' ? null : m.author.name,
      });
    }

    // 2. Active project notes (unless scoped strictly to one channel)
    if (!opts?.channel) {
      for (const n of db.projectNotes(projectId)) {
        if (n.removed) continue;
        if (!fold(n.text).includes(wanted)) continue;
        hits.push({
          kind: 'note',
          at: n.at,
          id: n.id,
          snippet: snippetOf(n.text),
          by: n.byName ?? (n.by === 'owner' ? 'Owner' : n.by),
        });
      }
    }

    // 3. Local agent threads of the project (messages & titles)
    const projectThreads = (deps.threads?.() ?? []).filter((t) => {
      if (t.project !== projectId || !t.member) return false;
      if (opts?.channel && t.channel !== opts.channel) return false;
      if (
        t.channel &&
        opts?.allowedChannels &&
        !opts.allowedChannels.has(t.channel)
      )
        return false;
      return true;
    });
    if (projectThreads.length) {
      const byId = new Map(projectThreads.map((t) => [t.id, t]));
      const { lines } = db.searchIn(
        projectThreads.map((t) => t.id),
        trimmed,
        limit + 1,
        200
      );
      const seenThreads = new Set<string>();
      for (const line of lines) {
        const t = byId.get(line.threadId);
        if (!t) continue;
        seenThreads.add(t.id);
        hits.push({
          kind: 'thread',
          at: line.createdAt,
          id: line.itemId,
          snippet: line.text,
          thread: t.id,
          title: t.title,
          ...(t.channel
            ? {
                channel: t.channel,
                channelName: channelNames.get(t.channel) ?? t.channel,
              }
            : {}),
          ...(t.channelReplyTo ? { topicId: t.channelReplyTo } : {}),
        });
      }
      for (const t of projectThreads) {
        if (seenThreads.has(t.id)) continue;
        if (!fold(t.title).includes(wanted)) continue;
        hits.push({
          kind: 'thread',
          at: t.updatedAt,
          id: t.id,
          snippet: t.title,
          thread: t.id,
          title: t.title,
          ...(t.channel
            ? {
                channel: t.channel,
                channelName: channelNames.get(t.channel) ?? t.channel,
              }
            : {}),
          ...(t.channelReplyTo ? { topicId: t.channelReplyTo } : {}),
        });
      }
    }

    hits.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
    return { hits: hits.slice(0, limit), more: hits.length > limit };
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
  const forStart = (
    input: StartThread
  ): StartThread & { of?: Found; injectedContext?: SessionContextSnapshot } => {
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
    const { agent, model, effort, permission, folder, elasticMachine } =
      found.member;
    const built = contextFor(found, channel);
    return {
      ...input,
      instructions: built.text,
      injectedContext: built.snapshot,
      agent,
      model,
      effort,
      permission,
      folder,
      ...(elasticMachine && { elasticMachine }),
      fast: false,
      of: found,
    };
  };

  /** Both the text and structured snapshot for a fresh start (/clear) of an agent thread. */
  const freshContext = (memberId: string, channelId?: string) => {
    const found = member(memberId);
    if (!found) return null;
    const channel = channelId
      ? found.project.channels?.find((c) => c.id === channelId)
      : undefined;
    return contextFor(found, channel);
  };

  /** The text for a fresh start of a thread of this agent, while it is here. */
  const freshText = (memberId: string, channelId?: string) =>
    freshContext(memberId, channelId)?.text ?? null;

  return {
    list,
    get,
    put,
    remove,
    history,
    member,
    forStart,
    freshContext,
    freshText,
    summary,
    writeSummary,
    summaries,
    notes,
    addNote,
    removeNote,
    syncNotes,
    contextBudget,
    removed,
    feed,
    channelFeed,
    search,
    searchProject,
    activity,
    paused,
    lately,
  };
}
