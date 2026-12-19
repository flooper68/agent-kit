import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename } from 'node:path';
import type { ElasticController } from './elastic/controller.ts';
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  AGENT_COLORS,
  AGENT_REACTIONS,
  NOTE_LONGEST,
  PROJECT_COLORS,
  PROJECT_ICONS,
  agentProblem,
  estimateTokens,
  formatProjectNoteLine,
  tokensText,
  COMMANDS,
  commandOf,
  fold,
  keysOfAll,
  keysText,
  parseKeys,
  type ActivityFilter,
  type AgentInfo,
  type ChannelMessage,
  type FeedEntry,
  type Machine,
  type Member,
  type Outcome,
  type PermissionLevel,
  type Sender,
  type Shortcuts,
  type StartThread,
  type Schedule,
  type Search,
  type Thread,
  type Version,
  type When,
} from '@agent-kit/protocol';
import type { Calling } from './caller.ts';
import { less, LEVELS, message, UserError } from './common.ts';
import type { Channels } from './channels.ts';
import type { Events } from './events.ts';
import type { Files } from './files.ts';
import { fromHome, noFolder, toHome } from './folders.ts';
import type { Forwards } from './forwards.ts';
import {
  NOT_ITS_THREAD,
  Unreachable,
  type PeerInfo,
  type PeerMessage,
  type Peers,
} from './peers.ts';
import { isInside, isWorktreeOf } from './places.ts';
import { checkChoices, LEAST_COMPACT } from './check.ts';
import { INSTRUCTIONS, INSTRUCTIONS_OUTSIDE, shorten } from './prompts.ts';
import {
  addChannel,
  addMember,
  changeChannel,
  changeMember,
  changeProject,
  describe as describeProjects,
  findChannel,
  findMember,
  same,
  findProject,
  newProject,
  removeChannel,
  removeMember,
} from './project-changes.ts';
import { isPaused, type Projects } from './projects.ts';
import type { Threads } from './threads.ts';
import type { Updates } from './updates.ts';

// What agents can do with other threads, offered as an MCP server.

/** Tools that a program outside Agent Kit does not get. */
const THREADS_ONLY = [
  'app_shortcut',
  'show_visual',
  'service_update',
  'ask_owner',
  'port_forward',
  'port_unforward',
];
/** Only for a person, in a terminal: removing asks the person first. */
const OUTSIDE_ONLY = ['project_remove', 'agent_remove'];
/** Asked again after a lost answer, these give the same answer and do nothing twice. */
const ONCE = ['thread_unsend', 'thread_schedule', 'thread_unschedule'];
/** Threads that thread_search names at most, of each kind. */
const SEARCH_MOST = 10;
/** Versions of a text that project_history shows, and how much of each. */
const VERSIONS_MOST = 5;
const VERSION_SIZE = 300;
/** Lines that history_search gives at most. */
const HISTORY_MOST = 10;
/** Only for a thread of an agent of a project, or from outside. */
const MEMBERS_ONLY = [
  'note_list',
  'note_add',
  'note_remove',
  'search',
  'topic_read',
  'topic_list',
  'channel_history',
  'activity_list',
  'instructions_read',
  'instructions_write',
  'channel_create',
  'channel_update',
  'channel_remove',
  'message_post',
  'message_react',
  'ask_owner',
  'agent_send',
  'history_search',
  'channel_post',
  'channel_react',
];
/** Among project agents, only the head of staff (or outside owner) gets these. */
const HEAD_ONLY = [
  'note_remove',
  'instructions_write',
  'channel_create',
  'channel_update',
  'channel_remove',
];

/** In seconds. Many MCP clients give up on a call after a minute. */
const MAX_WAIT = 50;

const k = tokensText;

const WAKES_YOU =
  'You will get a message with its last reply when it stops. End your turn if you have nothing else to do.';

/** For programs that are no thread: nobody can write to them. */
const READ_IT =
  'You get no message when it stops. Use thread_read with "wait" to get its reply.';
const HEARS =
  'You will get a message when it has answered, or when the person removed yours.';
const after = (outside: unknown) => (outside ? READ_IT : WAKES_YOU);

const machine = z
  .string()
  .optional()
  .describe('Another machine, by name. Default: this one');
const start = z.object({
  message: z
    .string()
    .describe(
      'The task. The new thread knows nothing else, so include all it needs'
    ),
  title: z.string().optional().describe('A short title people will see'),
  agent: z.enum(['claude', 'codex', 'antigravity', 'fake']).optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
  folder: z
    .string()
    .optional()
    .describe(
      'Where it works, a path on its machine. Must exist. Default: your folder, or on another machine a new empty one'
    ),
  machine,
  permission: z
    .enum(['ask', 'edits', 'auto', 'full'])
    .optional()
    .describe(
      'What it may do without asking: "ask" read, "edits" also edit files, "auto" also run what looks safe, "full" everything. When it has to ask, it waits for a person, who may be away. Default, and the most you can give: the same as you. In a folder that is not yours, not a Git worktree of your repository, and where no person allowed as much, it is "ask". Leave it out unless a person wants less'
    ),
  instructions: z
    .string()
    .optional()
    .describe('Standing instructions, added to its system prompt'),
});
const startOutside = start.extend({
  agent: start.shape.agent.describe('Default: the first one that is ready'),
  folder: start.shape.folder.describe(
    'Where it works, a path on its machine. Must exist. Default: the folder you run in, or on another machine a new empty one'
  ),
  permission: start.shape.permission.describe(
    'What it may do without asking: "ask" read, "edits" also edit files, "auto" also run what looks safe, "full" everything. When it has to ask, it waits for a person, who answers in the Agent Kit app. Default "ask". Give more only when the person wants it'
  ),
});
const thread = z.string().describe('A reference such as "my-mac/t_8f3k2a"');
const send = z.object({ thread, message: z.string() });
/** A date and time, with seconds and a zone if wanted. */
const AT = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?$/;
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const scheduleFor = z
  .string()
  .optional()
  .describe(
    'A reference such as "my-mac/t_8f3k2a". A thread may leave it out: it can only be itself'
  );
const schedule = z.object({
  thread: scheduleFor,
  message: z.string(),
  at: z
    .string()
    .optional()
    .describe(
      'Once, at this time, such as "2026-12-17T08:30": the clock of the machine of the thread'
    ),
  every: z
    .number()
    .int()
    .min(5)
    .optional()
    .describe('Again and again, every so many minutes, 5 or more'),
  days: z
    .array(z.enum(DAY_NAMES))
    .optional()
    .describe('On these days, at `time`'),
  time: z
    .string()
    .optional()
    .describe('With `days`: the time, such as "08:30"'),
});
const unschedule = z.object({
  thread: scheduleFor,
  schedule: z.string().describe('Its id, as thread_read shows it'),
});
/** When, from the input of thread_schedule. */
const whenOf = ({ at, every, days, time }: z.infer<typeof schedule>): When => {
  const given = [at, every, days].filter((v) => v !== undefined).length;
  if (given !== 1)
    throw new UserError('Give exactly one of "at", "every" and "days".');
  if (time !== undefined && days === undefined)
    throw new UserError('"time" goes with "days".');
  if (at !== undefined) {
    // A date alone would be midnight in UTC, not here.
    const when = AT.test(at.trim()) ? new Date(at.trim()).getTime() : NaN;
    if (Number.isNaN(when))
      throw new UserError(
        `"${at}" is no time. Write it as 2026-12-17T08:30, on the clock of the machine of the thread.`
      );
    return { kind: 'once', at: when };
  }
  if (every !== undefined) return { kind: 'every', minutes: every };
  return {
    kind: 'days',
    days: days!.map((d) => DAY_NAMES.indexOf(d)),
    time: time?.trim() ?? '',
  };
};
const minuteOf = (at: number) => {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
const whenWords = ({ when, next }: Schedule) =>
  when.kind === 'once'
    ? `once, at ${minuteOf(next)}`
    : `${
        when.kind === 'every'
          ? `every ${when.minutes} minutes`
          : `on ${when.days.map((d) => DAY_NAMES[d]).join(', ')} at ${when.time}`
      }, next at ${minuteOf(next)}`;

const read = z.object({
  thread,
  messages: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('How many of the latest messages. Default 10'),
});
const readOutside = read.extend({
  wait: z
    .number()
    .int()
    .min(1)
    .max(MAX_WAIT)
    .optional()
    .describe(
      'Waits up to this many seconds until the thread stops working. Call it again if it still works'
    ),
});
const list = z.object({
  children: z.boolean().optional().describe('Only threads you started'),
  project: z
    .string()
    .optional()
    .describe(
      'Only the threads of this project, by its name or id: the topics of its agents and the helpers they started'
    ),
  machine,
});
const stop = z.object({ thread });
const settle = z.object({ thread });
const update = z.object({
  thread: thread
    .optional()
    .describe('A reference such as "my-mac/t_8f3k2a". Default: your own'),
  title: z.string().optional().describe('One line, at most 80 characters'),
  pinned: z
    .boolean()
    .optional()
    .describe('Only for your own thread, at the top of the list'),
});
const context = z.object({
  thread: thread
    .optional()
    .describe('A reference such as "my-mac/t_8f3k2a". Default: your own'),
  compact_at: z
    .union([z.literal('auto'), z.number().int().min(LEAST_COMPACT)])
    .optional()
    .describe(
      'Claude only: the window, in tokens, at which the conversation is compacted, from the next start of the session. "auto": the provider setting'
    ),
});

/** What the app shows as a button. */
const ANSWER_LONGEST = 60;
const askOwner = z.object({
  text: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe('What you ask or tell the person, in a few sentences'),
  answers: z
    .array(z.string().trim().min(1).max(ANSWER_LONGEST))
    .max(4)
    .optional()
    .describe(
      `Up to four short answers the person can click, each up to ${ANSWER_LONGEST} characters. They can always write their own`
    ),
  wanted: z
    .boolean()
    .optional()
    .describe('False when you only tell something and want no answer'),
});

const channelPost = z.object({
  channel: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      'Channel id or name (e.g. "general"). Default: the channel of your current thread'
    ),
  message: z
    .string()
    .trim()
    .min(1)
    .max(40_000)
    .describe(
      'Message text to post in the channel. Mention @AgentName to wake another project agent'
    ),
  reply_to: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      'Optional root channel message id to reply inside a Slack-style thread'
    ),
});

const channelReact = z.object({
  message_id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe('Channel message id (e.g. "cm_...") to react to'),
  emoji: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .describe('Emoji reaction: "👍" (working on it) or "✅" (done)'),
  on: z
    .boolean()
    .optional()
    .describe('True to add (default), false to remove your reaction'),
});

const serviceUpdate = z.object({
  folder: z
    .string()
    .optional()
    .describe(
      'A checkout of Agent Kit on its branch main, with what is merged. Default: your folder'
    ),
  skip_offline: z
    .boolean()
    .optional()
    .describe('Update the others when a machine does not answer'),
});

const visual = z.object({
  title: z.string().describe('Up to 80 characters, shown above it'),
  html: z
    .string()
    .describe(
      'One still page of HTML with inline SVG and CSS, up to 200,000 characters'
    ),
});

const portForward = z.object({
  port: z
    .number()
    .int()
    .min(1)
    .max(65535)
    .describe('Local TCP port on this machine to forward to the person'),
  label: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .optional()
    .describe('Short label shown in the app, such as "Dev server"'),
});

const portUnforward = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Forward id returned by port_forward'),
  port: z
    .number()
    .int()
    .min(1)
    .max(65535)
    .optional()
    .describe('Port number to stop forwarding'),
});

const shortcut = z.object({
  command: z
    .string()
    .optional()
    .describe('The command, by its id. Leave out to list them'),
  keys: z
    .string()
    .nullable()
    .optional()
    .describe('Like CmdOrCtrl+9 or Shift+CmdOrCtrl+U. null takes the key away'),
});

const noteList = z.object({
  project: z
    .string()
    .optional()
    .describe(
      'Project name or id. Required from outside Agent Kit; optional for a project agent (defaults to your project)'
    ),
  include_removed: z
    .boolean()
    .optional()
    .describe('Include removed notes in the output'),
});

const noteAdd = z.object({
  project: z
    .string()
    .optional()
    .describe(
      'Project name or id. Required from outside Agent Kit; optional for a project agent (defaults to your project)'
    ),
  text: z
    .string()
    .describe(
      `Short durable fact or decision for future sessions of the project, at most ${NOTE_LONGEST} characters`
    ),
});

const noteRemove = z.object({
  project: z
    .string()
    .optional()
    .describe(
      'Project name or id. Required from outside Agent Kit; optional for the head of staff (defaults to your project)'
    ),
  note: z.string().trim().min(1).max(64).describe('Project note id (pn_...)'),
});

const optionalProject = z
  .string()
  .optional()
  .describe(
    'Project name or id. Required from outside Agent Kit; optional for a project agent (defaults to your project)'
  );

