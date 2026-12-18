import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  Channel,
  ChannelMessage,
  Member,
  Project,
  SendMessage,
} from '@agent-kit/protocol';
import { DropdownMenu, MarkdownRenderer, Popover } from '@agent-kit/ui';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Ellipsis,
  ExternalLink,
  Hash,
  MessageSquare,
  SmilePlus,
  X,
} from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import { escapes, PANEL } from './AgentPage.tsx';
import { useRoom, useWindowWidth } from './Activity.tsx';
import {
  PICKER_EMOJIS,
  QUICK_EMOJIS,
  reactionSummary,
  useChannelChat,
} from './channels.ts';
import { Composer } from './Composer.tsx';
import { useStored } from './hooks.ts';
import { FILES } from './opening.tsx';
import { Asked, ChannelMenu, type Ask } from './Projects.tsx';
import {
  channelMembersOf,
  clientOf,
  mentionedMembers,
  pausedOf,
  threadsOfChannel,
  useProjects,
} from './projects.ts';
import { Failed, Safe } from './Safe.tsx';
import { ConnectionBanner } from './Service.tsx';
import {
  TERMINAL_TOGGLE,
  TerminalButton,
  TerminalDrawer,
} from './TerminalDrawer.tsx';
import { Header, NO_ACTIVITY, ThreadView } from './ThreadView.tsx';
import { Banner, CopyButton, IconButton, MenuItem, Spin } from './ui.tsx';
import { ago, clock, count } from './words.ts';
import { useWorld, type Entry } from './world.ts';

// Slack-like shared channel inside a project: linear multi-agent discussion
// stream, right-hand Slack Thread Panel, @Agent mentions, emoji reactions, and
// live cross-machine history sync.

/** The open Slack thread root per channel, while the app runs. */
const openChannelThreads = new Map<string, string>();
/** The default agent (or '__none__' for note-only) per channel. */
const lastChannelMembers = new Map<string, string>();

const NONE = '__none__';
const GROUP_WINDOW_MS = 5 * 60_000;

