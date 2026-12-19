// Types shared by the service and the app, and the few lines both need.

import type { Shortcuts } from './commands.ts';
import type {
  EgressAuditEntry,
  ElasticInstance,
  ElasticMachine,
  ElasticMachineSummary,
  ThreadElastic,
  WorkspaceSource,
} from './elastic.ts';

/** The service and the app compare this number when they connect. */
export const PROTOCOL_VERSION = 4;

/** WebSocket subprotocol. The token travels as a second one, `token.<token>`. */
export const WS_PROTOCOL = 'agent-kit';

export type AgentKind = 'claude' | 'codex' | 'antigravity' | 'fake';

/** From asking about everything to never asking. */
export type PermissionLevel = 'ask' | 'edits' | 'auto' | 'full';

export type ThreadStatus = 'working' | 'needs_you' | 'idle' | 'failed';

export interface Thread {
  id: string;
  /** `id` on the same machine, `machine/id` on another, null when a person started it. */
  parent: string | null;
  title: string;
  /** Standing instructions from the thread that started it. */
  instructions: string | null;
  agent: AgentKind;
  model: string | null;
  effort: string | null;
  /** Faster, at a cost. Only a person turns it on, for this thread alone. */
  fast?: boolean;
  /**
   * Claude: where it compacts the conversation, as a window in tokens, from
   * the next start of its session. Missing or null: the provider's setting.
   */
  compactAt?: number | null;
  /**
   * A message of a project's agent to the owner, from `ask_owner`, until the
   * owner answers or settles the thread. The status stays what it is.
   */
  ask?: OwnerAsk | null;
  permission: PermissionLevel;
  /** The permission it gets when its turn ends, which cannot take less now. */
  permissionNext?: PermissionLevel;
  folder: string;
  /** The service made the folder because none was chosen. */
  ownFolder: boolean;
  status: ThreadStatus;
  /** Why the thread failed or is waiting, in words a person can read. */
  statusReason: string | null;
  /** No turn runs, but a command or a helper that the agent started does. */
  background?: boolean;
  /**
   * What goes on beside the conversation, also while a turn runs, the oldest
   * first. Missing when nothing does, or when the agent does not say it.
   */
  tasks?: Task[];
  pinned: boolean;
  /**
   * Settled: finished and out of the list, until its next message. It has the
   * name from before, so that older apps and services know it.
   */
  archived: boolean;
  unread: boolean;
  /**
   * When the person last read it: what came after is new to them. Missing
   * until it was read once, and from an older service.
   */
  readAt?: number;
  queued: number;
  /** Set on the top thread when too many turns ran in its tree without a person. */
  paused: boolean;
  /** When the running turn began. */
  startedAt: number | null;
  usage: ContextUse | null;
  limit: Limit | null;
  schedules: Schedule[];
  createdAt: number;
  /** The last activity. Renaming, pinning or reading a thread does not count. */
  updatedAt: number;
  seq: number;
  /**
   * A thread of an agent of a project: one topic of it. A helper that a topic
   * started has the project and no `member`.
   */
  project?: string;
  member?: string;
  /** The channel of the project this topic belongs to. Missing for 1:1 sessions. */
  channel?: string;
  /** Root channel message id when this thread is replying inside a Slack-style thread. */
  channelReplyTo?: string;
  /**
   * What the program said it has, at the start of its session. Missing until
   * a session started, and for an agent that does not say it.
   */
  setup?: SessionSetup;
  /** The id of the program's own session, for whoever looks into it. */
  session?: string;
  /** Present when this thread runs on an Elastic or Managed Machine. */
  elastic?: ThreadElastic;
}

/** Names and states only: never addresses, settings or keys. */
export interface SessionSetup {
  servers: { name: string; state: 'ready' | 'sign-in' | 'failed' }[];
  skills: string[];
  plugins: string[];
  /** Instruction files that were loaded, as full paths. */
  files: string[];
}

/** A command or a helper that its turn does not wait for. */
export interface Task {
  id: string;
  kind: 'helper' | 'command';
  /** What it is for, in the words of the agent. */
  title: string;
  startedAt: number;
  /** The tool call that began it. */
  callId?: string;
}

export interface ContextUse {
  used: number;
  total: number;
}

/** What an agent asked or told the person. `item`: the call of the tool. */
export interface OwnerAsk {
  text: string;
  /** Up to four short answers to choose from. */
  answers?: string[];
  /** False: it only tells something and waits for no answer. */
  wanted: boolean;
  at: number;
  item?: string;
}

/** What the context of a thread is made of, asked when it is looked at. */
/** One project note actually injected into a thread's session context. */
export interface SessionContextNote {
  id: string;
  text: string;
  by: string;
  byName?: string;
  at: number;
  tokens: number;
}

/** One user or wake message actually delivered into a thread's session. */
export interface SessionContextMessage {
  id: string;
  from: string;
  text: string;
  at: number;
  tokens: number;
}

/** Breakdown of project, role, notes, channel, and message context injected into a session. */
export interface SessionInjectedContext {
  capturedAt: number;
  /** Full system instructions passed at session start, if any. */
  instructions?: string;
  project?: {
    id: string;
    name: string;
    instructions: string;
    tokens: number;
  };
  channel?: {
    id: string;
    name: string;
    description?: string;
    tokens: number;
  };
  role?: {
    memberId: string;
    memberName: string;
    isHead: boolean;
    text: string;
    tokens: number;
  };
  notes?: {
    items: SessionContextNote[];
    budgetTokens: number;
    usedTokens: number;
    omittedCount: number;
    legacySummary?: string;
  };
  messages: SessionContextMessage[];
  totalTokens: number;
}

export interface ContextDetail extends ContextUse {
  /** Only Claude says it. Parts without tokens are left out. */
  parts?: ContextPart[];
  /** Folded lists, with names and counts. Only Claude says them. */
  lists?: ContextList[];
  /** Claude: at how many tokens it compacts now. Missing: it does not. */
  compactsAt?: number;
  /** Actual project, role, notes, channel, and message context injected into this session. */
  injected?: SessionInjectedContext;
}

export interface ContextPart {
  /** Claude's own id of the part, or its name. */
  id: string;
  name: string;
  /** In the window, kept for compacting, free, or not loaded and outside it. */
  kind: 'used' | 'buffer' | 'free' | 'deferred';
  tokens: number;
}

export interface ContextList {
  kind: 'mcp' | 'memory' | 'skills' | 'agents';
  items: {
    name: string;
    tokens: number;
    /** Tools of a server. */
    count?: number;
    /** Of a memory file. */
    path?: string;
  }[];
}

export interface Limit {
  text: string;
  /** Milliseconds since 1970, when the agent reports it. */
  resetsAt: number | null;
}

