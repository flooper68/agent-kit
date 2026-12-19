import {
  mentionedMembers,
  mergeReactions,
  mergeSeenBy,
  type Attachment,
  type Channel,
  type ChannelAuthor,
  type ChannelHistory,
  type ChannelMessage,
  type ChannelTopicRead,
  type ChannelTopicSummary,
  type Member,
  type Outcome,
  type PostChannelMessage,
  type Project,
  type ReactionOp,
  type SeenReceipt,
  type ServerEvent,
  type Thread,
  type ToggleReaction,
} from '@agent-kit/protocol';
import { less, newId, UserError } from './common.ts';
import type { Db } from './db.ts';
import type { Files } from './files.ts';
import type { Peers } from './peers.ts';
import { isPaused, type Projects } from './projects.ts';
import type { Threads } from './threads.ts';

// Shared Slack-style channel chat: linear messages, threads (`replyTo`),
// LWW emoji reactions synced across machines, and @mention multi-agent discussions.

const ID = /^[\w-]{1,64}$/;
const MAX_TEXT = 40_000;
const MAX_EMOJI = 32;
const MAX_BY = 80;
const MAX_THREAD_REF = 128;
const MAX_REACTIONS = 500;
const MAX_SYNC_BATCH = 500;
const MAX_TRANSCRIPT_MSG = 2_000;
const MAX_WOKEN_PAIRS = 2_000;
const MAX_ALONE_KEYS = 2_000;
const TRANSCRIPT_LIMIT = 50;
const MAX_SEEN_BY = 200;
const MAX_DATE_MS = 8.64e15;
const validTimestamp = (raw: unknown, fallback: number) =>
  typeof raw === 'number' &&
  Number.isFinite(raw) &&
  raw >= 0 &&
  raw <= MAX_DATE_MS
    ? Math.floor(raw)
    : fallback;
const PENDING_DELIVERIES_KEY = 'channel-pending-deliveries';
const ACTIVE_TURNS_KEY = 'channel-active-turns';

interface PendingDelivery {
  projectId: string;
  channelId: string;
  topicId: string;
  triggerId: string;
  memberId: string;
  memberName: string;
  messageIds: string[];
  held?: boolean;
}

interface ActiveChannelTurn {
  projectId: string;
  channelId: string;
  triggerId: string;
  memberId: string;
  memberName: string;
}

export { mentionedMembers, mergeReactions, mergeSeenBy };

const sameSeenBy = (a?: SeenReceipt[], b?: SeenReceipt[]) => {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  return left.every(
    (x, i) =>
      x.id === right[i]!.id &&
      x.name === right[i]!.name &&
      x.at === right[i]!.at
  );
};

const sameReactions = (a?: ReactionOp[], b?: ReactionOp[]) => {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  return left.every(
    (x, i) =>
      x.emoji === right[i]!.emoji &&
      x.by === right[i]!.by &&
      x.on === right[i]!.on &&
      x.at === right[i]!.at &&
      x.byName === right[i]!.byName
  );
};

/** Idempotently merges an incoming channel message with any existing local copy. */
export function mergeChannelMessage(
  existing: ChannelMessage | null,
  incoming: ChannelMessage
): { message: ChannelMessage; changed: boolean } {
  const normReactions = mergeReactions(existing?.reactions, incoming.reactions);
  const normSeenBy = mergeSeenBy(existing?.seenBy, incoming.seenBy);
  if (!existing) {
    const message: ChannelMessage = {
      ...incoming,
      ...(normReactions.length ? { reactions: normReactions } : {}),
      ...(normSeenBy.length ? { seenBy: normSeenBy } : {}),
    };
    if (!normReactions.length) delete message.reactions;
    if (!normSeenBy.length) delete message.seenBy;
    return { message, changed: true };
  }
  // Message body text is immutable once posted; reactions, seenBy, threadRef, attachments, and updatedAt converge.
  const threadRef = existing.threadRef ?? incoming.threadRef;
  const attachments = existing.attachments ?? incoming.attachments;
  const latestReactionAt = normReactions.reduce(
    (max, r) => Math.max(max, r.at),
    0
  );
  const latestSeenAt = normSeenBy.reduce((max, s) => Math.max(max, s.at), 0);
  const updatedAt = Math.max(
    existing.updatedAt,
    incoming.updatedAt,
    latestReactionAt,
    latestSeenAt
  );
  const changed =
    threadRef !== existing.threadRef ||
    (!existing.attachments && Boolean(attachments)) ||
    updatedAt !== existing.updatedAt ||
    !sameReactions(existing.reactions, normReactions) ||
    !sameSeenBy(existing.seenBy, normSeenBy);
  const message: ChannelMessage = {
    ...existing,
    updatedAt,
    ...(threadRef ? { threadRef } : {}),
    ...(attachments?.length ? { attachments } : {}),
    ...(normReactions.length ? { reactions: normReactions } : {}),
    ...(normSeenBy.length ? { seenBy: normSeenBy } : {}),
  };
  if (!normReactions.length) delete message.reactions;
  if (!normSeenBy.length) delete message.seenBy;
  return { message, changed };
}

const channelMembersOf = (project: Project, channel: Channel) => {
  if (!channel.members) return project.members;
  const allowed = new Set(channel.members);
  return project.members.filter((m) => allowed.has(m.id));
};

const checkId = (value: unknown, what: string) => {
  if (typeof value !== 'string' || !ID.test(value))
    throw new UserError(`${what} must be letters, digits, _ or -.`);
  return value;
};

const checkText = (value: unknown, allowEmpty = false) => {
  if (typeof value !== 'string')
    throw new UserError('The message text must be a string.');
  const trimmed = value.trim();
  if (!trimmed && !allowEmpty) throw new UserError('The message is empty.');
  if (trimmed.length > MAX_TEXT)
    throw new UserError(`A channel message can have ${MAX_TEXT} characters.`);
  return trimmed;
};

