import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  Channel,
  ChannelMessage,
  Member,
  Project,
  SendMessage,
} from '@agent-kit/protocol';
import { cn, DropdownMenu, Popover } from '@agent-kit/ui';
import {
  Check,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  Copy,
  Ellipsis,
  ExternalLink,
  Hash,
  MailOpen,
  MessageSquare,
  MessageSquareText,
  Paperclip,
  Pencil,
  X,
} from 'lucide-react';
import { isPicture } from './attached.ts';
import { escapes, PANEL } from './AgentPage.tsx';
import { useRoom, useWindowWidth } from './Activity.tsx';
import {
  reactionSummary,
  useChannelChat,
  type ReactionSummary,
} from './channels.ts';
import type { Client } from './client.ts';
import { Composer } from './Composer.tsx';
import { EmojiPickerButton } from './EmojiPicker.tsx';
import { FileChip, ShotButton } from './FileChip.tsx';
import { useHoverCard } from './HoverCard.tsx';
import { useStored } from './hooks.ts';
import { Asked, ChannelMenu, type Ask } from './Projects.tsx';
import {
  channelMembersOf,
  clientOf,
  mentionedMembers,
  threadsOfChannel,
  useProjects,
} from './projects.ts';
import { Failed, Safe } from './Safe.tsx';
import {
  AgentAvatar,
  DayDivider,
  dayLabel,
  getChannelReadAt,
  isChannelTopicManualUnread,
  isThreadManuallyUnread,
  markChannelTopicRead,
  markChannelTopicsRead,
  markThreadUnreadState,
  PersonAvatar,
  ProjectBadge,
  setChannelTopicReadAt,
  SlackBody,
  subscribeChannelRead,
  UnreadJumpPill,
} from './slack.tsx';
import {
  TERMINAL_TOGGLE,
  TerminalButton,
  TerminalDrawer,
} from './TerminalDrawer.tsx';
import { Header, ThreadView } from './ThreadView.tsx';
import {
  Banner,
  contextPoint,
  CopyButton,
  IconButton,
  MenuItem,
  PointMenu,
  Spin,
} from './ui.tsx';
import { clock, count, dayAndTime } from './words.ts';
import { keyOf, useWorld, type Entry } from './world.ts';

// Slack-like shared channel inside a project: linear multi-agent discussion
// stream, right-hand Topic panel, mention-only routing, seen-by receipts,
// file/image attachments, emoji reactions, and live cross-machine sync.

/** The open topic root per channel, while the app runs. */
const openChannelThreads = new Map<string, string>();

const GROUP_WINDOW_MS = 5 * 60_000;

function ReactionPill({
  reaction,
  memberByName,
  onReact,
}: {
  reaction: ReactionSummary;
  memberByName: Map<string, Member>;
  onReact: (emoji: string) => void;
}) {
  const hover = useHoverCard(() => ({
    title: `${reaction.emoji}  ${
      reaction.names.length === 1
        ? reaction.names[0]!
        : reaction.names.length === 2
          ? `${reaction.names[0]} and ${reaction.names[1]}`
          : `${reaction.names.slice(0, -1).join(', ')}, and ${reaction.names.at(-1)}`
    }`,
    state: {
      label: reaction.count === 1 ? 'reacted' : `${reaction.count} reacted`,
      tone: 'muted',
    },
    meta: reaction.names.map((who) => {
      const m = memberByName.get(who.toLowerCase());
      return {
        icon:
          who === 'You' ? (
            <PersonAvatar size="xs" />
          ) : (
            <AgentAvatar name={who} color={m?.color} icon={m?.icon} size="xs" />
          ),
        text: who,
      };
    }),
  }));
  return (
    <button
      type="button"
      className="reaction-pill"
      data-mine={reaction.mine || undefined}
      aria-pressed={reaction.mine}
      aria-label={`${reaction.emoji} ${reaction.count}, reacted by ${reaction.names.join(', ')}`}
      onClick={() => onReact(reaction.emoji)}
      {...hover}
    >
      <span className="emoji">{reaction.emoji}</span>
      <span className="text-[11.5px] font-medium tabular-nums">
        {reaction.count}
      </span>
    </button>
  );
}