/** A time, on the clock of the thread's machine. */
export type When =
  | { kind: 'once'; at: number }
  | { kind: 'every'; minutes: number }
  /** `time` is `HH:MM`. Days count from Sunday, 0. */
  | { kind: 'days'; days: number[]; time: string };

/** A message that the thread gets at set times. */
export interface Schedule {
  id: string;
  text: string;
  when: When;
  next: number;
  /** Continues after a limit. Removed when the thread works again before. */
  resume?: boolean;
  /**
   * Made through a tool, by this thread or program. Its messages count as
   * turns without a person.
   */
  by?: string;
}

/** Who wrote a message. */
export type Sender =
  | { kind: 'person' }
  /** `by`: the schedule was made through a tool, by this thread or program. */
  | { kind: 'schedule'; id: string; by?: string }
  /**
   * The service restarted. `own`: that interrupted the thread itself.
   * `others`: so many that work for it. An older service does not say it.
   */
  | { kind: 'restart'; own: boolean; others?: number }
  /** A program on the same computer that is no thread. */
  | { kind: 'outside'; title: string }
  /**
   * `child`: it was started by the thread it writes to. `agent`: the name of
   * the agent of a project whose topic it is.
   */
  | {
      kind: 'thread';
      ref: string;
      title: string;
      child?: boolean;
      agent?: string;
      /** The id of that agent: its name may change. */
      member?: string;
      /** True when waking a channel member: do not report back to the mentioning thread. */
      noReport?: true;
    }
  /** The service tells a parent that a thread it started has stopped. */
  | {
      kind: 'report';
      ref: string;
      title: string;
      outcome: Outcome;
      /** A person removed the message before that thread got it. */
      removed?: boolean;
      /** Something still runs there, so another report follows. */
      background?: boolean;
      /** The name of the agent of a project whose topic stopped. */
      agent?: string;
    };

/** A thread that an update or a restart of the service would interrupt. */
export interface Running {
  title: string;
  why: 'works' | 'waits' | 'background';
}

/** How a turn ended. */
export type Outcome = 'completed' | 'interrupted' | 'failed';

export interface Attachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
}

export interface Question {
  question: string;
  header: string;
  options: { label: string; description?: string }[];
  multiSelect: boolean;
}

export type RequestAnswer =
  | { kind: 'approval'; approved: boolean; message?: string }
  | { kind: 'question'; answers: Record<string, string> };

export type ItemContent =
  | {
      kind: 'user';
      from: Sender;
      text: string;
      attachments: Attachment[];
      steered?: boolean;
      /** It waits until a person lets it through, see `POST queue/:id`. */
      held?: boolean;
    }
  | { kind: 'text'; text: string; parentCall?: string }
  | { kind: 'reasoning'; text: string; parentCall?: string }
  | {
      kind: 'tool';
      callId: string;
      name: string;
      input: Record<string, unknown>;
      output?: string;
      isError?: boolean;
      /** When a helper ended that its turn did not wait for. */
      endedAt?: number;
      /** The tool call of the helper agent that made this one. */
      parentCall?: string;
      /**
       * Long texts of the input and the output are cut, as asked with
       * `items?short`. `GET threads/:id/items/:item` gives it whole.
       */
      short?: boolean;
      /** Snapshots of images the agent viewed during this tool call. */
      images?: Attachment[];
      /** Interactive MCP App (SEP-1865) metadata for rendering a `ui://` widget. */
      mcpApp?: McpApp;
    }
  | {
      kind: 'approval';
      title: string;
      tool: string;
      input: Record<string, unknown>;
      reason?: string;
      /** The tool call that waits for the answer. */
      callId?: string;
      answer?: RequestAnswer;
    }
  | { kind: 'question'; questions: Question[]; answer?: RequestAnswer }
  /** One per turn, where it begins. Open while it runs. */
  | {
      kind: 'turn';
      model: string | null;
      /** Missing in turns from before an agent could change in a thread. */
      agent?: AgentKind;
      endedAt?: number;
      outcome?: Outcome;
    }
  /**
   * `start`: what a thread of an agent of a project started with, or started
   * again with after a fresh start.
   */
  | { kind: 'notice'; text: string; start?: boolean }
  | { kind: 'error'; text: string };

/**
 * `queued`: a message waiting for its turn. `open`: still streaming, running or
 * unanswered. `done`: final.
 */
export type ItemState = 'queued' | 'open' | 'done' | 'cancelled';

export interface Item {
  id: string;
  threadId: string;
  /** Position in the thread. A queued message gets its final one when it is delivered. */
  order: number;
  turn: number;
  state: ItemState;
  content: ItemContent;
  createdAt: number;
  seq: number;
}

export interface Model {
  id: string;
  name: string;
  description?: string;
  efforts: string[];
  /** It can work faster, at a cost that these words say. */
  fast?: string;
}

export interface Command {
  name: string;
  description: string;
  argumentHint?: string;
  /** Built-in session command vs reusable skill. Missing on older services. */
  kind?: 'command' | 'skill';
}

/** One file or folder inside a thread's working directory, for `@` mentions. */
export interface WorkspaceEntry {
  /** Path relative to the searched folder, using `/` separators. */
  path: string;
  kind: 'file' | 'folder';
}

export interface WorkspaceSearch {
  entries: WorkspaceEntry[];
  truncated: boolean;
}

/** Tokens of one kind of work in one part of the asked time. */
export interface UsageRow {
  /** Which part of the asked time, from 0. */
  part: number;
  kind: AgentKind;
  /** As the program calls it. */
  model: string;
  speed: 'standard' | 'fast' | 'unknown';
  /** Input that was not in the cache, nor written to it. */
  input: number;
  cached: number;
  /** Written to the cache. Null when the program does not say it. */
  written: number | null;
  output: number;
  /** Estimated in dollars. Null when the model has no price in the list. */
  cost?: UsageCost | null;
}

/** Dollars, at the prices of a public list. Nobody paid this. */
export interface UsageCost {
  input: number;
  cached: number;
  written: number;
  output: number;
  /** What the same input would have cost more without the cache. */
  saved: number;
}

/** What is known about the history of one provider on this machine. */
export interface UsageHistory {
  kind: AgentKind;
  /** The owner turned it off, so nothing is read and nothing is told. */
  off: boolean;
  /** In the asked time. */
  sessions: number;
  /** The first time in the history, also before the asked time. */
  from: number | null;
  /** While it is read for the first time. The newest files come first. */
  reading: { done: number; total: number; since: number | null } | null;
  /** Something could not be read since then. `never`: nothing at all could. */
  problem: { since: number; never: boolean } | null;
}

/** What the programs used here, also without Agent Kit. */
export interface UsageReport {
  /** Files are read now. Ask again for the new numbers. */
  busy: boolean;
  /** When the history was read last. */
  readAt: number | null;
  histories: UsageHistory[];
  rows: UsageRow[];
  /** The day of the list. Missing as long as there is none. */
  pricesFrom?: number | null;
}