const checkThreadRef = (raw: unknown): string | undefined => {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, MAX_THREAD_REF);
};

const checkAuthor = (raw: unknown): ChannelAuthor => {
  if (!raw || typeof raw !== 'object') return { kind: 'person' };
  const a = raw as Record<string, unknown>;
  if (a.kind === 'member') {
    const id = checkId(a.id, 'The author member id');
    const name =
      typeof a.name === 'string' && a.name.trim()
        ? a.name.trim().slice(0, 100)
        : 'Agent';
    return { kind: 'member', id, name };
  }
  return { kind: 'person' };
};

const checkReactions = (raw: unknown): ReactionOp[] | undefined => {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new UserError('Reactions must be a list.');
  const out: ReactionOp[] = [];
  for (const entry of raw.slice(0, MAX_REACTIONS)) {
    if (!entry || typeof entry !== 'object') continue;
    const r = entry as Record<string, unknown>;
    const emoji = typeof r.emoji === 'string' ? r.emoji.trim() : '';
    const by = typeof r.by === 'string' ? r.by.trim() : '';
    if (!emoji || emoji.length > MAX_EMOJI || !by || by.length > MAX_BY)
      continue;
    if (typeof r.at !== 'number' || !Number.isFinite(r.at)) continue;
    const byName =
      typeof r.byName === 'string' && r.byName.trim()
        ? r.byName.trim().slice(0, 100)
        : undefined;
    out.push({
      emoji,
      by,
      ...(byName ? { byName } : {}),
      on: Boolean(r.on),
      at: r.at,
    });
  }
  return out.length ? mergeReactions(out) : undefined;
};

const checkSeenBy = (raw: unknown): SeenReceipt[] | undefined => {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new UserError('seenBy must be a list.');
  const out: SeenReceipt[] = [];
  for (const entry of raw.slice(0, MAX_SEEN_BY)) {
    if (!entry || typeof entry !== 'object') continue;
    const s = entry as Record<string, unknown>;
    const id = typeof s.id === 'string' && ID.test(s.id) ? s.id : '';
    if (!id) continue;
    if (typeof s.at !== 'number' || !Number.isFinite(s.at)) continue;
    const name =
      typeof s.name === 'string' && s.name.trim()
        ? s.name.trim().slice(0, 100)
        : 'Agent';
    out.push({ id, name, at: s.at });
  }
  return out.length ? mergeSeenBy(out) : undefined;
};

const MAX_ATTACHMENTS = 20;

const checkAttachmentsMeta = (raw: unknown): Attachment[] | undefined => {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new UserError('Attachments must be a list.');
  const out: Attachment[] = [];
  for (const entry of raw.slice(0, MAX_ATTACHMENTS)) {
    if (!entry || typeof entry !== 'object') continue;
    const a = entry as Record<string, unknown>;
    const id = typeof a.id === 'string' && ID.test(a.id) ? a.id : '';
    const name =
      typeof a.name === 'string' && a.name.trim()
        ? a.name.trim().slice(0, 200)
        : '';
    const mimeType =
      typeof a.mimeType === 'string' && a.mimeType.trim()
        ? a.mimeType.trim().slice(0, 120)
        : 'application/octet-stream';
    const size =
      typeof a.size === 'number' && Number.isFinite(a.size) && a.size >= 0
        ? Math.floor(a.size)
        : 0;
    if (!id || !name) continue;
    out.push({ id, name, mimeType, size });
  }
  return out.length ? out : undefined;
};

export type Channels = ReturnType<typeof createChannels>;

