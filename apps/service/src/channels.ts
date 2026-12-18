import {
  mentionedMembers,
  mergeReactions,
  type Channel,
  type ChannelAuthor,
  type ChannelMessage,
  type Member,
  type PostChannelMessage,
  type Project,
  type ReactionOp,
  type ServerEvent,
  type Thread,
  type ToggleReaction,
} from '@agent-kit/protocol';
import { less, newId, UserError } from './common.ts';
import type { Db } from './db.ts';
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
const TRANSCRIPT_LIMIT = 24;

export { mentionedMembers, mergeReactions };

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
  if (!existing) {
    const message: ChannelMessage = {
      ...incoming,
      ...(normReactions.length ? { reactions: normReactions } : {}),
    };
    if (!normReactions.length) delete message.reactions;
    return { message, changed: true };
  }
  // Message body text is immutable once posted; only reactions, threadRef, and updatedAt converge.
  const threadRef = existing.threadRef ?? incoming.threadRef;
  const latestReactionAt = normReactions.reduce(
    (max, r) => Math.max(max, r.at),
    0
  );
  const updatedAt = Math.max(
    existing.updatedAt,
    incoming.updatedAt,
    latestReactionAt
  );
  const changed =
    threadRef !== existing.threadRef ||
    updatedAt !== existing.updatedAt ||
    !sameReactions(existing.reactions, normReactions);
  const message: ChannelMessage = {
    ...existing,
    updatedAt,
    ...(threadRef ? { threadRef } : {}),
    ...(normReactions.length ? { reactions: normReactions } : {}),
  };
  if (!normReactions.length) delete message.reactions;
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