/** Body of `POST usage`. Only the app may ask. */
export interface AskUsage {
  /**
   * Where the parts begin, and at last where the end is. The app knows the
   * days of the person, and the service only times.
   */
  edges: number[];
  /** Look for something new before. */
  read?: boolean;
}

/** Of one program with all that it started. Percent of all cores, and bytes. */
export interface Use {
  processor?: number;
  memory?: number;
}

/**
 * What a machine has and uses now, and what runs there. Only the app may ask.
 * A number that is not known is missing.
 */
export interface Resources {
  /** Percent of all cores together. Missing in the first answer. */
  processor?: number;
  /** In bytes. What programs need, without files that are kept to be faster. */
  memory?: { used: number; total: number };
  /** In bytes, where the home folder is. */
  disk?: { free: number; total: number };
  battery?: { percent: number; charging: boolean };
  /** A Linux inside Windows: the numbers are those of the Linux part. */
  inWindows?: boolean;
  /** Threads that do not work and still have a program open. */
  idle: string[];
  /** By the id of the thread. Those of Codex are not here. */
  threads?: Record<string, Use>;
  /** All Codex threads share one program, so there is one sum for them. */
  codex?: Use;
}

/** One limit of a subscription, such as the one for five hours. */
export interface UsageWindow {
  name: string;
  /** 0 to 100. */
  percent: number;
  /** How long it is. Missing when the agent does not say it. */
  minutes?: number;
  resetsAt: number | null;
}

export interface AgentInfo {
  kind: AgentKind;
  name: string;
  installed: boolean;
  signedIn: boolean;
  version: string | null;
  /** The kind of subscription, never the account. */
  plan: string | null;
  /** Why the agent cannot be used, and what to do about it. */
  problem: string | null;
  /** The owner turned it off on this machine. `problem` says so too, for older apps. */
  off?: boolean;
  /** How much of the subscription is used. Empty when the agent does not say. */
  windows: UsageWindow[];
  models: Model[];
  permissions: PermissionLevel[];
  commands: Command[];
  /** Its models can write the titles of threads. */
  titles?: boolean;
}

export interface Machine {
  name: string;
  /** Where other computers reach it, such as `https://my-mac.tail1234.ts.net:4780`. */
  address: string | null;
  /** The machines whose threads can start and message the threads here. */
  peers: string[];
  protocol: number;
  version: string;
  agents: AgentInfo[];
  folders: string[];
  settings: Settings;
  /** How the agents are set up here. A service without it is too old for that. */
  providers?: Partial<Record<AgentKind, Provider>>;
  /** When the agents were last asked what they have. */
  checkedAt?: number | null;
  /**
   * The names it had before. Old thread addresses with them still lead here.
   * A service without it cannot be renamed from the app.
   */
  formerNames?: string[];
  /** Linked machines that would lose this one if it had another name. */
  renameBlockedBy?: string[];
  /** What it has too little of. Missing when its service is too old to say. */
  short?: ('memory' | 'disk')[];
  /** The projects the app wrote here. Missing when its service is too old for them. */
  projects?: Project[];
  /** The current summaries of the agents whose threads run here, by member id. */
  summaries?: Record<string, Summary>;
  /** Projects removed here. The app removes them on the other machines too. */
  removedProjects?: string[];
  /** Supports project channels (`Project.channels`, `Thread.channel`). Missing on older services. */
  channels?: true;
  /** Supports Slack-like channel messages, threads, and reactions. Missing on older services. */
  channelChat?: true;
  /** Supports archiving projects (`Project.archived`). Missing on older services. */
  projectArchive?: true;
  /** Supports on-demand TCP port forwarding (`POST forwards`, `WS /api/v1/forwards/:id`). */
  portForwards?: true;
  /** Supports interactive MCP Apps (`GET/POST threads/:id/mcp-app/:part`). */
  mcpApps?: true;
  /** Supports append-only project notes, seen receipts, and topic-scoped context. */
  projectNotes?: true;
  /** Supports custom project colours/icons and agent colours. */
  projectAppearance?: true;
  /** Supports the expanded 40-icon catalog and per-agent `Member.icon`. */
  expandedIcons?: true;
  /** Supports Elastic (Scalable) and Managed Machines (`/api/v1/elastic/*`). */
  elastic?: true;
  /** Elastic/Managed machines hosted on this computer, advertised to apps and peers. */
  elasticMachines?: ElasticMachineSummary[];
  /** Physical or hosting kind of this machine, used for its compact icon. */
  kind?: MachineKind;
  /** Operating system platform of this machine, shown in the machine hover card. */
  platform?: 'darwin' | 'linux' | 'win32';
}

/** Curated project colours shown in the sidebar, page headers, and Home cards. */
export const PROJECT_COLORS = [
  'indigo',
  'rose',
  'emerald',
  'purple',
  'sky',
  'amber',
  'teal',
  'slate',
] as const;
export type ProjectColor = (typeof PROJECT_COLORS)[number];

/** Original 10 project icons supported by 0.6.1 services (`projectAppearance` without `expandedIcons`). */
export const LEGACY_PROJECT_ICONS = [
  'braces',
  'mail',
  'document',
  'flask',
  'folder',
  'terminal',
  'book',
  'sparkles',
  'rocket',
  'globe',
] as const;

/** Curated icons shared by projects and agents across the sidebar, headers, and cards. */
export const PROJECT_ICONS = [
  ...LEGACY_PROJECT_ICONS,
  'code',
  'cpu',
  'bug',
  'wrench',
  'git-branch',
  'blocks',
  'database',
  'server',
  'cloud',
  'shield',
  'palette',
  'compass',
  'layers',
  'layout',
  'pen-tool',
  'lightbulb',
  'target',
  'flag',
  'calendar',
  'clipboard',
  'bot',
  'brain',
  'chart',
  'search',
  'zap',
  'activity',
  'gauge',
  'package',
  'bell',
  'briefcase',
] as const;
export type ProjectIcon = (typeof PROJECT_ICONS)[number];

/** Curated agent avatar colours shown on an agent's letter wherever it appears. */
export const AGENT_COLORS = [
  'sky',
  'violet',
  'rose',
  'emerald',
  'amber',
  'indigo',
  'teal',
  'orange',
] as const;
export type AgentColor = (typeof AGENT_COLORS)[number];

/** Machine form-factor shown as a compact coloured icon beside agent names. */
export type MachineKind = 'desktop' | 'laptop' | 'server';

/**
 * A name, a description and its agents. The app writes the same record to every
 * machine, and the one with the newest `updated` wins.
 */
