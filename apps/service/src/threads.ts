import { mkdirSync, rmdirSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type {
  ContextDetail,
  AgentKind,
  Attachment,
  Command,
  Item,
  ItemContent,
  McpAppBridgeRequest,
  McpAppResource,
  McpAppToolInfo,
  McpAppToolResult,
  NewSchedule,
  Outcome,
  PermissionLevel,
  Project,
  RequestAnswer,
  Sender,
  Schedule,
  SendMessage,
  ServerEvent,
  SessionContextMessage,
  SessionInjectedContext,
  StartThread,
  Task,
  Thread,
  ThreadChange,
  TitleModel,
} from '@agent-kit/protocol';
import { estimateTokens, tokensText } from '@agent-kit/protocol';
import type {
  AgentAdapter,
  AgentEvent,
  AgentSession,
  BackgroundTask,
  SessionChange,
  SessionConfig,
  Setup,
} from './adapters/types.ts';
import {
  less,
  message,
  nameMachine,
  newId,
  titleFrom,
  UserError,
  within,
} from './common.ts';
import type { Db, ThreadSecret } from './db.ts';
import type { ElasticController } from './elastic/controller.ts';
import type { Events, Reasons } from './events.ts';
import { isImagePath, isPicture, type Files } from './files.ts';
import { ASK_OWNER } from './feed.ts';
import type { Found, SessionContextSnapshot } from './projects.ts';
import { noFolder } from './folders.ts';
import { isInside } from './places.ts';
import { isUiUri } from './mcp-apps.ts';
import {
  endedText,
  handover,
  listed,
  restartText,
  titlePrompt,
  toPrompt,
  withFiles,
} from './prompts.ts';
import type { Providers } from './providers.ts';
import { checkSchedule, nextTime } from './schedule.ts';

const FLUSH_MS = 2_000;
const STOP_MS = 10_000;
/** Of a long result the beginning and the end are kept. */
const KEEP = 50_000;
export const middleCut = (text: string) =>
  text.length <= KEEP * 2
    ? text
    : `${text.slice(0, KEEP)}\n… ${(text.length - KEEP * 2).toLocaleString('en')} characters left out …\n${text.slice(-KEEP)}`;
/** While a command runs: its end, at most this often. */
const LIVE_TAIL = 4000;
const LIVE_MS = 500;
const lastShown = new WeakMap<
  Item,
  { at: number; timer?: ReturnType<typeof setTimeout> }
>();
const QUEUE_ORDER = 1e9;
/** After a reset, so that the agent's servers know of it. */
const RESUME_MS = 60_000;
/** When the reset has passed already and the limit is still there. */
const RESUME_AGAIN_MS = 15 * 60_000;
/** Claude forgets its cache of a conversation after an hour without a turn. */
const CACHE_MS = 60 * 60_000;
/** A title that comes later than this is not waited for. */
const TITLE_MS = 20_000;
/** Only a conversation this long is worth compacting first. */
const LONG = 200_000;
/** So soon an agent begins its own turn after its background work. */
const QUIET_MS = 10_000;
const RESUME_TEXT = 'The limit has been reset. Continue where you stopped.';
export const RESTARTED = 'The service restarted during this turn.';

export interface Deps {
  /** A topic of an agent of a project gets the agent's choices. */
  forStart?: (
    input: StartThread
  ) => StartThread & { of?: Found; injectedContext?: SessionContextSnapshot };
  /** Both text and structured context snapshot for a fresh (/clear) agent start. */
  freshContext?: (
    member: string,
    channel?: string
  ) => { text: string; snapshot: SessionContextSnapshot } | null;
  /** What a thread of this agent starts again with, while the agent is here. */
  freshText?: (member: string, channel?: string) => string | null;
  db: Db;
  home: string;
  files: Files;
  /** The name of this machine, for a person who may sit at another one. */
  machine: string;
  /** How other threads address this one: `machine/id`. */
  refOf: (id: string) => string;
  adapters: AgentAdapter[];
  publish: (event: ServerEvent) => void;
  /** Something that a person may want to know when all is over. */
  event: Events['event'];
  /** The one event: a thread stopped, and the thread `to` has to know. */
  onStopped?: (thread: Thread, outcome: Outcome, to: string) => void;
  /** Fired when a queued message actually starts running a turn. */
  onTurnStarted?: (
    thread: Thread,
    turn: number,
    itemId: string,
    deliveryId?: string
  ) => void;
  /** Fired whenever a turn finishes cleanly, with its final assistant text (may be empty). */
  onTurnCompleted?: (thread: Thread, turn: number, reply: string) => void;
  /** Fired when a turn stops or fails without completing cleanly. */
  onTurnEnded?: (thread: Thread, turn: number, outcome: Outcome) => void;
  /** Fired when a queued message is removed before starting. */
  onQueuedRemoved?: (
    thread: Thread,
    itemId: string,
    deliveryId?: string
  ) => void;
  /** A person did not let a message of `to` through to this thread. */
  onRemoved?: (thread: Thread, to: string) => void;
  /** Fired when a thread is settled (archived) or deleted, to release transient resources. */
  onSettled?: (threadId: string) => void;
  onWorking?: (count: number) => void;
  /** How many turns a tree may run without a person. 0 means no end. */
  maxTurnsAlone: () => number;
  /** Whether threads go on by themselves after a limit was reset. */
  continueAfterLimit: () => boolean;
  /** The model that writes titles, if one was chosen. */
  titleModel?: () => TitleModel | null;
  /** How long a title may take. */
  titleMs?: number;
  /** The owner's settings for the agents. */
  providers: Pick<
    Providers,
    'isOff' | 'offText' | 'compactsOnReturn' | 'hide' | 'sure'
  >;
  /** How an agent's program is started now, for this thread. */
  setup: (agent: AgentKind, threadId: string) => Setup;
  /** Whether the program is signed in, as far as it is known. */
  signedIn?: (agent: AgentKind) => boolean;
  /** A paused agent starts nothing: its messages wait. */
  paused?: (member: string) => boolean;
  /** The latest stored record of a project, for serialized permission sync. */
  project?: (id: string) => Project | null;
  cacheMs?: number;
  /** Gives a session its access to the agent tools, and takes it away again. */
  grantTools?: (threadId: string) => SessionConfig['tools'];
  revokeTools?: (threadId: string) => void;
  /** Elastic controller for remote/containerized threads. */
  elastic?: Pick<
    ElasticController,
    'get' | 'capPermission' | 'openSession' | 'fetchGuestFile' | 'abortWake'
  >;
  log?: (line: string) => void;
  idleMs?: number;
  /** How long it waits for a turn after background work has ended. */
  quietMs?: number;
  /** How often it looks for messages that are due. */
  tickMs?: number;
}

/** A text that the agent is writing. */
interface Text {
  item: Item;
  timer: NodeJS.Timeout | null;
  /** Not shown yet, because it may be the beginning of a secret. */
  held: string;
}

interface Live {
  thread: Thread;
  secret: ThreadSecret;
  /** What ran in the background when the service stopped. */
  before?: Task[];
  turn: number;
  order: number;
  /** The running turn. */
  turnItem: Item | null;
  busy: boolean;
  stoppedBy: Sender | null;
  session: AgentSession | null;
  /** Model, effort or permission changed since the session was opened. */
  stale: boolean;
  /** The most that the open session may do. A turn never starts with more than the thread may. */
  allowed: PermissionLevel;
  lastActive: number;
  stopTimer: NodeJS.Timeout | null;
  /** A person restarted the agent: its own notice, not that of a stop. */
  restarting?: boolean;
  /** Its background work ended, and no turn has begun yet. */
  quietTimer: NodeJS.Timeout | null;
  texts: Map<string, Text>;
  /** Open tool calls by id. One of a helper is open until the helper ends. */
  tools: Map<string, Item>;
  /** Open tool calls explicitly flagged by the adapter as image views. */
  viewedImageCalls: Set<string>;
  /** Open request items by id, with the agent's own request id. */
  requests: Map<string, { item: Item; requestId: string }>;
  /** Waiting messages that are on their way into the running turn. */
  steering: Set<string>;
}

type Message = Item & { content: Extract<ItemContent, { kind: 'user' }> };

export type Threads = ReturnType<typeof createThreads>;

export function createThreads(deps: Deps) {
  const { db, files, publish, providers } = deps;
  const adapters = new Map(deps.adapters.map((a) => [a.kind, a]));
  const live = new Map<string, Live>();
  const pendingSnapshots = new Set<Promise<void>>();
  let closed = false;

  // --- storing and publishing

  const save = (t: Live, active = true) => {
    if (active) t.thread.updatedAt = Date.now();
    // Waiting only for a person to let a message through, no turn runs. An
    // older service takes "needs you" for a turn, so it is stored as idle.
    const { thread } = t;
    if (t.secret.sessionId) thread.session = t.secret.sessionId;
    else delete thread.session;
    const held =
      thread.status === 'needs_you' &&
      !t.busy &&
      !t.requests.size &&
      !thread.paused;
    const stored = held
      ? { ...thread, status: 'idle' as const, statusReason: null }
      : thread;
    db.saveThread(stored, t.secret);
    thread.seq = stored.seq;
    publish({
      type: 'thread',
      seq: t.thread.seq,
      thread: structuredClone(t.thread),
    });
  };
  const saveItem = (item: Item) => {
    item.content = providers.hide(item.content);
    db.saveItem(item);
    publish({ type: 'item', seq: item.seq, item: structuredClone(item) });
  };
  const addItem = (t: Live, content: ItemContent, state: Item['state']) => {
    const item: Item = {
      id: newId('i', 12),
      threadId: t.thread.id,
      order: ++t.order,
      turn: t.turn,
      state,
      content,
      createdAt: Date.now(),
      seq: 0,
    };
    saveItem(item);
    return item;
  };

  const nameOf = (agent: AgentKind) => NAMES[agent] ?? agent;
  const offText = (agent: AgentKind) => providers.offText(nameOf(agent));

  const get = (id: string) => {
    const t = live.get(id);
    if (!t) throw new UserError(`There is no thread ${id}.`, 404);
    return t;
  };
  const reportWorking = () =>
    deps.onWorking?.([...live.values()].filter((t) => t.busy).length);

  // --- the tree of threads that started each other

  const childrenOf = (id: string) =>
    [...live.values()].filter((t) => t.thread.parent === id);
  const treeOf = (t: Live): Live[] => [
    t,
    ...childrenOf(t.thread.id).flatMap(treeOf),
  ];
  const topOf = (t: Live): Live => {
    const parent = t.thread.parent && live.get(t.thread.parent);
    return parent ? topOf(parent) : t;
  };

  /** Turns in a tree since a person last wrote in it. Kept over a restart. */
  const setAlone = (top: Live, count: number) => {
    if ((top.secret.alone ?? 0) === count) return;
    top.secret.alone = count;
    db.saveThread(top.thread, top.secret);
  };
  /** Two agents can keep each other busy for ever. This is where it ends. */
  const mayRunAlone = (t: Live) => {
    const top = topOf(t);
    const count = top.secret.alone ?? 0;
    const max = deps.maxTurnsAlone();
    if (!top.thread.paused && (!max || count < max)) {
      setAlone(top, count + 1);
      return true;
    }
    if (!top.thread.paused) {
      top.thread.paused = true;
      if (!top.busy) showPaused(top);
      save(top);
    }
    return false;
  };
  /**
   * A person asked for a scheduled message, so the count begins again with it.
   * One that a thread or program scheduled counts as a turn without a person.
   */
  const mayStart = (t: Live, from: Sender) => {
    if (from.kind === 'person') return true;
    if (from.kind !== 'schedule' || from.by !== undefined)
      return mayRunAlone(t);
    const top = topOf(t);
    if (!top.thread.paused) setAlone(top, 0);
    return !top.thread.paused;
  };
  const showPaused = (t: Live) => {
    t.thread.status = 'needs_you';
    t.thread.statusReason =
      'Many turns ran here without you. New ones wait until you continue.';
  };
  const personIsHere = (t: Live) => {
    const top = topOf(t);
    setAlone(top, 0);
    if (!top.thread.paused) return;
    top.thread.paused = false;
    if (!top.busy) showStatus(top);
    save(top);
    for (const each of treeOf(top))
      if (
        each.thread.status === 'idle' ||
        (each.thread.status === 'needs_you' && !each.requests.size)
      )
        startNext(each);
  };

  /** Threads that are at work in this folder right now. */
  const workingIn = (folder: string, except: (string | null)[]) =>
    [...live.values()]
      .filter(
        ({ busy, thread }) =>
          busy &&
          !thread.elastic &&
          !except.includes(thread.id) &&
          thread.folder === folder
      )
      .map((t) => structuredClone(t.thread));

  const takeNext = (thread: Thread) => {
    if (thread.permissionNext) thread.permission = thread.permissionNext;
    delete thread.permissionNext;
  };

  const register = (thread: Thread, secret: ThreadSecret) => {
    const at = db.position(thread.id);
    if (secret.background) thread.background = true;
    delete secret.background;
    // Nothing outlives the agent's process.
    const before = thread.tasks;
    delete thread.tasks;
    if (secret.sessionId) thread.session = secret.sessionId;
    takeNext(thread);
    const t: Live = {
      thread,
      secret,
      turn: at.turn,
      order: at.order,
      turnItem: null,
      ...(before && { before }),
      busy: false,
      stoppedBy: null,
      session: null,
      stale: false,
      allowed: thread.permission,
      lastActive: Date.now(),
      stopTimer: null,
      quietTimer: null,
      texts: new Map(),
      tools: new Map(),
      viewedImageCalls: new Set(),
      requests: new Map(),
      steering: new Set(),
    };
    live.set(thread.id, t);
    // A message that waits for a person: see `save`.
    if (thread.status === 'idle' && thread.queued) showStatus(t);
    return t;
  };

  // --- the agent session

  const closeSession = (t: Live, restart = false): Promise<void> => {
    const session = t.session;
    t.session = null;
    t.stale = false;
    setTasks(t, []);
    if (!t.busy) {
      const asked = t.requests.size;
      endOpen(t, 'interrupted', () => true);
      if (asked) showStatus(t);
    }
    t.thread.background = false;
    deps.revokeTools?.(t.thread.id);
    const closing = (
      restart && session?.restart ? session.restart() : session?.close()
    )?.catch(() => {});
    return closing ?? Promise.resolve();
  };

  /**
   * Gives the open session what is new. It never may do more than its thread: a
   * lower permission that it cannot take ends it, or is refused while something
   * runs there. The rest counts at the latest from the next turn.
   */
  const changeSession = async (
    t: Live,
    change: SessionChange
  ): Promise<void> => {
    const { session } = t;
    if (!session) return;
    const { permission } = change;
    const taken = await session.update(change).catch(() => false);
    // Another one was opened meanwhile, still as before.
    if (t.session !== session) return changeSession(t, change);
    if (!permission) return;
    if (taken) {
      t.allowed = permission;
      return;
    }
    const lower = less(permission, t.allowed);
    const tasks = tasksOf(t).map((task) => `“${task.title}”`);
    if (!tasks.length && !(lower && t.busy)) {
      if (lower) closeSession(t);
      return;
    }
    const running = [
      ...(lower && t.busy ? ['the running turn'] : []),
      ...tasks,
    ];
    throw new UserError(
      `${nameOf(t.thread.agent)} cannot change the permission now. This has to end first: ${running.join(', ')}.`,
      409
    );
  };

  const openSession = async (t: Live): Promise<AgentSession> => {
    const tooMuch = less(t.thread.permission, t.allowed);
    if (t.session && (tooMuch || (t.stale && !t.thread.tasks))) {
      const closing = closeSession(t);
      if (t.thread.elastic) await closing;
    }
    if (t.session) return t.session;
    const { model, effort, permission, folder, instructions, id } = t.thread;
    t.stale = false;
    // Events from a session that was replaced are ignored.
    let session: AgentSession | null = null;
    let closed = false;
    const onSessionEvent = (event: AgentEvent) => {
      if (session && t.session !== session) return;
      if (event.type === 'closed' && !session) {
        closed = true;
        return;
      }
      onEvent(t, event);
    };
    const sessionConfig: SessionConfig = {
      threadId: id,
      folder,
      model,
      effort,
      fast: Boolean(t.thread.fast),
      compactAt: t.thread.compactAt ?? null,
      permission,
      instructions,
      sessionId: t.secret.sessionId,
      tools: deps.grantTools?.(id) ?? null,
      attachments: files.folder,
      log: deps.log,
    };

    if (t.thread.elastic) {
      if (!deps.elastic)
        throw new Error('Elastic machines are not enabled on this service.');
      session = await deps.elastic.openSession(
        structuredClone(t.thread),
        sessionConfig,
        onSessionEvent,
        {
          onResumeMissed: () => {
            t.secret.handover = {
              from: t.thread.agent,
              after: null,
              shown: false,
            };
            save(t, false);
          },
        }
      );
    } else {
      const adapter = adapters.get(t.thread.agent);
      if (!adapter)
        throw new Error(
          `${t.thread.agent} is not available on ${deps.machine}.`
        );
      session = await adapter.open(
        sessionConfig,
        deps.setup(t.thread.agent, id),
        onSessionEvent
      );
    }
    if (closed) throw new Error('The agent stopped before it was ready.');
    if (!live.has(id)) {
      await session.close().catch(() => {});
      throw new Error('The thread was deleted.');
    }
    // A later turn opened its own session while this one was still starting.
    if (t.session) {
      await session.close().catch(() => {});
      return t.session;
    }
    t.session = session;
    t.allowed = permission;
    // Changed while the agent was starting.
    const now = t.thread.permission;
    if (now !== permission) {
      t.stale = true;
      if (await session.update({ permission: now }).catch(() => false))
        t.allowed = now;
      else if (less(now, permission)) {
        if (t.session === session) closeSession(t);
        return openSession(t);
      }
    }
    return session;
  };

  // --- who hears about it

  /** A parent on another machine is stored as `machine/id`. */
  const parentRef = ({ thread: { parent } }: Live) =>
    parent && (parent.includes('/') ? parent : deps.refOf(parent));

  /**
   * The thread that gets the reply to a message from `from`, when it is not the
   * parent. A child that writes to its parent only informs it. Were it answered,
   * the two could go on for ever.
   */
  const askerAfter = (t: Live, from: Sender) => {
    if (from.kind === 'report' || from.kind === 'restart')
      return t.secret.asker ?? null;
    if (from.kind !== 'thread' || from.noReport || from.ref === parentRef(t))
      return null;
    const fromChild =
      from.child ||
      childrenOf(t.thread.id).some((c) => deps.refOf(c.thread.id) === from.ref);
    return fromChild ? (t.secret.asker ?? null) : from.ref;
  };

  /** Whoever asked, or else the parent. */
  const listener = (t: Live) => t.secret.asker ?? parentRef(t);
  /** The same, when it is a thread on this machine that is still there. */
  const listenerHere = (t: Live) =>
    [...live.values()].find((o) => deps.refOf(o.thread.id) === listener(t));

  /** Tells the listener. Every time. */
  const tell = (t: Live, outcome: Outcome) => {
    const to = listener(t);
    // Whoever asked once is told until nothing runs for it any more.
    if (
      !t.thread.background &&
      !childrenOf(t.thread.id).some((c) => c.busy || c.thread.background) &&
      !t.secret.awaits?.length
    )
      t.secret.asker = null;
    if (!to) return;
    // It knows: it did this itself.
    if (t.stoppedBy?.kind === 'thread' && t.stoppedBy.ref === to) return;
    deps.onStopped?.(structuredClone(t.thread), outcome, to);
  };

  /** Whether a thread on another machine will still report to this one. */
  const awaits = (id: string, ref: string, report: boolean) => {
    const t = live.get(id);
    if (!t || (!report && !t.secret.awaits?.includes(ref))) return;
    const others = (t.secret.awaits ?? []).filter((r) => r !== ref);
    t.secret.awaits = report ? [...others, ref] : others;
    db.saveThread(t.thread, t.secret);
  };

  // --- turns

  /** A helper in the background can also ask when no turn runs. */
  const showStatus = (t: Live) => {
    const asking = [...t.requests.values()][0]?.item.content;
    t.thread.status = asking ? 'needs_you' : t.busy ? 'working' : 'idle';
    t.thread.statusReason = !asking
      ? null
      : asking.kind === 'approval'
        ? asking.title
        : 'Has a question for you';
    if (asking || t.busy) return;
    if (t.thread.paused) return showPaused(t);
    const held = t.thread.queued && queue(t).find((i) => i.content.held);
    if (!held) return;
    const { from } = held.content;
    t.thread.status = 'needs_you';
    const agent = from.kind === 'thread' ? from.agent : undefined;
    const name = agent ?? ('title' in from ? from.title : 'Another thread');
    t.thread.statusReason = `${name} may do less than this thread, so its message waits for you.`;
  };
  const updateStatus = (t: Live) => {
    showStatus(t);
    save(t);
  };

  const beginTurn = (t: Live) => {
    t.busy = true;
    t.secret.held = false;
    t.secret.stands = false;
    t.secret.resumed = false;
    t.secret.untold = false;
    t.secret.stopped = null;
    t.stoppedBy = null;
    t.turn++;
    if (t.quietTimer) clearTimeout(t.quietTimer);
    t.quietTimer = null;
    t.thread.background = false;
    showStatus(t);
    t.thread.limit = null;
    t.thread.schedules = t.thread.schedules.filter((s) => !s.resume);
    t.thread.startedAt = Date.now();
    reportWorking();
  };
  const showTurn = (t: Live) => {
    const { model, agent } = t.thread;
    t.turnItem = addItem(t, { kind: 'turn', model, agent }, 'open');
  };
  const closeTurn = (item: Item, outcome: Outcome, endedAt: number) => {
    if (item.content.kind !== 'turn') return;
    Object.assign(item.content, { outcome, endedAt });
    item.state = 'done';
    saveItem(item);
  };

  /** The messages that were not sent yet, in their order. */
  const queue = (t: Live) =>
    db
      .itemsIn(t.thread.id, 'queued')
      .filter(
        (item): item is Message =>
          item.content.kind === 'user' && !t.steering.has(item.id)
      );
  /** Those for the next turns. The others wait for a person first. */
  const waiting = (t: Live) => queue(t).filter((item) => !item.content.held);

  const takeDeliveryId = (t: Live, itemId: string) => {
    const deliveryId = t.secret.deliveryIds?.[itemId];
    if (deliveryId && t.secret.deliveryIds) {
      delete t.secret.deliveryIds[itemId];
      if (!Object.keys(t.secret.deliveryIds).length)
        delete t.secret.deliveryIds;
    }
    return deliveryId;
  };

  /**
   * `/clear` in a thread of an agent: a new conversation that starts with the
   * text of this moment, so with the notes as they are now. No turn runs for it.
   */
  const contextMetaKey = (id: string) => `thread-context/${id}`;

  const startFresh = (
    t: Live,
    item: Message,
    text: string,
    snapshot?: SessionContextSnapshot
  ) => {
    closeSession(t);
    t.secret.sessionId = null;
    if (t.secret.sessions) delete t.secret.sessions[t.thread.agent];
    t.secret.handover = null;
    t.thread.instructions = text;
    if (snapshot) {
      db.setMeta(contextMetaKey(t.thread.id), JSON.stringify(snapshot));
    } else {
      db.deleteMeta(contextMetaKey(t.thread.id));
    }
    item.turn = t.turn;
    item.order = ++t.order;
    item.state = 'done';
    t.thread.queued--;
    const deliveryId = takeDeliveryId(t, item.id);
    saveItem(item);
    addItem(t, { kind: 'notice', text, start: true }, 'done');
    save(t);
    if (deliveryId) {
      try {
        deps.onQueuedRemoved?.(structuredClone(t.thread), item.id, deliveryId);
      } catch (error) {
        deps.log?.(
          `onQueuedRemoved failed for ${t.thread.id}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
  };

  // One topic of an agent works at a time (0.3 step 2). The others wait, and
  // the oldest waiting message of the agent starts when the turn ends.
  const topicsOf = (member: string) =>
    [...live.values()].filter((t) => t.thread.member === member);
  const busyMember = (member: string, except?: Live) =>
    topicsOf(member).some((t) => t !== except && t.busy);
  /** The topic with the oldest message that may start by itself. */
  const nextOf = (member: string) => {
    let next: Live | undefined;
    let at = Infinity;
    for (const t of topicsOf(member)) {
      if (t.busy || t.thread.archived || t.secret.stands || !t.thread.queued)
        continue;
      const [first] = waiting(t);
      if (first && first.createdAt < at) [next, at] = [t, first.createdAt];
    }
    return next;
  };
  const startMember = (member: string) => {
    if (busyMember(member)) return false;
    const next = nextOf(member);
    return next ? startNext(next) : false;
  };

  /** Whose message can start with a command for the program: the person's. */
  const commands = (from: Sender) =>
    from.kind === 'person' ||
    (from.kind === 'schedule' && from.by === undefined);
  /** Rule 2: the next queued message starts the next turn. */
  const startNext = (t: Live) => {
    if (t.busy || t.thread.archived || !t.thread.queued) return false;
    const [item] = waiting(t);
    if (!item) return false;
    if (t.thread.member && deps.paused?.(t.thread.member)) return false;
    // A command works only at the start, and only from a person.
    const command =
      commands(item.content.from) && /^\//.test(item.content.text);
    const freshCtx =
      t.thread.member && command && item.content.text.trim() === '/clear'
        ? (deps.freshContext?.(t.thread.member, t.thread.channel) ??
          (() => {
            const text = deps.freshText?.(t.thread.member, t.thread.channel);
            return text ? { text, snapshot: undefined } : null;
          })())
        : null;
    if (freshCtx) {
      startFresh(t, item, freshCtx.text, freshCtx.snapshot);
      return startNext(t);
    }
    if (t.thread.member && busyMember(t.thread.member, t)) return false;
    // The messages to a host agent wait while its host program is off or signed out.
    // Elastic threads run their own provider inside the container and bypass host gates.
    if (
      !t.thread.elastic &&
      (providers.isOff(t.thread.agent) ||
        (t.thread.member && deps.signedIn?.(t.thread.agent) === false))
    ) {
      t.secret.held = true;
      return false;
    }
    if (!mayStart(t, item.content.from)) return false;
    const compactFirst = returnsLate(t) && !command;
    beginTurn(t);
    // What was said comes with the next message after a command.
    const given =
      [
        t.secret.handover && !command && handOver(t, item),
        t.secret.ended && !command && endedText(t.secret.ended),
      ]
        .filter(Boolean)
        .join('\n\n') || null;
    t.secret.asker = askerAfter(t, item.content.from);
    t.secret.resumed =
      item.content.from.kind === 'restart' && item.content.from.own;
    item.turn = t.turn;
    item.order = ++t.order;
    item.state = 'done';
    t.thread.queued--;
    const deliveryId = takeDeliveryId(t, item.id);
    saveItem(item);
    showTurn(t);
    save(t);
    try {
      deps.onTurnStarted?.(
        structuredClone(t.thread),
        t.turn,
        item.id,
        deliveryId
      );
    } catch (error) {
      deps.log?.(
        `onTurnStarted failed for ${t.thread.id}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    const { from } = item.content;
    const hears = from.kind === 'thread' && from.ref === listener(t);
    const prompt = toPrompt(item.content, hears);
    void run(
      t,
      toAgent(
        given ? `${given}\n\n${prompt}` : prompt,
        item.content.attachments
      ),
      compactFirst,
      Boolean(given)
    );
    return true;
  };

  /**
   * What the agent that took over gets before the message, and the line in the
   * chat where it begins. The line comes once, the text until a turn started.
   */
  const handOver = (t: Live, message: Message) => {
    const { from, after, shown } = t.secret.handover!;
    const items = db
      .items(t.thread.id)
      .filter(
        (i) =>
          i.state === 'done' && i.order > (after ?? 0) && i.id !== message.id
      );
    const { text, count, all } = handover(items, {
      from,
      to: t.thread.agent,
      since: after !== null,
      ref: deps.refOf(t.thread.id),
      nameOf,
      pathOf: (a) => files.pathOf(a),
    });
    if (!shown) {
      const name = nameOf(t.thread.agent);
      const got = (n: number) => (n === 1 ? '1 message' : `${n} messages`);
      addItem(
        t,
        {
          kind: 'notice',
          text:
            after === null
              ? `${name} works here now. It got ${all ? 'all messages' : `the last ${got(count)}`}, without ${nameOf(from)}'s thoughts and commands.`
              : `${name} works here again. ${count ? `It got the ${got(count)} since then.` : ''}`.trim(),
        },
        'done'
      );
      t.secret.handover = { from, after, shown: true };
    }
    return text;
  };

  /** A message as an agent gets it: pictures to see, and every file as a path. */
  const toAgent = (text: string, attachments: Attachment[]) => {
    const all = attachments.map((a) => ({ ...a, path: files.pathOf(a) }));
    return {
      text: withFiles(
        text,
        all.map((a) => a.path)
      ),
      images: all
        .filter(isPicture)
        .map(({ path, mimeType }) => ({ path, mimeType })),
    };
  };

  /** A long conversation whose cache is gone. Reading it all again costs much. */
  const returnsLate = ({ thread, secret }: Live) =>
    providers.compactsOnReturn(thread.agent) &&
    secret.sessionId !== null &&
    (thread.usage?.used ?? 0) > LONG &&
    Date.now() - thread.updatedAt > (deps.cacheMs ?? CACHE_MS);

  const run = async (
    t: Live,
    given: ReturnType<typeof toAgent>,
    compactFirst: boolean,
    handedOver = false
  ) => {
    const turn = t.turn;
    try {
      const session = await openSession(t);
      // Stopped while the agent was starting.
      if (!t.busy || t.turn !== turn) return;
      if (t.stoppedBy) return endTurn(t, 'interrupted');
      await session.send({ ...given, compactFirst }, 'turn');
      // Given only now: after a failed start it comes again.
      if (handedOver) {
        t.secret.handover = null;
        delete t.secret.ended;
        save(t, false);
      }
    } catch (error) {
      if (t.busy && t.turn === turn)
        endTurn(
          t,
          'failed',
          nameMachine(message(error), deps.machine),
          'did not start'
        );
    }
  };

  const endTurn = (
    t: Live,
    outcome: Outcome,
    why?: string,
    code: Reasons['turn failed'] = 'agent said so'
  ) => {
    if (!t.busy) return;
    if (outcome === 'failed')
      deps.event('turn failed', {
        agent: t.thread.agent,
        code: t.thread.limit ? 'limit' : code,
      });
    const error = providers.hide(why);
    if (t.stopTimer) clearTimeout(t.stopTimer);
    t.stopTimer = null;
    endOpen(t, outcome, (calls) => !calls.some((id) => helperOf(t, id)));
    const stoppedBy = t.stoppedBy ?? undefined;
    const reason = error || 'The agent stopped without saying why.';
    if (outcome === 'failed')
      addItem(t, { kind: 'error', text: reason }, 'done');
    if (stoppedBy && !t.restarting)
      addItem(
        t,
        {
          kind: 'notice',
          text: `${stoppedBy.kind === 'person' ? 'You' : 'title' in stoppedBy && stoppedBy.title ? `“${stoppedBy.title}”` : 'The thread that started this'} stopped this turn`,
        },
        'done'
      );
    if (t.turnItem) closeTurn(t.turnItem, outcome, Date.now());
    t.turnItem = null;
    t.busy = false;
    takeNext(t.thread);
    t.thread.startedAt = null;
    t.thread.background = Boolean(t.thread.tasks);
    t.lastActive = Date.now();
    reportWorking();
    if (outcome === 'completed') {
      const lastText = db.lastItem(t.thread.id, 'text', t.turn);
      const reply =
        lastText && lastText.content.kind === 'text'
          ? lastText.content.text.trim()
          : '';
      try {
        deps.onTurnCompleted?.(structuredClone(t.thread), t.turn, reply);
      } catch (error) {
        deps.log?.(
          `onTurnCompleted failed for ${t.thread.id}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
      // The next message may be for someone else, who waits for another reply.
      const [next] = waiting(t);
      if (next) {
        const asker = askerAfter(t, next.content.from);
        if (asker !== (t.secret.asker ?? null)) tell(t, outcome);
      }
      // A topic goes on only when its message is the oldest of the agent.
      const { member } = t.thread;
      if ((!member || nextOf(member) === t) && startNext(t)) return;
    } else {
      try {
        deps.onTurnEnded?.(structuredClone(t.thread), t.turn, outcome);
      } catch (error) {
        deps.log?.(
          `onTurnEnded failed for ${t.thread.id}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
      if (t.thread.member && waiting(t).length) t.secret.stands = true;
    }
    // After a stop or a failure the queue waits for the next message.
    showStatus(t);
    if (outcome === 'failed') {
      t.thread.status = 'failed';
      t.thread.statusReason = reason;
    }
    if (outcome === 'failed' && t.thread.limit && deps.continueAfterLimit())
      addSchedule(t, resume(t.thread.limit.resetsAt));
    if (!t.thread.parent && stoppedBy?.kind !== 'person')
      t.thread.unread = true;
    // Not at an end: its next message waits for a person to continue the tree.
    t.secret.untold =
      outcome === 'completed' && waiting(t).length > 0 && !t.thread.archived;
    save(t);
    if (!t.secret.untold) tell(t, outcome);
    if (t.thread.member) startMember(t.thread.member);
  };

  /** For work that ended with nobody there to end the turn. */
  const fail = (t: Live, reason: string) => {
    addItem(t, { kind: 'error', text: reason }, 'done');
    t.thread.background = false;
    t.thread.status = 'failed';
    t.thread.statusReason = reason;
    t.thread.unread = !t.thread.parent;
    save(t);
  };

  // --- events from the agent

  const textItem = (
    t: Live,
    id: string,
    kind: 'text' | 'reasoning',
    parentCall?: string
  ) => {
    let entry = t.texts.get(id);
    if (!entry) {
      const content: ItemContent = { kind, text: '' };
      if (parentCall) Object.assign(content, { parentCall });
      entry = { item: addItem(t, content, 'open'), timer: null, held: '' };
      t.texts.set(id, entry);
    }
    return entry;
  };
  const textOf = (item: Item) =>
    item.content as Extract<ItemContent, { kind: 'text' | 'reasoning' }>;

  const flushText = (entry: Text) => {
    if (!entry.timer) return;
    clearTimeout(entry.timer);
    entry.timer = null;
    saveItem(entry.item);
  };
  const endText = (t: Live, id: string, text?: string) => {
    const entry = t.texts.get(id);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    t.texts.delete(id);
    if (text !== undefined) textOf(entry.item).text = text;
    else textOf(entry.item).text += entry.held;
    entry.item.state = 'done';
    saveItem(entry.item);
  };

  const cancelRequest = (t: Live, itemId: string) => {
    const open = t.requests.get(itemId);
    if (!open) return;
    t.requests.delete(itemId);
    open.item.state = 'cancelled';
    saveItem(open.item);
  };

  // --- what runs in the background

  const tasksOf = (t: Live) => t.thread.tasks ?? [];
  /** The helper in the background that this tool call began. */
  const helperOf = (t: Live, callId: string) =>
    tasksOf(t).find((task) => task.kind === 'helper' && task.callId === callId);

  /** Ends what is open, where `over` says so for the tool calls it is part of. */
  const endOpen = (
    t: Live,
    outcome: Outcome,
    over: (calls: string[]) => boolean
  ) => {
    const isOver = (first: string | undefined) => {
      const calls: string[] = [];
      for (let id = first; id && !calls.includes(id); ) {
        calls.push(id);
        const content = t.tools.get(id)?.content;
        id = content?.kind === 'tool' ? content.parentCall : undefined;
      }
      return over(calls);
    };
    const texts = [...t.texts].filter(([, { item }]) =>
      isOver(textOf(item).parentCall)
    );
    const tools = [...t.tools].filter(([id]) => isOver(id));
    const requests = [...t.requests].filter(
      ([
        ,
        {
          item: { content },
        },
      ]) => isOver(content.kind === 'approval' ? content.callId : undefined)
    );
    for (const [id, entry] of texts) {
      // Nobody knows how it would have gone on.
      if (outcome !== 'completed') entry.held = '';
      endText(t, id);
    }
    for (const [id, item] of tools) {
      item.state = 'cancelled';
      saveItem(item);
      t.tools.delete(id);
      t.viewedImageCalls.delete(id);
    }
    for (const [id] of requests) cancelRequest(t, id);
  };

  /** The helper is done, so its call is, and nothing that it did goes on. */
  const endHelper = (t: Live, callId: string, outcome: Outcome) => {
    const item = t.tools.get(callId);
    if (item?.content.kind === 'tool') item.content.endedAt = Date.now();
    if (item?.content.kind === 'tool' && outcome !== 'interrupted') {
      item.content.isError = outcome === 'failed';
      item.state = 'done';
      t.tools.delete(callId);
      saveItem(item);
    }
    const asked = t.requests.size;
    endOpen(t, outcome, (calls) => calls.includes(callId));
    if (t.requests.size < asked) updateStatus(t);
  };

  const setTasks = (t: Live, tasks: BackgroundTask[]) => {
    const before = tasksOf(t);
    const now = tasks.map((task): Task => {
      const old = before.find((b) => b.id === task.id);
      // The call that began it, also when the list names it a turn later.
      const { callId } = task;
      const begun =
        callId && !old?.callId
          ? (t.tools.get(callId) ?? db.toolCall(t.thread.id, callId))?.createdAt
          : undefined;
      const startedAt = Math.min(
        old?.startedAt ?? Date.now(),
        begun ?? Infinity
      );
      return { ...task, startedAt };
    });
    const gone = before.filter((b) => !now.some((task) => task.id === b.id));
    if (now.length)
      t.thread.tasks = now.sort((a, b) => a.startedAt - b.startedAt);
    else delete t.thread.tasks;
    // How it ended is said before, if anybody knows.
    for (const { kind, callId } of gone)
      if (kind === 'helper' && callId) endHelper(t, callId, 'interrupted');
    for (const { kind, callId } of now) {
      if (kind !== 'helper' || !callId || t.tools.has(callId)) continue;
      // Its call ended when the helper began, but the helper works.
      const item = db.toolCall(t.thread.id, callId);
      if (item?.content.kind !== 'tool') continue;
      delete item.content.isError;
      delete item.content.endedAt;
      item.state = 'open';
      t.tools.set(callId, item);
      saveItem(item);
    }
  };

  const onEvent = (t: Live, raw: AgentEvent) => {
    const event = providers.hide(raw);
    t.lastActive = Date.now();
    switch (event.type) {
      case 'session':
        t.secret.sessionId = event.sessionId;
        return save(t);
      case 'turn_started':
        if (t.busy) return;
        beginTurn(t);
        showTurn(t);
        return save(t);
      case 'turn_ended':
        return endTurn(
          t,
          t.stoppedBy ? 'interrupted' : event.outcome,
          event.error
        );
      case 'text_delta':
      case 'reasoning_delta': {
        const kind = event.type === 'text_delta' ? 'text' : 'reasoning';
        const entry = textItem(t, event.id, kind, event.parentCall);
        const content = textOf(entry.item);
        // As the agent wrote it: a secret may come in pieces.
        const written = entry.held + (raw as typeof event).text;
        const end = providers.sure(written);
        entry.held = written.slice(end);
        const text = providers.hide(written.slice(0, end));
        if (!text) return;
        publish({
          type: 'delta',
          threadId: t.thread.id,
          itemId: entry.item.id,
          at: content.text.length,
          text,
        });
        content.text += text;
        entry.timer ??= setTimeout(() => flushText(entry), FLUSH_MS);
        return;
      }
      case 'text_ended':
        if (!t.texts.has(event.id) && !event.text) return;
        textItem(t, event.id, event.kind, event.parentCall);
        return endText(t, event.id, event.text);
      case 'tool_started': {
        const content: Extract<ItemContent, { kind: 'tool' }> = {
          kind: 'tool',
          callId: event.callId,
          name: event.name,
          input: event.input,
        };
        if (event.parentCall) content.parentCall = event.parentCall;
        if (event.mcpApp) content.mcpApp = event.mcpApp;
        if (event.viewedImage) t.viewedImageCalls.add(event.callId);
        t.tools.set(event.callId, addItem(t, content, 'open'));
        return;
      }
      case 'tool_updated':
      case 'tool_ended': {
        const item = t.tools.get(event.callId);
        if (item?.content.kind !== 'tool') return;
        const shown = lastShown.get(item) ?? { at: 0 };
        if (event.output !== undefined) {
          const { output: all = '' } = raw as typeof event;
          const output =
            event.type === 'tool_ended'
              ? event.output
              : providers.hide(all.slice(0, providers.sure(all)));
          item.content.output =
            event.type === 'tool_ended'
              ? middleCut(output)
              : output.length > LIVE_TAIL
                ? `…${output.slice(-LIVE_TAIL)}`
                : output;
          if (event.type === 'tool_updated' && !event.input) {
            // A running command: saved and sent now and then, not each piece.
            const wait = shown.at + LIVE_MS - Date.now();
            if (wait > 0) {
              shown.timer ??= setTimeout(() => {
                shown.timer = undefined;
                shown.at = Date.now();
                if (item.state === 'open') saveItem(item);
              }, wait);
              lastShown.set(item, shown);
              return;
            }
            shown.at = Date.now();
            lastShown.set(item, shown);
          }
        }
        if (event.type === 'tool_ended') clearTimeout(shown.timer);
        let snapPromise: Promise<Attachment | null> | null = null;
        if (event.type === 'tool_updated') {
          if (event.input) item.content.input = event.input;
        } else if (!helperOf(t, event.callId)) {
          item.content.isError = event.isError;
          if (event.mcpApp) {
            item.content.mcpApp = {
              ...item.content.mcpApp,
              ...event.mcpApp,
            };
          }
          item.state = 'done';
          t.tools.delete(event.callId);
          const flagged =
            Boolean(event.viewedImage) || t.viewedImageCalls.has(event.callId);
          t.viewedImageCalls.delete(event.callId);
          const filePath =
            typeof item.content.input.file_path === 'string'
              ? item.content.input.file_path
              : '';
          if (
            !closed &&
            !event.isError &&
            filePath &&
            (flagged || (item.content.name === 'Read' && isImagePath(filePath)))
          ) {
            if (t.thread.elastic) {
              // Never read from the host filesystem for an elastic thread!
              snapPromise = deps.elastic
                ? deps.elastic
                    .fetchGuestFile(t.thread.id, filePath, t.thread.folder)
                    .then(({ data }) =>
                      files.storeBuffer(basename(filePath), data, {
                        maxBytes: 25_000_000,
                        imageOnly: true,
                      })
                    )
                    .catch(() => null)
                : null;
            } else {
              snapPromise = files.snapshot(filePath, t.thread.folder);
            }
          }
        }
        saveItem(item);
        if (snapPromise) {
          const threadId = t.thread.id;
          const job = snapPromise
            .then(async (snap) => {
              if (!snap) return;
              if (closed || !live.has(threadId)) {
                await files.release([snap.id]).catch(() => {});
                return;
              }
              if (item.content.kind !== 'tool') return;
              item.content.images = [snap];
              saveItem(item);
            })
            .catch(() => {})
            .finally(() => {
              pendingSnapshots.delete(job);
            });
          pendingSnapshots.add(job);
        }
        return;
      }
      case 'request': {
        const item = addItem(t, event.content, 'open');
        t.requests.set(item.id, { item, requestId: event.requestId });
        return updateStatus(t);
      }
      case 'request_resolved': {
        for (const [id, open] of t.requests)
          if (open.requestId === event.requestId) {
            cancelRequest(t, id);
            updateStatus(t);
          }
        return;
      }
      case 'usage':
        t.thread.usage = event.usage;
        return save(t);
      case 'limit':
        t.thread.limit = event.limit;
        return save(t);
      case 'commands':
        t.secret.commands = event.commands;
        return save(t);
      case 'setup':
        t.thread.setup = event.setup;
        return save(t, false);
      case 'task_ended': {
        const task = tasksOf(t).find(({ id }) => id === event.id);
        if (task?.kind === 'helper' && task.callId)
          endHelper(t, task.callId, event.outcome);
        return;
      }
      case 'background': {
        const { background = false } = t.thread;
        setTasks(t, event.tasks);
        // During a turn its end counts.
        const runs = !t.busy && event.tasks.length > 0;
        if (t.busy || background === runs) return save(t);
        t.thread.background = runs;
        // A turn that says how it went should follow. If not, this is the end.
        if (!runs)
          t.quietTimer = setTimeout(() => {
            t.quietTimer = null;
            if (!t.busy && !t.thread.background) tell(t, 'completed');
          }, deps.quietMs ?? QUIET_MS);
        return save(t);
      }
      case 'notice':
        addItem(t, { kind: 'notice', text: event.text }, 'done');
        return;
      case 'closed': {
        const { background } = t.thread;
        closeSession(t);
        // Ended by us when a person stopped it and it did not listen.
        if (!t.stoppedBy)
          deps.event('program ended', { agent: t.thread.agent });
        if (!t.busy && background) {
          fail(t, 'The agent’s process ended while it ran something.');
          return tell(t, 'failed');
        }
        return endTurn(
          t,
          t.stoppedBy ? 'interrupted' : 'failed',
          event.error ?? 'The agent’s process ended.',
          'program ended'
        );
      }
    }
  };

  // --- what people and agents can do

  const attachments = (ids: string[] = []) =>
    ids.map((id): Attachment => {
      const file = files.find(id);
      if (!file) throw new UserError(`There is no uploaded file ${id}.`, 404);
      return file;
    });

  const checkMessage = (input: SendMessage) => {
    if (!input.text.trim() && !input.attachments?.length)
      throw new UserError('The message is empty.');
    attachments(input.attachments);
  };

  /** Rule 1: a message to an idle thread starts a turn, otherwise it waits. */
  const send = async (
    id: string,
    input: SendMessage,
    from: Sender,
    /** A person has to let it through. */
    held = false,
    /** Sender permission at send time, to re-evaluate held messages safely. */
    heldFrom?: PermissionLevel
  ): Promise<'started' | 'steered' | 'queued'> => {
    const t = get(id);
    const text = input.text.trim();
    if (input.id && db.one('SELECT id FROM delivered WHERE id = ?', input.id))
      return t.busy ? 'queued' : 'started';
    checkMessage(input);
    const content: Extract<ItemContent, { kind: 'user' }> = {
      kind: 'user',
      from,
      text,
      attachments: attachments(input.attachments),
      ...(held && { held }),
    };
    // What comes by itself waits. A person or an agent hears it and can act.
    // The messages of an agent wait in its queue until the program is on.
    if (
      !t.thread.elastic &&
      providers.isOff(t.thread.agent) &&
      !t.thread.member &&
      from.kind !== 'schedule' &&
      from.kind !== 'report' &&
      from.kind !== 'restart' &&
      !(input.how === 'steer' && t.busy)
    )
      throw new UserError(offText(t.thread.agent), 409);
    if (input.id) db.isNew(input.id);
    if (from.kind === 'person') {
      personIsHere(t);
      // The answer: the topic waits for the person no more. A command for
      // the program is no answer.
      if (t.thread.ask && !/^\/(clear|compact)\s*$/.test(text)) {
        t.thread.ask = null;
        save(t, false);
      }
    }
    if (from.kind === 'report' && !from.background) awaits(id, from.ref, false);
    const session = t.session;
    if (
      input.how === 'steer' &&
      from.kind === 'person' &&
      // A command works only at the start of a turn: it waits for one.
      !/^\//.test(text) &&
      t.busy &&
      session &&
      !t.stoppedBy
    ) {
      try {
        await session.send(toAgent(text, content.attachments), 'steer');
        addItem(t, { ...content, steered: true }, 'done');
        return 'steered';
      } catch {
        // The turn just ended, or cannot be steered: it becomes the next one.
      }
    }
    const queued = db.itemsIn(id, 'queued');
    const item: Item = {
      id: newId('i', 12),
      threadId: id,
      // What a restart interrupted comes before what waited for its end.
      order:
        from.kind === 'restart'
          ? (queued[0]?.order ?? QUEUE_ORDER) - 1
          : (queued.at(-1)?.order ?? QUEUE_ORDER) + 1,
      turn: t.turn,
      state: 'queued',
      content,
      createdAt: Date.now(),
      seq: 0,
    };
    t.thread.queued++;
    t.secret.stands = false;
    if (held && heldFrom)
      t.secret.heldFrom = { ...t.secret.heldFrom, [item.id]: heldFrom };
    if (input.id)
      t.secret.deliveryIds = { ...t.secret.deliveryIds, [item.id]: input.id };
    // Rule 6: any message brings a settled thread back.
    t.thread.archived = false;
    if (t.busy) {
      saveItem(item);
      save(t);
      return 'queued';
    }
    db.saveItem(item);
    if (!held && startNext(t)) return 'started';
    // A fresh start took it without a turn.
    if (!queue(t).some((q) => q.id === item.id)) return 'started';
    // The tree is paused, or it waits for a person.
    saveItem(item);
    if (held) showStatus(t);
    save(t);
    return 'queued';
  };

  const waitingMessage = (t: Live, itemId: string) => {
    const item = queue(t).find(({ id }) => id === itemId);
    if (!item) throw new UserError('This message was already sent.', 409);
    return item;
  };
  /** Nothing waits any more, so whoever asked hears now how the turn ended. */
  const tellLate = (t: Live) => {
    if (!t.secret.untold || t.busy || waiting(t).length) return;
    t.secret.untold = false;
    tell(t, 'completed');
    db.saveThread(t.thread, t.secret);
  };

  /** A person takes a waiting message back. Gives it as it was. */
  const unqueue = (id: string, itemId: string) => {
    const t = get(id);
    const item = waitingMessage(t, itemId);
    const { from, held } = item.content;
    if (from.kind !== 'person' && from.kind !== 'schedule' && !held)
      throw new UserError(
        'Only your own messages and scheduled ones can be removed.',
        409
      );
    return takeBack(t, item, true);
  };
  /**
   * Whoever sent a message takes back the last one that still waits: a
   * thread its own, a program outside Agent Kit one from the same program.
   * Null when none waits. `still`: the thread will yet report to the sender.
   */
  const unsend = (id: string, by: Sender) => {
    const t = get(id);
    const mine = ({ content: { from } }: Message) =>
      by.kind === 'thread'
        ? from.kind === 'thread' && from.ref === by.ref
        : by.kind === 'outside' &&
          from.kind === 'outside' &&
          from.title === by.title;
    const item = queue(t).filter(mine).at(-1);
    if (!item) return null;
    const taken = takeBack(t, item, false);
    const still =
      queue(t).some(mine) ||
      (by.kind === 'thread' && t.secret.asker === by.ref);
    return { taken, still };
  };
  const clearHeldFrom = (t: Live, itemId: string) => {
    if (!t.secret.heldFrom || !(itemId in t.secret.heldFrom)) return;
    delete t.secret.heldFrom[itemId];
    if (!Object.keys(t.secret.heldFrom).length) delete t.secret.heldFrom;
  };
  const takeBack = (t: Live, item: Message, tell: boolean) => {
    const { from, held } = item.content;
    const before = structuredClone(item);
    // It stays as an empty item, because nothing tells an app of a missing one.
    Object.assign(item.content, { text: '', attachments: [] });
    item.state = 'cancelled';
    item.turn = t.turn;
    item.order = ++t.order;
    t.thread.queued--;
    clearHeldFrom(t, item.id);
    const deliveryId = takeDeliveryId(t, item.id);
    saveItem(item);
    if (held && t.thread.status === 'needs_you') showStatus(t);
    save(t, false);
    if (deliveryId) {
      try {
        deps.onQueuedRemoved?.(structuredClone(t.thread), item.id, deliveryId);
      } catch (error) {
        deps.log?.(
          `onQueuedRemoved failed for ${t.thread.id}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    if (tell && held && from.kind === 'thread')
      deps.onRemoved?.(structuredClone(t.thread), from.ref);
    tellLate(t);
    return before;
  };

  /** A person wants a waiting message to be next, or in the running turn. */
  const sendNow = async (
    id: string,
    itemId: string
  ): Promise<'started' | 'steered' | 'queued'> => {
    const t = get(id);
    const item = waitingMessage(t, itemId);
    const { content } = item;
    if (!t.thread.elastic && providers.isOff(t.thread.agent))
      throw new UserError(offText(t.thread.agent), 409);
    if (content.held) {
      delete content.held;
      clearHeldFrom(t, item.id);
      if (t.busy) {
        personIsHere(t);
        saveItem(item);
        save(t, false);
        return 'queued';
      }
    }
    const toFront = () => {
      item.order = (waiting(t)[0]?.order ?? QUEUE_ORDER) - 1;
      saveItem(item);
    };
    if (!t.busy && t.thread.member && busyMember(t.thread.member, t))
      throw new UserError(
        'The agent works on another topic. This message starts when that ends.',
        409
      );
    if (!t.busy && t.thread.member && deps.paused?.(t.thread.member))
      throw new UserError(
        'The agent is paused. Resume it, and this message starts first.',
        409
      );
    if (!t.busy) {
      toFront();
      t.thread.archived = false;
      if (t.thread.status === 'needs_you') showStatus(t);
      personIsHere(t);
      if (!t.busy && !startNext(t)) save(t);
      return t.busy ? 'started' : 'queued';
    }
    // The reply of a running turn belongs to whoever started it.
    if (content.from.kind !== 'person')
      throw new UserError(
        'Only your own message can go into a turn that runs.',
        409
      );
    const { session } = t;
    const refused = new UserError(
      'The agent cannot take it now. It still waits.',
      409
    );
    if (!session || t.stoppedBy) throw refused;
    personIsHere(t);
    // Not in the queue meanwhile: the turn may end, and it would be sent twice.
    t.steering.add(itemId);
    try {
      await session.send(toAgent(content.text, content.attachments), 'steer');
    } catch {
      t.steering.delete(itemId);
      if (live.get(id) !== t || t.busy || t.stoppedBy) throw refused;
      // The turn just ended.
      toFront();
      if (startNext(t)) return 'started';
      throw refused;
    }
    t.steering.delete(itemId);
    if (live.get(id) !== t) return 'steered';
    item.content.steered = true;
    item.state = 'done';
    item.turn = t.turn;
    item.order = ++t.order;
    t.thread.queued--;
    const deliveryId = takeDeliveryId(t, item.id);
    saveItem(item);
    save(t);
    if (deliveryId) {
      try {
        deps.onTurnStarted?.(
          structuredClone(t.thread),
          t.turn,
          item.id,
          deliveryId
        );
      } catch (error) {
        deps.log?.(
          `onTurnStarted failed for ${t.thread.id}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    tellLate(t);
    return 'steered';
  };

  const projectOf = (parent: string | null) => {
    const project = parent ? live.get(parent)?.thread.project : undefined;
    return project ? { project } : {};
  };

  const start = async (
    asked: StartThread,
    from: Sender = { kind: 'person' },
    parent: string | null = null,
    /** Its first message waits until a person lets it through. */
    held = false,
    heldFrom?: PermissionLevel
  ): Promise<Thread> => {
    const input: StartThread & {
      of?: Found;
      injectedContext?: SessionContextSnapshot;
    } = deps.forStart?.(asked) ?? asked;
    const of = input.of;
    const before =
      input.id && [...live.values()].find((t) => t.secret.call === input.id);
    if (before) return structuredClone(before.thread);

    const elasticMachine = input.elasticMachine
      ? deps.elastic?.get(input.elasticMachine)
      : null;
    if (input.elasticMachine && !elasticMachine)
      throw new UserError('Elastic machine not found.', 404);

    const VALID_AGENTS: readonly AgentKind[] = [
      'claude',
      'codex',
      'antigravity',
    ];
    if (elasticMachine) {
      if (!VALID_AGENTS.includes(input.agent)) {
        throw new UserError(`Unknown agent "${String(input.agent)}".`, 400);
      }
      if (
        elasticMachine.limits.allowedAgents?.length &&
        !elasticMachine.limits.allowedAgents.includes(input.agent)
      ) {
        throw new UserError(
          `${elasticMachine.name} does not allow ${nameOf(input.agent)}.`,
          403
        );
      }
    } else {
      if (!adapters.has(input.agent))
        throw new UserError(
          `${input.agent} is not available on ${deps.machine}.`
        );
      if (providers.isOff(input.agent) && !of)
        throw new UserError(offText(input.agent), 409);
    }
    // Before there is a thread: without its message it would be an empty one.
    if (input.message) checkMessage(input.message);
    const id = newId('t');
    let folder: string;
    if (elasticMachine) {
      folder =
        input.workspace?.kind === 'folder'
          ? input.workspace.path
          : input.folder || elasticMachine.defaultCwd || '/workspace';
    } else {
      folder = input.folder
        ? resolve(input.folder)
        : join(deps.home, 'folders', id);
      if (!input.folder) mkdirSync(folder, { recursive: true });
      else if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory())
        throw noFolder(folder, deps.machine);
    }
    const permission = elasticMachine
      ? (deps.elastic?.capPermission(
          elasticMachine.id,
          input.permission ?? 'ask'
        ) ??
        input.permission ??
        'ask')
      : (input.permission ?? 'ask');
    const now = Date.now();
    const t = register(
      {
        id,
        parent,
        title:
          input.title ||
          titleFrom(
            input.message?.text.trim() ||
              (attachments(input.message?.attachments)[0]?.name ?? '')
          ),
        instructions: input.instructions || null,
        agent: input.agent,
        model: input.model ?? null,
        effort: input.effort ?? null,
        ...(input.fast && { fast: true }),
        permission,
        folder,
        ownFolder: !input.folder && !elasticMachine,
        ...(elasticMachine && {
          elastic: {
            machineId: elasticMachine.id,
            machineName: elasticMachine.name,
            kind: elasticMachine.kind,
            state: 'sleeping' as const,
            cwd: folder,
            ...(input.workspace && { workspace: input.workspace }),
          },
        }),
        status: 'idle',
        statusReason: null,
        pinned: false,
        archived: false,
        unread: false,
        queued: 0,
        paused: false,
        startedAt: null,
        usage: null,
        limit: null,
        schedules: [],
        createdAt: now,
        updatedAt: now,
        seq: 0,
        ...(of
          ? {
              project: of.project.id,
              member: of.member.id,
              ...(input.channel && { channel: input.channel }),
              ...(input.channelReplyTo && {
                channelReplyTo: input.channelReplyTo,
              }),
            }
          : // A helper of a topic works for the same project, as no agent.
            projectOf(parent)),
      },
      {
        sessionId: null,
        commands: null,
        call: input.id,
        ...(input.title && {
          titledBy: from.kind === 'person' ? 'person' : 'agent',
        }),
      }
    );
    save(t);
    if (input.injectedContext) {
      db.setMeta(contextMetaKey(id), JSON.stringify(input.injectedContext));
    }
    if (of && input.instructions)
      addItem(
        t,
        { kind: 'notice', text: input.instructions, start: true },
        'done'
      );
    // Another topic of the same agent does not work beside it: this one waits.
    // The agents of a project share its folder on purpose: no news either.
    const project = t.thread.project;
    const others = t.thread.elastic
      ? []
      : workingIn(folder, [id, parent])
          .filter((o) => !t.thread.member || o.member !== t.thread.member)
          .filter((o) => !project || o.project !== project)
          .map((o) => `“${o.title}”`);
    if (others.length)
      addItem(
        t,
        {
          kind: 'notice',
          // It stays in the thread, so it says when it was so.
          text: `When this thread started, ${others.join(', ')} ${others.length > 1 ? 'were' : 'was'} also working in this folder.`,
        },
        'done'
      );
    if (input.message) await send(id, input.message, from, held, heldFrom);
    // A person or a program says little in the first line; agents name it.
    if (
      input.message &&
      !input.title &&
      (from.kind === 'person' || from.kind === 'outside')
    )
      void nameThread(t, input.message.text);
    return structuredClone(t.thread);
  };

  /** A small model writes a better title. Until then, and if it fails, the first words stay. */
  const nameThread = async (t: Live, text: string) => {
    const chosen = deps.titleModel?.();
    const words = text.trim();
    if (!chosen || words.length <= 40 || words.startsWith('/')) return;
    const write = adapters.get(chosen.agent)?.write;
    if (!write || providers.isOff(chosen.agent)) return;
    const before = t.thread.title;
    try {
      const answer = await within(
        write(
          titlePrompt(words),
          chosen.model,
          deps.setup(chosen.agent, t.thread.id)
        ),
        deps.titleMs ?? TITLE_MS,
        'It took too long.'
      );
      const line = answer
        .split('\n')
        .map((l) =>
          l
            .trim()
            .replace(/^["'“„«]+|["'”»]+$/g, '')
            .trim()
        )
        .find(Boolean);
      if (!line) throw new Error('The answer was empty.');
      // A person or an agent was faster.
      if (!live.has(t.thread.id) || t.secret.titledBy) return;
      if (t.thread.title !== before) return;
      t.thread.title = titleFrom(line, 80);
      t.secret.titledBy = 'agent';
      save(t, false);
    } catch (error) {
      deps.log?.(
        `No title by ${nameOf(chosen.agent)} for ${t.thread.id}: ${message(error)}`
      );
    }
  };

  /** The parent as somebody who does something to the thread. */
  const parentOf = (id: string): Sender | null => {
    const ref = parentRef(get(id));
    return ref ? { kind: 'thread', ref, title: '' } : null;
  };

  const stop = async (
    id: string,
    by: Sender,
    children = false
  ): Promise<boolean> => {
    const t = get(id);
    // As if the parent had stopped them, so that their reports do not wake it.
    const parent = { kind: 'thread', ref: deps.refOf(id), title: '' } as const;
    if (children) {
      for (const child of childrenOf(id))
        await stop(child.thread.id, parent, true);
      // The app stops those on other machines. They will not report either.
      t.secret.awaits = [];
    }
    if (!t.busy || t.stoppedBy) return false;
    t.stoppedBy = by;
    // Also known after a restart that comes before the agent reacts.
    t.secret.stopped = by;
    db.saveThread(t.thread, t.secret);
    // An agent that does not react is closed. Its conversation is kept.
    t.stopTimer = setTimeout(() => {
      closeSession(t);
      endTurn(t, 'interrupted');
    }, STOP_MS);
    if (t.thread.elastic) deps.elastic?.abortWake(id);
    await t.session?.interrupt();
    return true;
  };

  /**
   * Ends the agent's program, also what it runs in the background. The next
   * message starts it again with the same conversation.
   */
  const restartAgent = (id: string) => {
    const t = get(id);
    const { background } = t.thread;
    const by = { kind: 'person' } as const;
    t.restarting = true;
    try {
      if (t.busy) {
        t.stoppedBy = by;
        closeSession(t, true);
        endTurn(t, 'interrupted');
      } else {
        closeSession(t, true);
        if (background) tell(t, 'interrupted');
      }
    } finally {
      t.restarting = false;
    }
    addItem(
      t,
      {
        kind: 'notice',
        text: 'You restarted the agent. It starts again with your next message.',
      },
      'done'
    );
    save(t);
    return structuredClone(t.thread);
  };

  /** Ends all that runs in the background, and nothing else. */
  const endTasks = async (id: string): Promise<boolean> => {
    const t = get(id);
    const tasks = tasksOf(t);
    // One after the other may already have ended by itself.
    await Promise.allSettled(
      tasks.map((task) => t.session?.endTask?.(task.id))
    );
    return tasks.length > 0;
  };

  const answer = async (id: string, itemId: string, reply: RequestAnswer) => {
    const t = get(id);
    const open = t.requests.get(itemId);
    const content = open?.item.content;
    if (!open || (content?.kind !== 'approval' && content?.kind !== 'question'))
      throw new UserError('This request was already answered.', 409);
    if (reply?.kind !== content.kind)
      throw new UserError(`This request needs an answer to a ${content.kind}.`);
    t.requests.delete(itemId);
    content.answer = reply;
    open.item.state = 'done';
    saveItem(open.item);
    updateStatus(t);
    await t.session?.answer(open.requestId, reply);
  };

  /** The thread that started it got less. Something that runs goes on. */
  const lowerOne = async (t: Live, level: PermissionLevel) => {
    const { thread, session } = t;
    const isMore = () =>
      live.get(thread.id) === t &&
      less(level, thread.permissionNext ?? thread.permission);
    if (!isMore()) return;
    if (session) {
      const taken = await session
        .update({ permission: level })
        .catch(() => false);
      // Closed or changed meanwhile.
      if (!isMore()) return;
      if (taken && t.session === session) t.allowed = level;
      else if (t.busy) {
        thread.permissionNext = level;
        return save(t, false);
      } else if (t.session && !thread.tasks) closeSession(t);
      // Otherwise its next turn begins without this session.
    }
    thread.permission = level;
    delete thread.permissionNext;
    save(t, false);
  };
  const lower = async (id: string, level?: PermissionLevel) => {
    const t = get(id);
    if (level)
      await Promise.all(treeOf(t).map((each) => lowerOne(each, level)));
    return structuredClone(t.thread);
  };

  /** Raises a topic's permission to match its agent's updated setting. */
  const raiseOne = async (t: Live, requestedLevel: PermissionLevel) => {
    const { thread, session } = t;
    const level = thread.elastic
      ? (deps.elastic?.capPermission(
          thread.elastic.machineId,
          requestedLevel
        ) ?? requestedLevel)
      : requestedLevel;
    const isLess = () =>
      live.get(thread.id) === t &&
      less(thread.permissionNext ?? thread.permission, level);
    if (!isLess()) return;
    // A busy turn whose lowering was deferred still executes with t.allowed:
    // keep thread.permission honest about the running turn.
    if (t.busy && thread.permissionNext) {
      if (less(level, t.allowed)) {
        thread.permissionNext = level;
        save(t, false);
        return;
      }
      delete thread.permissionNext;
      if (less(thread.permission, level)) thread.permission = level;
      save(t, false);
      if (session && less(t.allowed, level)) {
        const taken = await session
          .update({ permission: level })
          .catch(() => false);
        if (
          live.get(thread.id) === t &&
          t.session === session &&
          thread.permission === level &&
          !thread.permissionNext
        ) {
          if (taken) t.allowed = level;
          else t.stale = true;
        }
      }
      return;
    }
    thread.permission = level;
    delete thread.permissionNext;
    save(t, false);
    if (session) {
      const taken = await session
        .update({ permission: level })
        .catch(() => false);
      if (
        live.get(thread.id) === t &&
        t.session === session &&
        thread.permission === level &&
        !thread.permissionNext
      ) {
        if (taken) t.allowed = level;
        else t.stale = true;
      }
    }
  };

  /** Serializes overlapping project permission updates so none read stale state. */
  let permSync: Promise<void> = Promise.resolve();

  /**
   * Brings topics in line when an agent's permission changes, and releases
   * held same-project messages whose sender is no longer below the receiver.
   */
  const syncPermission = (
    projectId: string,
    changed: { id: string; before: PermissionLevel; after: PermissionLevel }[]
  ): Promise<void> => {
    const run = async () => {
      const project = deps.project?.(projectId);
      if (!project) return;
      const levels = new Map(project.members.map((m) => [m.id, m.permission]));
      const changedMap = new Map(changed.map((c) => [c.id, c]));
      for (const { id: memberId, before, after } of changed) {
        const currentAfter = levels.get(memberId) ?? after;
        if (less(currentAfter, before)) {
          // Lowering caps all topics (including archived so reopening cannot regain access).
          const all = [...live.values()].filter(
            (t) => t.thread.member === memberId
          );
          await Promise.all(
            all.map((t) => {
              const current = t.thread.permissionNext ?? t.thread.permission;
              return less(currentAfter, current)
                ? lower(t.thread.id, currentAfter)
                : Promise.resolve();
            })
          );
        } else if (less(before, currentAfter)) {
          // Raising lifts open topics that were not manually restricted below `before`.
          const open = [...live.values()].filter(
            (t) => t.thread.member === memberId && !t.thread.archived
          );
          await Promise.all(
            open.map((t) => {
              const current = t.thread.permissionNext ?? t.thread.permission;
              return !less(current, before) && less(current, currentAfter)
                ? raiseOne(t, currentAfter)
                : Promise.resolve();
            })
          );
        }
      }
      // Re-read the latest project after awaiting session updates.
      const latest = deps.project?.(projectId);
      if (!latest) return;
      const latestLevels = new Map(
        latest.members.map((m) => [m.id, m.permission])
      );
      const ready = new Set<string>();
      const touched: Live[] = [];
      for (const t of live.values()) {
        const memberId = t.thread.member;
        if (!memberId || !latestLevels.has(memberId) || !t.thread.queued)
          continue;
        const receiverPerm = t.thread.permissionNext ?? t.thread.permission;
        const receiverMemberPerm = latestLevels.get(memberId)!;
        let released = false;
        let secretDirty = false;
        for (const item of queue(t)) {
          if (!item.content.held) continue;
          const { from } = item.content;
          if (from.kind !== 'thread' || !from.member) continue;
          const senderMemberPerm = latestLevels.get(from.member);
          if (!senderMemberPerm) continue;
          const senderChange = changedMap.get(from.member);
          if (!senderChange && !changedMap.has(memberId)) continue;
          const localSender = [...live.values()].find(
            (o) => deps.refOf(o.thread.id) === from.ref
          );
          const senderMemberObj = latest.members.find(
            (m) => m.id === from.member
          );
          const sentAt = t.secret.heldFrom?.[item.id];
          let senderPerm: PermissionLevel | null = null;
          if (
            !t.thread.elastic &&
            (localSender?.thread.elastic || senderMemberObj?.elasticMachine)
          ) {
            // Sandboxed elastic agents are permanently capped at `'ask'` toward host threads.
            senderPerm = 'ask';
          } else if (localSender) {
            senderPerm =
              localSender.thread.permissionNext ??
              localSender.thread.permission;
          } else if (sentAt) {
            if (
              senderChange &&
              less(senderChange.before, senderMemberPerm) &&
              !less(sentAt, senderChange.before)
            ) {
              senderPerm = senderMemberPerm;
            } else {
              senderPerm = sentAt;
            }
          }
          if (!senderPerm) continue;
          if (
            less(senderPerm, receiverPerm) ||
            less(senderPerm, receiverMemberPerm)
          ) {
            // Keep stored remote sender permission in sync when raised partway.
            if (!localSender && sentAt && less(sentAt, senderPerm)) {
              t.secret.heldFrom = {
                ...t.secret.heldFrom,
                [item.id]: senderPerm,
              };
              secretDirty = true;
            }
            continue;
          }
          delete item.content.held;
          clearHeldFrom(t, item.id);
          saveItem(item);
          released = true;
        }
        if (released) {
          touched.push(t);
          ready.add(memberId);
        } else if (secretDirty) {
          db.saveThread(t.thread, t.secret);
        }
      }
      for (const memberId of ready) startMember(memberId);
      for (const t of touched) {
        if (t.busy) continue;
        if (t.thread.status === 'needs_you') showStatus(t);
        save(t, false);
      }
    };
    const next = permSync.then(run, run);
    permSync = next.catch(() => {});
    return next;
  };

  const change = async (id: string, input: ThreadChange) => {
    const t = get(id);
    const { thread } = t;
    const before = thread.permission;
    const wasArchived = thread.archived;
    if (input.agent && input.agent !== thread.agent) changeAgent(t, input);
    const { compactAt: compactWindow, ...chosen } = pick(input);
    if (thread.elastic && chosen.permission) {
      chosen.permission =
        deps.elastic?.capPermission(
          thread.elastic.machineId,
          chosen.permission
        ) ?? chosen.permission;
    }
    if (compactWindow && !compacts(thread)) refuseWindow(thread);
    const changed = (Object.keys(chosen) as (keyof typeof chosen)[]).filter(
      (key) => chosen[key] !== thread[key]
    );
    if (input.archived === true && !wasArchived && t.busy)
      throw new UserError(
        `“${thread.title}” ${thread.status === 'needs_you' ? 'waits for an answer' : 'works now'}. Stop it first.`,
        409
      );
    // Before anything is stored, because it can be refused.
    if (changed.length && t.session) {
      const { instructions: _, ...rest } = Object.fromEntries(
        changed.map((key) => [key, chosen[key]])
      );
      if (Object.keys(rest).length) await changeSession(t, rest);
      t.stale = true;
      // It may be gone by now.
      get(id);
    }
    if (compactWindow !== undefined) compactAt(id, compactWindow, null);
    Object.assign(thread, chosen);
    if (chosen.permission) delete thread.permissionNext;
    if (input.title?.trim()) {
      thread.title = input.title.trim();
      t.secret.titledBy = 'person';
    }
    // Read now: what comes after it is new, for the "New" line of the app.
    if (input.unread === false && thread.unread) thread.readAt = Date.now();
    for (const key of ['pinned', 'archived', 'unread'] as const)
      if (typeof input[key] === 'boolean') thread[key] = input[key];
    if (thread.archived && !wasArchived) {
      thread.pinned = false;
      if (thread.ask) thread.ask = null;
      t.secret.settled = true;
      const { background } = thread;
      closeSession(t);
      deps.onSettled?.(id);
      if (background) tell(t, 'interrupted');
    }
    save(t, false);
    // Less counts at once for all that work for it. More is for this one only.
    const { permission } = chosen;
    if (permission && less(permission, before))
      await Promise.all(
        childrenOf(id).map((child) => lower(child.thread.id, permission))
      );
    return structuredClone(thread);
  };

  /**
   * Another agent goes on with the thread from its next message. Each agent
   * keeps its own conversation, and gets what it missed.
   */
  const changeAgent = (t: Live, input: ThreadChange) => {
    const { thread, secret } = t;
    const before = thread.agent;
    const agent = input.agent!;
    const [was, next] = [nameOf(before), nameOf(agent)];
    if (thread.elastic) {
      const VALID_AGENTS: readonly AgentKind[] = [
        'claude',
        'codex',
        'antigravity',
      ];
      if (!VALID_AGENTS.includes(agent)) {
        throw new UserError(`Unknown agent "${String(agent)}".`, 400);
      }
      const em = deps.elastic?.get(thread.elastic.machineId);
      if (
        em?.limits.allowedAgents?.length &&
        !em.limits.allowedAgents.includes(agent)
      ) {
        throw new UserError(`${em.name} does not allow ${next}.`, 403);
      }
    } else {
      if (!adapters.has(agent))
        throw new UserError(
          `${next} is not available on ${deps.machine}.`,
          409
        );
      if (providers.isOff(agent)) throw new UserError(offText(agent), 409);
    }
    if (t.busy || t.requests.size)
      throw new UserError(
        `${was} works here now. Stop it first, then ${next} can go on.`,
        409
      );
    if (thread.background || thread.tasks?.length)
      throw new UserError(
        `${was} still runs something in the background. Wait for it, or choose Restart agent in the menu of the thread.`,
        409
      );
    closeSession(t);
    const sessions = (secret.sessions ??= {});
    // One that never had its turn here knows no more than before.
    if (!secret.handover && secret.sessionId)
      sessions[before] = { sessionId: secret.sessionId, order: t.order };
    const own = sessions[agent];
    const from = secret.handover?.from ?? before;
    // Back to where it was, with nothing new: as if it had never gone.
    secret.handover =
      own && own.order >= t.order
        ? null
        : { from, after: own ? own.order : null };
    secret.sessionId = own?.sessionId ?? null;
    delete sessions[agent];
    secret.commands = null;
    delete thread.setup;
    Object.assign(thread, {
      agent,
      model: input.model ?? null,
      effort: input.effort ?? null,
      fast: false,
      usage: null,
      limit: null,
    });
    thread.schedules = thread.schedules.filter((s) => !s.resume);
    t.stale = false;
  };

  const formatSender = (from: Sender): string => {
    switch (from.kind) {
      case 'person':
        return 'You';
      case 'thread':
        return from.agent || from.title;
      case 'outside':
        return from.title;
      case 'schedule':
        return from.by ? `Scheduled (${from.by})` : 'Scheduled';
      case 'restart':
        return 'Service restart';
      case 'report':
        return `Report from ${from.title}`;
    }
  };

  const MAX_CONTEXT_MESSAGES = 40;
  const MAX_CONTEXT_MESSAGE_CHARS = 8_000;

  const parseSnapshot = (raw: string): SessionContextSnapshot | undefined => {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return undefined;
      }
      const s = parsed as Partial<SessionContextSnapshot>;
      const validNotes =
        s.notes && typeof s.notes === 'object' && Array.isArray(s.notes.items)
          ? s.notes
          : undefined;
      return {
        capturedAt:
          typeof s.capturedAt === 'number' ? s.capturedAt : Date.now(),
        ...(typeof s.instructions === 'string' && {
          instructions: s.instructions,
        }),
        ...(s.project &&
          typeof s.project === 'object' && { project: s.project }),
        ...(s.channel &&
          typeof s.channel === 'object' && { channel: s.channel }),
        ...(s.role && typeof s.role === 'object' && { role: s.role }),
        ...(validNotes && { notes: validNotes }),
      };
    } catch {
      return undefined;
    }
  };

  const injectedOf = (t: Live): SessionInjectedContext | undefined => {
    const raw = db.getMeta(contextMetaKey(t.thread.id));
    const snapshot = raw ? parseSnapshot(raw) : undefined;
    const items = db.items(t.thread.id);
    let afterOrder = 0;
    for (const item of items) {
      if (item.content.kind === 'notice' && item.content.start) {
        afterOrder = item.order;
      }
    }
    const allMessages: SessionContextMessage[] = [];
    for (const item of items) {
      if (item.order <= afterOrder) continue;
      if (
        item.content.kind !== 'user' ||
        item.state === 'queued' ||
        item.state === 'cancelled'
      )
        continue;
      const rawText = item.content.text;
      const text =
        rawText.length > MAX_CONTEXT_MESSAGE_CHARS
          ? `${rawText.slice(0, MAX_CONTEXT_MESSAGE_CHARS)}… [truncated]`
          : rawText;
      allMessages.push({
        id: item.id,
        from: formatSender(item.content.from),
        text,
        at: item.createdAt,
        tokens: estimateTokens(rawText),
      });
    }
    const messages = allMessages.slice(-MAX_CONTEXT_MESSAGES);
    const instructions =
      snapshot?.instructions ?? t.thread.instructions ?? undefined;
    if (!snapshot && !instructions && messages.length === 0) return undefined;
    const totalTokens =
      estimateTokens(instructions ?? '') +
      allMessages.reduce((sum, m) => sum + m.tokens, 0);
    return {
      capturedAt: snapshot?.capturedAt ?? t.thread.createdAt,
      ...(instructions !== undefined && { instructions }),
      ...(snapshot?.project && { project: snapshot.project }),
      ...(snapshot?.channel && { channel: snapshot.channel }),
      ...(snapshot?.role && { role: snapshot.role }),
      ...(snapshot?.notes && { notes: snapshot.notes }),
      messages,
      totalTokens,
    };
  };

  /** What the context is made of now, where the agent says it; else used and limit. */
  const context = async (id: string): Promise<ContextDetail> => {
    const t = get(id);
    const usage = t.thread.usage ?? { used: 0, total: 0 };
    const injected = injectedOf(t);
    const detail = await t.session?.context?.().catch(() => null);
    if (!detail) return { ...usage, ...(injected && { injected }) };
    // What the conversation measures counts for the thread too.
    const { used, total } = detail;
    if (used !== usage.used || total !== usage.total) {
      t.thread.usage = { used, total };
      save(t, false);
    }
    return { ...detail, ...(injected && { injected }) };
  };

  const compacts = (thread: Thread) =>
    thread.agent === 'claude' || thread.agent === 'fake';
  const refuseWindow = (thread: Thread): never => {
    throw new UserError(
      `${nameOf(thread.agent)} does not take a window to compact at.`,
      409
    );
  };

  /**
   * Where Claude compacts this thread, from the next start of its session.
   * An agent's change is a line in the thread, with who made it.
   */
  const compactAt = (
    id: string,
    value: number | null,
    /** A person: null. The thread's own agent: true. */
    by: string | true | null
  ) => {
    const t = get(id);
    const { thread } = t;
    if ((thread.compactAt ?? null) === value) return structuredClone(thread);
    if (!compacts(thread)) refuseWindow(thread);
    if (value === null) delete thread.compactAt;
    else thread.compactAt = value;
    if (t.session) t.stale = true;
    if (by !== null)
      addItem(
        t,
        {
          kind: 'notice',
          text: `Auto-compact at ${value === null ? 'the provider’s setting' : `${tokensText(value)} tokens`}, from the next start of the session. Changed by ${by === true ? nameOf(thread.agent) : `“${by}”`}.`,
        },
        'done'
      );
    save(t, false);
    return structuredClone(thread);
  };

  /**
   * An agent renames or pins a thread. `by`: the title of another thread or
   * program, null for its own agent. A title that a person gave stays.
   */
  const organize = (
    id: string,
    input: { title?: string; pinned?: boolean },
    by: string | null
  ) => {
    const t = get(id);
    const { thread, secret } = t;
    const who = by === null ? nameOf(thread.agent) : `“${by}”`;
    if (input.title !== undefined && !input.title.trim())
      throw new UserError('The title is empty.');
    const title = input.title && titleFrom(input.title, 80);
    if (title && title !== thread.title) {
      if (secret.titledBy === 'person')
        throw new UserError(
          'A person named this thread. Ask them to rename it.',
          409
        );
      const before = thread.title;
      thread.title = title;
      secret.titledBy = 'agent';
      addItem(
        t,
        { kind: 'notice', text: `Renamed by ${who}. It was “${before}”.` },
        'done'
      );
    }
    if (input.pinned !== undefined && input.pinned !== thread.pinned) {
      thread.pinned = input.pinned;
      addItem(
        t,
        {
          kind: 'notice',
          text: `${input.pinned ? 'Pinned' : 'Unpinned'} by ${who}`,
        },
        'done'
      );
    }
    // No activity: the list keeps its order, and nobody is told.
    save(t, false);
    return structuredClone(thread);
  };

  /** For an agent, which must not end work by this. */
  const settle = async (id: string) => {
    const { thread, busy } = get(id);
    const why =
      thread.status === 'needs_you'
        ? 'waits for a person.'
        : busy
          ? 'is working. If nobody needs its work, stop it first with thread_stop.'
          : thread.background
            ? 'still runs something in the background.'
            : null;
    if (why) throw new UserError(`"${thread.title}" ${why}`, 409);
    return change(id, { archived: true });
  };

  const remove = async (id: string) => {
    const t = get(id);
    const wasBusy = t.busy;
    const queuedDeliveries = Object.entries(t.secret.deliveryIds ?? {});
    const unfinished = t.busy || t.thread.background || t.quietTimer;
    t.thread.background = false;
    if (unfinished) tell(t, 'interrupted');
    live.delete(id);
    if (t.stopTimer) clearTimeout(t.stopTimer);
    if (t.quietTimer) clearTimeout(t.quietTimer);
    for (const { timer } of t.texts.values()) if (timer) clearTimeout(timer);
    if (t.thread.elastic) deps.elastic?.abortWake(id);
    closeSession(t);
    if (wasBusy) {
      try {
        deps.onTurnEnded?.(structuredClone(t.thread), t.turn, 'interrupted');
      } catch (error) {
        deps.log?.(
          `onTurnEnded failed for ${t.thread.id}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    for (const [itemId, deliveryId] of queuedDeliveries) {
      try {
        deps.onQueuedRemoved?.(structuredClone(t.thread), itemId, deliveryId);
      } catch (error) {
        deps.log?.(
          `onQueuedRemoved failed for ${t.thread.id}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    deps.onSettled?.(id);
    reportWorking();
    const attached = db.items(id).flatMap((i) => files.idsIn(i.content));
    db.deleteMeta(contextMetaKey(id));
    db.deleteSessionBundle(id);
    publish({ type: 'thread_deleted', seq: db.deleteThread(id), id });
    await files.release(attached);
    // Removes a folder made for a thread only when nothing was left in it, and
    // no other thread works there.
    const { folder } = t.thread;
    const used = [...live.values()].some(({ thread }) =>
      `${thread.folder}/`.startsWith(`${folder}/`)
    );
    if (dirname(folder) === join(deps.home, 'folders') && !used)
      try {
        rmdirSync(folder);
      } catch {
        // Not empty: the files stay.
      }
  };

  // --- messages at set times

  /** Null when nobody knows when the limit ends. */
  const resume = (resetsAt: number | null): NewSchedule | null =>
    resetsAt === null
      ? null
      : {
          text: RESUME_TEXT,
          when: {
            kind: 'once',
            at:
              resetsAt > Date.now()
                ? resetsAt + RESUME_MS
                : Date.now() + RESUME_AGAIN_MS,
          },
          resume: true,
        };
  const addSchedule = (
    t: Live,
    input: (NewSchedule & Pick<Schedule, 'by'>) | null
  ) => {
    if (!input) return;
    const schedule: Schedule = {
      ...input,
      id: newId('s'),
      next: nextTime(input.when, Date.now()),
    };
    t.thread.schedules = [
      ...t.thread.schedules.filter((s) => !(s.resume && input.resume)),
      schedule,
    ].sort((a, b) => a.next - b.next);
    return schedule;
  };

  /** One message for each schedule that is due, however many times it missed. */
  const sendDue = () => {
    const now = Date.now();
    for (const t of live.values()) {
      if (t.thread.archived && !t.secret.settled) continue;
      const due = t.thread.schedules.filter((s) => s.next <= now);
      if (!due.length) continue;
      t.thread.schedules = t.thread.schedules
        .flatMap((s) =>
          s.next > now
            ? s
            : s.when.kind === 'once'
              ? []
              : { ...s, next: nextTime(s.when, now) }
        )
        .sort((a, b) => a.next - b.next);
      t.thread.archived = false;
      save(t, false);
      const waiting = db
        .itemsIn(t.thread.id, 'queued')
        .flatMap(({ content: c }) =>
          c.kind === 'user' && c.from.kind === 'schedule' ? c.from.id : []
        );
      for (const { id, text, by } of due)
        if (!waiting.includes(id))
          void send(
            t.thread.id,
            { text },
            { kind: 'schedule', id, ...(by !== undefined && { by }) }
          );
        // After a failure the queue stands still until something starts it.
        else startNext(t);
    }
  };
  const tick = setInterval(sendDue, deps.tickMs ?? 15_000);

  // Rule 4: an agent session with nothing to do is closed.
  const idleMs = deps.idleMs ?? 15 * 60_000;
  const sweep = setInterval(
    () => {
      for (const t of live.values())
        if (
          t.session &&
          !t.busy &&
          Date.now() - t.lastActive > idleMs &&
          !t.thread.tasks
        )
          closeSession(t);
    },
    Math.min(idleMs, 60_000)
  );
  sweep.unref();

  for (const { thread, secret } of db.loadThreads()) register(thread, secret);

  // Rule 5: no turn is run again after a restart. The thread is told instead.
  const interrupted: Live[] = [];
  /** Threads whose background work alone was ended. */
  const ended: Live[] = [];
  const recover = () => {
    for (const t of live.values()) {
      const { thread } = t;
      const open = db.itemsIn(thread.id, 'open');
      // It also needs a person when a message waits for one, and that stays.
      const inTurn =
        thread.status === 'working' ||
        (thread.status === 'needs_you' && !thread.paused && open.length > 0);
      if (!inTurn && !thread.background) continue;
      // Only what ran in the background: no turn was interrupted.
      if (!inTurn) {
        const what = t.before?.map(
          ({ kind, title }) =>
            `${kind === 'helper' ? 'the helper' : 'the background command'} “${title}”`
        );
        thread.background = false;
        thread.status = 'idle';
        thread.statusReason = null;
        addItem(
          t,
          {
            kind: 'notice',
            text: what?.length
              ? `The restart ended ${listed(what)}.`
              : 'The restart ended what ran in the background.',
          },
          'done'
        );
        t.secret.ended = t.before?.map(({ title }) => title) ?? [];
        save(t);
        ended.push(t);
        continue;
      }
      t.stoppedBy = t.secret.stopped ?? null;
      const outcome = t.stoppedBy ? 'interrupted' : 'failed';
      thread.startedAt = null;
      for (const item of open) {
        if (item.content.kind === 'turn') {
          closeTurn(item, outcome, thread.updatedAt);
          continue;
        }
        const isText =
          item.content.kind === 'text' || item.content.kind === 'reasoning';
        item.state = isText ? 'done' : 'cancelled';
        saveItem(item);
      }
      if (t.stoppedBy) {
        thread.background = false;
        thread.status = 'idle';
        thread.statusReason = null;
        save(t);
      } else fail(t, RESTARTED);
      interrupted.push(t);
    }
  };

  /**
   * One message for each thread that has to know what the restart interrupted:
   * itself, threads that work for it, or both. A thread that goes on by itself
   * is not reported, because it reports when it stops.
   */
  const afterRestart = async () => {
    for (const t of ended.splice(0)) tell(t, 'interrupted');
    const all = interrupted.splice(0);
    const failed = all.filter((t) => !t.stoppedBy);
    for (const t of all) if (t.stoppedBy) tell(t, 'interrupted');
    const hearers = new Set(failed.map(listenerHere));
    const lists = new Map<Live, Live[]>();
    for (const t of failed) {
      const to = listenerHere(t);
      const ref = listener(t);
      const nobody = !to && (!ref || ref.startsWith(deps.refOf('')));
      if (hearers.has(t) || nobody) {
        // Once. If that was interrupted too, it waits for a person.
        if (!t.secret.resumed) lists.set(t, lists.get(t) ?? []);
      } else if (to) lists.set(to, [...(lists.get(to) ?? []), t]);
      else tell(t, 'failed');
    }
    for (const [to, others] of lists) {
      const own = failed.includes(to);
      if (!own && others.length === 1) {
        tell(others[0]!, 'failed');
        continue;
      }
      const text = restartText(
        own,
        others.map((o) => ({
          title: o.thread.title,
          ref: deps.refOf(o.thread.id),
        }))
      );
      const from = { kind: 'restart' as const, own, others: others.length };
      const how = await send(to.thread.id, { text }, from);
      // It waits for a person, so whoever it works for has to know.
      if (own && how === 'queued') tell(to, 'failed');
    }
    // Topics that waited for another one when the service stopped.
    const members = new Set(
      [...live.values()].flatMap((t) => t.thread.member ?? [])
    );
    for (const member of members) startMember(member);
  };

  /** Who wrote the first message. */
  const startedBy = (id: string): Sender | null => {
    const [first] = db
      .items(id, 0)
      .filter((item) => item.content.kind === 'user')
      .sort((a, b) => a.createdAt - b.createdAt);
    return first?.content.kind === 'user' ? first.content.from : null;
  };

  /** Whether every message of the running turn came from a person. */
  const askedByPerson = (id: string) => {
    const t = get(id);
    if (!t.busy) return false;
    const messages = db
      .items(id, 0)
      .filter(
        (item) =>
          item.content.kind === 'user' &&
          item.turn === t.turn &&
          item.state === 'done'
      );
    return (
      messages.length > 0 &&
      messages.every(
        (item) =>
          item.content.kind === 'user' && item.content.from.kind === 'person'
      )
    );
  };
  /** A line in the thread that the app writes about what its agent did. */
  const note = (id: string, did: string) => {
    const t = get(id);
    addItem(
      t,
      { kind: 'notice', text: `${nameOf(t.thread.agent)} ${did}` },
      'done'
    );
  };

  /** An agent of a project writes to the person. A second one replaces the first. */
  const askOwner = (
    id: string,
    input: { text: string; answers?: string[]; wanted: boolean }
  ) => {
    const t = get(id);
    // The call of the tool, for the card in the thread.
    const call = db
      .itemsIn(id, 'open')
      .findLast(
        (i) =>
          i.content.kind === 'tool' &&
          ASK_OWNER.test(i.content.name) &&
          (i.content.input as { text?: string } | null)?.text?.trim() ===
            input.text
      );
    t.thread.ask = {
      text: input.text,
      ...(input.answers?.length && { answers: input.answers }),
      wanted: input.wanted,
      at: Date.now(),
      ...(call && { item: call.id }),
    };
    t.thread.unread = true;
    save(t);
    return structuredClone(t.thread);
  };
  /** The person has read what was only told. */
  const clearAsk = (id: string) => {
    const t = get(id);
    if (t.thread.ask) {
      t.thread.ask = null;
      save(t, false);
    }
    return structuredClone(t.thread);
  };

  return {
    askedByPerson,
    askOwner,
    clearAsk,
    note,
    unsend,
    /** A line in the thread from the service itself. */
    notice: (id: string, text: string) =>
      void addItem(get(id), { kind: 'notice', text }, 'done'),
    /** Call once, before anyone can connect. */
    recover,
    start,
    send,
    unqueue,
    sendNow,
    stop,
    restartAgent,
    endTasks,
    parentOf,
    answer,
    change,
    lower,
    settle,
    organize,
    context,
    compactAt,
    remove,
    awaits,
    /** A machine has another name: the threads here find their own and others' by it. */
    renameRefs(before: string, after: string) {
      const move = (ref: string | null | undefined) =>
        ref?.toLowerCase().startsWith(`${before.toLowerCase()}/`)
          ? `${after}/${ref.slice(before.length + 1)}`
          : ref;
      for (const t of live.values()) {
        const parent = t.thread.parent?.includes('/')
          ? move(t.thread.parent)!
          : t.thread.parent;
        const asker = move(t.secret.asker);
        const awaited = t.secret.awaits?.map((r) => move(r)!);
        if (
          parent === t.thread.parent &&
          asker === t.secret.asker &&
          JSON.stringify(awaited) === JSON.stringify(t.secret.awaits)
        )
          continue;
        t.thread.parent = parent;
        t.secret.asker = asker;
        t.secret.awaits = awaited;
        db.saveThread(t.thread, t.secret);
      }
    },
    workingIn,
    schedule: (id: string, input: NewSchedule) => {
      const t = get(id);
      // The time after a limit is known here, and not chosen.
      const wanted = input.resume
        ? resume(t.thread.limit?.resetsAt ?? null)
        : checkSchedule(input);
      if (!wanted) throw new UserError('This thread has no limit to wait for.');
      addSchedule(t, wanted);
      save(t, false);
      return structuredClone(t.thread);
    },
    /** A schedule made through a tool, by the thread or program `by`. */
    scheduleBy: (id: string, input: NewSchedule, by: string) => {
      const t = get(id);
      const schedule = addSchedule(t, {
        ...checkSchedule({ ...input, resume: false }),
        by,
      })!;
      save(t, false);
      return structuredClone(schedule);
    },
    /** Only one made through a tool. Gives it. */
    unscheduleBy: (id: string, scheduleId: string) => {
      const t = get(id);
      const schedule = t.thread.schedules.find((s) => s.id === scheduleId);
      if (!schedule)
        throw new UserError(
          `"${t.thread.title}" has no schedule ${scheduleId}.`
        );
      if (schedule.by === undefined)
        throw new UserError(
          schedule.resume
            ? 'This one continues the thread after its limit: it is removed in the app.'
            : 'A person made this schedule: it is changed or removed in the app.'
        );
      t.thread.schedules = t.thread.schedules.filter((s) => s !== schedule);
      save(t, false);
      return structuredClone(schedule);
    },
    unschedule: (id: string, scheduleId: string) => {
      const t = get(id);
      t.thread.schedules = t.thread.schedules.filter(
        (s) => s.id !== scheduleId
      );
      save(t, false);
      return structuredClone(t.thread);
    },
    /** How many threads of an agent work, without this one. */
    working: (agent: AgentKind, except?: string) =>
      [...live.values()].filter(
        (t) => t.busy && t.thread.agent === agent && t.thread.id !== except
      ).length,
    /** The threads that have a program open. */
    programs: () =>
      [...live.values()].flatMap(({ thread, busy, session }) =>
        session
          ? { id: thread.id, agent: thread.agent, busy, pid: session.pid?.() }
          : []
      ),
    /** The next turn of each thread starts the agent's program again. */
    restart: (agent: AgentKind) => {
      for (const t of live.values())
        if (t.thread.agent === agent && !t.thread.elastic) t.stale = true;
    },
    /** The agent is on again: what was kept goes on. */
    release: (agent: AgentKind) => {
      const members = new Set<string>();
      for (const t of live.values()) {
        if (t.thread.agent !== agent) continue;
        if (t.thread.member) members.add(t.thread.member);
        if (!t.secret.held || t.busy) continue;
        t.secret.held = false;
        if (t.thread.member) save(t, false);
        else if (!startNext(t)) save(t, false);
      }
      for (const member of members) startMember(member);
    },
    /** Paused agents go on: the oldest waiting message of each starts. */
    goOn: (members: string[]) => {
      for (const member of members) startMember(member);
    },
    syncPermission,
    /** A person lets a paused tree go on. */
    continue: (id: string) => personIsHere(get(id)),
    startedBy,
    /** Whether a person lets a host thread do this much in a folder around it. Elastic threads never qualify. */
    isAllowedIn: (folder: string, level: PermissionLevel) =>
      [...live.values()].some(
        ({ thread }) =>
          !thread.parent &&
          !thread.elastic &&
          !less(thread.permission, level) &&
          isInside(folder, thread.folder) &&
          startedBy(thread.id)?.kind !== 'outside'
      ),
    /** The last thing the agent said in its latest turn. */
    lastReply: (id: string) => {
      const item = db.lastItem(id, 'text', get(id).turn);
      return item ? textOf(item).text.trim() : '';
    },
    turnOf: (id: string) => live.get(id)?.turn ?? 0,
    /** Lets go on what the last restart interrupted, or says it. Once. */
    afterRestart,
    list: () => [...live.values()].map((t) => structuredClone(t.thread)),
    get: (id: string) => structuredClone(get(id).thread),
    find: (id: string) => structuredClone(live.get(id)?.thread ?? null),
    commands: (id: string) => get(id).secret.commands as Command[] | null,
    mcpAppResource: async (
      threadId: string,
      itemId: string,
      requestedUri?: string
    ): Promise<McpAppResource> => {
      const t = get(threadId);
      const item = db.items(threadId, 0).find((each) => each.id === itemId);
      if (!item || item.content.kind !== 'tool' || !item.content.mcpApp)
        throw new UserError('That step has no interactive MCP app.', 404);
      const { mcpApp } = item.content;
      if (mcpApp.server === 'agent-kit')
        throw new UserError(
          'Internal Agent Kit tools cannot be bridged as MCP apps.',
          403
        );
      if (requestedUri !== undefined && !isUiUri(requestedUri))
        throw new UserError('MCP App resources must use the ui:// scheme.');
      if (!requestedUri && mcpApp.html) {
        return {
          uri: mcpApp.resourceUri,
          mimeType: 'text/html;profile=mcp-app',
          html: providers.hide(mcpApp.html),
          ...(mcpApp.csp && { csp: mcpApp.csp }),
        };
      }
      const session = t.session;
      if (!session)
        throw new UserError(
          'This session is not running. Continue the thread to load this interactive app.',
          409
        );
      if (!session.mcpAppReadResource)
        throw new UserError(
          'This agent does not support reading MCP App resources.',
          501
        );
      t.lastActive = Date.now();
      const res = await session.mcpAppReadResource(
        mcpApp.server,
        requestedUri ?? mcpApp.resourceUri
      );
      return { ...res, html: providers.hide(res.html) };
    },
    mcpAppBridge: async (
      threadId: string,
      itemId: string,
      req: McpAppBridgeRequest
    ): Promise<
      McpAppResource | { info: McpAppToolInfo | null } | McpAppToolResult
    > => {
      const t = get(threadId);
      const item = db.items(threadId, 0).find((each) => each.id === itemId);
      if (!item || item.content.kind !== 'tool' || !item.content.mcpApp)
        throw new UserError('That step has no interactive MCP app.', 404);
      const session = t.session;
      if (!session)
        throw new UserError(
          'This session is not running. Continue the thread to interact with this app.',
          409
        );
      const { server } = item.content.mcpApp;
      if (server === 'agent-kit')
        throw new UserError(
          'Internal Agent Kit tools cannot be bridged as MCP apps.',
          403
        );
      t.lastActive = Date.now();
      switch (req?.action) {
        case 'readResource': {
          if (!isUiUri(req.uri))
            throw new UserError('MCP App resources must use the ui:// scheme.');
          if (!session.mcpAppReadResource)
            throw new UserError(
              'This agent does not support reading MCP App resources.',
              501
            );
          const res = await session.mcpAppReadResource(server, req.uri);
          return { ...res, html: providers.hide(res.html) };
        }
        case 'getToolInfo': {
          const tool = typeof req.tool === 'string' ? req.tool.trim() : '';
          if (!tool) throw new UserError('A tool name is required.');
          if (!session.mcpAppGetToolInfo) return { info: null };
          return { info: await session.mcpAppGetToolInfo(server, tool) };
        }
        case 'callTool': {
          const tool = typeof req.tool === 'string' ? req.tool.trim() : '';
          if (!tool) throw new UserError('A tool name is required.');
          if (
            req.arguments !== undefined &&
            (typeof req.arguments !== 'object' ||
              req.arguments === null ||
              Array.isArray(req.arguments))
          )
            throw new UserError('Tool arguments must be a JSON object.');
          if (!session.mcpAppCallTool || !session.mcpAppGetToolInfo)
            throw new UserError(
              'This agent does not support interactive MCP App tool calls.',
              501
            );
          const info = await session.mcpAppGetToolInfo(server, tool);
          if (!info)
            throw new UserError(
              `Tool "${tool}" is not offered by MCP server "${server}".`,
              403
            );
          if (!info.callable)
            throw new UserError(
              `Tool "${tool}" is not allowed to be called from an interactive app.`,
              403
            );
          if (!info.readOnly)
            throw new UserError(
              `Tool "${tool}" is not read-only and cannot be called automatically from an interactive app.`,
              403
            );
          if (!t.session || t.session !== session)
            throw new UserError(
              'This session is not running. Continue the thread to interact with this app.',
              409
            );
          t.lastActive = Date.now();
          return providers.hide(
            await session.mcpAppCallTool(server, tool, req.arguments ?? {})
          );
        }
        default:
          throw new UserError('Unknown MCP App bridge action.');
      }
    },
    items: (id: string, after = 0) => {
      const t = get(id);
      for (const entry of t.texts.values()) flushText(entry);
      return db.items(id, after);
    },
    /** Stores text that is still streaming, so that a new client misses nothing. */
    flush: () => {
      for (const t of live.values())
        for (const entry of t.texts.values()) flushText(entry);
    },
    close: async () => {
      closed = true;
      clearInterval(sweep);
      clearInterval(tick);
      for (const t of live.values()) {
        if (t.stopTimer) clearTimeout(t.stopTimer);
        if (t.quietTimer) clearTimeout(t.quietTimer);
        for (const entry of t.texts.values()) flushText(entry);
        // When its turn ended, for `recover`.
        if (t.busy) save(t);
        const session = t.session;
        t.session = null;
        await session?.close().catch(() => {});
      }
      await Promise.allSettled(pendingSnapshots);
    },
  };
}

const NAMES: Partial<Record<AgentKind, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  fake: 'Fake',
};

const pick = (input: ThreadChange) => {
  const out: Omit<ThreadChange, 'withParent'> = {};
  if (input.model !== undefined) out.model = input.model;
  if (input.effort !== undefined) out.effort = input.effort;
  if (input.fast !== undefined) out.fast = Boolean(input.fast);
  if (input.permission !== undefined) out.permission = input.permission;
  if (input.instructions !== undefined)
    out.instructions = input.instructions || null;
  if (input.compactAt !== undefined) out.compactAt = input.compactAt;
  return out;
};