const checkText = (value: unknown) => {
  if (typeof value !== 'string')
    throw new UserError('The message text must be a string.');
  const trimmed = value.trim();
  if (!trimmed) throw new UserError('The message is empty.');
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

export type Channels = ReturnType<typeof createChannels>;

export function createChannels(deps: {
  db: Db;
  projects: Projects;
  threads: Threads;
  peers: Peers;
  machine: () => { name: string; formerNames?: string[] };
  refOf: (threadId: string) => string;
  publish: (event: ServerEvent) => void;
  maxTurnsAlone: () => number;
  log: (line: string) => void;
}) {
  const { db, projects, threads, peers, publish, log } = deps;

  /** Agent turns fired per discussion root (`channelId:rootId`) since a person last posted. */
  const aloneTurns = new Map<string, number>();
  /** Tracks turns where an agent explicitly called `channel_post` so we never double-post on turn end. */
  const postedTurns = new Set<string>();
  /** Deduplicates `(messageId:memberId)` wakes across duplicate posts and peer relays. */
  const wokenPairs = new Set<string>();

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

  /** Builds a concise readable transcript of a channel or Slack thread for woken agents. */
  const transcript = (
    channelId: string,
    replyTo?: string,
    limit = TRANSCRIPT_LIMIT
  ): string => {
    const all = db.channelMessages(channelId);
    let scope: ChannelMessage[];
    if (replyTo) {
      const root = all.find((m) => m.id === replyTo);
      const replies = all.filter((m) => m.replyTo === replyTo);
      scope = [...(root ? [root] : []), ...replies.slice(-limit)];
    } else {
      scope = all.filter((m) => !m.replyTo).slice(-limit);
    }
    return scope
      .map((m) => {
        const clipped =
          m.text.length > MAX_TRANSCRIPT_MSG
            ? `${m.text.slice(0, MAX_TRANSCRIPT_MSG)}…`
            : m.text;
        return `[${m.id}] ${formatAuthor(m.author)}: ${clipped}`;
      })
      .join('\n');
  };

  const buildWakePrompt = (
    channel: Channel,
    trigger: ChannelMessage,
    replyTo: string | undefined
  ) => {
    const history = transcript(channel.id, replyTo);
    const where = replyTo
      ? `a thread in #${channel.name} (replyTo: ${replyTo})`
      : `#${channel.name}`;
    const by = formatAuthor(trigger.author);
    return [
      `Channel discussion in ${where} — ${by} wrote. Reply concisely; your final reply will be posted to ${where} automatically (or use channel_post / channel_react with message IDs like ${trigger.id}). You may @mention another project agent by name to bring them into the discussion.`,
      '',
      history,
    ].join('\n');
  };

  const findReusableChannelThread = (
    memberId: string,
    channelId: string,
    replyTo?: string
  ): Thread | undefined =>
    threads
      .list()
      .filter(
        (t) =>
          t.member === memberId &&
          t.channel === channelId &&
          (t.channelReplyTo ?? undefined) === replyTo &&
          !t.archived
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];

  const wakeLocalMember = (
    project: Project,
    channel: Channel,
    member: Member,
    trigger: ChannelMessage,
    replyTo: string | undefined
  ) => {
    if (isPaused(project, member)) return false;
    const prompt = buildWakePrompt(channel, trigger, replyTo);
    const existing = findReusableChannelThread(member.id, channel.id, replyTo);
    const authorId =
      trigger.author.kind === 'member' ? trigger.author.id : undefined;
    const authorMember = authorId
      ? project.members.find((m) => m.id === authorId)
      : undefined;
    // Enforce the same permission boundary as `agent_send`: a lower-permission
    // agent mentioning a higher-permission agent holds the turn for approval.
    const held = Boolean(
      authorMember && less(authorMember.permission, member.permission)
    );
    const heldFrom = authorMember?.permission;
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
    try {
      const pending = existing
        ? threads.send(existing.id, { text: prompt }, sender, held, heldFrom)
        : threads.start(
            {
              agent: member.agent,
              member: member.id,
              channel: channel.id,
              ...(replyTo ? { channelReplyTo: replyTo } : {}),
              title: replyTo ? `#${channel.name} thread` : `#${channel.name}`,
              message: { text: prompt },
            },
            sender,
            null,
            held,
            heldFrom
          );
      void Promise.resolve(pending).catch((error) => {
        log(
          `channel wake failed for ${member.name}: ${error instanceof Error ? error.message : String(error)}`
        );
      });
      return true;
    } catch (error) {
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
    const replyTo = trigger.replyTo;
    const rootKey = `${channel.id}:${replyTo ?? 'main'}`;
    if (trigger.author.kind === 'person') {
      aloneTurns.set(rootKey, 0);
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
        if (wakeLocalMember(project, channel, member, trigger, replyTo)) {
          if (trigger.author.kind === 'member' && maxAlone > 0) {
            aloneTurns.set(rootKey, (aloneTurns.get(rootKey) ?? 0) + 1);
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
            aloneTurns.set(rootKey, (aloneTurns.get(rootKey) ?? 0) + 1);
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
    input: PostChannelMessage,
    opts?: { fromPeer?: string }
  ): { message: ChannelMessage; woken: string[] } => {
    const cid = checkId(channelId, 'The channel id');
    const projectId = checkId(input.projectId, 'The project id');
    const text = checkText(input.text);
    const author = checkAuthor(input.author);
    const now = Date.now();
    const createdAt =
      typeof input.createdAt === 'number' && Number.isFinite(input.createdAt)
        ? input.createdAt
        : now;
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
    };
    const { message, changed } = mergeChannelMessage(existing, incoming);
    if (changed) saveAndBroadcast(message);

    // Reset the autonomous-turn counter whenever a person posts, even if `wake: false`.
    if (message.author.kind === 'person') {
      aloneTurns.set(`${cid}:${message.replyTo ?? 'main'}`, 0);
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
    let applied = 0;
    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object') continue;
      const m = raw as Record<string, unknown>;
      const id = checkId(m.id, 'The message id');
      const projectId = checkId(m.projectId, 'The project id');
      const text = checkText(m.text);
      const author = checkAuthor(m.author);
      const createdAt =
        typeof m.createdAt === 'number' && Number.isFinite(m.createdAt)
          ? m.createdAt
          : Date.now();
      const updatedAt =
        typeof m.updatedAt === 'number' && Number.isFinite(m.updatedAt)
          ? m.updatedAt
          : createdAt;
      const replyTo =
        typeof m.replyTo === 'string' && m.replyTo
          ? checkId(m.replyTo, 'The replyTo id')
          : undefined;
      const reactions = checkReactions(m.reactions);
      const threadRef = checkThreadRef(m.threadRef);
      const existing = db.channelMessage(id);
      if (
        existing &&
        (existing.channelId !== cid || existing.projectId !== projectId)
      ) {
        continue;
      }
      const candidate: ChannelMessage = {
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
      };
      const { message, changed } = mergeChannelMessage(existing, candidate);
      if (changed) {
        saveAndBroadcast(message);
        applied++;
      }
      if (message.author.kind === 'person') {
        aloneTurns.set(`${cid}:${message.replyTo ?? 'main'}`, 0);
      }
    }
    return { applied, messages: db.channelMessages(cid) };
  };

  const markTurnPosted = (threadId: string, turn: number) => {
    postedTurns.add(`${threadId}:${turn}`);
    if (postedTurns.size > 500) {
      const first = postedTurns.values().next().value;
      if (first) postedTurns.delete(first);
    }
  };

  const onAgentTurnCompleted = (
    thread: Thread,
    turn: number,
    replyText: string
  ) => {
    if (!thread.project || !thread.member || !thread.channel) return;
    const key = `${thread.id}:${turn}`;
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
    markTurnPosted,
    onAgentTurnCompleted,
    removeProject: (projectId: string) =>
      db.deleteProjectChannelMessages(projectId),
    removeChannel: (channelId: string) => db.deleteChannelMessages(channelId),
  };
}