export interface Project {
  id: string;
  name: string;
  /** Project instructions that go into every thread of the project. */
  description: string;
  /** The member that gets what is written to the project. */
  head: string | null;
  members: Member[];
  /** Shared topical channels of the project. Missing from older apps and services. */
  channels?: Channel[];
  /** When it was last changed, in milliseconds since 1970. */
  updated: number;
  /** Its agents finish their turns and start nothing until it goes on. */
  paused?: boolean;
  /** Moved out of the active Projects list into the folded Archived section. */
  archived?: boolean;
  /** Token budget for project notes injected into every new session. Default: 1500. */
  notesBudget?: number;
  /** Optional curated colour for the project badge and Home card bar. */
  color?: ProjectColor;
  /** Optional curated icon for the project badge. */
  icon?: ProjectIcon;
}

/** A shared topical discussion channel inside a project, spanning its agents. */
export interface Channel {
  id: string;
  name: string;
  description?: string;
  /** Explicitly scoped member ids. Missing means all project agents. */
  members?: string[];
  createdAt: number;
  archived?: boolean;
}

export type ChannelAuthor =
  | { kind: 'person' }
  | { kind: 'member'; id: string; name: string };

/** One LWW reaction toggle by an actor (`'person'` or member id) for an emoji. */
export interface ReactionOp {
  emoji: string;
  by: string;
  byName?: string;
  on: boolean;
  at: number;
}

/** Records that an agent has actually received a channel message in a turn. */
export interface SeenReceipt {
  /** Member id of the agent. */
  id: string;
  /** Display name of the agent when it received the message. */
  name: string;
  /** Timestamp (ms since 1970) when the message was delivered to the agent. */
  at: number;
}

/** The only emoji reactions agents may post (`👍` working on it, `✅` done). */
export const AGENT_REACTIONS = ['👍', '✅'] as const;

/** Default token budget for project notes injected into a new agent session. */
export const DEFAULT_NOTES_BUDGET = 1_500;
/** Maximum character length of a single append-only project note. */
export const NOTE_LONGEST = 500;
/** Simple deterministic token estimate (`Math.ceil(chars / 4)`). */
export const estimateTokens = (text: string): number =>
  text ? Math.ceil(text.length / 4) : 0;

/** One append-only project note shared across all agents of a project. */
export interface ProjectNote {
  id: string;
  projectId: string;
  text: string;
  /** `'owner'`, a member id, or an external caller label. */
  by: string;
  byName?: string;
  at: number;
  /** Underlying thread reference when an agent added the note. */
  thread?: string;
  /** Monotonic tombstone when removed by the owner or head of staff. */
  removed?: boolean;
  removedAt?: number;
  removedBy?: string;
}

export interface ProjectNotesList {
  notes: ProjectNote[];
  budgetTokens: number;
  includedIds: string[];
  usedTokens: number;
  omittedCount: number;
}

export interface ProjectContextBudget {
  instructionsTokens: number;
  roleTokens: number;
  notesTokens: number;
  notesIncluded: number;
  notesOmitted: number;
  notesBudget: number;
  totalTokens: number;
}

/** Merges two seen-by receipt lists per member id, keeping the earliest `at`. */
export function mergeSeenBy(
  a?: SeenReceipt[],
  b?: SeenReceipt[],
  limit = 200
): SeenReceipt[] {
  const byId = new Map<string, SeenReceipt>();
  for (const list of [a ?? [], b ?? []]) {
    for (const s of list) {
      if (!s || typeof s.id !== 'string' || !s.id) continue;
      if (typeof s.at !== 'number' || !Number.isFinite(s.at)) continue;
      const name = typeof s.name === 'string' ? s.name.trim() : '';
      const prev = byId.get(s.id);
      if (!prev || s.at < prev.at) {
        byId.set(s.id, {
          id: s.id,
          name: name || prev?.name || 'Agent',
          at: s.at,
        });
      } else if (
        s.at === prev.at &&
        name &&
        name.localeCompare(prev.name) < 0
      ) {
        byId.set(s.id, { ...prev, name });
      } else if (!prev.name && name) {
        byId.set(s.id, { ...prev, name });
      }
    }
  }
  const merged = [...byId.values()].sort(
    (x, y) => x.at - y.at || x.id.localeCompare(y.id)
  );
  if (merged.length > limit) merged.length = limit;
  return merged;
}

/** Formats one project note line as injected into start context. */
export function formatProjectNoteLine(note: ProjectNote): string {
  const d = new Date(note.at);
  const day = Number.isNaN(d.getTime())
    ? 'unknown'
    : d.toISOString().slice(0, 10);
  const who = (note.byName || (note.by === 'owner' ? 'Owner' : note.by))
    .replace(/\s+/g, ' ')
    .trim();
  const body = note.text.replace(/\s+/g, ' ').trim();
  return `- [${day}, ${who}, ${note.id}] ${body}`;
}

/** Selects the newest active project notes that fit within `budgetTokens`. */
export function selectNotesForBudget(
  notes: ProjectNote[],
  budgetTokens = DEFAULT_NOTES_BUDGET
): {
  included: ProjectNote[];
  omittedCount: number;
  usedTokens: number;
  budgetTokens: number;
} {
  const budget = Number.isFinite(budgetTokens)
    ? Math.max(0, Math.floor(budgetTokens))
    : DEFAULT_NOTES_BUDGET;
  const active = notes
    .filter((n) => !n.removed)
    .sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
  const included: ProjectNote[] = [];
  let usedTokens = 0;
  for (const note of active) {
    const cost = estimateTokens(formatProjectNoteLine(note) + '\n');
    if (usedTokens + cost > budget) break;
    included.push(note);
    usedTokens += cost;
  }
  return {
    included,
    omittedCount: active.length - included.length,
    usedTokens,
    budgetTokens: budget,
  };
}

/** Idempotently merges two copies of the same project note (body immutable, removal monotonic). */
export function mergeProjectNote(
  existing: ProjectNote | null,
  incoming: ProjectNote
): { note: ProjectNote; changed: boolean } {
  if (!existing) {
    const note: ProjectNote = { ...incoming };
    if (!note.removed) {
      delete note.removed;
      delete note.removedAt;
      delete note.removedBy;
    } else if (note.removedAt === undefined) {
      note.removedAt = note.at + 1;
    }
    return { note, changed: true };
  }
  const removed = Boolean(existing.removed || incoming.removed);
  let removedAt = existing.removedAt;
  let removedBy = existing.removedBy;
  if (removed) {
    const inAt = incoming.removed
      ? (incoming.removedAt ?? incoming.at + 1)
      : undefined;
    const exAt = existing.removed
      ? (existing.removedAt ?? existing.at + 1)
      : undefined;
    if (inAt !== undefined && (exAt === undefined || inAt > exAt)) {
      removedAt = inAt;
      removedBy = incoming.removedBy ?? existing.removedBy;
    } else if (inAt !== undefined && exAt !== undefined && inAt === exAt) {
      removedAt = exAt;
      if (
        incoming.removedBy &&
        (!existing.removedBy ||
          incoming.removedBy.localeCompare(existing.removedBy) < 0)
      ) {
        removedBy = incoming.removedBy;
      }
    } else {
      removedAt = exAt ?? existing.at + 1;
    }
  }
  const byName = existing.byName ?? incoming.byName;
  const thread = existing.thread ?? incoming.thread;
  const changed =
    removed !== Boolean(existing.removed) ||
    removedAt !== existing.removedAt ||
    removedBy !== existing.removedBy ||
    byName !== existing.byName ||
    thread !== existing.thread;
  const note: ProjectNote = {
    ...existing,
    ...(byName ? { byName } : {}),
    ...(thread ? { thread } : {}),
    ...(removed
      ? {
          removed: true,
          ...(removedAt !== undefined ? { removedAt } : {}),
          ...(removedBy ? { removedBy } : {}),
        }
      : {}),
  };
  return { note, changed };
}