const unifiedSearch = z.object({
  project: optionalProject,
  query: z.string().trim().min(1).max(200).describe('Words to search for'),
  channel: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe('Optional channel id or name to restrict search to'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe('Maximum hits to return (default 20)'),
});

const topicReadSchema = z.object({
  topic_id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe('Root channel message id (cm_...) of the topic'),
  channel: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe('Optional channel id or name (auto-detected from topic_id)'),
  project: optionalProject,
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe('Maximum replies to return (default 100)'),
});

const channelHistorySchema = z.object({
  project: optionalProject,
  channel: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe('Channel id or name. Default: your current thread channel'),
  before: z
    .number()
    .optional()
    .describe('Only messages older than this timestamp (ms since 1970)'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('Maximum messages to return (default 30)'),
});

const topicListSchema = z.object({
  project: optionalProject,
  channel: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe('Optional channel id or name to filter by'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('Maximum topics to return (default 30)'),
});

const activityListSchema = z.object({
  project: optionalProject,
  kind: z
    .enum(['all', 'messages', 'work', 'notes', 'changes'])
    .optional()
    .describe('Filter activity kind (default "all")'),
  before: z
    .number()
    .optional()
    .describe('Only entries older than this timestamp (ms since 1970)'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('Maximum entries to return (default 30)'),
});

const channelCreateSchema = z.object({
  project: optionalProject,
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .describe('Channel name, e.g. "design"'),
  description: z
    .string()
    .max(1000)
    .optional()
    .describe('Short description of the channel purpose'),
  members: z
    .array(z.string().trim().min(1).max(100))
    .optional()
    .describe(
      'Optional agent names or IDs scoped to this channel (omit for all project agents)'
    ),
});

const channelUpdateSchema = z.object({
  project: optionalProject,
  channel: z.string().trim().min(1).max(64).describe('Channel id or name'),
  name: z.string().trim().min(1).max(60).optional(),
  description: z.string().max(1000).optional(),
  members: z
    .array(z.string().trim().min(1).max(100))
    .nullable()
    .optional()
    .describe('Agent names/IDs scoped to this channel, or null for all agents'),
  archived: z.boolean().optional(),
});

const channelRemoveSchema = z.object({
  project: optionalProject,
  channel: z.string().trim().min(1).max(64).describe('Channel id or name'),
});

const instructionsReadSchema = z.object({
  project: optionalProject,
});

const instructionsWriteSchema = z.object({
  project: optionalProject,
  text: z
    .string()
    .max(20_000)
    .describe('Full project instructions text (injected into every session)'),
});

const messagePostSchema = z.object({
  project: optionalProject,
  channel: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      'Channel id or name (e.g. "general"). Default: the channel of your current thread'
    ),
  message: z
    .string()
    .trim()
    .min(1)
    .max(40_000)
    .describe(
      'Message text to post. Mention @AgentName to wake another project agent'
    ),
  reply_to: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe('Optional root channel message id to reply inside a topic'),
  files: z
    .array(z.string().trim().min(1).max(500))
    .max(20)
    .optional()
    .describe(
      'Optional local file paths (inside your folder for agents) to attach to the message'
    ),
});

const messageReactSchema = z.object({
  message_id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe('Channel message id (cm_...) to react to'),
  emoji: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .describe(
      'Emoji reaction (agents are limited to "👍" working on it or "✅" done; owner may use any emoji)'
    ),
  on: z
    .boolean()
    .optional()
    .describe('True to add (default), false to remove the reaction'),
});

const level = z
  .enum(['ask', 'edits', 'auto', 'full'])
  .optional()
  .describe(
    'What its threads may do without asking. Default, and the most you can give: the same as you. In a folder that is not yours, not a Git worktree of your repository, and where no person allowed as much, it is "ask"'
  );
const projectCreate = z.object({
  name: z.string().describe('A short name'),
  description: z
    .string()
    .optional()
    .describe(
      'What the project is, where things are, and its rules. Every thread of its agents starts with it'
    ),
  color: z
    .enum(PROJECT_COLORS)
    .optional()
    .describe(`Curated colour: ${PROJECT_COLORS.join(', ')}`),
  icon: z
    .enum(PROJECT_ICONS)
    .optional()
    .describe(`Curated icon: ${PROJECT_ICONS.join(', ')}`),
});
const projectRef = z.string().describe('The project, by its name or id');
const pause = z
  .boolean()
  .optional()
  .describe(
    'true: finish the turn that runs and start nothing, the messages wait. false: go on'
  );
const projectUpdate = z.object({
  project: projectRef,
  name: z.string().optional(),
  description: z.string().optional().describe('The whole new description'),
  paused: pause,
  archived: z
    .boolean()
    .optional()
    .describe(
      'true: move the project into Archived in the sidebar. false: restore it'
    ),
  notes_budget: z
    .number()
    .int()
    .min(0)
    .max(20_000)
    .optional()
    .describe(
      'Token budget for project notes injected into every new session (default 1500)'
    ),
  color: z
    .enum(PROJECT_COLORS)
    .optional()
    .describe(`Curated colour: ${PROJECT_COLORS.join(', ')}`),
  icon: z
    .enum(PROJECT_ICONS)
    .optional()
    .describe(`Curated icon: ${PROJECT_ICONS.join(', ')}`),
});
const agentAdd = z.object({
  project: projectRef,
  name: z.string().describe('A short name, such as "Reviewer"'),
  role: z
    .string()
    .describe('What it does and how. Every thread of the agent starts with it'),
  folder: z
    .string()
    .optional()
    .describe('Where its threads work, on this machine. Default: your folder'),
  agent: z
    .enum(['claude', 'codex', 'antigravity', 'fake'])
    .optional()
    .describe('The program. Default: yours'),
  model: z.string().optional(),
  effort: z.string().optional(),
  permission: level,
  head: z
    .boolean()
    .optional()
    .describe(
      'Make it the head of staff: it gets what the person writes to the project'
    ),
  color: z
    .enum(AGENT_COLORS)
    .optional()
    .describe(`Curated avatar colour: ${AGENT_COLORS.join(', ')}`),
  icon: z
    .enum(PROJECT_ICONS)
    .optional()
    .describe(`Optional curated avatar icon: ${PROJECT_ICONS.join(', ')}`),
});
const agentRef = z
  .string()
  .describe('The agent, by its id, its name, or "Project/Name"');
const agentUpdate = agentAdd
  .omit({ project: true, icon: true })
  .partial()
  .extend({
    agent: agentRef,
    program: agentAdd.shape.agent,
    paused: pause,
    icon: z
      .enum(PROJECT_ICONS)
      .nullable()
      .optional()
      .describe(
        `Curated avatar icon (${PROJECT_ICONS.join(', ')}), or null to use the agent's initial letter`
      ),
  });

/** The thread that uses a tool, here or on another machine. */
export interface Caller {
  /** Only the machine, `my-mac/`, for a program that is no thread. */
  ref: string;
  title: string;
  outside?: boolean;
  /** Null when it has none that others could be the same as. */
  agent: Thread['agent'] | null;
  model: string | null;
  effort: string | null;
  permission: PermissionLevel;
  parent: string | null;
  /** Null for a thread on another machine: its folder is not here. */
  folder: string | null;
  /** The agent of a project that the thread is a topic of. */
  member?: string;
  /** The project channel that the thread belongs to, if any. */
  channel?: string;
}

export interface PeerCall {
  caller: Caller;
  name: string;
  input: unknown;
  /** Makes sure that a message is delivered once. */
  id?: string;
}

export interface Answer {
  text: string;
  /** This thread will report to the caller, or will not any more. */
  reports?: { ref: string; will: boolean };
  /** The thread that this was about, for programs that read no English. */
  about?: { ref: string; working: boolean };
}

/** Where a thread comes from. Only services ask each other for it. */
export interface Origin {
  parent: string | null;
  /** The program outside Agent Kit that started it. */
  program: string | null;
}
const ORIGIN = 'thread_origin';

const PROBLEMS = {
  ready: '',
  'sign-in': ' (needs sign-in)',
  failed: ' (unreachable)',
};
/** What the program said it has, as the activity panel shows it. */
const setupLines = ({ session, setup }: Thread) => {
  const list = (what: string, names: string[]) =>
    names.length > 0 && `${what}: ${names.join(', ')}`;
  return [
    session && `Session: ${session}`,
    setup &&
      list(
        'MCP servers',
        setup.servers.map(({ name, state }) => name + PROBLEMS[state])
      ),
    setup && list('Skills', setup.skills),
    setup && list('Plugins', setup.plugins),
    setup && list('Instruction files', setup.files),
  ];
};
/** No tree is as deep as this. */
const DEEPEST = 50;

/** A request from a program on this computer that is no thread. */
export interface OutsideCall {
  /** What the program calls itself. */
  client: string;
  /** The thread that it runs in. */
  thread?: string;
  /** Where it runs. */
  folder: string | null;
  request: McpRequest;
}

export interface McpRequest {
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

export interface ToolDeps {
  threads: Threads;
  peers: Peers;
  machine: () => Machine;
  refOf: (id: string) => string;
  log: (line: string) => void;
  event: Events['event'];
  /** The person's own keys of the app. */
  shortcuts: { get(): Shortcuts | null; set(next: Shortcuts): void };
  projects: Pick<
    Projects,
    | 'list'
    | 'put'
    | 'remove'
    | 'member'
    | 'summary'
    | 'notes'
    | 'addNote'
    | 'removeNote'
    | 'feed'
    | 'lately'
    | 'activity'
    | 'search'
    | 'searchProject'
    | 'history'
  >;
  /** Not there: no update can be asked for. */
  updates?: Pick<Updates, 'ask'>;
  /** Shared Slack-style channel chat store. */
  channels?: Pick<
    Channels,
    | 'get'
    | 'post'
    | 'react'
    | 'markTurnPosted'
    | 'topicRead'
    | 'history'
    | 'topicList'
    | 'removeChannel'
  >;
  /** Local attachment storage for `message_post` with `files`. */
  files?: Pick<Files, 'storePath' | 'storeBuffer' | 'release'>;
  /** Elastic controller for fetching guest files safely on `message_post`. */
  elastic?: Pick<ElasticController, 'fetchGuestFile'>;
  /** On-demand TCP port forwarding for threads on this machine. */
  forwards?: Pick<Forwards, 'create' | 'closeOwned'>;
  /** The threads here in whose messages the words stand, as ⌘K finds them. */
  search?: (words: string) => Search;
}

export type Tools = ReturnType<typeof createTools>;

export function createTools({
  threads,
  peers,
  machine,
  refOf,
  log,
  event,
  shortcuts,
  projects,
  channels,
  files,
  elastic,
  forwards,
  updates,
  search,
}: ToolDeps) {
  /** Resolves the project scope for a project-agent or outside caller, plus allowed channels. */
  const projectScope = (me: Caller, requestedProject?: string) => {
    if (me.outside) {
      if (!requestedProject)
        throw new UserError('Which project? Give "project".');
      const project = findProject(projects.list(), requestedProject);
      return {
        project,
        member: null as Member | null,
        allowedChannels: undefined as Set<string> | undefined,
      };
    }
    if (!me.member || !isHere(machineOf(me.ref)))
      throw new UserError(
        'Only an agent of a project or an outside caller can use this tool.',
        403
      );
    const found = projects.member(me.member);
    if (!found)
      throw new UserError('This thread does not belong to a project.', 404);
    if (requestedProject) {
      const requested = findProject(projects.list(), requestedProject);
      if (requested.id !== found.project.id)
        throw new UserError(
          'You can only access your own project with this tool.',
          403
        );
    }
    const allowedChannels = new Set(
      (found.project.channels ?? [])
        .filter((c) => !c.members || c.members.includes(found.member.id))
        .map((c) => c.id)
    );
    return {
      project: found.project,
      member: found.member,
      allowedChannels,
    };
  };

  /** Requires outside caller (owner) or the project's head of staff. */
  const headOrOutside = (
    me: Caller,
    requestedProject: string | undefined,
    deniedMessage: string
  ) => {
    const scope = projectScope(me, requestedProject);
    if (scope.member && scope.project.head !== scope.member.id)
      throw new UserError(deniedMessage, 403);
    return scope;
  };

  const resolveChannelMembers = (
    project: ReturnType<typeof projects.list>[number],
    refs: string[]
  ): string[] => {
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const ref of refs) {
      const clean = ref.trim();
      const found =
        project.members.find((m) => m.id === clean) ??
        project.members.find((m) => same(m.name, clean));
      if (!found)
        throw new UserError(
          `Agent "${clean}" was not found in ${project.name}.`,
          404
        );
      if (!seen.has(found.id)) {
        seen.add(found.id);
        ids.push(found.id);
      }
    }
    return ids;
  };

  const formatStamp = (at: number) => {
    const d = new Date(at);
    return Number.isNaN(d.getTime())
      ? 'unknown'
      : d.toISOString().slice(0, 16).replace('T', ' ');
  };

  const formatChannelMessage = (m: ChannelMessage) => {
    const who = m.author.kind === 'person' ? 'You' : m.author.name;
    const stamp = formatStamp(m.createdAt);
    const activeReactions = (m.reactions ?? []).filter((r) => r.on);
    const reactionCounts = new Map<string, number>();
    for (const r of activeReactions)
      reactionCounts.set(r.emoji, (reactionCounts.get(r.emoji) ?? 0) + 1);
    const meta: string[] = [];
    if (m.attachments?.length)
      meta.push(`files: ${m.attachments.map((a) => a.name).join(', ')}`);
    if (m.seenBy?.length)
      meta.push(`seen by: ${m.seenBy.map((s) => s.name).join(', ')}`);
    if (reactionCounts.size)
      meta.push(
        `reactions: ${[...reactionCounts.entries()].map(([e, c]) => (c > 1 ? `${e}×${c}` : e)).join(' ')}`
      );
    return `[${m.id}] ${stamp} ${who}: ${m.text}${meta.length ? `\n  (${meta.join(' · ')})` : ''}`;
  };
  const callerOf = (t: Thread): Caller => ({
    ref: refOf(t.id),
    title: t.title,
    agent: t.agent,
    model: t.model,
    effort: t.effort,
    // Elastic (sandboxed) threads never carry `full` permission or host folder
    // trust when calling tools against the host machine or peers.
    permission: t.elastic ? 'ask' : (t.permissionNext ?? t.permission),
    parent: t.parent && (t.parent.includes('/') ? t.parent : refOf(t.parent)),
    folder: t.elastic ? null : t.folder,
    ...(t.member && { member: t.member }),
    ...(t.channel && { channel: t.channel }),
  });
  /** The name of an agent of a project, from its id. */
  const agentName = (member: string | undefined) =>
    member === undefined
      ? undefined
      : projects
          .list()
          .flatMap((p) => p.members)
          .find((m) => m.id === member)?.name;
  /** The agent that agent_send writes to, and its project. */
  const receiverOf = (me: Caller, agent: string) => {
    if (me.outside) return findMember(projects.list(), agent);
    const project = projects
      .list()
      .find((p) => p.members.some((m) => m.id === me.member));
    if (!me.member || !project)
      throw new UserError(
        isHere(machineOf(me.ref))
          ? 'Only a topic of an agent of a project writes to the agents of its project. Use thread_start or thread_send.'
          : `${machine().name} does not know the project of your agent yet. Open the app, and it writes the project to every machine.`,
        403
      );
    // "Project/Name" names an agent of this project too.
    const [, inProject, bare] = /^(.+?)\s*\/\s*(.+)$/.exec(agent.trim()) ?? [];
    const wanted =
      inProject && bare && same(inProject, project.name) ? bare : agent;
    const member = project.members.find(
      (m) => m.id === wanted.trim() || same(m.name, wanted)
    );
    if (!member)
      throw new UserError(
        `${project.name} has no agent "${agent}". Its agents: ${project.members.map((m) => m.name).join(', ')}.`,
        404
      );
    if (member.id === me.member)
      throw new UserError('You cannot send a message to yourself.');
    return { project, member };
  };
  const senderOf = ({ ref, title, outside, member }: Caller): Sender => {
    if (outside) return { kind: 'outside', title };
    const agent = agentName(member);
    return {
      kind: 'thread',
      ref,
      title,
      ...(agent && { agent }),
      ...(agent && member && { member }),
    };
  };
  const nameOf = (from: Sender) => {
    switch (from.kind) {
      case 'person':
        return 'A person';
      case 'schedule':
        return 'A scheduled message';
      case 'restart':
        return 'Agent Kit';
      case 'outside':
        return `"${from.title}", a program outside Agent Kit`;
      default:
        return `"${from.title}" (${from.ref})`;
    }
  };
  const heldText = (to: Thread) =>
    `"${to.title}" may do more without asking than you. A person has to let your message through. End your turn if you have nothing else to do. ${HEARS}`;
  const idOf = (ref: string) => ref.slice(ref.indexOf('/') + 1);
  /** A reference without a machine is about this one. */
  const machineOf = (ref: string) =>
    ref.includes('/')
      ? currentName(ref.slice(0, ref.indexOf('/')))
      : machine().name;
  /** Old names of this machine count too: agents remember addresses. */
  const isHere = (name: string) => {
    const { name: now, formerNames = [] } = machine();
    return [now, ...formerNames].some(
      (each) => each.toLowerCase() === name.toLowerCase()
    );
  };
  /** The present name of a machine, also when it is called by an old one. */
  const currentName = (name: string) =>
    isHere(name) ? machine().name : (peers.current(name) ?? name);

  /** Accepts `machine/id` and `id`. */
  const find = (reference: string) => {
    const text = reference.trim().replace(/^@/, '');
    const local = isHere(machineOf(text)) ? idOf(text) : text;
    const found = threads.find(local);
    if (!found)
      throw new UserError(
        `There is no thread "${reference}" on ${machine().name}. thread_list shows the threads.${
          peers.list().length && !text.includes('/')
            ? ` For one on another machine write "machine/id".`
            : ''
        }`,
        404
      );
    return found;
  };

  /** The same check as for a thread: "default" and an effort alone are fine. */
  const checkModel = (
    agent: AgentInfo,
    model: string | null,
    effort?: string
  ) => checkChoices(agent, { model, effort });

  /** What a call from another machine answered, by call: asked again, the same. */
  const answered = new Map<string, Answer>();
  const once = (id: string | undefined, run: () => Answer) => {
    const known = id && answered.get(id);
    if (known) return known;
    const answer = run();
    if (id) {
      answered.set(id, answer);
      if (answered.size > 100) answered.delete(answered.keys().next().value!);
    }
    return answer;
  };
  /** The thread a caller may schedule for: a thread only itself. */
  const scheduled = (me: Caller, ref: string | undefined) => {
    if (!ref && me.outside)
      throw new UserError('Say which thread, with "thread".');
    const t = find(ref ?? me.ref);
    if (!me.outside && refOf(t.id) !== me.ref)
      throw new UserError(
        'A thread schedules messages only for itself. To give another thread work later, ask it to schedule a message for itself.'
      );
    return t;
  };

  const describe = (t: Thread, me: Caller) =>
    [
      refOf(t.id),
      `"${t.title}"`,
      t.agent,
      t.status === 'needs_you' ? 'waits for a person' : t.status,
      t.background && 'still runs something in the background',
      t.archived && 'settled',
      t.queued && `${t.queued} queued`,
      t.project && (t.member ? 'a topic of an agent' : 'a helper of a topic'),
      callerOf(t).parent === me.ref && 'started by you',
      refOf(t.id) === me.ref && 'this is you',
    ]
      .filter(Boolean)
      .join(' · ');

  const agentsOn = ({ agents }: Pick<PeerInfo, 'agents'>) =>
    agents
      .filter((a) => !a.problem)
      .map(
        (a) =>
          `${a.kind} (models: ${a.models.map((m) => m.id).join(', ') || 'default'})`
      )
      .join('; ') || 'none';
  const elsewhere = () => {
    const names = peers.list();
    if (!names.length) return '';
    const infos = new Map(peers.infos().map((info) => [info.name, info]));
    return ` Other machines: ${names
      .map((name) => {
        const info = infos.get(name);
        return info
          ? `${name} with ${agentsOn(info)}`
          : `${name}, offline when last tried`;
      })
      .join('. ')}.`;
  };

  const originOf = (t: Thread): Origin => {
    const from = t.parent ? null : threads.startedBy(t.id);
    return {
      parent: callerOf(t).parent,
      program: from?.kind === 'outside' ? from.title : null,
    };
  };
  /**
   * Whether the caller started this thread, or one further up. A program has no
   * reference, so it is known by its name.
   */
  const isBelow = async (t: Thread, me: Caller) => {
    let origin = originOf(t);
    for (let i = 0; i < DEEPEST; i++) {
      const { parent, program } = origin;
      if (!parent) return me.outside === true && program === me.title;
      if (parent === me.ref) return true;
      const peer = machineOf(parent);
      if (isHere(peer)) {
        const above = threads.find(idOf(parent));
        if (!above) return false;
        origin = originOf(above);
      } else {
        if (!peers.has(peer)) return false;
        origin = await peers.call<Origin>(peer, {
          name: ORIGIN,
          input: { thread: idOf(parent) },
        });
      }
    }
    return false;
  };

  /**
   * A thread gives its level on only where that was given: around its own
   * folder, in a worktree of its repository, or where a person allowed it.
   */
  const mayUse = (me: Caller, folder: string, level: PermissionLevel) =>
    me.outside ||
    me.permission === 'full' ||
    level === 'ask' ||
    (me.folder !== null &&
      (isInside(folder, me.folder) || isWorktreeOf(folder, me.folder))) ||
    threads.isAllowedIn(folder, level);

  /** Removing asks the person first: until the Inbox, threads may not. */
  const personOnly = (me: Caller) => {
    if (!me.outside)
      throw new UserError(
        'Only the person removes projects and agents, in the app or with `agent-kit`. Ask them.',
        403
      );
  };
  /** Who changed it, as the earlier versions keep it. */
  const byOf = (me: Caller) => (me.outside ? me.title : (me.member ?? me.ref));
  /** In the caller's thread, so that the person sees who changed what. */
  const tell = (me: Caller, did: string) => {
    if (!me.outside) threads.note(idOf(me.ref), did);
  };
  const changed = (input: object, names: string[]) =>
    names
      .filter((n) => (input as Record<string, unknown>)[n] !== undefined)
      .map((n) => {
        if (n === 'paused')
          return (input as { paused?: boolean }).paused
            ? 'paused it'
            : 'let it go on';
        if (n === 'archived')
          return (input as { archived?: boolean }).archived
            ? 'archived it'
            : 'restored it';
        return n;
      })
      .join(', ') || 'nothing';
  const about = (m: Member) =>
    `${m.agent}${m.model ? ` ${m.model}` : ''}, permission "${m.permission}", on ${m.machine} in ${toHome(m.folder)}${m.paused ? ', paused' : ''}.`;

  /**
   * Program, model, folder and permission of an agent here, never with more
   * permission than the caller has, and "ask" in a folder it may not use.
   */
  const choices = (
    me: Caller,
    input: {
      agent?: Member['agent'];
      model?: string;
      effort?: string;
      folder?: string;
      permission?: PermissionLevel;
    },
    now: Pick<Member, 'agent' | 'model' | 'effort' | 'folder' | 'permission'>,
    /** Only program or model change: what it has stays. */
    keepLevel = false
  ) => {
    const kind = input.agent ?? now.agent;
    const info = machine().agents.find((a) => a.kind === kind);
    if (!info)
      throw new UserError(`${kind} is not available on ${machine().name}.`);
    const model = input.model === 'default' ? null : (input.model ?? now.model);
    const effort = input.effort ?? now.effort;
    if (input.model || input.effort)
      checkModel(info, model, effort ?? undefined);
    const folder = resolve(
      me.folder ?? homedir(),
      fromHome(input.folder ?? now.folder)
    );
    if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory())
      throw noFolder(folder, machine().name);
    const wanted = input.permission ?? now.permission;
    const given =
      !me.outside && less(me.permission, wanted) ? me.permission : wanted;
    const permission = keepLevel
      ? now.permission
      : mayUse(me, folder, given)
        ? given
        : 'ask';
    return { agent: kind, model, effort, folder, permission };
  };

  const tools = {
    thread_start: {
      about: (outside: boolean) =>
        `Starts ${outside ? 'an' : 'another'} agent in its own thread and gives it a task. ${after(outside)}${outside ? '' : ' Anything you leave out is the same as yours.'} Agents here: ${agentsOn(machine())}.${elsewhere()}`,
      schema: start,
      run: async (me: Caller, input: z.infer<typeof start>, id?: string) => {
        if (!input.message.trim()) throw new UserError('The message is empty.');
        const { agents } = machine();
        const kind =
          input.agent ??
          me.agent ??
          agents.find((a) => !a.problem)?.kind ??
          'claude';
        const agent = agents.find((a) => a.kind === kind);
        if (!agent || agent.problem)
          throw new UserError(
            agent?.problem ?? `${kind} is not available on ${machine().name}.`
          );
        const sameModel =
          kind === me.agent && (!input.model || input.model === me.model);
        const model = input.model ?? (sameModel ? me.model : null);
        const effort = input.effort ?? (sameModel ? me.effort : null);
        if (input.model || input.effort) checkModel(agent, model, input.effort);

        const folder =
          (input.folder ?? '') || me.folder
            ? resolve(
                me.folder ?? homedir(),
                fromHome(input.folder || me.folder!)
              )
            : null;
        if (
          folder &&
          !statSync(folder, { throwIfNoEntry: false })?.isDirectory()
        )
          throw noFolder(folder, machine().name);

        const wanted = input.permission ?? me.permission;
        const given =
          me.outside || !less(me.permission, wanted) ? wanted : me.permission;
        const unknown =
          folder !== null && !mayUse(me, folder, given) ? folder : null;
        const cap = LEVELS.indexOf(unknown ? 'ask' : given);
        const permission =
          LEVELS.slice(0, cap + 1)
            .reverse()
            .find((level) => agent.permissions.includes(level)) ??
          agent.permissions[0] ??
          'ask';
        if (LEVELS.indexOf(permission) > cap)
          throw new UserError(
            me.outside
              ? `${agent.name} cannot work with the permission "${wanted}".`
              : `${agent.name} cannot work with as few permissions as you have.`
          );

        const others = folder ? threads.workingIn(folder, [idOf(me.ref)]) : [];
        const local = isHere(machineOf(me.ref));
        const started = await threads.start(
          {
            agent: kind,
            model,
            effort,
            permission,
            folder,
            title: input.title,
            instructions: input.instructions,
            message: { text: input.message },
            id,
          },
          senderOf(me),
          me.outside ? null : local ? idOf(me.ref) : me.ref
        );
        const text = [
          `Started ${refOf(started.id)}.`,
          permission !== wanted &&
            `Its permission is "${permission}", not "${wanted}"${unknown ? `, because no person has allowed more in ${toHome(unknown)}` : ''}.`,
          others.length &&
            `Warning: ${others.map((o) => `"${o.title}" (${refOf(o.id)})`).join(', ')} also ${others.length > 1 ? 'work' : 'works'} in ${folder} right now. If both change files they can overwrite each other.`,
          !folder && `It works in its own new folder, ${started.folder}.`,
          after(me.outside),
        ]
          .filter(Boolean)
          .join('\n');
        const ref = refOf(started.id);
        return {
          text,
          about: { ref, working: true },
          reports: { ref, will: true },
        };
      },
    },

    thread_send: {
      about: (outside: boolean) =>
        `Sends a message to a thread. If it is working, the message waits for its next turn. ${after(outside)}`,
      schema: send,
      run: async (me: Caller, input: z.infer<typeof send>, id?: string) => {
        const to = find(input.thread);
        const ref = refOf(to.id);
        if (ref === me.ref)
          throw new UserError('You cannot send a message to yourself.');
        const toParent = ref === me.parent;
        const held =
          !me.outside &&
          !toParent &&
          less(me.permission, to.permissionNext ?? to.permission);
        const delivery = await threads.send(
          to.id,
          { text: input.message, id },
          {
            ...senderOf(me),
            ...(toParent ? { child: true } : {}),
          } as Sender,
          held,
          held ? me.permission : undefined
        );
        if (held)
          return {
            text: heldText(to),
            about: { ref, working: true },
            reports: { ref, will: true },
          };
        const text = [
          delivery === 'started'
            ? `"${to.title}" started to work on it.`
            : `"${to.title}" is busy and gets it as its next turn.`,
          toParent
            ? 'It hears your final reply anyway. You get a message only if it writes to you.'
            : after(me.outside),
        ].join('\n');
        const about = { ref, working: true };
        return toParent
          ? { text, about }
          : { text, about, reports: { ref, will: true } };
      },
    },

    thread_unsend: {
      about: () =>
        'Takes back the last message you sent to a thread while it still waits in its queue, and gives its text, to send it again changed or not at all. A message the thread already works on cannot be taken back.',
      schema: z.object({ thread }),
      run: async (me: Caller, input: { thread: string }, id?: string) =>
        once(id, () => {
          const t = find(input.thread);
          const result = threads.unsend(t.id, senderOf(me));
          return !result
            ? {
                text: `No message of yours waits in the queue of "${t.title}".`,
              }
            : result.still || me.outside
              ? {
                  text: `Took back your message to "${t.title}". It was:\n${(result.taken.content as { text: string }).text}`,
                }
              : {
                  text: `Took back your message to "${t.title}". You get no message from it for this one. It was:\n${(result.taken.content as { text: string }).text}`,
                  reports: { ref: refOf(t.id), will: false },
                };
        }),
    },

    thread_schedule: {
      about: (outside: boolean) =>
        `${outside ? 'Schedules a message that a thread gets' : 'Schedules a message that you get yourself'} once at a given time, every so many minutes, or on days at a time, and gives its id. The turns it starts count as turns without a person: after as many as Settings allow in a row, the thread pauses until a person continues it.${outside ? '' : ' A thread schedules only for itself.'}`,
      schema: schedule,
      run: async (me: Caller, input: z.infer<typeof schedule>, id?: string) =>
        once(id, () => {
          const t = scheduled(me, input.thread);
          const text = input.message.trim();
          const made = threads.scheduleBy(
            t.id,
            { text, when: whenOf(input) },
            me.title
          );
          return {
            text: `Scheduled for "${t.title}" (${made.id}): ${whenWords(made)}.`,
          };
        }),
    },

    thread_unschedule: {
      about: (outside: boolean) =>
        `Removes a schedule that a thread or program made with thread_schedule${outside ? '' : ', for yourself'}. Those that a person made are changed in the app.`,
      schema: unschedule,
      run: async (me: Caller, input: z.infer<typeof unschedule>, id?: string) =>
        once(id, () => {
          const t = scheduled(me, input.thread);
          const gone = threads.unscheduleBy(t.id, input.schedule.trim());
          return {
            text: `Removed the schedule of "${t.title}": ${whenWords(gone)}.`,
          };
        }),
    },

    thread_read: {
      about: (outside: boolean) =>
        `Shows a thread’s status and its latest messages.${outside ? '' : ' Not for waiting: you get a message when a thread you started or wrote to stops.'}`,
      schema: read,
      run: async (me: Caller, input: z.infer<typeof read>) => {
        const t = find(input.thread);
        const messages = threads.items(t.id).flatMap(({ content, state }) => {
          switch (content.kind) {
            case 'user': {
              if (state === 'cancelled') return [];
              const waits =
                state !== 'queued'
                  ? ''
                  : content.held
                    ? ', waits until a person lets it through'
                    : ', still queued';
              return `${nameOf(content.from)}${waits}:\n${shorten(content.text)}`;
            }
            case 'text':
              return content.parentCall
                ? []
                : `The agent:\n${shorten(content.text)}`;
            case 'error':
              return `Error:\n${content.text}`;
            case 'approval': {
              if (state !== 'open') return [];
              const { command } = content.input;
              const what =
                typeof command === 'string'
                  ? command
                  : JSON.stringify(content.input);
              return `It asks a person, and waits: ${content.title}${content.reason ? ` (${content.reason})` : ''}:\n${shorten(what)}\nA person answers it in the app.`;
            }
            case 'question':
              return state === 'open'
                ? `It asks a person, and waits:\n${content.questions
                    .map(
                      (q) =>
                        `${q.question}${q.options.length ? ` (${q.options.map((o) => o.label).join(' / ')})` : ''}`
                    )
                    .join('\n')}\nA person answers it in the app.`
                : [];
            default:
              return [];
          }
        });
        const shown = messages.slice(-(input.messages ?? 10));
        const text = [
          describe(t, me),
          `Folder: ${t.folder}`,
          t.statusReason && `Reason: ${t.statusReason}`,
          ...setupLines(t),
          messages.length > shown.length &&
            `Showing the last ${shown.length} of ${messages.length} messages.`,
          ...shown,
          t.schedules.length > 0 &&
            [
              'Scheduled:',
              ...t.schedules.map(
                (s) =>
                  `- ${s.id}, ${s.resume ? 'to continue after the limit' : `by ${s.by ?? 'a person'}`}, ${whenWords(s)}: ${s.text.length > 300 ? `${s.text.slice(0, 300)}…` : s.text}`
              ),
            ].join('\n'),
        ]
          .filter(Boolean)
          .join('\n\n');
        const working = t.status === 'working';
        return { text, about: { ref: refOf(t.id), working } };
      },
    },

    thread_list: {
      about: () =>
        `Lists the threads on this machine or another one, the latest first, without the settled ones.${
          peers.list().length
            ? ` Other machines: ${peers.list().join(', ')}.`
            : ''
        }`,
      schema: list,
      run: async (me: Caller, input: z.infer<typeof list>) => {
        const project =
          input.project && findProject(projects.list(), input.project).id;
        const all = threads
          .list()
          .filter(
            (t) =>
              !t.archived &&
              (!input.children || callerOf(t).parent === me.ref) &&
              (!project || t.project === project)
          )
          .sort((a, b) => b.updatedAt - a.updatedAt);
        if (!all.length) return { text: 'There are none.' };
        const text = [
          ...all.slice(0, 50).map((t) => describe(t, me)),
          all.length > 50 && `… and ${all.length - 50} older ones.`,
        ]
          .filter(Boolean)
          .join('\n');
        return { text };
      },
    },

    thread_stop: {
      about: () =>
        'Interrupts a thread’s running turn. It keeps its conversation and can be sent new messages. You get no message about a thread you stopped yourself.',
      schema: stop,
      run: async (me: Caller, input: z.infer<typeof stop>) => {
        const t = find(input.thread);
        if (refOf(t.id) === me.ref)
          throw new UserError('To stop yourself, end your turn.');
        return (await threads.stop(t.id, senderOf(me)))
          ? {
              text: `Stopped "${t.title}".`,
              reports: { ref: refOf(t.id), will: false },
            }
          : { text: `"${t.title}" was not working.` };
      },
    },

    thread_settle: {
      about: () =>
        'Settles a thread that you started, or that one of those started: it is finished and leaves the list. Its conversation stays, and a new message brings it back. It must not be working.',
      schema: settle,
      run: async (me: Caller, input: z.infer<typeof settle>) => {
        const t = find(input.thread);
        if (refOf(t.id) === me.ref)
          throw new UserError('You cannot settle yourself.');
        if (!(await isBelow(t, me)))
          throw new UserError(
            `"${t.title}" was not started by you or by a thread that you started, so it is not yours to settle.`,
            403
          );
        const { schedules } = t.archived ? t : await threads.settle(t.id);
        const text = [
          `Settled "${t.title}".`,
          schedules[0] &&
            `A scheduled message brings it back at ${new Date(schedules[0].next).toISOString()}.`,
        ]
          .filter(Boolean)
          .join(' ');
        return { text };
      },
    },

    show_visual: {
      about: () =>
        'Shows the person a picture in the chat: a chart, a diagram or a sketch of a screen. Give one still page of HTML with inline SVG and CSS. No scripts run and nothing loads from the web, so put pictures in as data: addresses. Use the colours of the app, so that it works in light and dark: var(--foreground), var(--background), var(--muted), var(--muted-foreground), var(--border), var(--card), var(--info) for blue, var(--destructive) for red. It is about 720 px wide. Do not repeat its content in your reply.',
      schema: visual,
      run: async (me: Caller, input: z.infer<typeof visual>) => {
        if (me.outside)
          throw new UserError('Only a thread can show something.', 403);
        const title = input.title.trim();
        if (!title) throw new UserError('Give it a title.');
        if (title.length > 80)
          throw new UserError('The title has more than 80 characters.');
        if (!input.html.trim()) throw new UserError('The HTML is empty.');
        if (input.html.length > 200_000)
          throw new UserError(
            `The HTML has ${input.html.length} characters, more than 200,000. Make it simpler.`
          );
        return { text: 'Shown to the person.' };
      },
    },

    port_forward: {
      about: () =>
        'Forwards a local TCP port on this machine to the person’s Agent Kit app so they can open your dev server or preview directly in their browser. Only call when you have started a server the person needs to view; call port_unforward when it stops.',
      schema: portForward,
      run: async (me: Caller, input: z.infer<typeof portForward>) => {
        if (me.outside || !isHere(machineOf(me.ref)))
          throw new UserError(
            'Only a thread on this machine can forward a port.',
            403
          );
        if (!forwards)
          throw new UserError(
            'Port forwarding is not enabled on this machine.',
            501
          );
        const fwd = forwards.create({
          threadId: idOf(me.ref),
          port: input.port,
          label: input.label,
        });
        return {
          text: `Forwarding port ${fwd.port}${fwd.label ? ` (${fwd.label})` : ''} (id: ${fwd.id}). The person can now open it from this thread. Call port_unforward when the server stops.`,
        };
      },
    },

    port_unforward: {
      about: () =>
        'Stops an active port forward that this thread opened, by id or port number.',
      schema: portUnforward,
      run: async (me: Caller, input: z.infer<typeof portUnforward>) => {
        if (me.outside || !isHere(machineOf(me.ref)))
          throw new UserError(
            'Only a thread on this machine can stop a port forward.',
            403
          );
        if (!forwards)
          throw new UserError(
            'Port forwarding is not enabled on this machine.',
            501
          );
        if (!input.id && input.port === undefined)
          throw new UserError('Give either "id" or "port".');
        const removed = forwards.closeOwned(idOf(me.ref), {
          id: input.id,
          port: input.port,
        });
        return {
          text: `Stopped forwarding port ${removed.port}${removed.label ? ` (${removed.label})` : ''}.`,
        };
      },
    },

    project_list: {
      about: () =>
        'Lists the projects and their agents: an agent of a project has a role and shared project notes, and each topic runs in its own session. Removing a project or an agent is for the person, in the app.',
      schema: z.object({}),
      run: async () => ({ text: describeProjects(projects.list()) }),
    },

    project_create: {
      about: () =>
        'Creates a project, without agents. Add them with agent_add. Only when a person asks for it, or when your role says so. The person sees that you made it.',
      schema: projectCreate,
      run: async (me: Caller, input: z.infer<typeof projectCreate>) => {
        const project = await projects.put(
          newProject(input.name, input.description ?? '', Date.now(), {
            color: input.color,
            icon: input.icon,
          }),
          byOf(me)
        );
        tell(me, `created the project “${project.name}”.`);
        return {
          text: `Created ${project.name} (${project.id}).${me.outside ? '' : ' Add its agents with agent_add.'}`,
        };
      },
    },

    project_update: {
      about: () =>
        'Renames a project, writes its description again, archives or restores it, or pauses all its agents: then no agent of it can resume it, only a person. The earlier description is kept, and the person sees that you changed it.',
      schema: projectUpdate,
      run: async (me: Caller, input: z.infer<typeof projectUpdate>) => {
        if (!me.outside && me.member) {
          headOrOutside(
            me,
            input.project,
            'Only the person or the head of staff can update this project.'
          );
        }
        const before = findProject(projects.list(), input.project);
        const project = await projects.put(
          changeProject(before, {
            name: input.name,
            description: input.description,
            paused: input.paused,
            archived: input.archived,
            notesBudget: input.notes_budget,
            color: input.color,
            icon: input.icon,
          }),
          byOf(me)
        );
        tell(
          me,
          `changed the project “${project.name}”: ${changed(input, ['name', 'description', 'paused', 'archived', 'notes_budget', 'color', 'icon'])}.`
        );
        return {
          text: `Changed ${project.name}.${input.paused === undefined ? '' : project.paused ? ' Its agents finish their turns and start nothing until it goes on.' : ' Its agents go on.'}${input.archived === undefined ? '' : project.archived ? ' Moved to Archived.' : ' Restored from Archived.'}${input.paused !== undefined && project.members.some((m) => !isHere(m.machine)) ? ' Agents on other machines hear of it when the app passes the record on.' : ''}`,
        };
      },
    },

    agent_add: {
      about: () =>
        `Adds an agent to a project, on ${machine().name}. Its threads work in its folder with its program and model. It never gets more permission than you have. The first agent of a project is its head of staff.`,
      schema: agentAdd,
      run: async (me: Caller, input: z.infer<typeof agentAdd>) => {
        const project = findProject(projects.list(), input.project);
        // A thread gives its own; for a person the first agent is the model.
        const first = project.members[0];
        const base = me.outside
          ? {
              agent:
                first?.agent ??
                machine().agents.find((a) => !a.problem)?.kind ??
                'claude',
              model: first?.model ?? null,
              effort: first?.effort ?? null,
              permission: first?.permission ?? 'ask',
            }
          : {
              agent: me.agent ?? 'claude',
              model: me.model,
              effort: me.effort,
              permission: me.permission,
            };
        const other = input.agent && input.agent !== base.agent;
        const fields = choices(me, input, {
          ...base,
          ...(other && { model: null, effort: null }),
          folder: me.folder ?? homedir(),
        });
        const { project: added, member } = addMember(project, {
          name: input.name,
          role: input.role,
          machine: machine().name,
          ...(input.color !== undefined && { color: input.color }),
          ...(input.icon !== undefined && { icon: input.icon }),
          ...fields,
        });
        const next = input.head
          ? changeProject(added, { head: member.id })
          : added;
        await projects.put(next, byOf(me));
        tell(me, `added the agent “${member.name}” to “${next.name}”.`);
        return {
          text: `Added ${member.name} (${member.id}): ${about(member)}`,
        };
      },
    },

    agent_update: {
      about: () =>
        'Changes an agent of a project: its name, role, folder, program, model or permission, pauses it, or makes it the head of staff. It never gets more permission than you have. The earlier role is kept, and the person sees that you changed it.',
      schema: agentUpdate,
      run: async (me: Caller, input: z.infer<typeof agentUpdate>) => {
        const { project, member } = findMember(projects.list(), input.agent);
        const {
          agent: _,
          program,
          name,
          role,
          head,
          paused,
          color,
          icon,
          ...rest
        } = input;
        const where =
          Object.keys(rest).length > 0 ||
          program !== undefined ||
          paused !== undefined;
        if (where && !isHere(member.machine))
          throw new UserError(
            `${member.name} works on ${member.machine}. Change its folder, program, model or permission, or pause it, from a thread there, or ask the person.`,
            403
          );
        const fields = where
          ? choices(
              me,
              { ...rest, agent: program },
              {
                agent: member.agent,
                model:
                  program && program !== member.agent ? null : member.model,
                effort:
                  program && program !== member.agent ? null : member.effort,
                folder: member.folder,
                permission: member.permission,
              },
              rest.permission === undefined && rest.folder === undefined
            )
          : {};
        const changedMember = changeMember(project, member.id, {
          name,
          role,
          paused,
          color,
          icon,
          ...fields,
        });
        const next = await projects.put(
          head
            ? changeProject(changedMember, { head: member.id })
            : changedMember,
          byOf(me)
        );
        const now = next.members.find((m) => m.id === member.id)!;
        tell(
          me,
          `changed the agent “${now.name}”: ${changed(input, ['name', 'role', 'folder', 'program', 'model', 'effort', 'permission', 'paused', 'head', 'color', 'icon'])}.`.replace(
            /head\.$/,
            'now head of staff.'
          )
        );
        return { text: `Changed ${now.name}: ${about(now)}` };
      },
    },

    note_list: {
      about: (outside: boolean) =>
        outside
          ? 'Lists the append-only notes of a project (newest first, with note IDs and token-budget status).'
          : 'Lists all append-only notes of your project (newest first, including older notes outside the start-context token budget, with note IDs).',
      schema: noteList,
      run: async (me: Caller, input: z.infer<typeof noteList>) => {
        let projectId: string;
        let projectName: string;
        if (me.outside) {
          if (!input.project)
            throw new UserError('Which project? Give "project".');
          const project = findProject(projects.list(), input.project);
          projectId = project.id;
          projectName = project.name;
        } else {
          if (!me.member || !isHere(machineOf(me.ref)))
            throw new UserError(
              'Only an agent of a project can read project notes.',
              403
            );
          const found = projects.member(me.member);
          if (!found)
            throw new UserError(
              'This thread does not belong to a project.',
              404
            );
          if (input.project) {
            const requested = findProject(projects.list(), input.project);
            if (requested.id !== found.project.id)
              throw new UserError(
                'You can only read notes of your own project.',
                403
              );
          }
          projectId = found.project.id;
          projectName = found.project.name;
        }
        const list = projects.notes(projectId, {
          includeRemoved: input.include_removed === true,
        });
        if (!list.notes.length)
          return { text: `${projectName} has no project notes yet.` };
        const includedSet = new Set(list.includedIds);
        const lines = list.notes.map((n) => {
          const tag = n.removed
            ? ' [removed]'
            : includedSet.has(n.id)
              ? ''
              : ' [older, outside budget]';
          return `${formatProjectNoteLine(n)}${tag}`;
        });
        return {
          text: `${projectName} notes (${list.usedTokens}/${list.budgetTokens} tokens in start context; ${list.omittedCount} older):\n${lines.join('\n')}`,
        };
      },
    },

    note_add: {
      about: (outside: boolean) =>
        outside
          ? 'Appends a short durable note to a project. Future sessions of its agents receive the newest notes within the project token budget.'
          : 'Appends a short durable note (at most 500 characters) to your project. Notes are shared across the project and append-only — never rewritten — so future topics start with them.',
      schema: noteAdd,
      run: async (me: Caller, input: z.infer<typeof noteAdd>) => {
        if (me.outside) {
          if (!input.project)
            throw new UserError('Which project? Give "project".');
          const project = findProject(projects.list(), input.project);
          const note = projects.addNote(project.id, {
            text: input.text,
            by: 'owner',
            byName: 'Owner',
          });
          return {
            text: `Added project note (${note.id}) to ${project.name}.`,
          };
        }
        if (!me.member || !isHere(machineOf(me.ref)))
          throw new UserError(
            'Only an agent of a project can add project notes.',
            403
          );
        const found = projects.member(me.member);
        if (!found)
          throw new UserError('This thread does not belong to a project.', 404);
        if (input.project) {
          const requested = findProject(projects.list(), input.project);
          if (requested.id !== found.project.id)
            throw new UserError(
              'You can only add notes to your own project.',
              403
            );
        }
        const note = projects.addNote(found.project.id, {
          text: input.text,
          by: found.member.id,
          byName: found.member.name,
          thread: me.ref,
        });
        return {
          text: `Added project note (${note.id}). Future sessions of ${found.project.name} will include it.`,
        };
      },
    },

    note_remove: {
      about: (outside: boolean) =>
        outside
          ? 'Removes an outdated note from a project (recorded in project history).'
          : 'Removes an outdated note from your project. Only the head of staff (or the person) can remove notes.',
      schema: noteRemove,
      run: async (me: Caller, input: z.infer<typeof noteRemove>) => {
        if (me.outside) {
          if (!input.project)
            throw new UserError('Which project? Give "project".');
          const project = findProject(projects.list(), input.project);
          const note = projects.removeNote(project.id, input.note, 'owner');
          return {
            text: `Removed project note ${note.id} from ${project.name}.`,
          };
        }
        if (!me.member || !isHere(machineOf(me.ref)))
          throw new UserError(
            'Only the person or the head of staff can remove a project note.',
            403
          );
        const found = projects.member(me.member);
        if (!found)
          throw new UserError('This thread does not belong to a project.', 404);
        if (found.project.head !== found.member.id)
          throw new UserError(
            'Only the person or the head of staff can remove a project note.',
            403
          );
        if (input.project) {
          const requested = findProject(projects.list(), input.project);
          if (requested.id !== found.project.id)
            throw new UserError(
              'You can only remove notes in your own project.',
              403
            );
        }
        const note = projects.removeNote(
          found.project.id,
          input.note,
          found.member.id
        );
        return {
          text: `Removed project note ${note.id}.`,
        };
      },
    },

    search: {
      about: (outside: boolean) =>
        outside
          ? 'Searches across a project: channel messages, project notes, and local agent threads (newest first).'
          : 'Searches across your project: channel messages you can access, project notes, and local agent threads (newest first).',
      schema: unifiedSearch,
      run: async (me: Caller, input: z.infer<typeof unifiedSearch>) => {
        const { project, member, allowedChannels } = projectScope(
          me,
          input.project
        );
        let channelId: string | undefined;
        if (input.channel) {
          const ch = findChannel(project, input.channel);
          if (member && allowedChannels && !allowedChannels.has(ch.id))
            throw new UserError(
              `${member.name} is not a member of #${ch.name}.`,
              403
            );
          channelId = ch.id;
        }
        threads.flush();
        const { hits, more } = projects.searchProject(project.id, input.query, {
          channel: channelId,
          limit: input.limit,
          allowedChannels,
        });
        if (!hits.length)
          return {
            text: `No matches for "${input.query.trim()}" in ${project.name}.`,
          };
        const lines = hits.map((h) => {
          const stamp = formatStamp(h.at);
          if (h.kind === 'note')
            return `- [note ${h.id}] ${stamp} ${h.by ?? 'Owner'}: ${h.snippet}`;
          if (h.kind === 'message')
            return `- [#${h.channelName} topic ${h.topicId} msg ${h.id}] ${stamp} ${h.by ?? 'You'}: ${h.snippet}`;
          return `- [thread ${refOf(h.thread!)} "${h.title ?? ''}"] ${stamp}: ${h.snippet}`;
        });
        return {
          text: `${lines.join('\n')}${more ? '\n\nMore matches exist — narrow your query or increase limit.' : ''}`,
        };
      },
    },

    topic_read: {
      about: () =>
        'Reads a channel topic (root message + replies, with seen-by receipts and reactions).',
      schema: topicReadSchema,
      run: async (me: Caller, input: z.infer<typeof topicReadSchema>) => {
        if (!channels)
          throw new UserError('Channel chat is not enabled here.', 501);
        const existingMsg = channels.get(input.topic_id);
        let projectId = input.project;
        if (!projectId && me.outside) {
          if (!existingMsg) throw new UserError('There is no such topic.', 404);
          projectId = existingMsg.projectId;
        }
        const { project, member, allowedChannels } = projectScope(
          me,
          projectId
        );
        let ch = input.channel
          ? findChannel(project, input.channel)
          : undefined;
        let topicId = input.topic_id;
        if (existingMsg) {
          if (existingMsg.projectId !== project.id)
            throw new UserError(
              me.outside
                ? 'That topic does not belong to this project.'
                : 'You can only read topics in your own project.',
              me.outside ? 404 : 403
            );
          topicId = existingMsg.replyTo ?? existingMsg.id;
          if (!ch)
            ch = project.channels?.find((c) => c.id === existingMsg.channelId);
        }
        if (!ch)
          throw new UserError('There is no such topic in this project.', 404);
        if (member && allowedChannels && !allowedChannels.has(ch.id))
          throw new UserError(
            `${member.name} is not a member of #${ch.name}.`,
            403
          );
        const result = channels.topicRead(ch.id, topicId, {
          limit: input.limit,
        });
        const lines = [
          `# #${ch.name} · topic ${result.topicId} (${result.totalReplies} ${result.totalReplies === 1 ? 'reply' : 'replies'})`,
          formatChannelMessage(result.root),
          ...(result.omitted > 0
            ? [`… (${result.omitted} earlier replies omitted)`]
            : []),
          ...result.replies.map(formatChannelMessage),
        ];
        return { text: lines.join('\n') };
      },
    },

    channel_history: {
      about: () =>
        'Reads recent top-level messages (topics) in a project channel, newest first, with reply counts and pagination.',
      schema: channelHistorySchema,
      run: async (me: Caller, input: z.infer<typeof channelHistorySchema>) => {
        if (!channels)
          throw new UserError('Channel chat is not enabled here.', 501);
        const { project, member, allowedChannels } = projectScope(
          me,
          input.project
        );
        const rawChannel = input.channel ?? me.channel;
        if (!rawChannel) throw new UserError('Which channel? Give "channel".');
        const ch = findChannel(project, rawChannel);
        if (member && allowedChannels && !allowedChannels.has(ch.id))
          throw new UserError(
            `${member.name} is not a member of #${ch.name}.`,
            403
          );
        const { items, more } = channels.history(ch.id, {
          before: input.before,
          limit: input.limit,
        });
        if (!items.length) return { text: `No messages in #${ch.name} yet.` };
        const lines = items.map(({ message: m, replyCount }) => {
          const repliesNote =
            replyCount > 0
              ? ` (${replyCount} ${replyCount === 1 ? 'reply' : 'replies'})`
              : '';
          return `${formatChannelMessage(m)}${repliesNote}`;
        });
        const oldest = items.at(-1)!.message.createdAt;
        return {
          text: `${lines.join('\n')}${more ? `\n\nOlder messages: before ${oldest}.` : ''}`,
        };
      },
    },

    topic_list: {
      about: () =>
        'Lists recent topics in a project (or one channel), sorted by latest activity.',
      schema: topicListSchema,
      run: async (me: Caller, input: z.infer<typeof topicListSchema>) => {
        if (!channels)
          throw new UserError('Channel chat is not enabled here.', 501);
        const { project, member, allowedChannels } = projectScope(
          me,
          input.project
        );
        let channelId: string | undefined;
        if (input.channel) {
          const ch = findChannel(project, input.channel);
          if (member && allowedChannels && !allowedChannels.has(ch.id))
            throw new UserError(
              `${member.name} is not a member of #${ch.name}.`,
              403
            );
          channelId = ch.id;
        }
        const topics = channels.topicList(project.id, channelId, {
          limit: input.limit,
          allowedChannels,
        });
        if (!topics.length)
          return { text: `No topics in ${project.name} yet.` };
        const lines = topics.map((t) => {
          const stamp = formatStamp(t.lastAt);
          const preview = t.root.text.replace(/\s+/g, ' ').trim().slice(0, 120);
          return `- [${t.id}] #${t.channelName} · ${stamp} · ${t.replyCount} ${t.replyCount === 1 ? 'reply' : 'replies'} · ${t.participants.join(', ')}: ${preview}`;
        });
        return { text: lines.join('\n') };
      },
    },

    activity_list: {
      about: () =>
        'Reads the unified project activity log (messages, agent work sessions, notes, and instruction/role changes), newest first.',
      schema: activityListSchema,
      run: async (me: Caller, input: z.infer<typeof activityListSchema>) => {
        const { project, allowedChannels } = projectScope(me, input.project);
        threads.flush();
        const { entries, more } = projects.activity(project.id, {
          kind: (input.kind ?? 'all') as ActivityFilter,
          before: input.before,
          limit: input.limit,
          allowedChannels,
        });
        if (!entries.length)
          return { text: `No matching activity in ${project.name} yet.` };
        const lines = entries.map((e) => {
          const stamp = formatStamp(e.at);
          if (e.kind === 'message') {
            const where = e.channelName
              ? `#${e.channelName} (${e.topicId})`
              : e.thread
                ? refOf(e.thread)
                : 'DM';
            return `- [message] ${stamp} ${e.from ?? 'You'} in ${where}: ${e.text}`;
          }
          if (e.kind === 'work')
            return `- [work] ${stamp} ${e.memberName} (${refOf(e.thread)}, ${e.status}): ${e.title}`;
          if (e.kind === 'note')
            return `- [note ${e.action}] ${stamp} ${e.byName ?? e.by} (${e.noteId}): ${e.text}`;
          return `- [change] ${stamp} ${e.by} updated ${e.what === 'role' ? `role of ${e.member}` : 'project instructions'}`;
        });
        const oldest = entries.at(-1)!.at;
        return {
          text: `${lines.join('\n')}${more ? `\n\nOlder activity: before ${oldest}.` : ''}`,
        };
      },
    },

    instructions_read: {
      about: () =>
        'Reads the project instructions and their estimated token count.',
      schema: instructionsReadSchema,
      run: async (
        me: Caller,
        input: z.infer<typeof instructionsReadSchema>
      ) => {
        const { project } = projectScope(me, input.project);
        const body = project.description.trim();
        if (!body)
          return {
            text: `${project.name} has no instructions yet (0 tokens).`,
          };
        return {
          text: `${body}\n\n(~${estimateTokens(body)} tokens)`,
        };
      },
    },

    instructions_write: {
      about: () =>
        'Updates the project instructions (injected into every session). Allowed for the owner and the head of staff; recorded in project Activity.',
      schema: instructionsWriteSchema,
      run: async (
        me: Caller,
        input: z.infer<typeof instructionsWriteSchema>
      ) => {
        const { project } = headOrOutside(
          me,
          input.project,
          'Only the person or the head of staff can update project instructions.'
        );
        const next = await projects.put(
          changeProject(project, { description: input.text }),
          byOf(me)
        );
        tell(me, `updated the instructions of “${next.name}”.`);
        return {
          text: `Updated instructions of ${next.name} (~${estimateTokens(next.description.trim())} tokens). Recorded in project Activity.`,
        };
      },
    },

    channel_create: {
      about: () =>
        'Creates a channel inside a project. Allowed for the owner and the head of staff.',
      schema: channelCreateSchema,
      run: async (me: Caller, input: z.infer<typeof channelCreateSchema>) => {
        const { project } = headOrOutside(
          me,
          input.project,
          'Only the person or the head of staff can create a channel.'
        );
        const memberIds =
          input.members !== undefined
            ? resolveChannelMembers(project, input.members)
            : undefined;
        const { project: next, channel } = addChannel(project, {
          name: input.name,
          description: input.description,
          members: memberIds,
        });
        await projects.put(next, byOf(me));
        tell(me, `created channel #${channel.name} in “${next.name}”.`);
        return {
          text: `Created channel #${channel.name} (${channel.id}) in ${next.name}.`,
        };
      },
    },

    channel_update: {
      about: () =>
        'Updates a project channel (name, description, members, or archived state). Allowed for the owner and the head of staff.',
      schema: channelUpdateSchema,
      run: async (me: Caller, input: z.infer<typeof channelUpdateSchema>) => {
        const { project } = headOrOutside(
          me,
          input.project,
          'Only the person or the head of staff can update a channel.'
        );
        const target = findChannel(project, input.channel);
        const memberIds =
          input.members === null
            ? null
            : input.members !== undefined
              ? resolveChannelMembers(project, input.members)
              : undefined;
        const { project: next, channel } = changeChannel(project, target.id, {
          name: input.name,
          description: input.description,
          members: memberIds,
          archived: input.archived,
        });
        await projects.put(next, byOf(me));
        tell(me, `updated channel #${channel.name} in “${next.name}”.`);
        return {
          text: `Updated channel #${channel.name} (${channel.id})${channel.archived ? ' [archived]' : ''}.`,
        };
      },
    },

    channel_remove: {
      about: () =>
        'Removes a channel and its messages from a project. Allowed for the owner and the head of staff.',
      schema: channelRemoveSchema,
      run: async (me: Caller, input: z.infer<typeof channelRemoveSchema>) => {
        const { project } = headOrOutside(
          me,
          input.project,
          'Only the person or the head of staff can remove a channel.'
        );
        const target = findChannel(project, input.channel);
        const next = removeChannel(project, target.id);
        await projects.put(next, byOf(me));
        channels?.removeChannel(target.id);
        tell(me, `removed channel #${target.name} from “${next.name}”.`);
        return {
          text: `Removed channel #${target.name} (${target.id}) from ${next.name}.`,
        };
      },
    },

    message_post: {
      about: (outside: boolean) =>
        outside
          ? 'Posts a message (with optional reply_to topic and local file attachments) to a project channel. Mentioning @AgentName wakes that agent.'
          : 'Posts a message (with optional reply_to topic and local file attachments) to a project channel. Mentioning @AgentName wakes that agent.',
      schema: messagePostSchema,
      run: async (me: Caller, input: z.infer<typeof messagePostSchema>) => {
        if (!channels)
          throw new UserError('Channel chat is not enabled here.', 501);
        const { project, member, allowedChannels } = projectScope(
          me,
          input.project
        );
        const rawChannel = input.channel ?? me.channel;
        if (!rawChannel) throw new UserError('Which channel? Give "channel".');
        const ch = findChannel(project, rawChannel);
        if (ch.archived)
          throw new UserError(`Channel #${ch.name} is archived.`, 403);
        if (member && allowedChannels && !allowedChannels.has(ch.id))
          throw new UserError(
            `${member.name} is not a member of #${ch.name}.`,
            403
          );
        const attachmentIds: string[] = [];
        let posted: { message: ChannelMessage; woken: string[] };
        const threadId = me.outside ? undefined : idOf(me.ref);
        const ownThread = threadId ? threads.find(threadId) : undefined;
        const replyTo =
          input.reply_to ??
          (member && ch.id === ownThread?.channel
            ? ownThread?.channelReplyTo
            : undefined);
        try {
          if (input.files?.length) {
            if (!files)
              throw new UserError(
                'File attachments are unavailable here.',
                501
              );
            const baseFolder = me.folder ?? member?.folder ?? homedir();
            for (const path of input.files) {
              if (ownThread?.elastic) {
                if (!elastic)
                  throw new UserError(
                    'Elastic file attachments are unavailable here.',
                    501
                  );
                const { data } = await elastic.fetchGuestFile(
                  ownThread.id,
                  path,
                  ownThread.folder
                );
                const stored = await files.storeBuffer(basename(path), data);
                attachmentIds.push(stored.id);
              } else {
                const stored = await files.storePath(path, baseFolder, {
                  allowOutside: me.outside === true,
                });
                attachmentIds.push(stored.id);
              }
            }
          }
          posted = channels.post(ch.id, {
            projectId: project.id,
            text: input.message,
            ...(replyTo ? { replyTo } : {}),
            ...(attachmentIds.length ? { attachments: attachmentIds } : {}),
            author: member
              ? { kind: 'member', id: member.id, name: member.name }
              : { kind: 'person' },
            ...(member ? { threadRef: me.ref } : {}),
            wake: true,
          });
        } catch (error) {
          if (attachmentIds.length)
            await files?.release(attachmentIds).catch(() => {});
          throw error;
        }
        const { message, woken } = posted;
        if (
          threadId &&
          ch.id === ownThread?.channel &&
          (!ownThread.channelReplyTo ||
            message.replyTo === ownThread.channelReplyTo)
        ) {
          channels.markTurnPosted(threadId, threads.turnOf(threadId));
        }
        const wokenNames = woken
          .map((id) => project.members.find((m) => m.id === id)?.name)
          .filter(Boolean);
        return {
          text:
            `Posted in #${ch.name} (${message.id}${message.replyTo ? `, topic ${message.replyTo}` : ''}${attachmentIds.length ? `, ${attachmentIds.length} ${attachmentIds.length === 1 ? 'file' : 'files'}` : ''}).` +
            (wokenNames.length ? ` Woke: ${wokenNames.join(', ')}.` : ''),
        };
      },
    },

    message_react: {
      about: (outside: boolean) =>
        outside
          ? 'Adds or removes an emoji reaction on a channel message.'
          : 'Adds or removes an agent reaction ("👍" working on it, or "✅" done) on a project channel message.',
      schema: messageReactSchema,
      run: async (me: Caller, input: z.infer<typeof messageReactSchema>) => {
        if (!channels)
          throw new UserError('Channel chat is not enabled here.', 501);
        const on = input.on ?? true;
        if (me.outside) {
          const existingMsg = channels.get(input.message_id);
          if (!existingMsg)
            throw new UserError('There is no such channel message.', 404);
          channels.react(input.message_id, {
            emoji: input.emoji,
            by: 'person',
            byName: 'You',
            on,
          });
          return {
            text: on
              ? `Reacted with ${input.emoji} on ${input.message_id}.`
              : `Removed ${input.emoji} on ${input.message_id}.`,
          };
        }
        if (
          !(AGENT_REACTIONS as readonly string[]).includes(input.emoji.trim())
        )
          throw new UserError(
            `Agents can only react with ${AGENT_REACTIONS.join(' or ')}.`,
            400
          );
        const { project, member, allowedChannels } = projectScope(me);
        if (!member)
          throw new UserError(
            'Only an agent of a project can react to a channel message.',
            403
          );
        const existingMsg = channels.get(input.message_id);
        if (!existingMsg)
          throw new UserError('There is no such channel message.', 404);
        if (existingMsg.projectId !== project.id)
          throw new UserError(
            'You can only react to messages in your own project.',
            403
          );
        const ch = project.channels?.find(
          (c) => c.id === existingMsg.channelId
        );
        if (!ch || ch.archived)
          throw new UserError('This channel is unavailable.', 403);
        if (allowedChannels && !allowedChannels.has(ch.id))
          throw new UserError(
            `${member.name} is not a member of #${ch.name}.`,
            403
          );
        channels.react(input.message_id, {
          emoji: input.emoji,
          by: member.id,
          byName: member.name,
          on,
        });
        return {
          text: on
            ? `Reacted with ${input.emoji} on ${input.message_id}.`
            : `Removed ${input.emoji} on ${input.message_id}.`,
        };
      },
    },

    history_search: {
      about: (outside: boolean) =>
        outside
          ? 'Searches the topics of an agent of a project for words. Gives the newest lines that have them, with the topic and who wrote each line.'
          : 'Searches the earlier topics of your agent for words: what was said or decided there. Gives the newest lines that have them, with the topic and who wrote each line. Read a whole topic with thread_read.',
      schema: z.object({
        agent: agentRef
          .optional()
          .describe('The agent, for a program outside Agent Kit'),
        query: z.string().describe('Words that stand in the line, as written'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(HISTORY_MOST)
          .optional()
          .describe(`At most this many lines, ${HISTORY_MOST} if not given`),
      }),
      run: async (
        me: Caller,
        input: { agent?: string; query: string; limit?: number }
      ) => {
        if (!input.query.trim()) throw new UserError('Give words to search.');
        const named =
          me.outside && input.agent
            ? findMember(projects.list(), input.agent).member
            : null;
        if (named && !isHere(named.machine))
          throw new UserError(
            `${named.name} works on ${named.machine}: its topics are there. Search on that machine.`
          );
        const of = me.outside
          ? (named?.id ?? null)
          : isHere(machineOf(me.ref)) && me.member;
        if (!of)
          throw new UserError(
            me.outside
              ? 'Name the agent whose topics to search.'
              : 'Only a topic of an agent of a project searches the earlier topics of its agent.',
            me.outside ? 400 : 403
          );
        const { hits, more } = projects.search(of, input.query, {
          skip: idOf(me.ref),
          limit: input.limit ?? HISTORY_MOST,
          size: 300,
        });
        if (!hits.length)
          return {
            text: me.outside
              ? `No topic of that agent here has "${input.query.trim()}".`
              : `No earlier topic of yours has "${input.query.trim()}".`,
          };
        const lines = hits.map(
          (h) =>
            `- ${new Date(h.at).toISOString().slice(0, 16).replace('T', ' ')}, ${h.from ?? 'the person'}, in "${h.topic}" (${refOf(h.thread)}): ${h.text}`
        );
        return {
          text: `${lines.join('\n')}${more ? '\n\nThere are older lines too: search with more words, or read a topic with thread_read.' : '\n\nRead a whole topic with thread_read.'}`,
        };
      },
    },

    ask_owner: {
      about: () =>
        'Writes to the person, as an agent of a project: a question, or something they should know. It does not wait: the answer comes into this thread as a message, and meanwhile you take your next message. A second one from this thread replaces the first in their Inbox.',
      schema: askOwner,
      run: async (me: Caller, input: z.infer<typeof askOwner>) => {
        if (me.outside || !me.member || !isHere(machineOf(me.ref)))
          throw new UserError(
            'Only a thread of an agent of a project can write to the person.',
            403
          );
        const wanted = input.wanted !== false;
        threads.askOwner(idOf(me.ref), {
          text: input.text,
          answers: input.answers,
          wanted,
        });
        return {
          text: wanted
            ? 'The person will read it. The answer comes into this thread. End your turn when you have nothing else to do here.'
            : 'The person will read it. End your turn when you have nothing else to do here.',
        };
      },
    },

    channel_post: {
      about: () =>
        'Posts a message to a shared project channel or replies inside a Slack-style channel thread. Mentioning @AgentName automatically wakes that agent with the channel/thread transcript.',
      schema: channelPost,
      run: async (me: Caller, input: z.infer<typeof channelPost>) => {
        if (!channels)
          throw new UserError('Channel chat is not enabled here.', 501);
        if (me.outside || !me.member || !isHere(machineOf(me.ref)))
          throw new UserError(
            'Only an agent of a project can post to a channel with channel_post.',
            403
          );
        const project = projects
          .list()
          .find((p) => p.members.some((m) => m.id === me.member));
        const member = project?.members.find((m) => m.id === me.member);
        if (!project || !member)
          throw new UserError('This thread does not belong to a project.', 404);
        const targetRaw = (input.channel ?? me.channel ?? '')
          .replace(/^#+/, '')
          .trim();
        const ch = project.channels?.find(
          (c) => c.id === targetRaw || same(c.name, targetRaw)
        );
        if (!ch)
          throw new UserError(
            `Channel "${targetRaw || '(none)'}" was not found in ${project.name}.`,
            404
          );
        if (ch.archived)
          throw new UserError(`Channel #${ch.name} is archived.`, 403);
        if (ch.members && !ch.members.includes(member.id))
          throw new UserError(
            `${member.name} is not a member of #${ch.name}.`,
            403
          );
        const threadId = idOf(me.ref);
        const ownThread = threads.find(threadId);
        const replyTo =
          input.reply_to ??
          (ch.id === ownThread?.channel
            ? ownThread?.channelReplyTo
            : undefined);
        const { message, woken } = channels.post(ch.id, {
          projectId: project.id,
          text: input.message,
          ...(replyTo ? { replyTo } : {}),
          author: {
            kind: 'member',
            id: member.id,
            name: member.name,
          },
          threadRef: me.ref,
          wake: true,
        });
        if (ch.id === ownThread?.channel) {
          channels.markTurnPosted(threadId, threads.turnOf(threadId));
        }
        const wokenNames = woken
          .map((id) => project.members.find((m) => m.id === id)?.name)
          .filter(Boolean);
        return {
          text:
            `Posted in #${ch.name} (${message.id}${replyTo ? `, thread ${replyTo}` : ''}).` +
            (wokenNames.length ? ` Woke: ${wokenNames.join(', ')}.` : ''),
        };
      },
    },

    channel_react: {
      about: () =>
        'Adds or removes an agent reaction ("👍" working on it, or "✅" done) on a project channel message.',
      schema: channelReact,
      run: async (me: Caller, input: z.infer<typeof channelReact>) => {
        if (!channels)
          throw new UserError('Channel chat is not enabled here.', 501);
        if (me.outside || !me.member || !isHere(machineOf(me.ref)))
          throw new UserError(
            'Only an agent of a project can react to a channel message.',
            403
          );
        if (
          !(AGENT_REACTIONS as readonly string[]).includes(input.emoji.trim())
        )
          throw new UserError(
            `Agents can only react with ${AGENT_REACTIONS.join(' or ')}.`,
            400
          );
        const project = projects
          .list()
          .find((p) => p.members.some((m) => m.id === me.member));
        const member = project?.members.find((m) => m.id === me.member);
        if (!project || !member)
          throw new UserError('This thread does not belong to a project.', 404);
        const existingMsg = channels.get(input.message_id);
        if (!existingMsg)
          throw new UserError('There is no such channel message.', 404);
        if (existingMsg.projectId !== project.id)
          throw new UserError(
            'You can only react to messages in your own project.',
            403
          );
        const ch = project.channels?.find(
          (c) => c.id === existingMsg.channelId
        );
        if (!ch || ch.archived)
          throw new UserError('This channel is unavailable.', 403);
        if (ch.members && !ch.members.includes(member.id))
          throw new UserError(
            `${member.name} is not a member of #${ch.name}.`,
            403
          );
        const on = input.on ?? true;
        channels.react(input.message_id, {
          emoji: input.emoji,
          by: member.id,
          byName: member.name,
          on,
        });
        return {
          text: on
            ? `Reacted with ${input.emoji} on ${input.message_id}.`
            : `Removed ${input.emoji} on ${input.message_id}.`,
        };
      },
    },

    summary_read: {
      about: () =>
        'Reads the summary of an agent of a project, and how many earlier ones there are.',
      schema: z.object({ agent: agentRef }),
      run: async (_: Caller, input: { agent: string }) => {
        const { member } = findMember(projects.list(), input.agent);
        const { current, earlier } = projects.summary(member.id);
        if (!current) return { text: `${member.name} has no summary yet.` };
        const by = current.by === 'owner' ? 'the person' : member.name;
        return {
          text: `${current.text}\n\n(by ${by}, ${new Date(current.at).toISOString()}; ${earlier.length} earlier)`,
        };
      },
    },

    thread_search: {
      about: () =>
        'Finds the threads of a machine whose title or messages have the words, as the search of the app does: first those with the words in the title, then those with them in a message, each the latest first. Settled threads too. Read one with thread_read.',
      schema: z.object({
        words: z
          .string()
          .describe('Words that stand in the title or a message'),
        machine: z
          .string()
          .optional()
          .describe('The machine to search. Default: this one'),
      }),
      run: async (_: Caller, input: { words: string }) => {
        const words = input.words.trim();
        if (!words) throw new UserError('Give words to search.');
        const wanted = fold(words);
        const titled = threads
          .list()
          .filter((t) => fold(t.title).includes(wanted))
          .sort((a, b) => b.updatedAt - a.updatedAt);
        const { found = [], more } = search?.(words) ?? {};
        const inText = found.filter(
          (f) => !titled.some((t) => t.id === f.threadId)
        );
        const cut =
          more || titled.length > SEARCH_MOST || inText.length > SEARCH_MOST;
        const lines = [
          ...titled
            .slice(0, SEARCH_MOST)
            .map((t) => `- "${t.title}" (${refOf(t.id)}): the title`),
          ...inText.slice(0, SEARCH_MOST).flatMap((f) => {
            const t = threads.find(f.threadId);
            return t
              ? `- "${t.title}" (${refOf(t.id)}), ${f.count === 1 ? 'one message' : `${f.count} messages`}, the latest: ${f.text}`
              : [];
          }),
        ];
        if (!lines.length)
          return { text: `No thread on ${machine().name} has "${words}".` };
        return {
          text: `${lines.join('\n')}${cut ? '\n\nThere are more: search with more words.' : ''}`,
        };
      },
    },

    project_history: {
      about: () =>
        `Reads the versions of the description of a project and of the roles of its agents, the newest ${VERSIONS_MOST} of each first, with who wrote each. Long texts are cut; the app shows them whole.`,
      schema: z.object({ project: projectRef }),
      run: async (_: Caller, input: { project: string }) => {
        const project = findProject(projects.list(), input.project);
        const { description, roles } = projects.history(project.id);
        const nameOf = (id: string) =>
          projects
            .list()
            .flatMap((p) => p.members)
            .find((m) => m.id === id)?.name;
        const clip = (text: string) =>
          text.length > VERSION_SIZE ? `${text.slice(0, VERSION_SIZE)}…` : text;
        const who = (by: string) =>
          by === 'owner' ? 'the person' : (nameOf(by) ?? by);
        const part = (title: string, versions: Version[]) =>
          versions.length
            ? [
                title,
                ...versions
                  .slice(0, VERSIONS_MOST)
                  .map(
                    (v) =>
                      `- ${new Date(v.at).toISOString().slice(0, 16).replace('T', ' ')}, by ${who(v.by)}: ${clip(v.text)}`
                  ),
                ...(versions.length > VERSIONS_MOST
                  ? [`(${versions.length - VERSIONS_MOST} older)`]
                  : []),
              ].join('\n')
            : `${title}\nNo version kept.`;
        return {
          text: [
            part(`The description of ${project.name}:`, description),
            ...project.members.map((m) =>
              part(`The role of ${m.name}:`, roles[m.id] ?? [])
            ),
          ].join('\n\n'),
        };
      },
    },

    project_lately: {
      about: () =>
        'Reads what happened in a project lately, on this machine: who wrote to whom in the topics of its agents, and what agents changed in it. The newest first.',
      schema: z.object({
        project: projectRef,
        before: z
          .number()
          .optional()
          .describe('Only what happened before this time, in ms since 1970'),
      }),
      run: async (_: Caller, input: { project: string; before?: number }) => {
        const project = findProject(projects.list(), input.project);
        const { entries, more } = projects.lately(project.id, input.before);
        if (!entries.length)
          return { text: `Nothing happened in ${project.name} here yet.` };
        const who = (name: string | null) => name ?? 'The person';
        const text = entries
          .map(
            (e) =>
              `- ${new Date(e.at).toISOString()} ${
                e.kind === 'message'
                  ? `${who(e.from)} to ${e.to ?? 'the person'} (${refOf(e.thread)}): ${e.text}`
                  : `${e.by} changed ${e.what === 'role' ? `the role of ${e.member}` : 'the description'}`
              }`
          )
          .join('\n');
        return {
          text: more ? `${text}\n\nOlder: before ${entries.at(-1)!.at}.` : text,
        };
      },
    },

    agent_feed: {
      about: () =>
        'Reads the life of an agent of a project whose threads run on this machine: its topics, the newest first, each with the messages to it, its last words in each turn and its work between.',
      schema: z.object({
        agent: agentRef,
        before: z
          .number()
          .optional()
          .describe('Only topics opened before this time, in ms since 1970'),
      }),
      run: async (_: Caller, input: { agent: string; before?: number }) => {
        const { member } = findMember(projects.list(), input.agent);
        const {
          topics,
          more,
          queue = [],
        } = projects.feed(member.id, input.before);
        if (!topics.length)
          return { text: `${member.name} has no topics here yet.` };
        const waits = queue.length
          ? [
              `## Queue · ${queue.length}`,
              ...queue.map(
                (w) =>
                  `- ${w.from ?? 'The person'}, in “${w.topic}” (${refOf(w.thread)})${w.held ? ', until a person lets it through' : ''}: ${w.text}`
              ),
            ].join('\n') + '\n\n'
          : '';
        const line = (e: FeedEntry) =>
          e.kind === 'in'
            ? `- ${e.from ?? 'The person'}${e.queued ? ' (waits)' : ''}: ${e.text}`
            : e.kind === 'out'
              ? `- ${member.name}: ${e.text}`
              : e.kind === 'work'
                ? `- Worked for ${Math.max(1, Math.round(e.ms / 60_000))}m, ${e.steps} steps`
                : e.kind === 'ask'
                  ? `- ${member.name} to the person${e.open ? ' (waits for an answer)' : ''}: ${e.text}`
                  : e.kind === 'send'
                    ? `- ${member.name} to ${e.to}: ${e.text}`
                    : `- ${member.name} wrote its summary${e.first ? '' : ' again'}`;
        const text =
          waits +
          topics
            .map(({ thread, entries }) =>
              [
                `## ${thread.title} (${refOf(thread.id)}, ${new Date(thread.createdAt).toISOString()})`,
                ...entries.map(line),
              ].join('\n')
            )
            .join('\n\n');
        const oldest = topics.at(-1)!.thread.createdAt;
        return {
          text: more ? `${text}\n\nOlder topics: before ${oldest}.` : text,
        };
      },
    },

    agent_send: {
      about: (outside: boolean) =>
        outside
          ? 'Writes to an agent of a project. Each message opens a new topic: a fresh session that starts with its role and shared project notes. While the agent works on another topic, it waits in its queue. To write into a topic that exists, use thread_send.'
          : `Writes to another agent of your project, by name. Without topic it opens a new topic there: a fresh session with that agent's role and shared project notes, which waits in its queue while it works on another topic. With topic it writes into a topic of that agent that your agent opened. Its last reply comes back into this thread. ${WAKES_YOU}`,
      schema: z.object({
        agent: agentRef,
        message: z.string(),
        topic: z
          .string()
          .optional()
          .describe('A topic of that agent to write into, as machine/id'),
        channel: z
          .string()
          .optional()
          .describe(
            'A channel of the project, by name or id. Defaults to your current channel when you are in one.'
          ),
      }),
      run: async (
        me: Caller,
        input: {
          agent: string;
          message: string;
          topic?: string;
          channel?: string;
        },
        id?: string
      ) => {
        if (!input.message.trim()) throw new UserError('The message is empty.');
        const { project, member } = receiverOf(me, input.agent);
        if (!isHere(member.machine))
          throw new UserError(
            `${machine().name} and the machine that wrote do not agree where ${member.name} works. Open the app: it writes the project to every machine again.`,
            409
          );
        const resolveChannel = () => {
          if (input.channel !== undefined) {
            const wanted = input.channel.trim().replace(/^#+/, '').trim();
            const found = project.channels?.find(
              (c) => !c.archived && (c.id === wanted || same(c.name, wanted))
            );
            if (!found)
              throw new UserError(
                `${project.name} has no channel "${input.channel}".`,
                404
              );
            return found.id;
          }
          if (
            !me.outside &&
            me.channel &&
            project.channels?.some((c) => c.id === me.channel)
          )
            return me.channel;
          return undefined;
        };
        const channel = input.topic ? undefined : resolveChannel();
        if (me.outside) {
          const t = await threads.start(
            {
              member: member.id,
              ...(channel && { channel }),
              message: { text: input.message },
            } as StartThread,
            senderOf(me)
          );
          return {
            text: `Started ${refOf(t.id)} for ${member.name}.`,
            about: { ref: refOf(t.id), working: true },
          };
        }
        let held = less(me.permission, member.permission);
        let ref: string;
        if (input.topic) {
          const to = find(input.topic);
          if (to.member !== member.id)
            throw new UserError(
              `${refOf(to.id)} is not a topic of ${member.name}.`
            );
          const first = threads
            .items(to.id)
            .find((i) => i.content.kind === 'user')?.content;
          const from =
            first?.kind === 'user' && first.from.kind === 'thread'
              ? first.from
              : undefined;
          // A topic opened from another machine: the thread or the name of its agent.
          const opened =
            from &&
            (from.ref === me.ref ||
              (isHere(machineOf(from.ref))
                ? threads.find(idOf(from.ref))?.member === me.member
                : from.member
                  ? from.member === me.member
                  : // From a service before the id went along.
                    Boolean(from.agent) &&
                    same(from.agent!, agentName(me.member) ?? '')));
          if (!opened)
            throw new UserError(
              `Your agent did not open ${refOf(to.id)}. Write to ${member.name} without topic, and a new topic starts.`,
              403
            );
          // The topic may do more than its agent: the person can raise it.
          held ||= less(me.permission, to.permissionNext ?? to.permission);
          await threads.send(
            to.id,
            { text: input.message, id },
            senderOf(me),
            held,
            held ? me.permission : undefined
          );
          ref = refOf(to.id);
        } else {
          const t = await threads.start(
            {
              member: member.id,
              ...(channel && { channel }),
              message: { text: input.message },
              id,
            } as StartThread,
            senderOf(me),
            null,
            held,
            held ? me.permission : undefined
          );
          ref = refOf(t.id);
        }
        const waits = isPaused(project, member)
          ? ` ${member.name} is paused: it starts when someone lets it go on.`
          : '';
        const text = held
          ? `${member.name} may do more without asking than you, so the person has to let your message through first.${waits} ${HEARS}`
          : `${member.name} got it (${ref}).${waits} Its answer comes into this thread. End your turn when you have nothing else to do here.`;
        return {
          text,
          about: { ref, working: true },
          reports: { ref, will: true },
        };
      },
    },

    project_remove: {
      about: () => 'Removes a project that has no agents any more.',
      schema: z.object({ project: projectRef }),
      run: async (me: Caller, input: { project: string }) => {
        personOnly(me);
        const project = findProject(projects.list(), input.project);
        projects.remove(project.id);
        return { text: `Removed ${project.name}.` };
      },
    },

    agent_remove: {
      about: () =>
        'Removes an agent from its project. Its threads stay, under Threads.',
      schema: z.object({ agent: agentRef }),
      run: async (me: Caller, input: { agent: string }) => {
        personOnly(me);
        const { project, member } = findMember(projects.list(), input.agent);
        await projects.put(removeMember(project, member.id), byOf(me));
        return {
          text: `Removed ${member.name} from ${project.name}. Its threads stay, under Threads.`,
        };
      },
    },

    app_shortcut: {
      about: () =>
        'Gives a command of the Agent Kit app other keys, on every machine of the person. Only when the person asks for it. Without input it lists the commands that you may change, with their keys.',
      schema: shortcut,
      run: async (me: Caller, input: z.infer<typeof shortcut>) => {
        if (me.outside || !isHere(machineOf(me.ref)))
          throw new UserError(
            'Only a thread on this machine can change shortcuts.',
            403
          );
        const now = shortcuts.get();
        const own = now?.keys ?? {};
        const all = keysOfAll(own);
        const label = (id: string) => commandOf(id)!.label.replace(/…$/, '');
        const shown = (keys: string | null | undefined) =>
          keysText(keys) ?? 'none';
        if (!input.command) {
          const lines = COMMANDS.filter((c) => 'agent' in c).map(
            (c) => `${c.id} (${label(c.id)}): ${all[c.id] ?? 'none'}`
          );
          return {
            text: `${lines.join('\n')}\n\nNothing is changed yet. To change one, call app_shortcut again with "command" and "keys".`,
          };
        }
        if (input.keys === undefined)
          throw new UserError('Give keys, or null to take the key away.');
        if (!threads.askedByPerson(idOf(me.ref)))
          throw new UserError('Only when the person asks you directly.', 403);
        const id = input.command.trim();
        const problem = agentProblem(id, input.keys, own);
        if (problem) throw new UserError(problem);
        const value = input.keys && parseKeys(input.keys)!.text;
        const before = all[id];
        const rest = { ...own };
        delete rest[id];
        // The default again is no change.
        const keys =
          value && keysOfAll(rest)[id] === value
            ? rest
            : { ...rest, [id]: value };
        shortcuts.set({ at: Math.max(Date.now(), (now?.at ?? 0) + 1), keys });
        const name = label(id);
        const change = `${name}: ${shown(before)} → ${shown(value)}`;
        threads.note(idOf(me.ref), `changed a shortcut. ${change}.`);
        return {
          text: `${change}. The person can undo it in Settings, Shortcuts.`,
        };
      },
    },

    thread_update: {
      about: () =>
        'Renames or pins your own thread, or renames a thread that you started or that one of those started. Only when a person asks for it, or when the title no longer says what the thread is about. A title that a person gave stays. The thread shows who changed it.',
      schema: update,
      run: async (me: Caller, input: z.infer<typeof update>) => {
        if (!input.thread && me.outside)
          throw new UserError('Say which thread, with "thread".');
        const t = find(input.thread ?? me.ref);
        const own = refOf(t.id) === me.ref;
        if (!own && !(await isBelow(t, me)))
          throw new UserError(
            `"${t.title}" was not started by you or by a thread that you started, so it is not yours to change.`,
            403
          );
        if (input.title === undefined && input.pinned === undefined)
          throw new UserError('Give a title, pinned, or both.');
        if (input.pinned !== undefined && (!own || t.parent))
          throw new UserError(
            own
              ? 'Only a thread at the top of the list has a pin, and yours was started by another thread.'
              : 'Only your own thread can be pinned.',
            403
          );
        const after = threads.organize(t.id, input, own ? null : me.title);
        const text = [
          after.title !== t.title &&
            `Renamed "${t.title}" to "${after.title}".`,
          after.pinned !== t.pinned &&
            `${after.pinned ? 'Pinned' : 'Unpinned'} "${after.title}".`,
        ]
          .filter(Boolean)
          .join(' ');
        return { text: text || 'It was so already.' };
      },
    },
    service_update: {
      about: () =>
        'Updates Agent Kit on all machines from a checkout of it: the services, and on a Mac also the app. It starts when your turn has ended and waits until no thread works on any machine, so that no turn is cut off. After the restart you get a message with how it went. Needs full access.',
      schema: serviceUpdate,
      run: async (me: Caller, input: z.infer<typeof serviceUpdate>) => {
        if (me.outside || !updates)
          throw new UserError(
            'Only a thread can ask for it. In a terminal: bun run update, or bun run update:mac on a Mac.'
          );
        const callerThread = threads.find(idOf(me.ref));
        if (callerThread?.elastic || !me.folder)
          throw new UserError(
            'Sandboxed elastic threads cannot update the host service.',
            403
          );
        const folder = resolve(me.folder, fromHome(input.folder ?? '.'));
        return {
          text: updates.ask(idOf(me.ref), folder, !!input.skip_offline),
        };
      },
    },
    thread_context: {
      about: () =>
        'Says how full the context of a thread is and, for Claude, what it is made of. With compact_at it changes where Claude compacts that thread, from the next start of its session. Your own thread, or one that you started or that one of those started.',
      schema: context,
      run: async (me: Caller, input: z.infer<typeof context>) => {
        if (!input.thread && me.outside)
          throw new UserError('Say which thread, with "thread".');
        const t = find(input.thread ?? me.ref);
        const own = refOf(t.id) === me.ref;
        const said: string[] = [];
        if (input.compact_at !== undefined) {
          if (!own && !(await isBelow(t, me)))
            throw new UserError(
              `"${t.title}" was not started by you or by a thread that you started, so it is not yours.`,
              403
            );
          const value = input.compact_at === 'auto' ? null : input.compact_at;
          threads.compactAt(t.id, value, own || me.title);
          said.push(
            `"${t.title}" compacts at ${value === null ? 'the provider setting' : `${k(value)} tokens`} from the next start of its session.`
          );
        }
        const detail = await threads.context(t.id);
        if (!detail.total) {
          said.push('How full its context is, is not known yet.');
          return { text: said.join('\n') };
        }
        const share = detail.total
          ? Math.round((detail.used / detail.total) * 100)
          : 0;
        said.push(
          `Context: ${k(detail.used)} of ${k(detail.total)} tokens (${share}%).`
        );
        if (detail.compactsAt)
          said.push(`It compacts at ${k(detail.compactsAt)}.`);
        for (const part of detail.parts ?? [])
          said.push(
            `- ${part.name}: ${k(part.tokens)}${part.kind === 'deferred' ? ' (not loaded, outside the context)' : ''}`
          );
        if (!detail.parts)
          said.push('This agent does not say what the context is made of.');
        return { text: said.join('\n') };
      },
    },
  };

  /** Runs a tool on this machine. */
  const run = async (
    me: Caller,
    name: string,
    input: unknown,
    /** The number of the call, the same when it comes again. */
    id?: string
  ): Promise<Answer> => {
    const tool = tools[name as keyof typeof tools];
    return (
      tool.run as (me: Caller, input: unknown, id?: string) => Promise<Answer>
    )(me, input, id);
  };
  const schemaOf = (name: string, outside: boolean) =>
    outside && name === 'thread_start'
      ? startOutside
      : outside && name === 'thread_read'
        ? readOutside
        : tools[name as keyof typeof tools].schema;
  const check = (name: string, input: unknown, outside = false) => {
    if (!Object.hasOwn(tools, name))
      throw new UserError(`There is no tool ${name}.`);
    const parsed = schemaOf(name, outside).safeParse(input ?? {});
    if (!parsed.success) throw new UserError(z.prettifyError(parsed.error));
    return parsed.data as { machine?: string; thread?: string; wait?: number };
  };

  /** The other machine that a call is about. */
  const peerFor = (input: { machine?: string; thread?: string }) => {
    const name = input.thread
      ? machineOf(input.thread.trim().replace(/^@/, ''))
      : input.machine?.trim() && currentName(input.machine.trim());
    if (!name || isHere(name)) return null;
    const peer = peers
      .list()
      .find((p) => p.toLowerCase() === name.toLowerCase());
    if (!peer)
      throw new UserError(
        `${machine().name} is not connected with a machine "${name}".${elsewhere()}`
      );
    return peer;
  };

  /** The other machine that a call goes to, for agent_send the machine of the agent. */
  const peerOf = (
    me: Caller,
    name: string,
    input: ReturnType<typeof check>
  ) => {
    if (name !== 'agent_send') return peerFor(input);
    // A call from another machine is for an agent here.
    if (!isHere(machineOf(me.ref))) return null;
    const { agent } = input as unknown as { agent: string };
    const { member } = receiverOf(me, agent);
    if (isHere(member.machine)) return null;
    const there = currentName(member.machine);
    const peer = peers
      .list()
      .find((p) => p.toLowerCase() === there.toLowerCase());
    if (!peer)
      throw new UserError(
        `${member.name} works on ${there}. ${machine().name} and ${there} are not linked. The person links them in Settings, Machines.`
      );
    return peer;
  };

  /** Calls to other machines that got no answer, with their numbers. */
  const unsure = new Map<string, string>();

  /** Runs a tool for a caller here, on whichever machine it is about. */
  const callOnce = async (
    me: Caller,
    name: string,
    input: ReturnType<typeof check>
  ): Promise<Answer> => {
    const peer = peerOf(me, name, input);
    let answer: Answer;
    if (!peer) answer = await run(me, name, input);
    else {
      const call = JSON.stringify([
        me.outside ? me.title : me.ref,
        name,
        peer,
        input,
      ]);
      const id = unsure.get(call) ?? peers.newMessageId();
      const ask: PeerCall = { caller: me, name, input, id };
      const { topic } = input as { topic?: string };
      // agent_send into a topic is a message to a thread that exists.
      const sends =
        name === 'thread_send' || (name === 'agent_send' && Boolean(topic));
      try {
        answer = await peers.call<Answer>(peer, ask);
        unsure.delete(call);
      } catch (error) {
        if (
          error instanceof UserError &&
          !(error instanceof Unreachable) &&
          error.message === `There is no tool ${name}.`
        )
          throw new UserError(
            `Agent Kit on ${peer} must be updated: it does not know ${name} yet.`,
            409
          );
        if (
          error instanceof Unreachable &&
          error.unsure &&
          (name === 'thread_start' ||
            ONCE.includes(name) ||
            (name === 'agent_send' && !topic) ||
            (sends && me.outside))
        ) {
          unsure.set(call, id);
          throw new UserError(
            `${error.message} It is not known whether ${name} arrived there. Call it again with exactly the same input: that never does it twice.`,
            503
          );
        }
        // Nobody outside would hear that it was delivered later, or that it was not.
        if (!(error instanceof Unreachable) || !sends || me.outside)
          throw error;
        // The same id: it may have arrived although the answer did not.
        const { message: text } = input as z.infer<typeof send>;
        const to = (topic ?? input.thread!).trim().replace(/^@/, '');
        // An agent's topic: there, it is held as when the machine answers.
        const receiver = topic
          ? receiverOf(me, (input as unknown as { agent: string }).agent).member
          : null;
        if (receiver && machineOf(to) !== peer)
          throw new UserError(`${to} is not a topic of ${receiver.name}.`);
        const toParent = to === me.parent;
        const from = { ...senderOf(me), ...(toParent && { child: true }) };
        peers.post(peer, {
          id,
          to: idOf(to),
          text,
          from,
          // Less than its agent: the receiver then holds it.
          permission:
            receiver && less(me.permission, receiver.permission)
              ? LEVELS[0]
              : me.permission,
        } as PeerMessage);
        return {
          text: `${error.message} Your message waits here and is delivered when ${peer} is back.${toParent ? '' : ` ${WAKES_YOU}`}`,
        };
      }
      const { reports } = answer;
      if (reports && !me.outside)
        threads.awaits(idOf(me.ref), reports.ref, reports.will);
    }
    return answer;
  };
  const call = async (me: Caller, name: string, given: unknown) => {
    const input = check(name, given, me.outside);
    const until = Date.now() + (input.wait ?? 0) * 1000;
    // Another machine is asked less often.
    const pause = peerOf(me, name, input) ? 3_000 : 500;
    for (;;) {
      const answer = await callOnce(me, name, input);
      const left = until - Date.now();
      if (!answer.about?.working || left <= 0) return answer;
      await new Promise((r) => setTimeout(r, Math.min(pause, left)));
    }
  };

  /** Runs a tool for a thread on another machine. */
  const callFrom = async (
    peer: string,
    ask: PeerCall
  ): Promise<Answer | Origin> => {
    if (ask.name === ORIGIN)
      return originOf(find(String((ask.input as { thread?: string })?.thread)));
    if (machineOf(String(ask.caller?.ref)) !== peer)
      throw new UserError(NOT_ITS_THREAD, 403);
    const input = check(ask.name, ask.input, ask.caller.outside);
    const ref = `${peer}/${idOf(ask.caller.ref)}`;
    return run({ ...ask.caller, ref, folder: null }, ask.name, input, ask.id);
  };

  /** A report or a message that waited for this machine. */
  const receive = async (
    peer: string,
    { id, to, text, from: sent, permission = 'ask' }: PeerMessage
  ) => {
    if (
      (sent.kind !== 'thread' && sent.kind !== 'report') ||
      machineOf(sent.ref) !== peer
    )
      throw new UserError(NOT_ITS_THREAD, 403);
    // Stored with the name it has now, whatever it was called when it was sent.
    const from = { ...sent, ref: `${peer}/${idOf(sent.ref)}` };
    const thread = find(to);
    const held =
      from.kind === 'thread' &&
      !from.child &&
      less(permission, thread.permissionNext ?? thread.permission);
    await threads.send(
      thread.id,
      { text, id },
      from,
      held,
      held ? permission : undefined
    );
  };

  /** Answers one MCP message. Null when it needs no answer. */
  const handle = async (caller: () => Caller, request: McpRequest) => {
    if (request.id === undefined) return null;
    const me = caller();
    const outside = me.outside === true;
    const params = (request.params ?? {}) as Record<string, unknown>;
    const reply = (body: object) => ({
      jsonrpc: '2.0',
      id: request.id,
      ...body,
    });
    switch (request.method) {
      case 'initialize':
        return reply({
          result: {
            protocolVersion: params.protocolVersion ?? '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'agent-kit', version: machine().version },
            instructions: outside ? INSTRUCTIONS_OUTSIDE : INSTRUCTIONS,
          },
        });
      case 'ping':
        return reply({ result: {} });
      case 'tools/list': {
        const isHead =
          !outside &&
          Boolean(me.member) &&
          projects.member(me.member!)?.project.head === me.member;
        const isElastic =
          !outside && Boolean(threads.find(idOf(me.ref))?.elastic);
        return reply({
          result: {
            tools: Object.entries(tools)
              .filter(
                ([name]) =>
                  !(isElastic && name === 'service_update') &&
                  (!MEMBERS_ONLY.includes(name) ||
                    outside ||
                    Boolean(me.member)) &&
                  (!HEAD_ONLY.includes(name) || outside || isHead) &&
                  (outside
                    ? !THREADS_ONLY.includes(name)
                    : !OUTSIDE_ONLY.includes(name))
              )
              .map(([name, tool]) => ({
                name,
                description: tool.about(outside),
                inputSchema: z.toJSONSchema(schemaOf(name, outside)),
              })),
          },
        });
      }
      case 'tools/call': {
        const result = ({ text, about }: Answer, isError = false) =>
          reply({
            result: {
              content: [{ type: 'text', text }],
              isError,
              ...(outside && about ? { _meta: { 'agent-kit': about } } : {}),
            },
          });
        try {
          return result(await call(me, String(params.name), params.arguments));
        } catch (error) {
          if (!(error instanceof UserError)) {
            log(`tool ${String(params.name)} failed: ${message(error)}`);
            event('tool failed', { error });
          }
          return result({ text: message(error) }, true);
        }
      }
      default:
        return reply({
          error: { code: -32601, message: 'Agent Kit does not know this.' },
        });
    }
  };

  /** Sends a report to a thread here or on another machine. */
  const post = (ref: string, text: string, from: Sender) => {
    const peer = machineOf(ref);
    if (!isHere(peer)) {
      if (peers.has(peer))
        peers.post(peer, {
          id: peers.newMessageId(),
          to: idOf(ref),
          text,
          from,
        });
      return;
    }
    const to = threads.find(idOf(ref));
    if (!to) return;
    threads
      .send(to.id, { text }, from)
      .catch((error) => log(`report failed: ${message(error)}`));
  };

  /** A person did not let a message through, so its thread gets to know. */
  const removed = ({ id, title }: Thread, ref: string) =>
    post(ref, 'Your message was not let through. A person removed it.', {
      kind: 'report',
      ref: refOf(id),
      title,
      outcome: 'failed',
      removed: true,
    });

  /** The one event: a thread stopped, so the thread it worked for gets a message. */
  const report = (child: Thread, outcome: Outcome, ref: string) => {
    const said =
      outcome === 'failed'
        ? child.statusReason
        : shorten(threads.lastReply(child.id));
    const text = said || '(It said nothing.)';
    const { title } = child;
    const agent = agentName(child.member);
    post(ref, text, {
      kind: 'report',
      ref: refOf(child.id),
      title,
      outcome,
      ...(child.background && { background: true }),
      ...(agent && { agent }),
    });
  };

  /** Tells the sender about a message that can never arrive. */
  const lost = ({ from, to }: PeerMessage, peer: string, reason: string) => {
    log(`a message to ${peer}/${to} was dropped: ${reason}`);
    event('message given up');
    if (from.kind !== 'thread') return;
    const sender = threads.find(idOf(from.ref));
    if (!sender) return;
    threads
      .send(
        sender.id,
        { text: `Your message was not delivered. ${reason}` },
        {
          kind: 'report',
          ref: `${peer}/${to}`,
          title: to,
          outcome: 'failed',
        }
      )
      .catch((error) => log(`notice failed: ${message(error)}`));
  };

  const handleThread = (id: string, request: McpRequest) =>
    handle(() => callerOf(threads.get(id)), request);

  /**
   * `calling`: who it is, as the service knows it. A process of a thread is
   * that thread, whatever thread it names; of a program that threads share,
   * the one of them it names. A person may name any to act as it.
   */
  const handleOutside = (
    { client, thread, folder, request }: OutsideCall,
    calling: Calling
  ) => {
    if (calling.kind === 'thread') {
      const named = thread && threads.find(thread)?.id;
      const id =
        calling.ids.length === 1
          ? calling.ids[0]
          : calling.ids.find((one) => one === named);
      if (!id)
        throw new UserError(
          'Agent Kit cannot tell which thread calls: it runs in a program that several threads share, and names none of them.',
          403
        );
      return handleThread(id, request ?? {});
    }
    if (calling.kind === 'unknown')
      throw new UserError(
        `Agent Kit cannot tell who calls: ${calling.why}.`,
        403
      );
    const inside = thread && threads.find(thread);
    if (inside) return handleThread(inside.id, request ?? {});
    return handle(
      () => ({
        ref: `${machine().name}/`,
        title:
          String(client || 'A program')
            .replace(/["\s]+/g, ' ')
            .trim()
            .slice(0, 60) || 'A program',
        outside: true,
        agent: null,
        model: null,
        effort: null,
        permission: 'ask',
        parent: null,
        // Apps that were opened from the desktop run in the root folder.
        folder: folder && folder !== '/' ? folder : null,
      }),
      request ?? {}
    );
  };

  return {
    handleThread,
    handleOutside,
    report,
    removed,
    callFrom,
    receive,
    lost,
  };
}