function ChannelMessageRow({
  message,
  compact,
  shown = false,
  membersById,
  memberNames,
  moreThanOne,
  replies,
  workingNames,
  inThreadPanel = false,
  attachmentClient,
  onAttachmentProblem,
  onReply,
  onReact,
  onInspect,
  canInspect,
  unread = false,
  onToggleUnread,
}: {
  message: ChannelMessage;
  compact: boolean;
  shown?: boolean;
  membersById: Map<string, Member>;
  memberNames: string[];
  moreThanOne: boolean;
  replies?: ChannelMessage[];
  workingNames?: string[];
  inThreadPanel?: boolean;
  attachmentClient?: (attId: string) => Client | undefined;
  onAttachmentProblem?: (text: string) => void;
  onReply?: () => void;
  onReact: (emoji: string) => void;
  onInspect?: () => void;
  canInspect?: boolean;
  unread?: boolean;
  onToggleUnread?: (nextUnread: boolean) => void;
}) {
  const isPerson = message.author.kind === 'person';
  const member =
    message.author.kind === 'member'
      ? membersById.get(message.author.id)
      : undefined;
  const [ctxAt, setCtxAt] = useState<{ x: number; y: number } | null>(null);
  const authorName =
    message.author.kind === 'person'
      ? 'You'
      : (member?.name ?? message.author.name);
  const reactions = reactionSummary(message.reactions);
  const seenBy = message.seenBy ?? [];
  const attachments = message.attachments ?? [];
  const pictures = attachments.filter((a) => isPicture(a.mimeType));
  const files = attachments.filter((a) => !isPicture(a.mimeType));

  // Unique participants in the Slack thread for the inline summary bar.
  const replyParticipants = useMemo(() => {
    if (!replies?.length) return [];
    const seen = new Set<string>();
    const out: {
      key: string;
      label: string;
      isPerson: boolean;
      color?: Member['color'];
      icon?: Member['icon'];
    }[] = [];
    for (const r of replies) {
      const k = r.author.kind === 'person' ? 'person' : r.author.id;
      if (seen.has(k)) continue;
      seen.add(k);
      const m =
        r.author.kind === 'member' ? membersById.get(r.author.id) : undefined;
      out.push({
        key: k,
        label: r.author.kind === 'person' ? 'You' : (m?.name ?? r.author.name),
        isPerson: r.author.kind === 'person',
        color: m?.color,
        icon: m?.icon,
      });
    }
    return out;
  }, [replies, membersById]);

  const memberByName = useMemo(() => {
    const map = new Map<string, Member>();
    for (const m of membersById.values()) {
      map.set(m.name.toLowerCase(), m);
    }
    return map;
  }, [membersById]);

  const lastReply = replies?.at(-1);

  const seenNode =
    seenBy.length > 0 ? (
      <div
        className="ml-2 inline-flex shrink-0 items-center gap-0.5 self-end pb-0.5"
        role="group"
        aria-label={`Seen by ${seenBy.map((s) => membersById.get(s.id)?.name ?? s.name).join(', ')}`}
      >
        {seenBy.map((s) => {
          const seenMember = membersById.get(s.id);
          const name = seenMember?.name ?? s.name;
          return (
            <span
              key={s.id}
              data-tip={`Seen by ${name} · ${clock(s.at)}`}
              className="inline-flex"
            >
              <AgentAvatar
                name={name}
                color={seenMember?.color}
                icon={seenMember?.icon}
                size="xs"
              />
            </span>
          );
        })}
      </div>
    ) : null;

  return (
    <article
      className="channel-msg"
      data-compact={compact || undefined}
      data-shown={shown || undefined}
      data-unread={unread ? 'true' : undefined}
      data-message-id={message.id}
      aria-label={`Message from ${authorName}`}
      onContextMenu={(e) => {
        if (window.getSelection()?.toString()) return;
        e.preventDefault();
        setCtxAt(contextPoint(e));
      }}
    >
      <PointMenu at={ctxAt} onClose={() => setCtxAt(null)}>
        <div
          className="flex items-center gap-0.5 px-1.5 py-1"
          role="group"
          aria-label="Quick reactions"
        >
          {(['👍', '👀', '✅', '🔥'] as const).map((emoji) => (
            <button
              key={emoji}
              type="button"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-sm transition-colors hover:bg-accent"
              aria-label={`React ${emoji}`}
              onClick={() => {
                onReact(emoji);
                setCtxAt(null);
              }}
            >
              {emoji}
            </button>
          ))}
        </div>
        <DropdownMenu.Separator />
        {!inThreadPanel && onReply && (
          <MenuItem icon={MessageSquareText} onSelect={onReply}>
            Reply in topic
          </MenuItem>
        )}
        {message.text && (
          <MenuItem
            icon={Copy}
            onSelect={() => void navigator.clipboard.writeText(message.text)}
          >
            Copy message
          </MenuItem>
        )}
        {canInspect && onInspect && (
          <MenuItem icon={ExternalLink} onSelect={onInspect}>
            Inspect agent run
          </MenuItem>
        )}
        {onToggleUnread && (
          <MenuItem
            icon={unread ? CheckCheck : MailOpen}
            onSelect={() => onToggleUnread(!unread)}
          >
            {unread ? 'Mark read' : 'Mark unread'}
          </MenuItem>
        )}
      </PointMenu>
      <div className="channel-msg-gutter">
        {compact ? (
          <span
            className="channel-msg-compact-time"
            data-tip={new Date(message.createdAt).toLocaleString(
              window.desktop.locale
            )}
          >
            {clock(message.createdAt)}
          </span>
        ) : isPerson ? (
          <PersonAvatar />
        ) : (
          <AgentAvatar
            name={authorName}
            color={member?.color}
            icon={member?.icon}
          />
        )}
      </div>
      <div className="min-w-0 flex-1">
        {!compact && (
          <header className="mb-0.5 flex flex-wrap items-center gap-1.5">
            <span className="text-[13.5px] font-semibold text-foreground">
              {authorName}
            </span>
            {!isPerson && member && moreThanOne && (
              <span className="sr-only">{member.machine}</span>
            )}
            <time
              className="text-[11.5px] tabular-nums text-muted-foreground"
              data-tip={new Date(message.createdAt).toLocaleString(
                window.desktop.locale
              )}
            >
              {clock(message.createdAt)}
            </time>
            {canInspect && onInspect && (
              <button
                type="button"
                className="ml-1 inline-flex items-center gap-0.5 text-[11.5px] text-muted-foreground hover:text-foreground"
                onClick={onInspect}
              >
                Inspect run
                <ExternalLink size={11} strokeWidth={1.75} />
              </button>
            )}
          </header>
        )}
        {message.text && (
          <div className="channel-msg-body min-w-0">
            <SlackBody content={message.text} memberNames={memberNames} math />
          </div>
        )}
        {attachments.length > 0 && (
          <div className="channel-attachments" data-pictures="">
            {pictures.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {pictures.map((att) => {
                  const host = attachmentClient?.(att.id);
                  return host ? (
                    <ShotButton
                      key={att.id}
                      client={host}
                      id={att.id}
                      name={att.name}
                      className="cursor-zoom-in overflow-hidden rounded-lg border bg-card transition-opacity hover:opacity-90"
                      image="max-h-[220px] max-w-[320px] object-contain"
                    />
                  ) : (
                    <FileChip
                      key={att.id}
                      name={att.name}
                      size={att.size}
                      mimeType={att.mimeType}
                    />
                  );
                })}
              </div>
            )}
            {files.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {files.map((att) => {
                  const host = attachmentClient?.(att.id);
                  return (
                    <FileChip
                      key={att.id}
                      name={att.name}
                      size={att.size}
                      mimeType={att.mimeType}
                      opens={
                        host
                          ? {
                              client: host,
                              id: att.id,
                              onProblem: onAttachmentProblem,
                            }
                          : undefined
                      }
                    />
                  );
                })}
              </div>
            )}
          </div>
        )}
        {reactions.length > 0 && (
          <div className="channel-msg-meta">
            <div className="reaction-bar" role="group" aria-label="Reactions">
              {reactions.map((r) => (
                <ReactionPill
                  key={r.emoji}
                  reaction={r}
                  memberByName={memberByName}
                  onReact={onReact}
                />
              ))}
              <EmojiPickerButton compact onPick={onReact} />
            </div>
          </div>
        )}
        {!inThreadPanel &&
          ((replies && replies.length > 0) ||
            (workingNames && workingNames.length > 0)) &&
          onReply && (
            <button
              type="button"
              className="thread-bar group"
              onClick={onReply}
            >
              {replyParticipants.length > 0 && (
                <span className="flex items-center gap-1" aria-hidden="true">
                  {replyParticipants
                    .slice(0, 3)
                    .map((p) =>
                      p.isPerson ? (
                        <PersonAvatar key={p.key} size="xs" />
                      ) : (
                        <AgentAvatar
                          key={p.key}
                          name={p.label}
                          color={p.color}
                          icon={p.icon}
                          size="xs"
                        />
                      )
                    )}
                </span>
              )}
              {replies && replies.length > 0 && (
                <span className="font-semibold text-info-text">
                  {count(replies.length, 'reply', 'replies')}
                </span>
              )}
              {workingNames && workingNames.length > 0 ? (
                <span className="inline-flex items-center gap-1 text-muted-foreground">
                  <Spin size={11} />
                  {workingNames.join(', ')} working…
                </span>
              ) : (
                lastReply && (
                  <span className="text-muted-foreground">
                    Last reply {dayAndTime(lastReply.createdAt)}
                  </span>
                )
              )}
              <ChevronRight
                size={14}
                strokeWidth={1.75}
                className="ml-auto shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
              />
            </button>
          )}
      </div>
      {seenNode}
      <div
        className="channel-msg-actions"
        role="toolbar"
        aria-label="Message actions"
      >
        <EmojiPickerButton onPick={onReact} />
        {!inThreadPanel && onReply && (
          <button
            type="button"
            className="channel-action-btn"
            aria-label="Reply in topic"
            data-tip="Reply in topic"
            onClick={onReply}
          >
            <MessageSquareText size={15} strokeWidth={1.75} />
          </button>
        )}
        {message.text && (
          <CopyButton
            text={message.text}
            label="Copy message"
            size={15}
            className="channel-action-btn h-7 w-7"
          />
        )}
        {canInspect && onInspect && (
          <button
            type="button"
            className="channel-action-btn"
            aria-label="Inspect agent run"
            data-tip="Inspect agent run"
            onClick={onInspect}
          >
            <ExternalLink size={15} strokeWidth={1.75} />
          </button>
        )}
        {onToggleUnread && (
          <button
            type="button"
            className="channel-action-btn"
            aria-label={unread ? 'Mark read' : 'Mark unread'}
            data-tip={unread ? 'Mark read' : 'Mark unread'}
            onClick={() => onToggleUnread(!unread)}
          >
            {unread ? (
              <CheckCheck size={15} strokeWidth={1.75} />
            ) : (
              <MailOpen size={15} strokeWidth={1.75} />
            )}
          </button>
        )}
      </div>
    </article>
  );
}