/** One message in a project channel, or a reply in a Slack-style thread (`replyTo`). */
export interface ChannelMessage {
  id: string;
  projectId: string;
  channelId: string;
  /** Root message id when this message is a reply inside a Slack-style thread. */
  replyTo?: string;
  author: ChannelAuthor;
  text: string;
  createdAt: number;
  updatedAt: number;
  /** Underlying agent work thread reference (`machine/t_...` or `t_...`) for inspecting steps. */
  threadRef?: string;
  /** LWW reaction ops per `(emoji, by)` for conflict-free cross-machine sync. */
  reactions?: ReactionOp[];
  /** Agents that have actually received this message in a turn. */
  seenBy?: SeenReceipt[];
  /** Files or images attached to this channel message. */
  attachments?: Attachment[];
}

export interface PostChannelMessage {
  id?: string;
  projectId: string;
  text: string;
  replyTo?: string;
  author?: ChannelAuthor;
  createdAt?: number;
  threadRef?: string;
  /** File IDs stored on this machine (from `POST /api/v1/files`) to attach. */
  attachments?: string[];
  /** Member ids to wake immediately on this machine (besides @mentions). */
  targets?: string[];
  /** Set to false during pure replication/posting without waking agents. */
  wake?: boolean;
  /** When true, only wake local members and do not relay to peer machines. */
  localOnly?: boolean;
}

export type ActivityFilter = 'all' | 'messages' | 'work' | 'notes' | 'changes';

export type ActivityEntry =
  | {
      kind: 'message';
      at: number;
      channel?: string;
      channelName?: string;
      topicId?: string;
      messageId?: string;
      thread?: string;
      from: string | null;
      to?: string | null;
      text: string;
    }
  | {
      kind: 'work';
      at: number;
      thread: string;
      member: string;
      memberName: string;
      title: string;
      status: Thread['status'];
      channel?: string;
      topicId?: string;
    }
  | {
      kind: 'note';
      at: number;
      action: 'added' | 'removed';
      noteId: string;
      by: string;
      byName?: string;
      text: string;
    }
  | {
      kind: 'change';
      at: number;
      by: string;
      what: 'instructions' | 'role';
      member?: string;
    };

export interface ProjectActivity {
  entries: ActivityEntry[];
  more: boolean;
}

export interface ProjectSearchHit {
  kind: 'message' | 'note' | 'thread';
  at: number;
  id: string;
  snippet: string;
  channel?: string;
  channelName?: string;
  topicId?: string;
  thread?: string;
  title?: string;
  by?: string | null;
}

export interface ProjectSearchResult {
  hits: ProjectSearchHit[];
  more: boolean;
}

export interface ChannelTopicSummary {
  id: string;
  channelId: string;
  channelName: string;
  root: ChannelMessage;
  replyCount: number;
  lastAt: number;
  participants: string[];
}

export interface ChannelHistoryItem {
  message: ChannelMessage;
  replyCount: number;
  lastReplyAt?: number;
}

export interface ChannelHistory {
  items: ChannelHistoryItem[];
  more: boolean;
}

export interface ChannelTopicRead {
  channelId: string;
  topicId: string;
  root: ChannelMessage;
  replies: ChannelMessage[];
  totalReplies: number;
  omitted: number;
}

/** Merges two reaction LWW lists per `(emoji, by)`, keeping the newest `at`. */
export function mergeReactions(
  a?: ReactionOp[],
  b?: ReactionOp[],
  limit = 500
): ReactionOp[] {
  const byKey = new Map<string, ReactionOp>();
  for (const list of [a ?? [], b ?? []]) {
    for (const op of list) {
      const key = `${op.emoji}\0${op.by}`;
      const prev = byKey.get(key);
      if (
        !prev ||
        op.at > prev.at ||
        (op.at === prev.at && op.on && !prev.on)
      ) {
        byKey.set(key, {
          emoji: op.emoji,
          by: op.by,
          ...(op.byName ? { byName: op.byName } : {}),
          on: Boolean(op.on),
          at: op.at,
        });
      }
    }
  }
  const merged = [...byKey.values()];
  if (merged.length > limit) {
    merged.sort((x, y) => y.at - x.at);
    merged.length = limit;
  }
  return merged.sort(
    (x, y) => x.emoji.localeCompare(y.emoji) || x.by.localeCompare(y.by)
  );
}

/** Agents explicitly `@mentioned` in `text`, ignoring code spans and URLs. */
export function mentionedMembers<T extends { id: string; name: string }>(
  text: string,
  members: T[]
): T[] {
  if (!text.includes('@') || !members.length) return [];
  // Mask fenced and inline code spans so `@Agent` inside code does not route.
  const masked = text
    .replace(/```[\s\S]*?```/g, (m) => ' '.repeat(m.length))
    .replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
  // Longest names first so "@Lead Dev" matches before "@Lead".
  const sorted = [...members].sort((a, b) => b.name.length - a.name.length);
  const found: { at: number; member: T }[] = [];
  const lower = masked.toLowerCase();
  const seen = new Set<string>();
  const isWord = (ch: string | undefined) =>
    Boolean(ch && /[\p{L}\p{N}_-]/u.test(ch));
  const isBeforeBlocked = (ch: string | undefined) =>
    Boolean(ch && /[\p{L}\p{N}_\-/:]/u.test(ch));
  for (let i = 0; i < lower.length; i++) {
    if (lower[i] !== '@') continue;
    if (i > 0 && isBeforeBlocked(lower[i - 1])) continue;
    for (const member of sorted) {
      const name = member.name.toLowerCase();
      if (!lower.startsWith(name, i + 1)) continue;
      const after = lower[i + 1 + name.length];
      if (isWord(after)) continue;
      if (!seen.has(member.id)) {
        seen.add(member.id);
        found.push({ at: i, member });
      }
      i += name.length;
      break;
    }
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.member);
}