export function createChannels(deps: {
  db: Db;
  projects: Projects;
  threads: Threads;
  peers: Peers;
  files?: Files;
  machine: () => { name: string; formerNames?: string[] };
  refOf: (threadId: string) => string;
  publish: (event: ServerEvent) => void;
  maxTurnsAlone: () => number;
  log: (line: string) => void;
}) {
  const { db, projects, threads, peers, publish, log } = deps;

  /** Agent turns fired per topic (`channelId:topicId`) since a person last posted. */
  const aloneTurns = new Map<string, number>();
  const setAlone = (key: string, value: number) => {
    aloneTurns.delete(key);
    aloneTurns.set(key, value);
    if (aloneTurns.size > MAX_ALONE_KEYS) {
      const oldest = aloneTurns.keys().next().value;
      if (oldest) aloneTurns.delete(oldest);
    }
  };
  /** Tracks turns where an agent explicitly called `channel_post` so we never double-post on turn end. */
  const postedTurns = new Set<string>();
  /** Deduplicates `(messageId:memberId)` wakes across duplicate posts and peer relays. */
  const wokenPairs = new Set<string>();
  const loadMap = <T>(metaKey: string): Map<string, T> => {
    try {
      const raw = db.getMeta(metaKey);
      if (!raw) return new Map();
      const parsed = JSON.parse(raw) as Record<string, T>;
      if (!parsed || typeof parsed !== 'object') return new Map();
      return new Map(Object.entries(parsed));
    } catch {
      return new Map();
    }
  };
  const saveMap = <T>(metaKey: string, map: Map<string, T>) => {
    if (!map.size) db.deleteMeta(metaKey);
    else db.setMeta(metaKey, JSON.stringify(Object.fromEntries(map)));
  };
  /** Queued wake metadata keyed by delivery id (persisted across restarts) so `seenBy` and `👀` apply only when the turn starts. */
  const pendingDeliveries = loadMap<PendingDelivery>(PENDING_DELIVERIES_KEY);
  /** In-flight non-held queued message ids per `(memberId:topicId)` to avoid repeating lines in back-to-back wakes. */
  const inFlight = new Map<string, Set<string>>();
  /** Active channel turns (`threadId:turn`) persisted so restarts never leave `👀` stuck. */
  const activeTurns = loadMap<ActiveChannelTurn>(ACTIVE_TURNS_KEY);

  const inFlightKey = (memberId: string, topicId: string) =>
    `${memberId}:${topicId}`;
  const addInFlight = (memberId: string, topicId: string, ids: string[]) => {
    const key = inFlightKey(memberId, topicId);
    let set = inFlight.get(key);
    if (!set) {
      set = new Set();
      inFlight.set(key, set);
    }
    for (const id of ids) set.add(id);
  };
  const dropInFlight = (memberId: string, topicId: string, ids: string[]) => {
    const key = inFlightKey(memberId, topicId);
    const set = inFlight.get(key);
    if (!set) return;
    for (const id of ids) set.delete(id);
    if (!set.size) inFlight.delete(key);
  };
  // Rehydrate inFlight from persisted non-held pending deliveries on boot.
  for (const pending of pendingDeliveries.values()) {
    if (!pending.held)
      addInFlight(pending.memberId, pending.topicId, pending.messageIds);
  }

  const rememberWoken = (messageId: string, memberId: string) => {
    const key = `${messageId}:${memberId}`;
    if (wokenPairs.has(key)) return false;
    wokenPairs.add(key);
    if (wokenPairs.size > MAX_WOKEN_PAIRS) {
      const oldest = wokenPairs.values().next().value;
      if (oldest) wokenPairs.delete(oldest);
    }
    return true;
  };

  const isHere = (name: string) => {
    const m = deps.machine();
    return [m.name, ...(m.formerNames ?? [])].some(
      (n) => n.toLowerCase() === name.toLowerCase()
    );
  };

  const findProjectAndChannel = (
    projectId: string | undefined,
    channelId: string
  ): { project: Project; channel: Channel } | null => {
    const list = projectId
      ? (() => {
          const p = projects.get(projectId);
          return p ? [p] : [];
        })()
      : projects.list();
    for (const project of list) {
      const channel = project.channels?.find((c) => c.id === channelId);
      if (channel) return { project, channel };
    }
    return null;
  };

  const saveAndBroadcast = (message: ChannelMessage) => {
    const seq = db.saveChannelMessage(message);
    publish({
      type: 'channel_message',
      seq,
      message: structuredClone(message),
    });
    return message;
  };

  const formatAuthor = (author: ChannelAuthor) =>
    author.kind === 'person' ? 'You' : author.name;

  const formatLine = (m: ChannelMessage) => {
    const clipped =
      m.text.length > MAX_TRANSCRIPT_MSG
        ? `${m.text.slice(0, MAX_TRANSCRIPT_MSG)}…`
        : m.text;
    const filesNote = m.attachments?.length
      ? ` [attachments: ${m.attachments.map((a) => a.name).join(', ')}]`
      : '';
    return `[${m.id}] ${formatAuthor(m.author)}: ${clipped}${filesNote}`;
  };

  /** Messages belonging to a channel topic (root + replies), oldest first. */
  const topicScope = (
    channelId: string,
    topicId: string,
    limit = TRANSCRIPT_LIMIT
  ): { messages: ChannelMessage[]; omitted: number } => {
    const all = db.channelMessages(channelId);
    const root = all.find((m) => m.id === topicId);
    const replies = all.filter((m) => m.replyTo === topicId);
    const maxReplies = Math.max(0, limit - (root ? 1 : 0));
    const omitted = Math.max(0, replies.length - maxReplies);
    const keptReplies = omitted > 0 ? replies.slice(-maxReplies) : replies;
    return {
      messages: [...(root ? [root] : []), ...keptReplies],
      omitted,
    };
  };

  /** Builds a concise readable transcript of a channel or topic for inspection. */
  const transcript = (
    channelId: string,
    replyTo?: string,
    limit = TRANSCRIPT_LIMIT
  ): string => {
    if (replyTo) {
      return topicScope(channelId, replyTo, limit)
        .messages.map(formatLine)
        .join('\n');
    }
    const all = db.channelMessages(channelId);
    return all
      .filter((m) => !m.replyTo)
      .slice(-limit)
      .map(formatLine)
      .join('\n');
  };

  const buildWakeMessages = (
    channelId: string,
    topicId: string,
    member: Member,
    trigger: ChannelMessage,
    isFirstWake: boolean
  ): { messages: ChannelMessage[]; omitted: number } => {
    const { messages: scope, omitted } = topicScope(channelId, topicId);
    if (isFirstWake) {
      return { messages: scope, omitted };
    }
    const pendingSet = inFlight.get(inFlightKey(member.id, topicId));
    const unseen = scope.filter((m) => {
      if (m.author.kind === 'member' && m.author.id === member.id) return false;
      if (m.seenBy?.some((s) => s.id === member.id)) return false;
      if (pendingSet?.has(m.id)) return false;
      return true;
    });
    if (
      !unseen.some((m) => m.id === trigger.id) &&
      !(trigger.author.kind === 'member' && trigger.author.id === member.id)
    ) {
      unseen.push(trigger);
    }
    return { messages: unseen, omitted: 0 };
  };

  const buildWakePrompt = (
    channel: Channel,
    topicId: string,
    trigger: ChannelMessage,
    messages: ChannelMessage[],
    omitted: number,
    isFirstWake: boolean
  ) => {
    const body = messages.map(formatLine).join('\n');
    const by = formatAuthor(trigger.author);
    const omittedLine =
      omitted > 0
        ? `(${omitted} earlier ${omitted === 1 ? 'reply' : 'replies'} omitted — use topic_read if you need the full topic.)\n`
        : '';
    if (isFirstWake) {
      return [
        `Topic in #${channel.name} (topic ${topicId}) — ${by} wrote. Reply concisely; your final reply will be posted to this topic automatically (or use channel_post / channel_react with message IDs like ${trigger.id}). You may @mention another project agent by name to bring them into the topic.`,
        '',
        `${omittedLine}${body}`,
      ].join('\n');
    }
    return [
      `New ${messages.length === 1 ? 'message' : 'messages'} in #${channel.name} (topic ${topicId}):`,
      '',
      body,
    ].join('\n');
  };

  const topicTitle = (channel: Channel, topicId: string, fallback: string) => {
    const root = db.channelMessage(topicId);
    const raw = (root?.text ?? fallback).replace(/\s+/g, ' ').trim();
    const snippet = raw.length > 50 ? `${raw.slice(0, 49)}…` : raw;
    return snippet ? `#${channel.name}: ${snippet}` : `#${channel.name} topic`;
  };

  const findReusableChannelThread = (
    memberId: string,
    channelId: string,
    topicId: string
  ): Thread | undefined =>
    threads
      .list()
      .filter(
        (t) =>
          t.member === memberId &&
          t.channel === channelId &&
          t.channelReplyTo === topicId &&
          !t.archived
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];

  const markSeen = (
    messageIds: string[],
    memberId: string,
    memberName: string
  ) => {
    const at = Date.now();
    for (const msgId of messageIds) {
      const existing = db.channelMessage(msgId);
      if (!existing) continue;
      if (existing.author.kind === 'member' && existing.author.id === memberId)
        continue;
      if (existing.seenBy?.some((s) => s.id === memberId)) continue;
      const merged = mergeSeenBy(existing.seenBy, [
        { id: memberId, name: memberName, at },
      ]);
      const updated: ChannelMessage = {
        ...existing,
        updatedAt: Math.max(existing.updatedAt, at),
        seenBy: merged,
      };
      saveAndBroadcast(updated);
    }
  };

  const setAgentReaction = (
    messageId: string,
    memberId: string,
    memberName: string,
    emoji: '👀' | '👍',
    on: boolean
  ) => {
    const existing = db.channelMessage(messageId);
    if (!existing) return;
    const current = existing.reactions?.find(
      (r) => r.emoji === emoji && r.by === memberId
    );
    if (Boolean(current?.on) === on) return;
    try {
      react(messageId, { emoji, by: memberId, byName: memberName, on });
    } catch {
      // Ignore if message was removed concurrently.
    }
  };

  const wakeLocalMember = (
    project: Project,
    channel: Channel,
    member: Member,
    trigger: ChannelMessage
  ) => {
    if (isPaused(project, member)) return false;
    const topicId = trigger.replyTo ?? trigger.id;
    const existing = findReusableChannelThread(member.id, channel.id, topicId);
    const authorId =
      trigger.author.kind === 'member' ? trigger.author.id : undefined;
    const authorMember = authorId
      ? project.members.find((m) => m.id === authorId)
      : undefined;
    // Enforce the same permission boundary as `agent_send`: a lower-permission
    // agent (or a sandboxed elastic agent mentioning a host agent) holds the turn
    // for human approval.
    const effectiveAuthorPerm =
      authorMember?.elasticMachine && !member.elasticMachine
        ? ('ask' as const)
        : authorMember?.permission;
    const held = Boolean(
      effectiveAuthorPerm && less(effectiveAuthorPerm, member.permission)
    );
    const heldFrom = effectiveAuthorPerm;
    // A thread that only has a held queued message (0 started turns) still needs first-wake framing.
    const isFirstWake = !existing || db.position(existing.id).turn === 0;
    const { messages: toDeliver, omitted } = buildWakeMessages(
      channel.id,
      topicId,
      member,
      trigger,
      isFirstWake
    );
    const prompt = buildWakePrompt(
      channel,
      topicId,
      trigger,
      toDeliver,
      omitted,
      isFirstWake
    );
    const deliveryId = newId('cw', 12);
    const messageIds = toDeliver.map((m) => m.id);
    pendingDeliveries.set(deliveryId, {
      projectId: project.id,
      channelId: channel.id,
      topicId,
      triggerId: trigger.id,
      memberId: member.id,
      memberName: member.name,
      messageIds,
      ...(held ? { held: true } : {}),
    });
    saveMap(PENDING_DELIVERIES_KEY, pendingDeliveries);
    if (!held) addInFlight(member.id, topicId, messageIds);
    const sender =
      trigger.author.kind === 'person'
        ? ({ kind: 'person' } as const)
        : ({
            kind: 'thread',
            ref: trigger.threadRef ?? `${deps.machine().name}/channel`,
            title: `#${channel.name}`,
            agent: trigger.author.name,
            member: trigger.author.id,
            noReport: true,
          } as const);
    const cleanupPending = () => {
      const removed = pendingDeliveries.get(deliveryId);
      if (removed) {
        pendingDeliveries.delete(deliveryId);
        saveMap(PENDING_DELIVERIES_KEY, pendingDeliveries);
        if (!removed.held) dropInFlight(member.id, topicId, messageIds);
      }
    };
    // Collect any locally available attachment file IDs from messages delivered in this wake.
    const wakeAttachments: string[] = [];
    if (deps.files) {
      const seenAtt = new Set<string>();
      for (const m of toDeliver) {
        for (const att of m.attachments ?? []) {
          if (!seenAtt.has(att.id) && deps.files.find(att.id)) {
            seenAtt.add(att.id);
            wakeAttachments.push(att.id);
          }
        }
      }
    }
    const wakeMessage = {
      text: prompt,
      id: deliveryId,
      ...(wakeAttachments.length ? { attachments: wakeAttachments } : {}),
    };
    try {
      const pending = existing
        ? threads.send(existing.id, wakeMessage, sender, held, heldFrom)
        : threads.start(
            {
              agent: member.agent,
              member: member.id,
              channel: channel.id,
              channelReplyTo: topicId,
              title: topicTitle(channel, topicId, trigger.text),
              message: wakeMessage,
            },
            sender,
            null,
            held,
            heldFrom
          );
      void Promise.resolve(pending).catch((error) => {
        cleanupPending();
        log(
          `channel wake failed for ${member.name}: ${error instanceof Error ? error.message : String(error)}`
        );
      });
      return true;
    } catch (error) {
      cleanupPending();
      log(
        `channel wake failed for ${member.name}: ${error instanceof Error ? error.message : String(error)}`
      );
      return false;
    }
  };

  const wakeMembers = (
    project: Project,
    channel: Channel,
    trigger: ChannelMessage,
    members: Member[],
    allowPeerRelay: boolean
  ): string[] => {
    const topicId = trigger.replyTo ?? trigger.id;
    const rootKey = `${channel.id}:${topicId}`;
    if (trigger.author.kind === 'person') {
      setAlone(rootKey, 0);
    }
    const maxAlone = deps.maxTurnsAlone();
    const woken: string[] = [];
    for (const member of members) {
      if (trigger.author.kind === 'member' && trigger.author.id === member.id)
        continue;
      if (trigger.author.kind === 'member' && maxAlone > 0) {
        const used = aloneTurns.get(rootKey) ?? 0;
        if (used >= maxAlone) break;
      }
      if (isHere(member.machine)) {
        if (isPaused(project, member)) continue;
        if (!rememberWoken(trigger.id, member.id)) continue;
        if (wakeLocalMember(project, channel, member, trigger)) {
          if (trigger.author.kind === 'member' && maxAlone > 0) {
            setAlone(rootKey, (aloneTurns.get(rootKey) ?? 0) + 1);
          }
          woken.push(member.id);
        }
      } else if (allowPeerRelay) {
        // Push the message to the directly peered machine hosting that agent.
        const peerName = peers
          .list()
          .find((p) => p.toLowerCase() === member.machine.toLowerCase());
        if (peerName && rememberWoken(trigger.id, member.id)) {
          if (trigger.author.kind === 'member' && maxAlone > 0) {
            setAlone(rootKey, (aloneTurns.get(rootKey) ?? 0) + 1);
          }
          void peers
            .sendChannelMessage(peerName, {
              channelId: channel.id,
              id: trigger.id,
              projectId: project.id,
              text: trigger.text,
              ...(trigger.replyTo ? { replyTo: trigger.replyTo } : {}),
              author: trigger.author,
              createdAt: trigger.createdAt,
              ...(trigger.threadRef ? { threadRef: trigger.threadRef } : {}),
              ...(trigger.attachments?.length
                ? { attachmentMeta: trigger.attachments }
                : {}),
              targets: [member.id],
              wake: true,
              localOnly: true,
            })
            .catch(() => {});
          woken.push(member.id);
        }
      }
    }
    return woken;
  };

  const post = (
    channelId: string,
    input: PostChannelMessage & { attachmentMeta?: unknown },
    opts?: { fromPeer?: string }
  ): { message: ChannelMessage; woken: string[] } => {
    const cid = checkId(channelId, 'The channel id');
    const projectId = checkId(input.projectId, 'The project id');
    const author = checkAuthor(input.author);
    const now = Date.now();
    const createdAt = validTimestamp(input.createdAt, now);
    let replyTo: string | undefined;
    if (input.replyTo !== undefined) {
      const parentId = checkId(input.replyTo, 'The replyTo message id');
      const parent = db.channelMessage(parentId);
      if (
        parent &&
        (parent.channelId !== cid || parent.projectId !== projectId)
      )
        throw new UserError(
          'Parent message does not belong to this channel.',
          400
        );
      // Flatten nested replies onto the thread root, Slack-style.
      replyTo = parent?.replyTo ?? parentId;
    }
    const id = input.id ? checkId(input.id, 'The message id') : newId('cm', 12);
    const existing = db.channelMessage(id);
    if (
      existing &&
      (existing.channelId !== cid || existing.projectId !== projectId)
    ) {
      throw new UserError('Message id belongs to another channel.', 409);
    }
    const threadRef = checkThreadRef(input.threadRef);
    let resolvedAttachments: Attachment[] | undefined;
    if (opts?.fromPeer) {
      // Peer relays carry validated attachment metadata only; never resolve local file IDs on the receiver.
      resolvedAttachments = checkAttachmentsMeta(input.attachmentMeta);
    } else if (input.attachments !== undefined) {
      if (!Array.isArray(input.attachments))
        throw new UserError('"attachments" must be a list of file ids.');
      if (input.attachments.length > MAX_ATTACHMENTS)
        throw new UserError(
          `A message can have at most ${MAX_ATTACHMENTS} attachments.`
        );
      const list: Attachment[] = [];
      for (const rawId of input.attachments) {
        const fid = checkId(rawId, 'An attachment id');
        const found = deps.files?.find(fid);
        if (!found)
          throw new UserError(`Attachment "${fid}" was not found.`, 404);
        list.push(found);
      }
      if (list.length) resolvedAttachments = list;
    }
    const text = checkText(input.text, Boolean(resolvedAttachments?.length));
    const incoming: ChannelMessage = {
      id,
      projectId,
      channelId: cid,
      ...(replyTo ? { replyTo } : {}),
      author,
      text,
      createdAt,
      updatedAt: createdAt,
      ...(threadRef ? { threadRef } : {}),
      ...(resolvedAttachments ? { attachments: resolvedAttachments } : {}),
    };
    const { message, changed } = mergeChannelMessage(existing, incoming);
    if (changed) saveAndBroadcast(message);

    // Reset the autonomous-turn counter whenever a person posts, even if `wake: false`.
    if (message.author.kind === 'person') {
      setAlone(`${cid}:${message.replyTo ?? message.id}`, 0);
    }

    let woken: string[] = [];
    if (input.wake !== false) {
      const found = findProjectAndChannel(projectId, cid);
      if (found && !found.channel.archived) {
        const participating = channelMembersOf(found.project, found.channel);
        const byId = new Map(participating.map((m) => [m.id, m]));
        const targets: Member[] = [];
        const seen = new Set<string>();
        const addTarget = (m: Member | undefined) => {
          if (m && !seen.has(m.id)) {
            seen.add(m.id);
            targets.push(m);
          }
        };
        const fromPeer = Boolean(opts?.fromPeer);
        // Peer relays only wake the explicitly targeted local members to prevent ping-pong fan-out.
        if (!fromPeer) {
          for (const m of mentionedMembers(message.text, participating))
            addTarget(m);
        }
        for (const mid of input.targets ?? []) addTarget(byId.get(mid));
        const allowPeerRelay = !fromPeer && !input.localOnly;
        if (targets.length) {
          woken = wakeMembers(
            found.project,
            found.channel,
            message,
            targets,
            allowPeerRelay
          );
        }
      }
    }
    return { message, woken };
  };

  /** Authenticated peer relay endpoint: verifies author belongs to the calling peer machine. */
  const postFromPeer = (
    peerName: string,
    channelId: string,
    input: PostChannelMessage
  ): { message: ChannelMessage; woken: string[] } => {
    const cid = checkId(channelId, 'The channel id');
    const projectId = checkId(input.projectId, 'The project id');
    if (!input.author || input.author.kind !== 'member') {
      throw new UserError(
        'Peer channel relays must be authored by a member on that machine.',
        403
      );
    }
    const found = findProjectAndChannel(projectId, cid);
    if (!found) {
      throw new UserError('Channel was not found on this machine.', 404);
    }
    const member = found.project.members.find(
      (m) => m.id === (input.author as { id: string }).id
    );
    if (!member || member.machine.toLowerCase() !== peerName.toLowerCase()) {
      throw new UserError(
        `Machine ${peerName} is not authorized to post as that agent.`,
        403
      );
    }
    if (typeof input.threadRef === 'string' && input.threadRef.trim()) {
      const refMachine = input.threadRef.trim().split('/')[0] ?? '';
      if (refMachine.toLowerCase() !== peerName.toLowerCase()) {
        throw new UserError(
          `Machine ${peerName} cannot cite a thread on another machine.`,
          403
        );
      }
    }
    return post(cid, { ...input, localOnly: true }, { fromPeer: peerName });
  };

  const react = (messageId: string, input: ToggleReaction): ChannelMessage => {
    const id = checkId(messageId, 'The message id');
    const existing = db.channelMessage(id);
    if (!existing)
      throw new UserError('There is no such channel message.', 404);
    const emoji = typeof input.emoji === 'string' ? input.emoji.trim() : '';
    if (!emoji || emoji.length > MAX_EMOJI)
      throw new UserError('An emoji is required.');
    const by =
      typeof input.by === 'string' && input.by.trim()
        ? input.by.trim().slice(0, MAX_BY)
        : 'person';
    const byName =
      typeof input.byName === 'string' && input.byName.trim()
        ? input.byName.trim().slice(0, 100)
        : by === 'person'
          ? 'You'
          : undefined;
    const current = existing.reactions?.find(
      (r) => r.emoji === emoji && r.by === by
    );
    const on =
      typeof input.on === 'boolean' ? input.on : !(current?.on ?? false);
    const at =
      typeof input.at === 'number' && Number.isFinite(input.at)
        ? Math.max(input.at, (current?.at ?? 0) + 1)
        : Math.max(Date.now(), (current?.at ?? 0) + 1);
    const merged = mergeReactions(existing.reactions, [
      { emoji, by, ...(byName ? { byName } : {}), on, at },
    ]);
    const updated: ChannelMessage = {
      ...existing,
      updatedAt: Math.max(existing.updatedAt, at),
      ...(merged.length ? { reactions: merged } : {}),
    };
    if (!merged.length) delete updated.reactions;
    return saveAndBroadcast(updated);
  };

  const sync = (
    channelId: string,
    incoming: unknown
  ): { applied: number; messages: ChannelMessage[] } => {
    const cid = checkId(channelId, 'The channel id');
    if (!Array.isArray(incoming))
      throw new UserError('"messages" must be a list.');
    if (incoming.length > MAX_SYNC_BATCH)
      throw new UserError(`Sync accepts at most ${MAX_SYNC_BATCH} messages.`);
    // Validate the entire batch before mutating SQLite or publishing events.
    const candidates: ChannelMessage[] = [];
    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object') continue;
      const m = raw as Record<string, unknown>;
      const id = checkId(m.id, 'The message id');
      const projectId = checkId(m.projectId, 'The project id');
      const attachments = checkAttachmentsMeta(m.attachments);
      const text = checkText(m.text, Boolean(attachments?.length));
      const author = checkAuthor(m.author);
      const createdAt = validTimestamp(m.createdAt, Date.now());
      const updatedAt = validTimestamp(m.updatedAt, createdAt);
      const replyTo =
        typeof m.replyTo === 'string' && m.replyTo
          ? checkId(m.replyTo, 'The replyTo id')
          : undefined;
      const reactions = checkReactions(m.reactions);
      const seenBy = checkSeenBy(m.seenBy);
      const threadRef = checkThreadRef(m.threadRef);
      candidates.push({
        id,
        projectId,
        channelId: cid,
        ...(replyTo ? { replyTo } : {}),
        author,
        text,
        createdAt,
        updatedAt,
        ...(threadRef ? { threadRef } : {}),
        ...(reactions ? { reactions } : {}),
        ...(seenBy ? { seenBy } : {}),
        ...(attachments ? { attachments } : {}),
      });
    }
    const published: { seq: number; message: ChannelMessage }[] = [];
    db.transaction(() => {
      for (const candidate of candidates) {
        const existing = db.channelMessage(candidate.id);
        if (
          existing &&
          (existing.channelId !== cid ||
            existing.projectId !== candidate.projectId)
        ) {
          continue;
        }
        const { message, changed } = mergeChannelMessage(existing, candidate);
        if (changed) {
          const seq = db.saveChannelMessage(message);
          published.push({ seq, message });
        }
        if (message.author.kind === 'person') {
          setAlone(`${cid}:${message.replyTo ?? message.id}`, 0);
        }
      }
    });
    for (const { seq, message } of published) {
      publish({
        type: 'channel_message',
        seq,
        message: structuredClone(message),
      });
    }
    return { applied: published.length, messages: db.channelMessages(cid) };
  };

  const markTurnPosted = (threadId: string, turn: number) => {
    postedTurns.add(`${threadId}:${turn}`);
    if (postedTurns.size > 500) {
      const first = postedTurns.values().next().value;
      if (first) postedTurns.delete(first);
    }
  };

  /** Records `seenBy` and sets `👀` only once a tracked channel wake actually starts. */
  const onAgentTurnStarted = (
    thread: Thread,
    turn: number,
    _itemId: string,
    deliveryId?: string
  ) => {
    if (!thread.project || !thread.member || !thread.channel || !deliveryId)
      return;
    const pending = pendingDeliveries.get(deliveryId);
    if (!pending) return;
    pendingDeliveries.delete(deliveryId);
    saveMap(PENDING_DELIVERIES_KEY, pendingDeliveries);
    if (!pending.held)
      dropInFlight(pending.memberId, pending.topicId, pending.messageIds);
    markSeen(pending.messageIds, pending.memberId, pending.memberName);
    setAgentReaction(
      pending.triggerId,
      pending.memberId,
      pending.memberName,
      '👀',
      true
    );
    activeTurns.set(`${thread.id}:${turn}`, {
      projectId: pending.projectId,
      channelId: pending.channelId,
      triggerId: pending.triggerId,
      memberId: pending.memberId,
      memberName: pending.memberName,
    });
    saveMap(ACTIVE_TURNS_KEY, activeTurns);
  };

  const onAgentTurnEnded = (
    thread: Thread,
    turn: number,
    _outcome: Outcome
  ) => {
    const key = `${thread.id}:${turn}`;
    const active = activeTurns.get(key);
    if (!active) return;
    activeTurns.delete(key);
    saveMap(ACTIVE_TURNS_KEY, activeTurns);
    setAgentReaction(
      active.triggerId,
      active.memberId,
      active.memberName,
      '👀',
      false
    );
  };

  const onAgentQueuedRemoved = (
    _thread: Thread,
    _itemId: string,
    deliveryId?: string
  ) => {
    if (!deliveryId) return;
    const pending = pendingDeliveries.get(deliveryId);
    if (!pending) return;
    pendingDeliveries.delete(deliveryId);
    saveMap(PENDING_DELIVERIES_KEY, pendingDeliveries);
    if (!pending.held)
      dropInFlight(pending.memberId, pending.topicId, pending.messageIds);
  };

  /** Clears any `👀` (or legacy pre-0.7 `👍`) reactions left over from turns interrupted by a service restart. */
  const recover = () => {
    if (activeTurns.size) {
      for (const active of activeTurns.values()) {
        setAgentReaction(
          active.triggerId,
          active.memberId,
          active.memberName,
          '👀',
          false
        );
        setAgentReaction(
          active.triggerId,
          active.memberId,
          active.memberName,
          '👍',
          false
        );
      }
      activeTurns.clear();
      saveMap(ACTIVE_TURNS_KEY, activeTurns);
    }
  };

  const cleanupScope = (
    match: (projectId: string, channelId: string) => boolean
  ) => {
    let pendingChanged = false;
    for (const [id, pending] of pendingDeliveries) {
      if (match(pending.projectId, pending.channelId)) {
        pendingDeliveries.delete(id);
        if (!pending.held)
          dropInFlight(pending.memberId, pending.topicId, pending.messageIds);
        pendingChanged = true;
      }
    }
    if (pendingChanged) saveMap(PENDING_DELIVERIES_KEY, pendingDeliveries);
    let activeChanged = false;
    for (const [key, active] of activeTurns) {
      if (match(active.projectId, active.channelId)) {
        activeTurns.delete(key);
        activeChanged = true;
      }
    }
    if (activeChanged) saveMap(ACTIVE_TURNS_KEY, activeTurns);
  };

  const onAgentTurnCompleted = (
    thread: Thread,
    turn: number,
    replyText: string
  ) => {
    if (!thread.project || !thread.member || !thread.channel) return;
    const key = `${thread.id}:${turn}`;
    const active = activeTurns.get(key);
    if (active) {
      activeTurns.delete(key);
      saveMap(ACTIVE_TURNS_KEY, activeTurns);
      setAgentReaction(
        active.triggerId,
        active.memberId,
        active.memberName,
        '👀',
        false
      );
    }
    if (postedTurns.has(key)) {
      postedTurns.delete(key);
      return;
    }
    const raw = replyText.trim();
    if (!raw) return;
    const text =
      raw.length > MAX_TEXT
        ? `${raw.slice(0, MAX_TEXT - 60)}\n\n… (truncated — click Inspect run to read full reply)`
        : raw;
    const found = findProjectAndChannel(thread.project, thread.channel);
    if (!found) return;
    const member = found.project.members.find((m) => m.id === thread.member);
    if (!member) return;
    try {
      post(thread.channel, {
        projectId: thread.project,
        text,
        ...(thread.channelReplyTo ? { replyTo: thread.channelReplyTo } : {}),
        author: { kind: 'member', id: member.id, name: member.name },
        threadRef: deps.refOf(thread.id),
        wake: true,
      });
    } catch (error) {
      log(
        `channel auto-post failed for ${member.name}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  /** Reads a topic root + replies (with seenBy and reactions) for topic_read. */
  const topicRead = (
    channelId: string,
    topicId: string,
    opts?: { limit?: number }
  ): ChannelTopicRead => {
    const cid = checkId(channelId, 'The channel id');
    const tid = checkId(topicId, 'The topic id');
    const rawLimit = opts?.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(200, Math.floor(rawLimit)))
        : 100;
    const all = db.channelMessages(cid);
    const hit = all.find((m) => m.id === tid);
    const rootId = hit?.replyTo ?? tid;
    const root = all.find((m) => m.id === rootId && !m.replyTo);
    if (!root)
      throw new UserError('There is no such topic in this channel.', 404);
    const allReplies = all.filter((m) => m.replyTo === rootId);
    const omitted = Math.max(0, allReplies.length - limit);
    const replies = omitted > 0 ? allReplies.slice(-limit) : allReplies;
    return {
      channelId: cid,
      topicId: rootId,
      root,
      replies,
      totalReplies: allReplies.length,
      omitted,
    };
  };

  /** Paginated top-level messages of a channel, newest first, with reply counts. */
  const history = (
    channelId: string,
    opts?: { before?: number; limit?: number }
  ): ChannelHistory => {
    const cid = checkId(channelId, 'The channel id');
    const rawLimit = opts?.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(100, Math.floor(rawLimit)))
        : 30;
    const before =
      typeof opts?.before === 'number' && Number.isFinite(opts.before)
        ? opts.before
        : undefined;
    const all = db.channelMessages(cid);
    const replyStats = new Map<string, { count: number; lastAt: number }>();
    for (const m of all) {
      if (!m.replyTo) continue;
      const cur = replyStats.get(m.replyTo);
      if (!cur) replyStats.set(m.replyTo, { count: 1, lastAt: m.createdAt });
      else {
        cur.count++;
        if (m.createdAt > cur.lastAt) cur.lastAt = m.createdAt;
      }
    }
    const roots = all
      .filter(
        (m) => !m.replyTo && (before === undefined || m.createdAt < before)
      )
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
    let end = Math.min(roots.length, limit);
    while (
      end > 0 &&
      end < roots.length &&
      roots[end]!.createdAt === roots[end - 1]!.createdAt
    )
      end++;
    const slice = roots.slice(0, end).map((message) => {
      const stats = replyStats.get(message.id);
      return {
        message,
        replyCount: stats?.count ?? 0,
        ...(stats ? { lastReplyAt: stats.lastAt } : {}),
      };
    });
    return { items: slice, more: roots.length > end };
  };

  /** Lists topics across a project (or one channel), newest activity first. */
  const topicList = (
    projectId: string,
    channelId?: string,
    opts?: { limit?: number; allowedChannels?: Set<string> }
  ): ChannelTopicSummary[] => {
    const pid = checkId(projectId, 'The project id');
    const project = projects.get(pid);
    if (!project) throw new UserError('There is no such project here.', 404);
    const rawLimit = opts?.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(100, Math.floor(rawLimit)))
        : 30;
    const channelNames = new Map(
      (project.channels ?? []).map((c) => [c.id, c.name])
    );
    const all = channelId
      ? db.channelMessages(checkId(channelId, 'The channel id'))
      : db.projectChannelMessages(pid);
    const roots = new Map<string, ChannelMessage>();
    const repliesByRoot = new Map<string, ChannelMessage[]>();
    for (const m of all) {
      if (m.projectId !== pid) continue;
      if (opts?.allowedChannels && !opts.allowedChannels.has(m.channelId))
        continue;
      if (!m.replyTo) {
        roots.set(m.id, m);
      } else {
        let list = repliesByRoot.get(m.replyTo);
        if (!list) {
          list = [];
          repliesByRoot.set(m.replyTo, list);
        }
        list.push(m);
      }
    }
    const topics: ChannelTopicSummary[] = [];
    for (const [id, root] of roots) {
      const replies = repliesByRoot.get(id) ?? [];
      const lastAt = replies.reduce(
        (max, r) => Math.max(max, r.createdAt),
        root.createdAt
      );
      const participants = [
        ...new Set(
          [root, ...replies].map((m) =>
            m.author.kind === 'person' ? 'You' : m.author.name
          )
        ),
      ];
      topics.push({
        id,
        channelId: root.channelId,
        channelName: channelNames.get(root.channelId) ?? root.channelId,
        root,
        replyCount: replies.length,
        lastAt,
        participants,
      });
    }
    return topics
      .sort((a, b) => b.lastAt - a.lastAt || b.id.localeCompare(a.id))
      .slice(0, limit);
  };

  return {
    list: (channelId: string) =>
      db.channelMessages(checkId(channelId, 'The channel id')),
    listProject: (projectId: string) =>
      db.projectChannelMessages(checkId(projectId, 'The project id')),
    get: (id: string) => db.channelMessage(checkId(id, 'The message id')),
    post,
    postFromPeer,
    react,
    sync,
    transcript,
    topicRead,
    history,
    topicList,
    markTurnPosted,
    onAgentTurnStarted,
    onAgentTurnCompleted,
    onAgentTurnEnded,
    onAgentQueuedRemoved,
    recover,
    removeProject: (projectId: string) => {
      const attIds = db
        .projectChannelMessages(projectId)
        .flatMap((m) => (m.attachments ?? []).map((a) => a.id));
      cleanupScope((pid) => pid === projectId);
      db.deleteProjectChannelMessages(projectId);
      if (attIds.length) void deps.files?.release(attIds).catch(() => {});
    },
    removeChannel: (channelId: string) => {
      const attIds = db
        .channelMessages(channelId)
        .flatMap((m) => (m.attachments ?? []).map((a) => a.id));
      cleanupScope((_pid, cid) => cid === channelId);
      for (const key of aloneTurns.keys()) {
        if (key.startsWith(`${channelId}:`)) aloneTurns.delete(key);
      }
      db.deleteChannelMessages(channelId);
      if (attIds.length) void deps.files?.release(attIds).catch(() => {});
    },
  };
}