function EmojiPickerButton({
  onPick,
  compact = false,
}: {
  onPick: (emoji: string) => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={compact ? 'reaction-add' : 'channel-action-btn'}
          aria-label="Add reaction"
          data-tip="Add reaction"
        >
          <SmilePlus size={compact ? 13 : 14} strokeWidth={1.75} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          aria-label="Choose a reaction"
          className="emoji-picker"
          onKeyDown={(e) => {
            if (e.key === 'Escape') e.stopPropagation();
          }}
        >
          {PICKER_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              className="emoji-choice"
              aria-label={`React with ${emoji}`}
              onClick={() => {
                setOpen(false);
                onPick(emoji);
              }}
            >
              {emoji}
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ChannelMessageRow({
  message,
  compact,
  membersById,
  moreThanOne,
  replies,
  now,
  inThreadPanel = false,
  onReply,
  onReact,
  onInspect,
  canInspect,
}: {
  message: ChannelMessage;
  compact: boolean;
  membersById: Map<string, Member>;
  moreThanOne: boolean;
  replies?: ChannelMessage[];
  now: number;
  inThreadPanel?: boolean;
  onReply?: () => void;
  onReact: (emoji: string) => void;
  onInspect?: () => void;
  canInspect?: boolean;
}) {
  const isPerson = message.author.kind === 'person';
  const member =
    message.author.kind === 'member'
      ? membersById.get(message.author.id)
      : undefined;
  const authorName =
    message.author.kind === 'person'
      ? 'You'
      : (member?.name ?? message.author.name);
  const reactions = reactionSummary(message.reactions);

  // Unique participants in the Slack thread for the inline summary bar.
  const replyParticipants = useMemo(() => {
    if (!replies?.length) return [];
    const seen = new Set<string>();
    const out: { key: string; label: string; isPerson: boolean }[] = [];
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
      });
    }
    return out;
  }, [replies, membersById]);

  const lastReply = replies?.at(-1);

  return (
    <article
      className="channel-msg"
      data-compact={compact || undefined}
      data-message-id={message.id}
      aria-label={`Message from ${authorName}`}
    >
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
        ) : (
          <span
            className="channel-msg-avatar"
            data-person={isPerson || undefined}
            aria-hidden="true"
          >
            {isPerson ? 'Y' : authorName.slice(0, 1).toUpperCase()}
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        {!compact && (
          <header className="mb-0.5 flex flex-wrap items-baseline gap-1.5">
            <span className="text-[13.5px] font-semibold text-foreground">
              {authorName}
            </span>
            {!isPerson && member && moreThanOne && (
              <span className="text-[11.5px] text-muted-foreground">
                · {member.machine}
              </span>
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
        <div className="channel-msg-body">
          <MarkdownRenderer
            className="md"
            content={message.text}
            parts={FILES}
            math
          />
        </div>
        {reactions.length > 0 && (
          <div className="reaction-bar" role="group" aria-label="Reactions">
            {reactions.map((r) => (
              <button
                key={r.emoji}
                type="button"
                className="reaction-pill"
                data-mine={r.mine || undefined}
                aria-pressed={r.mine}
                aria-label={`${r.emoji} ${r.count}, reacted by ${r.names.join(', ')}`}
                data-tip={r.names.join(', ')}
                onClick={() => onReact(r.emoji)}
              >
                <span className="emoji">{r.emoji}</span>
                <span className="tabular-nums">{r.count}</span>
              </button>
            ))}
            <EmojiPickerButton compact onPick={onReact} />
          </div>
        )}
        {!inThreadPanel && replies && replies.length > 0 && onReply && (
          <button type="button" className="thread-bar" onClick={onReply}>
            <span className="flex items-center -space-x-1" aria-hidden="true">
              {replyParticipants.slice(0, 3).map((p) => (
                <span
                  key={p.key}
                  className="thread-bar-avatar"
                  data-person={p.isPerson || undefined}
                >
                  {p.isPerson ? 'Y' : p.label.slice(0, 1).toUpperCase()}
                </span>
              ))}
            </span>
            <span className="font-medium text-info-text">
              {count(replies.length, 'reply', 'replies')}
            </span>
            {lastReply && (
              <span className="text-muted-foreground">
                Last reply {ago(lastReply.createdAt, now)}
              </span>
            )}
            <ChevronRight
              size={13}
              strokeWidth={1.75}
              className="ml-auto shrink-0 text-muted-foreground"
            />
          </button>
        )}
      </div>
      <div
        className="channel-msg-actions"
        role="toolbar"
        aria-label="Message actions"
      >
        {QUICK_EMOJIS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            className="channel-action-btn emoji"
            aria-label={`React with ${emoji}`}
            data-tip={`React ${emoji}`}
            onClick={() => onReact(emoji)}
          >
            {emoji}
          </button>
        ))}
        <EmojiPickerButton onPick={onReact} />
        <CopyButton
          text={message.text}
          label="Copy message"
          className="channel-action-btn h-6 w-auto"
        />
        {!inThreadPanel && onReply && (
          <button
            type="button"
            className="channel-action-btn"
            aria-label="Reply in thread"
            data-tip="Reply in thread"
            onClick={onReply}
          >
            <MessageSquare size={14} strokeWidth={1.75} />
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
  const defaultMember =
    participating.find((m) => m.id === project.head && isMemberOnline(m)) ??
    onlineParticipating[0] ??
    participating.find((m) => m.id === project.head) ??
    participating[0];

  const [pickedMemberId, setPickedMemberId] = useState<string>(
    () => lastChannelMembers.get(channel.id) ?? defaultMember?.id ?? NONE
  );

  // Keep open thread state in sync when navigating between channels.
  useEffect(() => {
    setOpenRootId(openChannelThreads.get(channel.id));
    setInspectRef(null);
    setProblem(null);
    setPickedMemberId(
      lastChannelMembers.get(channel.id) ?? defaultMember?.id ?? NONE
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset on channel switch
  }, [channel.id]);

  const targetMember =
    pickedMemberId === NONE
      ? undefined
      : (participating.find((m) => m.id === pickedMemberId) ?? defaultMember);
  const targetClient = targetMember
    ? clientOf(clients, targetMember)
    : undefined;
  const targetOnline = targetClient?.state === 'online';

  const fallbackOnlineMember = onlineParticipating[0];
  const fallbackOnlineClient = fallbackOnlineMember
    ? clientOf(clients, fallbackOnlineMember)
    : undefined;

  const selectMember = (id: string) => {
    setPickedMemberId(id);
    lastChannelMembers.set(channel.id, id);
  };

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
          '.thread-bar, [aria-label="Reply in thread"]'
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handlers read current panel state
  }, [panelOpen, inspectEntry]);

  useEffect(() => {
    const onToggle = () => setTerminalOpen((v) => !v);
    window.addEventListener(TERMINAL_TOGGLE, onToggle);
    return () => window.removeEventListener(TERMINAL_TOGGLE, onToggle);
  }, []);

  // Active agent threads working on this channel (for live "Lead is replying..." indicators).
  const channelEntries = threadsOfChannel(all, project, channel);
  const mainWorking = [
    ...new Set(
      channelEntries
        .filter(
          (e) => e.thread.status === 'working' && !e.thread.channelReplyTo
        )
        .map((e) => membersById.get(e.thread.member ?? '')?.name)
        .filter((n): n is string => Boolean(n))
    ),
  ];
  const threadWorking = openRoot
    ? [
        ...new Set(
          channelEntries
            .filter(
              (e) =>
                e.thread.status === 'working' &&
                e.thread.channelReplyTo === openRoot.id
            )
            .map((e) => membersById.get(e.thread.member ?? '')?.name)
            .filter((n): n is string => Boolean(n))
        ),
      ]
    : [];

  const composerClient =
    (targetOnline ? targetClient : undefined) ??
    fallbackOnlineClient ??
    clients.find((c) => c.state === 'online' && c.machine?.channelChat) ??
    targetClient ??
    clients[0];
  const composerFolder =
    (targetOnline ? targetMember?.folder : undefined) ??
    fallbackOnlineMember?.folder ??
    targetMember?.folder ??
    '';

  const resolveTargets = (
    text: string,
    defaultForContext?: Member
  ): Member[] => {
    const allMentioned = mentionedMembers(text, project.members);
    const participatingIds = new Set(participating.map((m) => m.id));
    const excluded = allMentioned.filter((m) => !participatingIds.has(m.id));
    if (excluded.length) {
      throw new Error(
        `${excluded.map((m) => m.name).join(', ')} ${excluded.length === 1 ? 'is' : 'are'} not in #${channel.name}. Edit the channel to add them.`
      );
    }
    if (allMentioned.length > 0) {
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
    }
    if (!defaultForContext) return [];
    const c = clientOf(clients, defaultForContext);
    if (c?.state !== 'online' || !c.machine?.channelChat) return [];
    return [defaultForContext];
  };

  const sendMain = async (message: SendMessage) => {
    setProblem(null);
    const targets = resolveTargets(message.text, targetMember);
    forceFeedScroll.current = true;
    await chat.postMessage(message.text, { targets });
  };

  const sendReply = async (message: SendMessage) => {
    if (!openRoot) return;
    setProblem(null);
    // Default thread recipient: last participating agent in the thread, else channel default agent.
    const lastAgentMsg = [...openReplies, openRoot]
      .reverse()
      .find((m) => m.author.kind === 'member');
    const lastAgentId =
      lastAgentMsg?.author.kind === 'member'
        ? lastAgentMsg.author.id
        : undefined;
    const threadDefault =
      (lastAgentId
        ? participating.find((m) => m.id === lastAgentId)
        : undefined) ?? targetMember;
    const targets = resolveTargets(message.text, threadDefault);
    forceThreadScroll.current = true;
    await chat.postMessage(message.text, { replyTo: openRoot.id, targets });
  };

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

  const targetPicker = (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="flex min-w-0 max-w-[230px] items-center gap-1.5 rounded-md px-1.5 py-1 text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label="Default responder"
        >
          {targetMember ? (
            <>
              <AgentIcon kind={targetMember.agent} size={13} />
              <span className="truncate">Default: @{targetMember.name}</span>
            </>
          ) : (
            <span className="truncate text-muted-foreground">
              Mentions only
            </span>
          )}
          <ChevronDown size={12} strokeWidth={2} className="shrink-0" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content side="top" align="start" className="w-[280px]">
        {participating.map((m) => {
          const c = clientOf(clients, m);
          const isOnline = c?.state === 'online';
          const isHead = project.head === m.id;
          return (
            <MenuItem
              key={m.id}
              chosen={pickedMemberId === m.id}
              about={
                [
                  isHead && 'Head of staff',
                  moreThanOne && m.machine,
                  !isOnline && (c ? 'offline' : 'not connected'),
                  pausedOf(project, m) && 'paused',
                ]
                  .filter(Boolean)
                  .join(' · ') || undefined
              }
              onSelect={() => selectMember(m.id)}
            >
              @{m.name}
            </MenuItem>
          );
        })}
        <DropdownMenu.Separator />
        <MenuItem
          chosen={pickedMemberId === NONE}
          about="Post without waking an agent unless @mentioned"
          onSelect={() => selectMember(NONE)}
        >
          Mentions only (note)
        </MenuItem>
      </DropdownMenu.Content>
    </DropdownMenu>
  );

  const terminalClient = targetClient ?? fallbackOnlineClient;
  const terminalMember = targetMember ?? fallbackOnlineMember;
  const terminalOnline = terminalClient?.state === 'online';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Header before={before}>
        <nav
          aria-label="Way back"
          className="flex min-w-0 flex-1 items-center gap-1.5"
        >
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
            <span className="ml-2 hidden truncate text-[13px] text-muted-foreground md:inline">
              {channel.description}
            </span>
          )}
        </nav>
        {participating.length > 0 && (
          <div
            className="mr-1 hidden items-center gap-1 lg:flex"
            aria-label="Channel members"
          >
            {participating.slice(0, 4).map((m) => (
              <span
                key={m.id}
                className="channel-member-chip"
                data-tip={`${m.name} on ${m.machine}${isMemberOnline(m) ? '' : ' (offline)'}`}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{
                    background: isMemberOnline(m)
                      ? 'hsl(var(--info))'
                      : 'hsl(var(--muted-foreground) / 0.4)',
                  }}
                />
                {m.name}
              </span>
            ))}
          </div>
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
        <div className="agent-feed flex min-h-0 min-w-0 flex-col">
          <div
            ref={feedBox}
            className="min-h-0 flex-1 overflow-y-auto px-6 pb-4 pt-3"
          >
            <div className="mx-auto flex max-w-[760px] flex-col">
              {problem && (
                <p role="alert" className="mb-3 text-destructive-text">
                  {problem}
                </p>
              )}
              {!chat.supported && chat.loaded && (
                <div className="mb-4">
                  <Banner icon={CircleAlert} tone="problem">
                    Update Agent Kit on your connected machines to use shared
                    channel discussions, threads, and reactions in #
                    {channel.name}.
                  </Banner>
                </div>
              )}
              {chat.supported && !rootMessages.length && chat.loaded && (
                <div className="mx-auto max-w-[460px] py-14 text-center">
                  <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-accent text-foreground">
                    <Hash size={18} strokeWidth={2} />
                  </div>
                  <h2 className="text-base font-semibold">#{channel.name}</h2>
                  {channel.description && (
                    <p className="mt-1.5 text-[13.5px] text-muted-foreground">
                      {channel.description}
                    </p>
                  )}
                  <p className="mt-2 text-[13px] text-muted-foreground">
                    {participating.length > 0
                      ? `Shared room for ${participating.map((m) => m.name).join(', ')}. Mention @Agent to start a discussion, reply in threads, or react to messages.`
                      : 'Add agents to this channel to start discussing here.'}
                  </p>
                </div>
              )}

              <div
                className="flex flex-col gap-0.5"
                role="log"
                aria-label={`Messages in #${channel.name}`}
              >
                {rootMessages.map((msg, i) => {
                  const prev = rootMessages[i - 1];
                  const sameAuthor =
                    prev &&
                    prev.author.kind === msg.author.kind &&
                    (prev.author.kind === 'person' ||
                      (msg.author.kind === 'member' &&
                        prev.author.id === msg.author.id));
                  const compact = Boolean(
                    sameAuthor &&
                      msg.createdAt - prev!.createdAt < GROUP_WINDOW_MS &&
                      !repliesByRoot.get(prev!.id)?.length
                  );
                  const canInspect = Boolean(
                    msg.threadRef && entryByRef.has(msg.threadRef)
                  );
                  return (
                    <ChannelMessageRow
                      key={msg.id}
                      message={msg}
                      compact={compact}
                      membersById={membersById}
                      moreThanOne={moreThanOne}
                      replies={repliesByRoot.get(msg.id)}
                      now={now}
                      onReply={() => openThread(msg.id)}
                      onReact={(emoji) => onReact(msg.id, emoji)}
                      canInspect={canInspect}
                      onInspect={
                        msg.threadRef
                          ? () => setInspectRef(msg.threadRef!)
                          : undefined
                      }
                    />
                  );
                })}
              </div>

              {mainWorking.length > 0 && (
                <div className="channel-typing" role="status">
                  <Spin size={12} />
                  <span>
                    {mainWorking.join(', ')}{' '}
                    {mainWorking.length === 1 ? 'is' : 'are'} replying…
                  </span>
                </div>
              )}
            </div>
          </div>

          {composerClient && (
            <div className="mx-auto w-full max-w-[780px] px-4 pb-4">
              <div className="mb-2 flex flex-col gap-2 empty:hidden">
                {targetClient && <ConnectionBanner client={targetClient} />}
              </div>
              <Composer
                key={`channel:${channel.id}`}
                client={composerClient}
                clients={clients}
                folder={composerFolder}
                draftKey={`channel/${project.id}/${channel.id}`}
                commands={[]}
                placeholder={`Message #${channel.name} (type @ to mention an agent)`}
                working={false}
                off={!chat.supported}
                noAttach
                agents={agentSuggestions}
                left={targetPicker}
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
                : `Thread in #${channel.name}`
            }
          >
            {room && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize the thread panel"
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
                {openRoot && (
                  <div className="flex h-9 shrink-0 items-center gap-1.5 border-b px-3 text-xs text-muted-foreground">
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 hover:text-foreground"
                      onClick={() => setInspectRef(null)}
                    >
                      <ArrowLeft size={13} strokeWidth={1.75} />
                      Back to thread
                    </button>
                  </div>
                )}
                <ThreadView
                  entry={inspectEntry}
                  before={null}
                  toRequest={0}
                  activity={NO_ACTIVITY}
                  moreThanOne={moreThanOne}
                  panel={{
                    narrow: !room,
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
                <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
                  <MessageSquare
                    size={15}
                    strokeWidth={1.75}
                    className="shrink-0 text-muted-foreground"
                  />
                  <h2 className="text-[14px] font-semibold">Thread</h2>
                  <span className="truncate text-[12.5px] text-muted-foreground">
                    #{channel.name}
                  </span>
                  <span className="ml-auto" />
                  <IconButton
                    icon={X}
                    label="Close thread"
                    keys="Esc"
                    onClick={() => openThread(undefined)}
                  />
                </header>
                <div
                  ref={threadBox}
                  className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
                >
                  <ChannelMessageRow
                    message={openRoot}
                    compact={false}
                    membersById={membersById}
                    moreThanOne={moreThanOne}
                    now={now}
                    inThreadPanel
                    onReact={(emoji) => onReact(openRoot.id, emoji)}
                    canInspect={Boolean(
                      openRoot.threadRef && entryByRef.has(openRoot.threadRef)
                    )}
                    onInspect={
                      openRoot.threadRef
                        ? () => setInspectRef(openRoot.threadRef!)
                        : undefined
                    }
                  />
                  <div className="my-3 flex items-center gap-2 text-[11.5px] text-muted-foreground">
                    <span>
                      {openReplies.length > 0
                        ? count(openReplies.length, 'reply', 'replies')
                        : 'No replies yet'}
                    </span>
                    <span className="h-px flex-1 bg-border" />
                  </div>
                  <div className="flex flex-col gap-0.5">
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
                          moreThanOne={moreThanOne}
                          now={now}
                          inThreadPanel
                          onReact={(emoji) => onReact(reply.id, emoji)}
                          canInspect={Boolean(
                            reply.threadRef && entryByRef.has(reply.threadRef)
                          )}
                          onInspect={
                            reply.threadRef
                              ? () => setInspectRef(reply.threadRef!)
                              : undefined
                          }
                        />
                      );
                    })}
                  </div>
                  {threadWorking.length > 0 && (
                    <div className="channel-typing" role="status">
                      <Spin size={12} />
                      <span>
                        {threadWorking.join(', ')}{' '}
                        {threadWorking.length === 1 ? 'is' : 'are'} replying…
                      </span>
                    </div>
                  )}
                </div>
                {composerClient && (
                  <div className="border-t px-3 py-3">
                    <Composer
                      key={`thread:${openRoot.id}`}
                      client={composerClient}
                      clients={clients}
                      folder={composerFolder}
                      draftKey={`channel-thread/${project.id}/${channel.id}/${openRoot.id}`}
                      commands={[]}
                      placeholder="Reply in thread (type @ to mention an agent)"
                      working={false}
                      off={!chat.supported}
                      noAttach
                      agents={agentSuggestions}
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