export interface ToggleReaction {
  emoji: string;
  by?: string;
  byName?: string;
  on?: boolean;
  at?: number;
}

/**
 * An agent of a project. In the code it is a member, because `agent` names the
 * program that runs it.
 */
export interface Member {
  id: string;
  name: string;
  /** It goes into every thread of the agent, whole. */
  role: string;
  /** The name of the machine its threads run on. */
  machine: string;
  /** Optional Elastic/Managed machine id hosted on `machine`. */
  elasticMachine?: string;
  folder: string;
  agent: AgentKind;
  model: string | null;
  effort: string | null;
  permission: PermissionLevel;
  /** It finishes its turn and starts nothing; its messages wait. */
  paused?: boolean;
  /** Optional curated avatar colour for this agent. */
  color?: AgentColor;
  /** Optional curated avatar icon for this agent; omitted renders its initial letter. */
  icon?: ProjectIcon;
}

/** One text of a description or a role, and who wrote it. */
export interface Version {
  text: string;
  at: number;
  /**
   * `owner` for the app, the id of the member or the reference of the thread
   * that changed it, or the name of a program outside, such as `A terminal`.
   */
  by: string;
}

/** The texts a project had, the newest first. The first is the current one. */
export interface ProjectHistory {
  description: Version[];
  /** By the id of the member. */
  roles: Record<string, Version[]>;
}

/** What an agent keeps for its next thread, in its own words. */
export interface Summary {
  text: string;
  at: number;
  by: 'agent' | 'owner';
  /** The thread that wrote it, when the agent did. */
  thread?: string;
}

/**
 * One line of the feed of an agent, from the items of one of its threads:
 * a message to it, the last text of a turn, the work between, or a new summary.
 */
export type FeedEntry =
  /** `from`: null for the person, else who wrote it. */
  | {
      kind: 'in';
      from: string | null;
      text: string;
      at: number;
      queued?: boolean;
    }
  | { kind: 'out'; text: string; at: number }
  /**
   * The agent wrote to the person, with `ask_owner`. `open`: it is the
   * thread's question that still waits for an answer.
   */
  | { kind: 'ask'; text: string; wanted: boolean; at: number; open?: boolean }
  /** The agent wrote to another agent of its project, with `agent_send`. */
  | { kind: 'send'; to: string; text: string; at: number }
  | { kind: 'work'; ms: number; steps: number }
  /** `first`: the agent had no summary before. */
  | { kind: 'summary'; at: number; first?: boolean };

/**
 * A row of what happened in a project lately (0.3 step 4). `from` and `to` are
 * names of agents, null for the person.
 */
export type LatelyEntry =
  | {
      kind: 'message';
      thread: string;
      from: string | null;
      to: string | null;
      text: string;
      at: number;
      /** Channel id when the topic belongs to a project channel. */
      channel?: string;
    }
  /** An agent changed the description, or the role of an agent. */
  | {
      kind: 'change';
      by: string;
      what: 'role' | 'description';
      member?: string;
      at: number;
    };

/** What a machine knows of a project lately, the newest first. */
export interface Lately {
  entries: LatelyEntry[];
  more: boolean;
}

/** A thread of an agent, with what happened in it. */
export interface Topic {
  thread: Thread;
  entries: FeedEntry[];
}

/** The topics of an agent, the newest first. `more`: older ones are there. */
export interface Feed {
  topics: Topic[];
  more: boolean;
  /** The waiting messages of all its topics, the oldest first. */
  queue?: Waiting[];
}

/** A message that waits in the queue of an agent. */
export interface Waiting {
  /** The item, in `thread`. */
  id: string;
  thread: string;
  /** The title of its topic. */
  topic: string;
  /** Who wrote it, null for the person. */
  from: string | null;
  sender: Sender['kind'];
  /** Its first line. */
  text: string;
  at: number;
  /** It waits until a person lets it through: it came from less access. */
  held?: true;
}

/** A line of an earlier topic of an agent that has the words searched for. */
export interface HistoryHit {
  thread: string;
  /** The title of its topic. */
  topic: string;
  item: string;
  /** Who wrote it: an agent, a thread or a program, null for the person. */
  from: string | null;
  /** The text around the words. */
  text: string;
  at: number;
}

/** The newest lines first. */
export interface HistorySearch {
  hits: HistoryHit[];
  more: boolean;
}

/** A summary and the ones it replaced, the newest first. */
export interface SummaryVersions {
  current: Summary | null;
  earlier: Summary[];
}

/** A variable for the agent's process. A sensitive one never shows its value. */
export interface Variable {
  name: string;
  value?: string;
  sensitive?: boolean;
  /** Whether this machine has the value of a sensitive one. */
  set?: boolean;
}

/** The owner's settings for one agent on one machine. Not every agent has all. */
export interface ProviderSettings {
  enabled: boolean;
  /** May the service ask how much of the plan is used. */
  usage: boolean;
  /** Launch arguments, as they were typed. */
  args: string;
  variables: Variable[];
  hiddenModels: string[];
  ownModels: string[];
  /** The program, when it is not the one the service finds. */
  path: string | null;
  /** `CLAUDE_CONFIG_DIR` or `CODEX_HOME`. */
  home: string | null;
  /** Claude compacts at this many tokens. */
  compactAfter: number | null;
  /** Whether a long thread is compacted before its next turn after a long break. */
  compactIdle: 'never' | 'return';
  /** How Antigravity signs in. `platform` is Gemini Enterprise. */
  signIn: 'google' | 'key' | 'platform';
  project: string | null;
  location: string | null;
}

export interface Provider extends ProviderSettings {
  /** Whether this machine has an API key for it. */
  keySet: boolean;
  /** Every model the program offers, also the hidden ones. */
  found: Model[];
  /** A change waits until the threads that share the program have finished. */
  waits: boolean;
  /** The app can sign in and out. Missing when the service is too old for it. */
  account?: boolean;
  /** Missing when the service is too old to install and update it. */
  program?: Program;
}

/** An install or update that was asked for. */
export interface ProgramJob {
  kind: 'install' | 'update';
  /** `waiting` until no thread of the provider works. */
  state: 'waiting' | 'running';
  /** The version that it brings, when that is known. */
  version?: string;
}

/** How the program of a provider can be installed and updated on a machine. */
export interface Program {
  /** The newest version that its maker offers. */
  newest?: string;
  /** It was installed another way, so a person updates it with this. */
  command?: string;
  job?: ProgramJob;
  /** Why the last try did not work. `same`: the version is still the old one. */
  failed?: 'disk' | 'network' | 'same' | 'other';
}

/**
 * A sign-in that goes on. The link and the code are only in the answers to the
 * app that started it, and nowhere else.
 */