export function ChannelPage({
  project,
  channel,
  before,
  now,
  sidebar,
  moreThanOne,
}: {
  project: Project;
  channel: Channel;
  before: ReactNode;
  now: number;
  sidebar: number;
  moreThanOne: boolean;
}) {
  const { all, open } = useWorld();
  const { clients, showPage } = useProjects();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [openRootId, setOpenRootId] = useState<string | undefined>(() =>
    openChannelThreads.get(channel.id)
  );
  const [inspectRef, setInspectRef] = useState<string | null>(null);
  const [panelWidth, setPanelWidth] = useStored('topic-panel', PANEL.usual);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [alsoSendToChannel, setAlsoSendToChannel] = useState(false);
  const [draggingPane, setDraggingPane] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [collapsedDays, setCollapsedDays] = useState<Set<string>>(
    () => new Set()
  );
  const feedBox = useRef<HTMLDivElement>(null);
  const threadBox = useRef<HTMLDivElement>(null);
  const panelBox = useRef<HTMLElement>(null);

  const participating = useMemo(
    () => channelMembersOf(project, channel),
    [project, channel]
  );
  const membersById = useMemo(
    () => new Map(project.members.map((m) => [m.id, m])),
    [project.members]
  );
  const isMemberOnline = (m: Member) =>
    clientOf(clients, m)?.state === 'online';
  const onlineParticipating = participating.filter(isMemberOnline);
  const terminalMember =
    onlineParticipating.find((m) => m.id === project.head) ??
    onlineParticipating[0] ??
    participating.find((m) => m.id === project.head) ??
    participating[0];
  const terminalClient = terminalMember
    ? clientOf(clients, terminalMember)
    : undefined;
  const terminalOnline = terminalClient?.state === 'online';

  // Keep open topic state in sync when navigating between channels.
  useEffect(() => {
    setOpenRootId(openChannelThreads.get(channel.id));
    setInspectRef(null);
    setProblem(null);
    setAlsoSendToChannel(false);
    setMembersOpen(false);
    setCollapsedDays(new Set());
  }, [channel.id]);

  useEffect(() => {
    setAlsoSendToChannel(false);
  }, [openRootId]);

  const chat = useChannelChat(clients, project, channel);

  const { rootMessages, repliesByRoot } = useMemo(() => {
    const roots: ChannelMessage[] = [];
    const byRoot = new Map<string, ChannelMessage[]>();
    for (const msg of chat.messages) {
      if (msg.replyTo) {
        const list = byRoot.get(msg.replyTo) ?? [];
        list.push(msg);
        byRoot.set(msg.replyTo, list);
      } else {
        roots.push(msg);
      }
    }
    return { rootMessages: roots, repliesByRoot: byRoot };
  }, [chat.messages]);

  const dayGroups = useMemo(() => {
    const groups: { key: string; label: string; items: ChannelMessage[] }[] =
      [];
    for (const msg of rootMessages) {
      const dl = dayLabel(msg.createdAt, now);
      const last = groups.at(-1);
      if (last && last.key === dl.key) last.items.push(msg);
      else groups.push({ key: dl.key, label: dl.label, items: [msg] });
    }
    return groups;
  }, [rootMessages, now]);

  const toggleDay = (key: string) =>
    setCollapsedDays((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // Auto-scroll main stream only when near the bottom (or right after the user posts).
  const prevRootCount = useRef(0);
  const forceFeedScroll = useRef(true);
  useEffect(() => {
    const el = feedBox.current;
    if (!el) return;
    const grew = rootMessages.length > prevRootCount.current;
    prevRootCount.current = rootMessages.length;
    if (grew) {
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      if (forceFeedScroll.current || nearBottom) {
        el.scrollTop = el.scrollHeight;
      }
      forceFeedScroll.current = false;
    }
  }, [rootMessages.length]);

  const openRoot = openRootId
    ? rootMessages.find((m) => m.id === openRootId)
    : undefined;
  const openReplies = openRoot ? (repliesByRoot.get(openRoot.id) ?? []) : [];

  const channelEntries = useMemo(
    () => threadsOfChannel(all, project, channel),
    [all, project, channel]
  );

  const [readTick, setReadTick] = useState(0);
  useEffect(() => subscribeChannelRead(() => setReadTick((t) => t + 1)), []);
  const manuallyUnreadRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    manuallyUnreadRef.current.clear();
  }, [channel.id]);

  // Mark viewed standalone root messages and any open topic read in both the
  // shared read-watermark store and linked channel-backed agent threads.
  useEffect(() => {
    if (!chat.loaded) return;
    const updates: { rootId: string; at: number }[] = [];
    const readTopicIds = new Set<string>();
    for (const root of rootMessages) {
      if (manuallyUnreadRef.current.has(root.id)) continue;
      const replies = repliesByRoot.get(root.id);
      if (!replies?.length) {
        updates.push({ rootId: root.id, at: root.createdAt });
        readTopicIds.add(root.id);
      }
    }
    if (openRoot && !manuallyUnreadRef.current.has(openRoot.id)) {
      const latest = Math.max(
        openRoot.createdAt,
        ...openReplies.map((r) => r.createdAt)
      );
      updates.push({ rootId: openRoot.id, at: latest });
      readTopicIds.add(openRoot.id);
    }
    markChannelTopicsRead(updates);
    for (const { client, thread } of channelEntries) {
      if (
        thread.unread &&
        client.state === 'online' &&
        thread.channelReplyTo &&
        readTopicIds.has(thread.channelReplyTo) &&
        !isThreadManuallyUnread(keyOf(client, thread))
      ) {
        void client
          .call('PATCH', `threads/${thread.id}`, { unread: false })
          .catch(() => {});
      }
    }
  }, [
    chat.loaded,
    rootMessages,
    repliesByRoot,
    openRoot,
    openReplies,
    channelEntries,
  ]);

  const isMessageUnread = (msg: ChannelMessage): boolean => {
    void readTick;
    const rootId = msg.replyTo ?? msg.id;
    if (isChannelTopicManualUnread(rootId)) return true;
    const replies = repliesByRoot.get(rootId) ?? [];
    const latestAt = msg.replyTo
      ? msg.createdAt
      : Math.max(msg.createdAt, ...replies.map((r) => r.createdAt));
    if (latestAt > getChannelReadAt(rootId)) return true;
    return channelEntries.some(
      (e) => e.thread.channelReplyTo === rootId && e.thread.unread
    );
  };

  const toggleMessageUnread = (msg: ChannelMessage, nextUnread: boolean) => {
    const rootId = msg.replyTo ?? msg.id;
    const replies = repliesByRoot.get(rootId) ?? [];
    const latestAt = Math.max(
      Date.now(),
      msg.createdAt,
      ...replies.map((r) => r.createdAt)
    );
    if (nextUnread) {
      manuallyUnreadRef.current.add(rootId);
      setChannelTopicReadAt(rootId, Math.max(0, msg.createdAt - 1), true);
    } else {
      manuallyUnreadRef.current.delete(rootId);
      markChannelTopicRead(rootId, latestAt);
    }
    for (const { client, thread } of channelEntries) {
      if (
        client.state === 'online' &&
        thread.channelReplyTo === rootId &&
        Boolean(thread.unread) !== nextUnread
      ) {
        markThreadUnreadState(
          client,
          thread.id,
          keyOf(client, thread),
          nextUnread,
          true
        );
      }
    }
  };

  // Auto-scroll thread panel only when near the bottom (or right after opening / posting).
  const prevReplyCount = useRef(0);
  const forceThreadScroll = useRef(true);
  useEffect(() => {
    forceThreadScroll.current = true;
    prevReplyCount.current = 0;
  }, [openRootId]);
  useEffect(() => {
    const el = threadBox.current;
    if (!el) return;
    if (openReplies.length > prevReplyCount.current) {
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      if (forceThreadScroll.current || nearBottom) {
        el.scrollTop = el.scrollHeight;
      }
      forceThreadScroll.current = false;
    }
    prevReplyCount.current = openReplies.length;
  }, [openReplies.length, openRootId]);

  const lastThreadTrigger = useRef<string | null>(null);
  const openThread = (rootId: string | undefined) => {
    const closing = !rootId ? (openRootId ?? lastThreadTrigger.current) : null;
    setInspectRef(null);
    if (rootId) {
      lastThreadTrigger.current = rootId;
      openChannelThreads.set(channel.id, rootId);
    } else {
      openChannelThreads.delete(channel.id);
    }
    setOpenRootId(rootId);
    if (closing) {
      requestAnimationFrame(() => {
        const row = feedBox.current?.querySelector(
          `[data-message-id="${closing}"]`
        );
        const btn = row?.querySelector<HTMLButtonElement>(
          '.thread-bar, [aria-label="Reply in topic"]'
        );
        btn?.focus();
      });
    }
  };

  // Resolve a `threadRef` (`machine/t_...`) to a live Entry in `world` for Inspect run.
  const entryByRef = useCallbackMap(all);
  const inspectEntry = inspectRef ? entryByRef.get(inspectRef) : undefined;
  const panelOpen = Boolean(openRoot || inspectEntry);

  // Resizable side panel geometry (same as AgentPage).
  const room = useRoom(sidebar);
  const windowWidth = useWindowWidth();
  const most = Math.max(
    PANEL.least,
    Math.min(
      Math.round((windowWidth - sidebar) * 0.65),
      windowWidth - sidebar - PANEL.feed
    )
  );
  const wide = Math.min(Math.max(panelWidth, PANEL.least), most);
  const resize = (next: number) =>
    setPanelWidth(Math.round(Math.min(Math.max(next, PANEL.least), most)));

  useEffect(() => {
    if (!panelOpen) return;
    const close = (e: KeyboardEvent) => {
      if (!escapes(e)) return;
      e.preventDefault();
      if (inspectEntry) setInspectRef(null);
      else openThread(undefined);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- openThread closes over current channel/openRootId
  }, [panelOpen, inspectEntry, openRootId, channel.id]);

  useEffect(() => {
    const onToggle = (e: Event) => {
      if (e.defaultPrevented) return;
      setTerminalOpen((v) => !v);
    };
    window.addEventListener(TERMINAL_TOGGLE, onToggle);
    return () => window.removeEventListener(TERMINAL_TOGGLE, onToggle);
  }, []);

  // Active agent threads working on topics of this channel, grouped by topic root id.
  const workingByTopic = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const e of channelEntries) {
      if (e.thread.status !== 'working' || !e.thread.channelReplyTo) continue;
      const name = membersById.get(e.thread.member ?? '')?.name;
      if (!name) continue;
      const list = map.get(e.thread.channelReplyTo) ?? [];
      if (!list.includes(name)) list.push(name);
      map.set(e.thread.channelReplyTo, list);
    }
    return map;
  }, [channelEntries, membersById]);
  const topicWorking = openRoot ? (workingByTopic.get(openRoot.id) ?? []) : [];

  const terminalChatReady =
    terminalOnline && Boolean(terminalClient?.machine?.channelChat);
  const composerClient =
    (terminalChatReady ? terminalClient : undefined) ??
    chat.clients[0] ??
    terminalClient ??
    clients[0];
  const composerFolder =
    (composerClient === terminalClient ? terminalMember?.folder : undefined) ??
    participating.find(
      (m) =>
        composerClient && clientOf(clients, m) === composerClient && m.folder
    )?.folder ??
    terminalMember?.folder ??
    '';

  const hasOnlineMachine = clients.some((c) => c.state === 'online');

  const attachmentClientFor = (
    msg: ChannelMessage,
    attId: string
  ): Client | undefined => {
    const hasAtt = (c: Client) =>
      c.state === 'online' &&
      c
        .channelMessagesOf(channel.id)
        .some(
          (m) => m.id === msg.id && m.attachments?.some((a) => a.id === attId)
        );
    // Prefer the authoring member's host machine so we fetch the original file
    // bytes instead of hitting a synced copy that only holds attachment metadata.
    if (msg.author.kind === 'member') {
      const authorMember = membersById.get(msg.author.id);
      const authorHost = authorMember
        ? clientOf(chat.clients, authorMember)
        : undefined;
      if (authorHost && hasAtt(authorHost)) return authorHost;
    } else if (composerClient && hasAtt(composerClient)) {
      return composerClient;
    }
    return (
      chat.clients.find(hasAtt) ??
      (composerClient?.state === 'online' ? composerClient : undefined)
    );
  };

  // Mention-only routing: only explicitly @mentioned channel members are woken.
  const resolveTargets = (text: string): Member[] => {
    const allMentioned = mentionedMembers(text, project.members);
    const participatingIds = new Set(participating.map((m) => m.id));
    const excluded = allMentioned.filter((m) => !participatingIds.has(m.id));
    if (excluded.length) {
      throw new Error(
        `${excluded.map((m) => m.name).join(', ')} ${excluded.length === 1 ? 'is' : 'are'} not in #${channel.name}. Edit the channel to add them.`
      );
    }
    if (!allMentioned.length) return [];
    const offline = allMentioned.filter(
      (m) => clientOf(clients, m)?.state !== 'online'
    );
    if (offline.length) {
      throw new Error(
        `${offline.map((m) => `${m.name} (${m.machine})`).join(', ')} ${offline.length === 1 ? 'is' : 'are'} offline.`
      );
    }
    const outdated = allMentioned.filter(
      (m) => !clientOf(clients, m)?.machine?.channelChat
    );
    if (outdated.length) {
      throw new Error(
        `Update Agent Kit on ${[...new Set(outdated.map((m) => m.machine))].join(', ')} to use channel chat.`
      );
    }
    return allMentioned;
  };

  const sendMain = async (message: SendMessage) => {
    setProblem(null);
    const targets = resolveTargets(message.text);
    forceFeedScroll.current = true;
    await chat.postMessage(message.text, {
      targets,
      attachments: message.attachments,
      sourceClient: composerClient,
      onWarning: setProblem,
    });
  };

  const sendReply = async (message: SendMessage) => {
    if (!openRoot) return;
    setProblem(null);
    const targets = resolveTargets(message.text);
    forceThreadScroll.current = true;
    const posted = await chat.postMessage(message.text, {
      replyTo: openRoot.id,
      targets,
      attachments: message.attachments,
      sourceClient: composerClient,
      onWarning: setProblem,
    });
    markChannelTopicRead(openRoot.id, Math.max(Date.now(), posted.createdAt));
    if (alsoSendToChannel) {
      setAlsoSendToChannel(false);
      await chat.postMessage(message.text, {
        targets: [],
        attachments: message.attachments,
        sourceClient: composerClient,
      });
    }
  };

  const memberNames = useMemo(
    () => project.members.map((m) => m.name),
    [project.members]
  );

  const onReact = (messageId: string, emoji: string) => {
    void chat.toggleReaction(messageId, emoji).catch((err: unknown) => {
      setProblem(err instanceof Error ? err.message : 'Reaction failed.');
    });
  };

  const agentSuggestions = participating.map((m) => ({
    id: m.id,
    name: m.name,
    sub:
      [
        project.head === m.id && 'Head of staff',
        moreThanOne && m.machine,
        !isMemberOnline(m) && 'offline',
      ]
        .filter(Boolean)
        .join(' · ') || undefined,
  }));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="agent-page"
        data-panel={panelOpen ? (room ? 'beside' : 'over') : undefined}
        style={
          panelOpen && room
            ? { gridTemplateColumns: `minmax(0, 1fr) ${wide}px` }
            : !panelOpen
              ? { gridTemplateColumns: 'minmax(0, 1fr)' }
              : undefined
        }
      >
        <div
          className="agent-feed relative flex min-h-0 min-w-0 flex-col"
          onDragOver={(e) => {
            if (!chat.supported) return;
            if (!e.dataTransfer.types.includes('Files')) return;
            e.preventDefault();
            setDraggingPane(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null))
              setDraggingPane(false);
          }}
          onDrop={() => setDraggingPane(false)}
        >
          <Header before={before}>
            <nav
              aria-label="Way back"
              className="flex min-w-0 flex-1 items-center gap-1.5"
            >
              <ProjectBadge project={project} size="sm" />
              <button
                type="button"
                className="truncate text-muted-foreground hover:text-foreground"
                onClick={() => showPage({ kind: 'project', id: project.id })}
              >
                {project.name}
              </button>
              <span className="text-muted-foreground">/</span>
              <Hash
                size={15}
                strokeWidth={2}
                className="shrink-0 text-muted-foreground"
              />
              <h1 className="truncate font-medium">{channel.name}</h1>
              {channel.description && (
                <span
                  data-tip={channel.description}
                  data-tip-cut
                  className="ml-2 hidden truncate text-[13px] text-muted-foreground md:inline"
                >
                  {channel.description}
                </span>
              )}
            </nav>
            {participating.length > 0 && (
              <Popover.Root open={membersOpen} onOpenChange={setMembersOpen}>
                <Popover.Trigger asChild>
                  <button
                    type="button"
                    className="mr-1 hidden items-center gap-1 rounded-lg border bg-card px-1.5 py-1 transition-colors hover:bg-accent lg:flex"
                    aria-label="Channel members"
                    data-tip="View channel members"
                  >
                    {participating.slice(0, 4).map((m) => (
                      <AgentAvatar
                        key={m.id}
                        name={m.name}
                        color={m.color}
                        icon={m.icon}
                        size="xs"
                      />
                    ))}
                    <span className="px-0.5 text-[11.5px] font-medium tabular-nums text-muted-foreground">
                      {participating.length + 1}
                    </span>
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    align="end"
                    sideOffset={6}
                    collisionPadding={8}
                    aria-label={`Members of #${channel.name}`}
                    className="z-50 max-h-[var(--radix-popover-content-available-height)] w-64 overflow-y-auto rounded-xl border bg-popover p-2 text-[13px] text-popover-foreground shadow-pop outline-none"
                  >
                    <div className="px-2 pb-1.5 pt-0.5 text-xs font-medium text-muted-foreground">
                      {count(participating.length + 1, 'member', 'members')} in
                      #{channel.name}
                    </div>
                    <div className="flex flex-col gap-0.5">
                      <div className="flex items-center gap-2 rounded-lg px-2 py-1.5">
                        <PersonAvatar size="xs" />
                        <span className="truncate font-medium">You</span>
                      </div>
                      {participating.map((m) => {
                        const online = isMemberOnline(m);
                        return (
                          <button
                            key={m.id}
                            type="button"
                            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent"
                            onClick={() => {
                              setMembersOpen(false);
                              showPage({ kind: 'member', id: m.id });
                            }}
                          >
                            <AgentAvatar
                              name={m.name}
                              color={m.color}
                              icon={m.icon}
                              size="xs"
                              offline={!online}
                            />
                            <span className="min-w-0 flex-1 truncate font-medium">
                              {m.name}
                            </span>
                            <span className="shrink-0 text-[11.5px] text-muted-foreground">
                              {!online
                                ? 'offline'
                                : moreThanOne
                                  ? m.machine
                                  : 'online'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="mt-1.5 border-t pt-1.5">
                      <button
                        type="button"
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                        onClick={() => {
                          setMembersOpen(false);
                          setAsk({ kind: 'edit-channel', project, channel });
                        }}
                      >
                        <Pencil size={13} strokeWidth={1.75} />
                        Edit channel members
                      </button>
                    </div>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            )}
            {terminalClient && terminalMember && (
              <TerminalButton
                open={terminalOpen}
                disabled={!terminalOnline}
                onClick={() => setTerminalOpen((v) => !v)}
              />
            )}
            <ChannelMenu
              project={project}
              channel={channel}
              onAsk={setAsk}
              trigger={
                <IconButton
                  icon={Ellipsis}
                  label={`Actions for #${channel.name}`}
                />
              }
            />
          </Header>
          {draggingPane && (
            <div className="drop-overlay">
              <Paperclip
                size={24}
                strokeWidth={1.75}
                className="text-foreground"
              />
              <div className="text-[14px] font-semibold">
                Drop files to share in #{channel.name}
              </div>
              <div className="text-xs text-muted-foreground">
                Pictures, documents, logs, any file
              </div>
            </div>
          )}
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={feedBox}
              className="min-h-0 flex-1 overflow-y-auto pb-4 pt-3"
            >
              <div className="flex min-h-full w-full flex-col justify-end">
                {problem && (
                  <p role="alert" className="mb-3 px-5 text-destructive-text">
                    {problem}
                  </p>
                )}
                {!chat.supported && chat.loaded && (
                  <div className="mb-4 px-5">
                    <Banner icon={CircleAlert} tone="problem">
                      {hasOnlineMachine
                        ? `Update Agent Kit on your connected machines to use shared channel discussions, topics, and reactions in #${channel.name}.`
                        : `Connect a machine to view and send messages in #${channel.name}.`}
                    </Banner>
                  </div>
                )}
                {chat.supported && chat.loaded && (
                  <div
                    className={
                      rootMessages.length > 0
                        ? 'px-5 pb-3 pt-4'
                        : 'max-w-[520px] px-5 py-10'
                    }
                  >
                    {!rootMessages.length && (
                      <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-accent text-foreground">
                        <Hash size={18} strokeWidth={2} />
                      </div>
                    )}
                    <h2
                      className={
                        rootMessages.length > 0
                          ? 'text-[15px] font-semibold'
                          : 'text-base font-semibold'
                      }
                    >
                      #{channel.name}
                    </h2>
                    {channel.description && (
                      <p className="mt-1 text-[13px] text-muted-foreground">
                        {channel.description}
                      </p>
                    )}
                    {!rootMessages.length && (
                      <p className="mt-2 text-[13px] text-muted-foreground">
                        {participating.length > 0
                          ? `Shared room for ${participating.map((m) => m.name).join(', ')}. Mention @Agent to start a topic, reply in topics, or react to messages.`
                          : 'Add agents to this channel to start discussing here.'}
                      </p>
                    )}
                  </div>
                )}

                <div
                  className="flex flex-col"
                  role="log"
                  aria-label={`Messages in #${channel.name}`}
                >
                  {dayGroups.map((group) => {
                    const collapsed = collapsedDays.has(group.key);
                    const unreadInGroup =
                      group.items.filter(isMessageUnread).length;
                    return (
                      <div key={group.key} data-day-key={group.key}>
                        <DayDivider
                          label={group.label}
                          collapsed={collapsed}
                          hiddenCount={group.items.length}
                          unreadCount={unreadInGroup}
                          dayKey={group.key}
                          onToggle={() => toggleDay(group.key)}
                        />
                        {!collapsed &&
                          group.items.map((msg, i) => {
                            const prev = group.items[i - 1];
                            const sameAuthor =
                              prev &&
                              prev.author.kind === msg.author.kind &&
                              (prev.author.kind === 'person' ||
                                (msg.author.kind === 'member' &&
                                  prev.author.id === msg.author.id));
                            const compact = Boolean(
                              sameAuthor &&
                                msg.createdAt - prev!.createdAt <
                                  GROUP_WINDOW_MS &&
                                !repliesByRoot.get(prev!.id)?.length &&
                                !workingByTopic.get(prev!.id)?.length
                            );
                            const canInspect = Boolean(
                              msg.threadRef && entryByRef.has(msg.threadRef)
                            );
                            return (
                              <ChannelMessageRow
                                key={msg.id}
                                message={msg}
                                compact={compact}
                                shown={openRootId === msg.id}
                                membersById={membersById}
                                memberNames={memberNames}
                                moreThanOne={moreThanOne}
                                replies={repliesByRoot.get(msg.id)}
                                workingNames={workingByTopic.get(msg.id)}
                                attachmentClient={(attId) =>
                                  attachmentClientFor(msg, attId)
                                }
                                onAttachmentProblem={setProblem}
                                onReply={() => openThread(msg.id)}
                                onReact={(emoji) => onReact(msg.id, emoji)}
                                canInspect={canInspect}
                                onInspect={
                                  msg.threadRef
                                    ? () => setInspectRef(msg.threadRef!)
                                    : undefined
                                }
                                unread={isMessageUnread(msg)}
                                onToggleUnread={(next) =>
                                  toggleMessageUnread(msg, next)
                                }
                              />
                            );
                          })}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
            <UnreadJumpPill
              scrollerRef={feedBox}
              signature={rootMessages
                .filter(isMessageUnread)
                .map((m) => m.id)
                .join(',')}
              singular="message"
              plural="messages"
              onBeforeJump={(el) => {
                const day = el.dataset.unreadDay;
                if (day) {
                  setCollapsedDays((prev) => {
                    if (!prev.has(day)) return prev;
                    const next = new Set(prev);
                    next.delete(day);
                    return next;
                  });
                }
              }}
            />
          </div>

          {composerClient && (
            <div className="w-full px-5 pb-4">
              <Composer
                key={`channel:${channel.id}`}
                client={composerClient}
                clients={clients}
                folder={composerFolder}
                workspaceFolder={composerFolder || undefined}
                draftKey={`channel/${project.id}/${channel.id}`}
                commands={[]}
                placeholder={`Message #${channel.name}`}
                working={false}
                off={!chat.supported}
                agents={agentSuggestions}
                onSend={sendMain}
                onStop={() => {}}
              />
            </div>
          )}

          {terminalClient && terminalMember && (
            <TerminalDrawer
              open={terminalOpen}
              client={terminalClient}
              folder={terminalMember.folder}
              onClose={() => setTerminalOpen(false)}
            />
          )}
        </div>

        {panelOpen && (
          <aside
            ref={panelBox}
            className="topic-panel"
            aria-label={
              inspectEntry
                ? `Run: ${inspectEntry.thread.title}`
                : `Topic in #${channel.name}`
            }
          >
            {room && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize the topic panel"
                aria-valuenow={wide}
                aria-valuemin={PANEL.least}
                aria-valuemax={most}
                tabIndex={0}
                className="panel-edge"
                onPointerDown={(e) => {
                  const target = e.currentTarget;
                  target.setPointerCapture(e.pointerId);
                  const startX = e.clientX;
                  const startW = wide;
                  const onMove = (move: PointerEvent) =>
                    resize(startW + (startX - move.clientX));
                  const onEnd = () => {
                    target.removeEventListener('pointermove', onMove);
                    target.removeEventListener('pointerup', onEnd);
                    target.removeEventListener('pointercancel', onEnd);
                  };
                  target.addEventListener('pointermove', onMove);
                  target.addEventListener('pointerup', onEnd);
                  target.addEventListener('pointercancel', onEnd);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft') resize(wide + 24);
                  if (e.key === 'ArrowRight') resize(wide - 24);
                }}
              />
            )}

            {inspectEntry ? (
              <Safe
                key={inspectEntry.key}
                instead={
                  <Failed
                    title="This run could not be shown"
                    about="Something went wrong while rendering the agent thread."
                  />
                }
              >
                <ThreadView
                  entry={inspectEntry}
                  before={!room ? before : null}
                  toRequest={0}
                  moreThanOne={moreThanOne}
                  panel={{
                    narrow: !room,
                    backLabel: openRoot ? 'Back to topic' : undefined,
                    onClose: () => setInspectRef(null),
                    onPage: () => {
                      setInspectRef(null);
                      open(inspectEntry.key);
                    },
                  }}
                />
              </Safe>
            ) : openRoot ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <header
                  className={cn(
                    'drag flex h-12 shrink-0 items-center gap-2 border-b pr-3',
                    !room && before ? 'beside-lights' : 'pl-4'
                  )}
                >
                  {!room && before}
                  <MessageSquare
                    size={15}
                    strokeWidth={1.75}
                    className="shrink-0 text-muted-foreground"
                  />
                  <h2 className="text-[14px] font-semibold">Topic</h2>
                  <span className="truncate text-[12.5px] text-muted-foreground">
                    #{channel.name}
                  </span>
                  <span className="ml-auto" />
                  <DropdownMenu>
                    <DropdownMenu.Trigger asChild>
                      <IconButton
                        icon={Ellipsis}
                        label={`Actions for topic in #${channel.name}`}
                      />
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content align="end" className="min-w-[196px]">
                      {openRoot.text && (
                        <MenuItem
                          icon={Copy}
                          onSelect={() =>
                            void navigator.clipboard.writeText(openRoot.text)
                          }
                        >
                          Copy topic message
                        </MenuItem>
                      )}
                      {openRoot.threadRef &&
                        entryByRef.has(openRoot.threadRef) && (
                          <MenuItem
                            icon={ExternalLink}
                            onSelect={() => setInspectRef(openRoot.threadRef!)}
                          >
                            Inspect agent run
                          </MenuItem>
                        )}
                      <MenuItem icon={X} onSelect={() => openThread(undefined)}>
                        Close topic
                      </MenuItem>
                    </DropdownMenu.Content>
                  </DropdownMenu>
                  <IconButton
                    icon={X}
                    label="Close topic"
                    keys="Esc"
                    onClick={() => openThread(undefined)}
                  />
                </header>
                <div
                  ref={threadBox}
                  className="min-h-0 flex-1 overflow-y-auto py-3"
                >
                  <ChannelMessageRow
                    message={openRoot}
                    compact={false}
                    membersById={membersById}
                    memberNames={memberNames}
                    moreThanOne={moreThanOne}
                    inThreadPanel
                    attachmentClient={(attId) =>
                      attachmentClientFor(openRoot, attId)
                    }
                    onAttachmentProblem={setProblem}
                    onReact={(emoji) => onReact(openRoot.id, emoji)}
                    canInspect={Boolean(
                      openRoot.threadRef && entryByRef.has(openRoot.threadRef)
                    )}
                    onInspect={
                      openRoot.threadRef
                        ? () => setInspectRef(openRoot.threadRef!)
                        : undefined
                    }
                    unread={isMessageUnread(openRoot)}
                    onToggleUnread={(next) =>
                      toggleMessageUnread(openRoot, next)
                    }
                  />
                  <div className="mt-1 flex flex-col">
                    {openReplies.map((reply, i) => {
                      const prev = openReplies[i - 1];
                      const sameAuthor =
                        prev &&
                        prev.author.kind === reply.author.kind &&
                        (prev.author.kind === 'person' ||
                          (reply.author.kind === 'member' &&
                            prev.author.id === reply.author.id));
                      const compact = Boolean(
                        sameAuthor &&
                          reply.createdAt - prev!.createdAt < GROUP_WINDOW_MS
                      );
                      return (
                        <ChannelMessageRow
                          key={reply.id}
                          message={reply}
                          compact={compact}
                          membersById={membersById}
                          memberNames={memberNames}
                          moreThanOne={moreThanOne}
                          inThreadPanel
                          attachmentClient={(attId) =>
                            attachmentClientFor(reply, attId)
                          }
                          onAttachmentProblem={setProblem}
                          onReact={(emoji) => onReact(reply.id, emoji)}
                          canInspect={Boolean(
                            reply.threadRef && entryByRef.has(reply.threadRef)
                          )}
                          onInspect={
                            reply.threadRef
                              ? () => setInspectRef(reply.threadRef!)
                              : undefined
                          }
                          unread={isMessageUnread(reply)}
                          onToggleUnread={(next) =>
                            toggleMessageUnread(reply, next)
                          }
                        />
                      );
                    })}
                  </div>
                  {topicWorking.length > 0 && (
                    <div className="channel-typing px-5" role="status">
                      <Spin size={12} />
                      <span>
                        {topicWorking.join(', ')}{' '}
                        {topicWorking.length === 1 ? 'is' : 'are'} replying…
                      </span>
                    </div>
                  )}
                </div>
                {composerClient && (
                  <div className="w-full px-4 pb-3">
                    <Composer
                      key={`thread:${openRoot.id}`}
                      client={composerClient}
                      clients={clients}
                      folder={composerFolder}
                      workspaceFolder={composerFolder || undefined}
                      draftKey={`channel-thread/${project.id}/${channel.id}/${openRoot.id}`}
                      commands={[]}
                      placeholder="Reply…"
                      working={false}
                      off={!chat.supported}
                      agents={agentSuggestions}
                      left={
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={alsoSendToChannel}
                          className="inline-flex min-w-0 cursor-pointer select-none items-center gap-1.5 px-1 text-xs text-muted-foreground hover:text-foreground"
                          onClick={() => setAlsoSendToChannel((v) => !v)}
                        >
                          <span
                            aria-hidden="true"
                            className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors ${
                              alsoSendToChannel
                                ? 'border-foreground bg-foreground text-background'
                                : 'border-border bg-card'
                            }`}
                          >
                            {alsoSendToChannel && (
                              <Check size={10} strokeWidth={3} />
                            )}
                          </span>
                          <span className="truncate">
                            Also send to #{channel.name}
                          </span>
                        </button>
                      }
                      onSend={sendReply}
                      onStop={() => {}}
                    />
                  </div>
                )}
              </div>
            ) : null}
          </aside>
        )}
      </div>

      <Asked ask={ask} onClose={() => setAsk(null)} />
    </div>
  );
}

/** Maps `machine/t_...` references to loaded world entries. */
function useCallbackMap(all: Entry[]) {
  return useMemo(() => {
    const map = new Map<string, Entry>();
    for (const entry of all) {
      const name = entry.client.machine?.name;
      if (name) map.set(`${name}/${entry.thread.id}`, entry);
      map.set(entry.thread.id, entry);
    }
    return map;
  }, [all]);
}