export interface SignIn {
  id: string;
  /** `taken`: another app has one open, so this one was not started. */
  state: 'waiting' | 'checking' | 'done' | 'ended' | 'taken';
  startedAt: number;
  /** The page to open. */
  url?: string;
  /** To type on that page. Without it the page shows one to paste here. */
  code?: string;
  /** When the link and the code stop working. */
  until?: number;
  /** `waiting` with `code`: another one can be pasted. */
  problem?: 'code' | 'devices' | 'old' | 'cancelled' | 'other';
}

/** One change. Variables and the key have their own calls. */
export type ProviderChange = Partial<Omit<ProviderSettings, 'variables'>>;

/** What one machine gives to the others: nothing that belongs only to it. */
export type SharedSettings = Omit<ProviderSettings, 'path' | 'home'>;

export interface Settings {
  /**
   * How many turns threads may start in one tree before a person has to look.
   * 0 means no end.
   */
  maxTurnsAlone: number;
  /** A thread that stopped at a limit goes on by itself after the reset. */
  continueAfterLimit: boolean;
  /**
   * The model that writes the titles of new threads. Null: their first words.
   * An older service does not have it.
   */
  titleModel?: TitleModel | null;
  /** The person's own keys. Null: none changed. An older service does not have it. */
  shortcuts?: Shortcuts | null;
}

export interface TitleModel {
  agent: AgentKind;
  model: string | null;
}

// HTTP bodies, all under /api/v1.

export interface ThreadList {
  seq: number;
  threads: Thread[];
}

export interface ItemList {
  seq: number;
  items: Item[];
}

/** The folders in one folder of the machine. */
export interface Folders {
  path: string;
  /** The home folder there, which people write as `~`. */
  home: string;
  /** Names, also the ones that begin with a dot. */
  folders: string[];
}

export interface StartThread {
  agent: AgentKind;
  message?: SendMessage;
  model?: string | null;
  effort?: string | null;
  fast?: boolean;
  permission?: PermissionLevel;
  folder?: string | null;
  title?: string;
  instructions?: string | null;
  /** The same each time when it is sent again. Then it starts one thread. */
  id?: string;
  /**
   * A topic of this agent of a project. Its folder, program, model, effort and
   * permission are then the agent's, whatever else is sent.
   */
  member?: string;
  /** A channel of the member's project that this topic belongs to. */
  channel?: string;
  /** Root channel message id when replying inside a Slack-style channel thread. */
  channelReplyTo?: string;
  /** Target Elastic or Managed machine id hosted on this service. */
  elasticMachine?: string;
  /** Workspace setup for a Scalable machine (`blank` or `git`). */
  workspace?: WorkspaceSource;
}

export interface SendMessage {
  text: string;
  /** The same each time when it is sent again. Then it arrives once. */
  id?: string;
  attachments?: string[];
  how?: 'queue' | 'steer';
}

export type NewSchedule = Pick<Schedule, 'text' | 'when' | 'resume'>;

export interface Search {
  found: Found[];
  /** There are more threads with the words than these. */
  more?: boolean;
}

/** The latest message of a thread that has the words, with the text around them. */
export interface Found {
  threadId: string;
  itemId: string;
  text: string;
  createdAt: number;
  /** How many messages of the thread have them. */
  count: number;
}

export type ThreadChange = Partial<
  Pick<
    Thread,
    | 'title'
    | 'instructions'
    | 'pinned'
    | 'archived'
    | 'unread'
    | 'model'
    | 'effort'
    | 'fast'
    | 'compactAt'
    | 'permission'
    | 'agent'
  >
> & {
  /**
   * The thread that started it got this permission. Only less counts, and at
   * the latest from the end of its turn. An older service does not know it.
   */
  withParent?: boolean;
};

export interface StopThread {
  /** Also stop everything the thread started. */
  children?: boolean;
  /**
   * Stopped together with its parent on another machine, which therefore gets no
   * report.
   */
  withParent?: boolean;
  /** Not the turn, but all that runs in the background. */
  background?: boolean;
}

/** What `agent-kit pair` prints: a code that works once. */
export interface PairingCode {
  code: string;
  expiresAt: number;
}

/** Trades a code for a token. A machine also says how to reach it in return. */
export interface Pair {
  code: string;
  name: string;
  machine?: { address: string; token: string };
}

export interface Paired {
  token: string;
  machine: string;
}

export interface Device {
  id: string;
  name: string;
  kind: 'app' | 'machine';
  createdAt: number;
  lastSeen: number | null;
  /** An app that has the service's events open now. Older services leave it out. */
  connected?: boolean;
  /** The app that asked. */
  current?: boolean;
}

export interface ApiError {
  error: string;
}

/** What the WebSocket sends. `after=N` replays stored changes after number N first. */
export type ServerEvent =
  | { type: 'hello'; protocol: number; machine: string; seq: number }
  | { type: 'thread'; seq: number; thread: Thread }
  | { type: 'thread_deleted'; seq: number; id: string }
  | { type: 'item'; seq: number; item: Item }
  | { type: 'channel_message'; seq: number; message: ChannelMessage }
  | { type: 'project_note'; seq: number; note: ProjectNote }
  | { type: 'machine'; machine: Machine }
  /** Active on-demand port forwards on this machine (full snapshot). */
  | { type: 'forwards'; forwards: PortForward[] }
  /** Initial snapshot of Elastic/Managed machines and live instances on connect. */
  | {
      type: 'elastic_state';
      machines: ElasticMachine[];
      instances: ElasticInstance[];
    }
  /** One Elastic/Managed machine config created, updated, or removed (`removed: true`). */
  | {
      type: 'elastic_machine';
      machine: ElasticMachine;
      removed?: boolean;
    }
  /** Live Elastic/Managed instance status or phase change. */
  | { type: 'elastic_instance'; instance: ElasticInstance }
  /** Streaming line from a Docker image build or readiness check. */
  | {
      type: 'elastic_build_log';
      machineId: string;
      line: string;
      done?: boolean;
      error?: string;
    }
  /** New DAM egress proxy audit entry. */
  | { type: 'elastic_audit'; entry: EgressAuditEntry }
  /** Sent every few seconds. Without it the machine is asleep or unreachable. */
  | { type: 'alive' }
  /** Streaming text. `at` is the length of the item's text before this piece. */
  | {
      type: 'delta';
      threadId: string;
      itemId: string;
      at: number;
      text: string;
    };

/** How often a service says over the WebSocket that it is there. */
export const ALIVE_MS = 4_000;

export const DEFAULT_PORT = 4780;

/**
 * The address of a machine from what a person typed. A bare name belongs to the
 * same Tailscale network as `own`. Null when that is not known.
 */
export function toAddress(typed: string, own: string | null): string | null {
  const text = typed.trim().replace(/\/+$/, '').toLowerCase();
  if (/^https?:\/\//.test(text)) return text;
  const [, host, port] = /^([a-z0-9.-]+)(?::(\d+))?$/.exec(text) ?? [];
  if (!host) return null;
  const network = own && /^https:\/\/[^.:/]+(\.[^:/]+)/.exec(own)?.[1];
  const name = host.includes('.') ? host : network && `${host}${network}`;
  return name ? `https://${name}:${port ?? DEFAULT_PORT}` : null;
}

/** 116500 as "116.5K", a million and more as "1M", under 1000 as is. */
export function tokensText(count: number): string {
  if (count < 1000) return String(count);
  const k = Math.round(count / 100) / 10;
  return k >= 1000 ? `${+(k / 1000).toFixed(1)}M` : `${k}K`;
}

/** Without capitals and accents, for searching. Keeps the length of composed text. */
export const fold = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Where in an item words were found: its text, or a tool's input or output. */
export type FoundIn = 'text' | 'input' | 'output';
/** The answer of `GET threads/:id/find?q=`. */
export interface FindResult {
  /** In the order of the thread, at most `FIND_MOST`. */
  found: { item: string; in: FoundIn }[];
  /** Helpers in whose work alone the words stand. */
  helpers: number;
  /** Some texts were cut, and their rest was not searched. */
  cut?: boolean;
}
export const FIND_MOST = 1000;

const textsOf = (content: ItemContent): [FoundIn, string][] => {
  switch (content.kind) {
    case 'user':
    case 'text':
    case 'reasoning':
    case 'error':
      return [['text', content.text]];
    case 'tool':
      return [
        [
          'input',
          Object.values(content.input)
            .map((v) => (typeof v === 'string' ? v : JSON.stringify(v)))
            .join('\n'),
        ],
        ['output', content.output ?? ''],
      ];
    case 'question':
      return [
        [
          'text',
          content.questions
            .flatMap((q) => [q.question, ...q.options.map((o) => o.label)])
            .concat(
              content.answer?.kind === 'question'
                ? Object.values(content.answer.answers)
                : []
            )
            .join('\n'),
        ],
      ];
    default:
      return [];
  }
};

/**
 * The places in a thread where the words stand, capitals and accents aside.
 * A place is a message or a step, however often the words stand in it. The
 * service and the app search with this alike.
 */
export function findIn(items: Iterable<Item>, words: string): FindResult {
  const wanted = fold(words.trim());
  const result: FindResult = { found: [], helpers: 0 };
  if (wanted.length < 2) return result;
  const helpers = new Set<string>();
  const sorted = [...items]
    .filter((item) => item.state !== 'queued')
    .sort((a, b) => a.order - b.order);
  for (const { id, content } of sorted) {
    const where = textsOf(content).find(([, text]) =>
      fold(text).includes(wanted)
    )?.[0];
    if (content.kind === 'tool' && content.short) result.cut = true;
    if (!where) continue;
    const parent = 'parentCall' in content ? content.parentCall : undefined;
    if (parent) helpers.add(parent);
    else if (result.found.length < FIND_MOST)
      result.found.push({ item: id, in: where });
  }
  result.helpers = helpers.size;
  return result;
}

export * from './commands.ts';

/**
 * What a machine says about itself for a report: only facts that may be passed
 * on. No name, no path, no address, nothing that somebody wrote.
 * `GET diagnostics`, for apps only.
 */
export interface Diagnostics {
  version: string;
  protocol: number;
  /** Such as `Linux 5.15` or `Darwin 25.1`. */
  system: string;
  startedAt: number;
  /** When it ended last without stopping, before this start. */
  endedUnexpectedly: number | null;
  agents: {
    kind: AgentKind;
    version: string | null;
    installed: boolean;
    signedIn: boolean;
    on: boolean;
  }[];
  threads: number;
  working: number;
  waiting: number;
  peers: number;
  /** Messages for other machines that wait until those are back. */
  outbox: number;
  databaseBytes: number;
  logBytes: number;
  memory: { free: number; total: number };
  diskFree: number | null;
  /** The newest last. Fixed words only. */
  events: {
    at: number;
    kind: string;
    agent?: AgentKind;
    code?: string;
    place?: string;
    times?: number;
  }[];
}

/** An interactive shell session running on a machine. */
export interface Terminal {
  id: string;
  /** Thread id on this machine, when opened for a thread. */
  thread?: string;
  folder: string;
  title: string;
  cols: number;
  rows: number;
  running: boolean;
  exitCode: number | null;
  createdAt: number;
}

export interface CreateTerminal {
  thread?: string;
  folder?: string;
  title?: string;
  cols?: number;
  rows?: number;
}

export type TerminalClientMessage =
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number };

export type TerminalServerMessage =
  | { type: 'output'; data: string }
  | { type: 'exit'; code: number | null };

/** An on-demand TCP port forward opened for a thread on this machine. */
export interface PortForward {
  id: string;
  threadId: string;
  /** Loopback TCP port on the thread's machine (1..65535). */
  port: number;
  /** Optional short label, such as "Dev server". */
  label?: string;
  /** True when the port lives inside a remote/elastic container rather than host loopback. */
  remote?: boolean;
  createdAt: number;
}

export interface CreatePortForward {
  threadId: string;
  port: number;
  label?: string;
}

/** Optional CSP allowlist declared by an MCP App resource's `_meta.ui.csp`. */
export interface McpAppCsp {
  connectDomains?: string[];
  resourceDomains?: string[];
  frameDomains?: string[];
}

/** Interactive MCP App (SEP-1865) descriptor attached to an MCP tool call. */
export interface McpApp {
  /** MCP server name (used for scoping bridge calls & per-MCP hide toggle). */
  server: string;
  /** Tool name on that server (without the `mcp__<server>__` prefix). */
  tool: string;
  /** `ui://` resource URI declared by the tool or tool result metadata. */
  resourceUri: string;
  /** Inline HTML snapshot when embedded directly in the tool result. */
  html?: string;
  /** Structured output payload delivered to the widget via `ui/notifications/tool-result`. */
  structuredContent?: Record<string, unknown>;
  /** Optional CSP domain allowlists from resource metadata. */
  csp?: McpAppCsp;
}

export interface McpAppResource {
  uri: string;
  mimeType: string;
  html: string;
  csp?: McpAppCsp;
}

export interface McpAppToolInfo {
  name: string;
  description?: string;
  readOnly: boolean;
  callable: boolean;
}

export interface McpAppToolResult {
  content: unknown[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export type McpAppBridgeRequest =
  | { action: 'readResource'; uri: string }
  | { action: 'getToolInfo'; tool: string }
  | { action: 'callTool'; tool: string; arguments?: Record<string, unknown> };

export * from './elastic.ts';
