import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import type {
  AgentColor,
  Channel,
  Feed,
  FeedEntry,
  Member,
  Project,
  ProjectIcon,
  SendMessage,
  Thread,
  Topic,
  Waiting,
} from '@agent-kit/protocol';
import { cn, Popover } from '@agent-kit/ui';
import {
  ArrowUp,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  Copy,
  Ellipsis,
  ExternalLink,
  Hash,
  History,
  Layers,
  MailOpen,
  MessageSquare,
  MessageSquareText,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { addToDraft } from './drafts.ts';
import { type Message } from './messages.ts';
import { writtenOf } from './Queue.tsx';
import { AGAIN, type Client } from './client.ts';
import { Composer } from './Composer.tsx';
import { ModelPicker } from './ModelPicker.tsx';
import { PermissionPicker } from './Pickers.tsx';
import {
  FolderPicker,
  MachinePicker,
  usePlace,
  type Place,
} from './places.tsx';
import { Asked, MemberMenu, type Ask } from './Projects.tsx';
import {
  changeChannel,
  changeMember,
  changeProject,
  channelById,
  channelMembersOf,
  channelsOf,
  clientOf,
  latestProjectOf,
  pausedOf,
  queueProjectSave,
  threadsOf,
  useProjects,
} from './projects.ts';
import { ConnectionBanner } from './Service.tsx';
import { Header, ThreadView } from './ThreadView.tsx';
import { ThreadMenu } from './ThreadMenu.tsx';
import {
  TERMINAL_TOGGLE,
  TerminalButton,
  TerminalDrawer,
} from './TerminalDrawer.tsx';
import { useRoom, useWindowWidth } from './Activity.tsx';
import { Failed, Safe } from './Safe.tsx';
import { readStored, useAttempt, useStored } from './hooks.ts';
import { useHoverCard, type HoverCardData } from './HoverCard.tsx';
import {
  AgentAppearancePicker,
  AgentAvatar,
  clearThreadManuallyUnread,
  DayDivider,
  dayLabel,
  elapsedOf,
  isThreadManuallyUnread,
  MachineBadge,
  MarkdownField,
  markThreadUnreadState,
  PersonAvatar,
  ProjectBadge,
  SlackBody,
  UnreadJumpPill,
} from './slack.tsx';
import {
  Banner,
  Button,
  contextPoint,
  CopyButton,
  IconButton,
  Input,
  MenuItem,
  Option,
  PointMenu,
  Spin,
} from './ui.tsx';
import { isUnread } from './When.tsx';
import { NewLine } from './Timeline.tsx';
import { agentName, brief, clock, count, dayAndTime } from './words.ts';
import { canSignIn, setsOf } from './standing.ts';
import { keyOf, useWorld, type Entry } from './world.ts';

// An agent's page (T-11 Row 3): three tabs — Messages (Slack-like direct
// message stream where each direct conversation is a topic), Work (all topics
// newest-first grouped by day with All / Direct / Channels filters and the
// session opening in the side panel), and Setup (centered inline-autosave
// editor matching Project Setup).

/** How a topic card shows: kept for compatibility. */
export type Fold = 'folded' | 'last' | 'all';

/** An open card shows this many of its latest messages. */
export const LAST = 3;

/** The width of the topic panel: at first, at least, and what the feed keeps. */
export const PANEL = { usual: 430, least: 360, feed: 400 };

/** Initial number of rows shown in the Work tab before "Show older topics". */
const WORK_PAGE = 20;

type AgentTab = 'messages' | 'work' | 'setup';
type WorkFilter = 'all' | 'direct' | 'channels';

/** The topic open in the panel, per agent, while the app runs. */
const openTopics = new Map<string, string>();

/** A click that asks for the thread's own page instead of the panel. */
export const toPage = (e: { ctrlKey: boolean; metaKey: boolean }) =>
  e.ctrlKey || e.metaKey;

/** Escape closes the panel, unless a menu, a dialog, a list or the Activity card has it. */
export const escapes = (e: KeyboardEvent) =>
  e.key === 'Escape' &&
  !e.defaultPrevented &&
  !document.querySelector(
    '[role="menu"], [role="dialog"], [role="listbox"], [role="alertdialog"], aside#activity[data-shape="card"]'
  );

/** How long a message is on screen, with the window in front, to be read. */
const READ_MS = 1000;

/** Read means: visible on screen for a moment, the window in front. */
export function useReadOnScreen(
  card: RefObject<HTMLElement | null>,
  client: Client,
  thread: Thread,
  open: boolean
) {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const box = card.current;
    if (!box) return;
    const watch = new IntersectionObserver(
      ([e]) =>
        setSeen(
          Boolean(
            e?.isIntersecting &&
              e.intersectionRect.height >=
                Math.min(40, e.boundingClientRect.height)
          )
        ),
      { threshold: [0, 0.5, 1] }
    );
    watch.observe(box);
    return () => watch.disconnect();
  }, [card]);
  const threadKey = keyOf(client, thread);
  const reads =
    seen &&
    open &&
    isUnread(thread) &&
    client.state === 'online' &&
    !isThreadManuallyUnread(threadKey);
  useEffect(() => {
    if (!reads) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (document.hasFocus() && !isThreadManuallyUnread(threadKey))
          client
            .call('PATCH', `threads/${thread.id}`, { unread: false })
            .catch(() => {});
      }, READ_MS);
    };
    if (document.hasFocus()) look();
    window.addEventListener('focus', look);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', look);
    };
  }, [reads, client, thread.id, threadKey]);
}

export const isMessage = (e: FeedEntry) =>
  e.kind === 'in' || e.kind === 'out' || e.kind === 'ask' || e.kind === 'send';

const Tile = ({ children }: { children: ReactNode }) => (
  <span className="tile h-6 w-6 rounded-[7px] text-[11px]">{children}</span>
);

export function EntryLine({
  entry,
  member,
}: {
  entry: FeedEntry;
  member: Pick<Member, 'name'>;
}) {
  switch (entry.kind) {
    case 'in':
      return (
        <li className="feed-entry">
          <Tile>
            {entry.from === null ? (
              <User size={13} strokeWidth={1.75} />
            ) : (
              entry.from.slice(0, 1)
            )}
          </Tile>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <b className="font-medium">{entry.from ?? 'You'}</b>
              {entry.queued && (
                <span className="text-xs text-muted-foreground">waits</span>
              )}
              <span className="ml-auto text-xs text-muted-foreground">
                {clock(entry.at)}
              </span>
            </div>
            <p className="feed-text">{entry.text}</p>
          </div>
        </li>
      );
    case 'out':
      return (
        <li className="feed-entry">
          <Tile>{member.name.slice(0, 1)}</Tile>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <b className="font-medium">{member.name}</b>
              <span className="ml-auto text-xs text-muted-foreground">
                {clock(entry.at)}
              </span>
            </div>
            <p className="feed-text">{entry.text}</p>
          </div>
        </li>
      );
    case 'work':
      return (
        <li className="feed-line">
          <Layers size={13} strokeWidth={1.75} />
          Worked for {brief(entry.ms)} · {count(entry.steps, 'step')}
        </li>
      );
    case 'ask':
      return (
        <li className="feed-entry">
          <Tile>{member.name.slice(0, 1)}</Tile>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <b className="font-medium">{member.name} to you</b>
              {entry.open && (
                <span className="text-xs text-warning-text">waits for you</span>
              )}
              <span className="ml-auto text-xs text-muted-foreground">
                {clock(entry.at)}
              </span>
            </div>
            <p className="feed-text">{entry.text}</p>
          </div>
        </li>
      );
    case 'send':
      return (
        <li className="feed-entry">
          <Tile>{member.name.slice(0, 1)}</Tile>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <b className="font-medium">
                {member.name} to {entry.to}
              </b>
              <span className="ml-auto text-xs text-muted-foreground">
                {clock(entry.at)}
              </span>
            </div>
            <p className="feed-text">{entry.text}</p>
          </div>
        </li>
      );
    case 'summary':
      return (
        <li className="feed-line">
          <Pencil size={13} strokeWidth={1.75} />
          {entry.first ? 'Wrote its summary' : 'Wrote its summary again'}
        </li>
      );
  }
}

function StatusReactionPill({
  emoji,
  member,
  status,
}: {
  emoji: string;
  member: Member;
  status: string;
}) {
  const hover = useHoverCard(() => ({
    title: `${emoji}  ${member.name}`,
    state: { label: status, tone: 'muted' },
    meta: [
      {
        icon: (
          <AgentAvatar
            name={member.name}
            color={member.color}
            icon={member.icon}
            size="xs"
          />
        ),
        text: `${member.name} ${status}`,
      },
    ],
  }));
  return (
    <span
      className="reaction-pill cursor-default"
      aria-label={`${emoji} 1, ${member.name} ${status}`}
      {...hover}
    >
      <span className="emoji">{emoji}</span>
      <span className="text-[11.5px] font-medium tabular-nums">1</span>
    </span>
  );
}

function WorkRow({
  thread,
  card,
  isShown,
  starter,
  starterColor,
  starterIcon,
  channel,
  subtitle,
  isWorking,
  workElapsed,
  asking,
  waits,
  onContextMenu,
  onClick,
}: {
  thread: Thread;
  card: HoverCardData;
  isShown: boolean;
  starter: string;
  starterColor?: AgentColor;
  starterIcon?: ProjectIcon;
  channel?: Channel;
  subtitle: string | null;
  isWorking: boolean;
  workElapsed: string;
  asking: boolean;
  waits: boolean;
  onContextMenu: (e: React.MouseEvent) => void;
  onClick: (e: React.MouseEvent) => void;
}) {
  const hover = useHoverCard(() => card);
  return (
    <li>
      <button
        type="button"
        data-work-thread={thread.id}
        data-shown={isShown || undefined}
        data-unread={isUnread(thread) ? 'true' : undefined}
        aria-expanded={isShown}
        className="work-row w-full"
        onContextMenu={onContextMenu}
        onClick={onClick}
        {...hover}
      >
        <span className="channel-msg-gutter">
          {starter === 'You' ? (
            <PersonAvatar />
          ) : (
            <AgentAvatar
              name={starter}
              color={starterColor}
              icon={starterIcon}
            />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="mb-0.5 flex items-baseline gap-1.5">
            <span className="text-[13.5px] font-semibold text-foreground">
              {starter}
            </span>
            <span className="text-[12px] text-muted-foreground">
              {channel ? `#${channel.name}` : 'direct message'}
            </span>
            <span className="text-[11.5px] tabular-nums text-muted-foreground">
              {clock(thread.createdAt)}
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs">
              {isWorking ? (
                <span className="inline-flex items-center gap-1 text-muted-foreground">
                  <Spin size={11} />
                  Works
                  {workElapsed ? ` · ${workElapsed}` : ''}
                </span>
              ) : asking ? (
                <span className="inline-flex items-center gap-1 font-medium text-warning-text">
                  <span className="h-1.5 w-1.5 rounded-full bg-warning" />
                  Asks you
                </span>
              ) : waits ? (
                <span className="text-muted-foreground">Next</span>
              ) : thread.status === 'failed' ? (
                <span className="font-medium text-destructive-text">
                  Failed
                </span>
              ) : (
                <span className="text-muted-foreground">
                  {channel ? 'Answered' : 'Done'}
                </span>
              )}
            </span>
          </span>
          <span className="line-clamp-2 block break-words text-[13.5px] leading-[21px] text-foreground">
            {thread.title}
          </span>
          {subtitle && (
            <span className="mt-0.5 block truncate text-[12px] text-muted-foreground">
              {subtitle}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

/** One Slack-like DM item on the Messages tab (Board 3.1). */
function DirectMessageItem({
  topic,
  member,
  memberNames,
  client,
  shown,
  onShow,
}: {
  topic: Topic;
  member: Member;
  memberNames: string[];
  client: Client;
  shown: boolean;
  onShow: () => void;
}) {
  const { open } = useWorld();
  const thread = client.threads.get(topic.thread.id) ?? topic.thread;
  const threadKey = keyOf(client, thread);
  const rowRef = useRef<HTMLElement>(null);
  useEffect(() => () => clearThreadManuallyUnread(threadKey), [threadKey]);
  useReadOnScreen(rowRef, client, thread, true);

  const messageEntries = topic.entries.filter(isMessage);
  const firstIn = topic.entries.find((e) => e.kind === 'in');
  const firstMsg = firstIn ?? messageEntries[0];
  const waits =
    topic.entries.length > 0 &&
    topic.entries.every((e) => e.kind === 'in' && e.queued);
  const replies = firstMsg ? messageEntries.filter((e) => e !== firstMsg) : [];
  const lastReply = replies.at(-1);
  const lastOut = [...topic.entries]
    .reverse()
    .find((e) => e.kind === 'out' || e.kind === 'ask');

  const [ctxAt, setCtxAt] = useState<{ x: number; y: number } | null>(null);
  const openTarget = (e: { ctrlKey: boolean; metaKey: boolean }) =>
    toPage(e) ? open(keyOf(client, thread)) : onShow();
  const handleCtx = (e: React.MouseEvent) => {
    if (window.getSelection()?.toString()) return;
    e.preventDefault();
    setCtxAt(contextPoint(e));
  };
  const copyBody =
    (lastOut && 'text' in lastOut ? lastOut.text : null) ??
    (firstIn?.kind === 'in' ? firstIn.text : null) ??
    thread.title;
  const online = client.state === 'online';
  const unreadHere = Boolean(thread.unread);
  const toggleUnread = () => {
    markThreadUnreadState(client, thread.id, threadKey, !unreadHere, true);
  };
  const ctxMenu = (
    <PointMenu at={ctxAt} onClose={() => setCtxAt(null)}>
      <MenuItem icon={MessageSquareText} onSelect={onShow}>
        Open topic in panel
      </MenuItem>
      <MenuItem
        icon={ExternalLink}
        onSelect={() => open(keyOf(client, thread))}
      >
        Open in full view
      </MenuItem>
      {copyBody && (
        <MenuItem
          icon={Copy}
          onSelect={() => void navigator.clipboard.writeText(copyBody)}
        >
          Copy message
        </MenuItem>
      )}
      {online && (
        <MenuItem
          icon={unreadHere ? CheckCheck : MailOpen}
          onSelect={toggleUnread}
        >
          {unreadHere ? 'Mark read' : 'Mark unread'}
        </MenuItem>
      )}
    </PointMenu>
  );
  const hoverActions = (
    <div
      className="channel-msg-actions"
      role="toolbar"
      aria-label="Topic actions"
    >
      <button
        type="button"
        className="channel-action-btn"
        aria-label="Open topic in panel"
        data-tip="Open topic in panel"
        onClick={onShow}
      >
        <MessageSquareText size={15} strokeWidth={1.75} />
      </button>
      <button
        type="button"
        className="channel-action-btn"
        aria-label="Open in full view"
        data-tip="Open in full view"
        onClick={() => open(keyOf(client, thread))}
      >
        <ExternalLink size={15} strokeWidth={1.75} />
      </button>
      {copyBody && (
        <CopyButton
          text={copyBody}
          label="Copy message"
          size={15}
          className="channel-action-btn h-7 w-7"
        />
      )}
      {online && (
        <button
          type="button"
          className="channel-action-btn"
          aria-label={unreadHere ? 'Mark read' : 'Mark unread'}
          data-tip={unreadHere ? 'Mark read' : 'Mark unread'}
          onClick={toggleUnread}
        >
          {unreadHere ? (
            <CheckCheck size={15} strokeWidth={1.75} />
          ) : (
            <MailOpen size={15} strokeWidth={1.75} />
          )}
        </button>
      )}
    </div>
  );

  // 1. Direct work given by another agent ("Lead gave me Unit 10...").
  if (firstIn?.kind === 'in' && firstIn.from !== null) {
    const senderName = firstIn.from;
    return (
      <article
        ref={rowRef}
        className="channel-msg"
        data-shown={shown || undefined}
        data-unread={isUnread(thread) ? 'true' : undefined}
        data-thread={thread.id}
        aria-label={`Topic from ${senderName}: ${thread.title}`}
        onContextMenu={handleCtx}
      >
        {ctxMenu}
        <div className="channel-msg-gutter">
          <AgentAvatar
            name={member.name}
            color={member.color}
            icon={member.icon}
          />
        </div>
        <div className="min-w-0 flex-1">
          <header className="mb-0.5 flex flex-wrap items-center gap-1.5">
            <span className="text-[13.5px] font-semibold text-foreground">
              {member.name}
            </span>
            <time className="text-[11.5px] tabular-nums text-muted-foreground">
              {clock(firstIn.at)}
            </time>
          </header>
          <p className="text-[13.5px] leading-[20px] text-foreground">
            {senderName} gave me{' '}
            <button
              type="button"
              data-topic-trigger={thread.id}
              aria-expanded={shown}
              className="font-medium text-info-text hover:underline"
              onClick={openTarget}
            >
              {thread.title}
            </button>
            .{waits ? ' Waiting in the queue.' : ''}
          </p>
          {replies.length > 0 && (
            <button
              type="button"
              className="thread-bar group"
              aria-expanded={shown}
              onClick={openTarget}
            >
              <AgentAvatar
                name={member.name}
                color={member.color}
                icon={member.icon}
                size="xs"
              />
              <span className="font-semibold text-info-text">
                {count(replies.length, 'reply', 'replies')}
              </span>
              {lastReply && (
                <span className="text-muted-foreground">
                  Last reply {dayAndTime(lastReply.at)}
                </span>
              )}
              <ChevronRight
                size={14}
                strokeWidth={1.75}
                className="ml-auto shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
              />
            </button>
          )}
        </div>
        {hoverActions}
      </article>
    );
  }

  // 3. Direct message from You (every piece of work is a topic).
  const openingText =
    (firstIn?.kind === 'in' ? firstIn.text : null) ?? thread.title;
  const createdAt = firstIn?.at ?? thread.createdAt;
  const agentSeen =
    !waits && (thread.startedAt !== undefined || replies.length > 0);
  const workingHere = thread.status === 'working';
  const hasPersonReply = replies.some(
    (r) => r.kind === 'in' && r.from === null
  );

  return (
    <article
      ref={rowRef}
      className="channel-msg"
      data-shown={shown || undefined}
      data-unread={isUnread(thread) ? 'true' : undefined}
      data-thread={thread.id}
      aria-label={`Topic: ${thread.title}`}
      onContextMenu={handleCtx}
    >
      {ctxMenu}
      <div className="channel-msg-gutter">
        <PersonAvatar />
      </div>
      <div className="min-w-0 flex-1">
        <header className="mb-0.5 flex items-center gap-1.5">
          <span className="text-[13.5px] font-semibold text-foreground">
            You
          </span>
          <time
            className="text-[11.5px] tabular-nums text-muted-foreground"
            data-tip={new Date(createdAt).toLocaleString(window.desktop.locale)}
          >
            {clock(createdAt)}
          </time>
        </header>
        <div className="channel-msg-body">
          <SlackBody content={openingText} memberNames={memberNames} math />
        </div>
        {workingHere && (
          <div className="mt-1.5 flex items-center gap-1.5">
            <StatusReactionPill
              emoji="👀"
              member={member}
              status="is working on it"
            />
          </div>
        )}
        {replies.length > 0 ? (
          <button
            type="button"
            data-topic-trigger={thread.id}
            aria-expanded={shown}
            className="thread-bar group"
            onClick={openTarget}
          >
            <span className="flex items-center gap-1" aria-hidden="true">
              <AgentAvatar
                name={member.name}
                color={member.color}
                icon={member.icon}
                size="xs"
              />
              {hasPersonReply && <PersonAvatar size="xs" />}
            </span>
            <span className="font-semibold text-info-text">
              {count(replies.length, 'reply', 'replies')}
            </span>
            {lastReply && (
              <span className="text-muted-foreground">
                Last reply {dayAndTime(lastReply.at)}
              </span>
            )}
            <ChevronRight
              size={14}
              strokeWidth={1.75}
              className="ml-auto shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
            />
          </button>
        ) : (
          <button
            type="button"
            data-topic-trigger={thread.id}
            aria-expanded={shown}
            className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
            onClick={openTarget}
          >
            {waits ? 'Waits in the queue · View topic' : 'Open topic'}
          </button>
        )}
      </div>
      {agentSeen && (
        <span
          className="ml-2 inline-flex shrink-0 items-center self-end pb-0.5"
          data-tip={`Seen by ${member.name}${thread.startedAt ? ` · ${clock(thread.startedAt)}` : ''}`}
          aria-label={`Seen by ${member.name}`}
        >
          <AgentAvatar
            name={member.name}
            color={member.color}
            icon={member.icon}
            size="xs"
          />
        </span>
      )}
      {hoverActions}
    </article>
  );
}

/** Setup tab: unified centered inline-autosave editor matching Project Setup. */
function AgentSetup({
  project,
  member,
  client,
  onAsk,
}: {
  project: Project;
  member: Member;
  client: Client | undefined;
  onAsk: (ask: Ask) => void;
}) {
  const { clients, showPage } = useProjects();
  const latestBase = latestProjectOf(project);
  const latestMember =
    latestBase.members.find((m) => m.id === member.id) ?? member;
  const isHead = latestBase.head === member.id;
  const headMember = latestBase.members.find((m) => m.id === latestBase.head);
  const initialPlace = (m: Member = latestMember): Partial<Place> => ({
    machine:
      clients.find((c) => c.name === m.machine)?.connection.id ??
      client?.connection.id ??
      null,
    elasticMachine: m.elasticMachine ?? null,
    folder: m.folder,
    agent: m.agent,
    model: m.model,
    effort: m.effort,
    permission: m.permission,
  });

  const [name, setName] = useState(latestMember.name);
  const [role, setRole] = useState(latestMember.role);
  const [appearanceDraft, setAppearanceDraft] = useState<{
    color?: AgentColor;
    icon?: ProjectIcon | null;
  }>({});
  const [placeState, setPlaceState] = useState<Partial<Place>>(() =>
    initialPlace(latestMember)
  );
  const [placeTouched, setPlaceTouched] = useState(false);
  const [channelsOpen, setChannelsOpen] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>(
    'idle'
  );
  const [problem, setProblem] = useState<string | null>(null);

  const projectRef = useRef(project);
  projectRef.current = project;
  const memberRef = useRef(member);
  memberRef.current = member;
  const clientsRef = useRef(clients);
  clientsRef.current = clients;
  const mountedRef = useRef(true);
  const genRef = useRef(0);
  const pendingSavesRef = useRef(0);
  const pendingTextSavesRef = useRef(0);
  const pendingColorRef = useRef(0);
  const pendingPlaceRef = useRef(0);
  const textTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );
  const pendingTextRef = useRef<{
    project: Project;
    memberId: string;
    name: string;
    role: string;
  } | null>(null);
  const committedTextRef = useRef({
    id: member.id,
    name: latestMember.name,
    role: latestMember.role,
  });
  const prevBaseline = useRef({
    id: member.id,
    name: member.name,
    role: member.role,
  });

  const memberSig = [
    member.id,
    member.name,
    member.role,
    member.color ?? '',
    member.icon ?? '',
    member.machine,
    member.elasticMachine ?? '',
    client?.connection.id ?? '',
    member.folder,
    member.agent,
    member.model ?? '',
    member.effort ?? '',
    member.permission,
    String(isHead),
  ].join('\0');

  const enqueueSave = (
    targetProject: Project,
    targetMemberId: string,
    mutate: (latestProject: Project, latestMember: Member) => Project | null,
    opts?: {
      kind?: 'text' | 'color' | 'place';
      silent?: boolean;
      onError?: () => void;
    }
  ) => {
    const gen = genRef.current;
    const isCurrent = () => mountedRef.current && genRef.current === gen;
    if (!opts?.silent && isCurrent()) {
      pendingSavesRef.current += 1;
      if (opts?.kind === 'text') pendingTextSavesRef.current += 1;
      if (opts?.kind === 'color') pendingColorRef.current += 1;
      if (opts?.kind === 'place') pendingPlaceRef.current += 1;
      setSaveState('saving');
      setProblem(null);
      clearTimeout(savedTimer.current);
    }
    let failed = false;
    void queueProjectSave(clientsRef.current, targetProject, (base) => {
      const m = base.members.find((x) => x.id === targetMemberId);
      if (!m) return null;
      return mutate(base, m);
    })
      .then((saved) => {
        if (!saved) return;
        const savedMember = saved.members.find((x) => x.id === targetMemberId);
        if (savedMember && !opts?.silent && isCurrent()) {
          committedTextRef.current = {
            id: savedMember.id,
            name: savedMember.name,
            role: savedMember.role,
          };
        }
      })
      .catch((e: unknown) => {
        failed = true;
        opts?.onError?.();
        if (!opts?.silent && isCurrent()) {
          setProblem(
            e instanceof Error ? e.message : 'Could not save changes.'
          );
        }
      })
      .finally(() => {
        if (opts?.silent || !isCurrent()) return;
        pendingSavesRef.current = Math.max(0, pendingSavesRef.current - 1);
        if (opts?.kind === 'text') {
          pendingTextSavesRef.current = Math.max(
            0,
            pendingTextSavesRef.current - 1
          );
        }
        if (opts?.kind === 'color') {
          pendingColorRef.current = Math.max(0, pendingColorRef.current - 1);
          if (pendingColorRef.current === 0) {
            setAppearanceDraft({});
          }
        }
        if (opts?.kind === 'place') {
          pendingPlaceRef.current = Math.max(0, pendingPlaceRef.current - 1);
          if (pendingPlaceRef.current === 0) {
            setPlaceTouched(false);
            if (failed) {
              const latestM =
                latestProjectOf(projectRef.current).members.find(
                  (x) => x.id === memberRef.current.id
                ) ?? memberRef.current;
              setPlaceState(initialPlace(latestM));
            }
          }
        }
        if (pendingSavesRef.current === 0) {
          if (failed) {
            setSaveState('idle');
          } else {
            setSaveState('saved');
            clearTimeout(savedTimer.current);
            savedTimer.current = setTimeout(() => {
              if (isCurrent() && pendingSavesRef.current === 0) {
                setSaveState('idle');
              }
            }, 1600);
          }
        }
      });
  };

  const commitText = (
    nextName: string,
    nextRole: string,
    targetProject: Project = projectRef.current,
    targetMemberId: string = memberRef.current.id,
    silent = false
  ) => {
    clearTimeout(textTimer.current);
    textTimer.current = undefined;
    pendingTextRef.current = null;
    const cleanName = nextName.trim();
    const latestP = latestProjectOf(targetProject);
    const latestM = latestP.members.find((m) => m.id === targetMemberId);
    const committed =
      committedTextRef.current.id === targetMemberId
        ? committedTextRef.current
        : {
            id: targetMemberId,
            name: latestM?.name ?? '',
            role: latestM?.role ?? '',
          };
    if (cleanName === committed.name && nextRole === committed.role) return;
    if (!cleanName) {
      if (!silent) setProblem('Give the agent a name.');
      return;
    }
    const taken = latestP.members.some(
      (m) =>
        m.id !== targetMemberId &&
        m.name.toLowerCase() === cleanName.toLowerCase()
    );
    if (taken) {
      if (!silent) {
        setProblem(`${latestP.name} already has an agent ${cleanName}.`);
      }
      return;
    }
    const prevCommitted = { ...committedTextRef.current };
    if (!silent && committedTextRef.current.id === targetMemberId) {
      committedTextRef.current = {
        id: targetMemberId,
        name: cleanName,
        role: nextRole,
      };
    }
    enqueueSave(
      targetProject,
      targetMemberId,
      (base, latest) => {
        if (cleanName === latest.name && nextRole === latest.role) return null;
        return changeMember(base, latest.id, {
          name: cleanName,
          role: nextRole,
        });
      },
      {
        kind: 'text',
        silent,
        onError: () => {
          if (
            !silent &&
            committedTextRef.current.id === targetMemberId &&
            committedTextRef.current.name === cleanName &&
            committedTextRef.current.role === nextRole
          ) {
            committedTextRef.current = prevCommitted;
          }
        },
      }
    );
  };

  useEffect(() => {
    const prev = prevBaseline.current;
    const sameMember = prev.id === member.id;
    if (!sameMember) {
      if (pendingTextRef.current) {
        const p = pendingTextRef.current;
        commitText(p.name, p.role, p.project, p.memberId, true);
      }
      genRef.current += 1;
      pendingSavesRef.current = 0;
      pendingTextSavesRef.current = 0;
      pendingColorRef.current = 0;
      pendingPlaceRef.current = 0;
      clearTimeout(textTimer.current);
      textTimer.current = undefined;
      clearTimeout(savedTimer.current);
      const latestP = latestProjectOf(project);
      const latestM = latestP.members.find((m) => m.id === member.id) ?? member;
      setName(latestM.name);
      setRole(latestM.role);
      setAppearanceDraft({});
      setPlaceState(initialPlace(latestM));
      setPlaceTouched(false);
      setSaveState('idle');
      setProblem(null);
      committedTextRef.current = {
        id: latestM.id,
        name: latestM.name,
        role: latestM.role,
      };
    } else {
      if (
        pendingTextSavesRef.current === 0 &&
        textTimer.current === undefined
      ) {
        setName((cur) => (cur === prev.name ? member.name : cur));
        setRole((cur) => (cur === prev.role ? member.role : cur));
        committedTextRef.current = {
          id: member.id,
          name: member.name,
          role: member.role,
        };
      }
      if (!placeTouched && pendingPlaceRef.current === 0) {
        setPlaceState(initialPlace(member));
      }
    }
    prevBaseline.current = {
      id: member.id,
      name: member.name,
      role: member.role,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- flush old member and sync unchanged fields
  }, [memberSig]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pendingTextRef.current) {
        const p = pendingTextRef.current;
        commitText(p.name, p.role, p.project, p.memberId, true);
      }
      clearTimeout(textTimer.current);
      textTimer.current = undefined;
      clearTimeout(savedTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount cleanup only
  }, []);

  const scheduleTextSave = (nextName: string, nextRole: string) => {
    clearTimeout(textTimer.current);
    setProblem(null);
    pendingTextRef.current = {
      project: projectRef.current,
      memberId: memberRef.current.id,
      name: nextName,
      role: nextRole,
    };
    textTimer.current = setTimeout(() => commitText(nextName, nextRole), 450);
  };

  const setPlaceTracked: typeof setPlaceState = (next) => {
    setPlaceTouched(true);
    setPlaceState(next);
  };
  const chosen = usePlace(clients, [placeState, setPlaceTracked]);
  const {
    client: pickedClient,
    agent,
    agents,
    place,
    change,
    chooseAgent,
  } = chosen;

  // Autosave machine / elasticMachine / folder / model / effort / permission as soon as they change.
  const placeChangeSig = placeTouched
    ? [
        pickedClient?.name ?? '',
        place.elasticMachine ?? '',
        place.folder ?? '',
        place.agent ?? '',
        place.model ?? '',
        place.effort ?? '',
        place.permission ?? '',
      ].join('\0')
    : '';
  const lastPlaceQueuedRef = useRef('');
  useEffect(() => {
    if (!placeTouched) {
      lastPlaceQueuedRef.current = '';
      return;
    }
    const targetFolder =
      place.folder || (place.elasticMachine ? '/workspace' : null);
    if (!pickedClient || !place.agent || !targetFolder) return;
    if (lastPlaceQueuedRef.current === placeChangeSig) return;
    const latestM =
      latestProjectOf(projectRef.current).members.find(
        (m) => m.id === memberRef.current.id
      ) ?? memberRef.current;
    const changed =
      pickedClient.name !== latestM.machine ||
      (place.elasticMachine ?? null) !== (latestM.elasticMachine ?? null) ||
      targetFolder !== latestM.folder ||
      place.agent !== latestM.agent ||
      place.model !== latestM.model ||
      place.effort !== latestM.effort ||
      place.permission !== latestM.permission;
    if (!changed) {
      setPlaceTouched(false);
      return;
    }
    lastPlaceQueuedRef.current = placeChangeSig;
    enqueueSave(
      projectRef.current,
      memberRef.current.id,
      (base, latest) =>
        changeMember(base, latest.id, {
          machine: pickedClient.name,
          elasticMachine: place.elasticMachine ?? null,
          folder: targetFolder,
          agent: place.agent!,
          model: place.model,
          effort: place.effort,
          permission: place.permission,
        }),
      { kind: 'place' }
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- driven by placeChangeSig
  }, [placeChangeSig]);

  const picker = {
    agent,
    value: place,
    onChange: change,
    side: 'bottom',
    disabled: pickedClient?.state !== 'online',
  } as const;

  const channels = channelsOf(latestBase);
  const memberChannels = channels.filter(
    (ch) => ch.members === undefined || ch.members.includes(member.id)
  );
  const explicitChannels = channels.filter((ch) => ch.members !== undefined);

  const toggleChannel = (ch: Channel) => {
    if (ch.members === undefined) return;
    enqueueSave(projectRef.current, memberRef.current.id, (base) => {
      const liveCh = channelsOf(base).find((c) => c.id === ch.id);
      if (!liveCh || liveCh.members === undefined) return null;
      const inChannel = liveCh.members.includes(member.id);
      if (inChannel && channelMembersOf(base, liveCh).length <= 1) return null;
      const nextMembers = inChannel
        ? liveCh.members.filter((id) => id !== member.id)
        : [...liveCh.members, member.id];
      return changeChannel(base, liveCh.id, { members: nextMembers });
    });
  };

  const togglePause = () => {
    enqueueSave(projectRef.current, memberRef.current.id, (base, latest) =>
      changeMember(base, latest.id, { paused: !latest.paused })
    );
  };

  const makeHead = () => {
    if (isHead) return;
    enqueueSave(projectRef.current, memberRef.current.id, (base, latest) =>
      changeProject(base, { head: latest.id })
    );
  };

  const box = 'flex h-[34px] items-center rounded-lg border px-1';
  const effectiveColor = appearanceDraft.color ?? latestMember.color;
  const effectiveIcon =
    appearanceDraft.icon !== undefined
      ? (appearanceDraft.icon ?? undefined)
      : latestMember.icon;
  const memberPaused = Boolean(latestMember.paused);
  const needsFolderForMachine = Boolean(
    placeTouched && pickedClient && !place.folder
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
      <div className="mx-auto flex w-full max-w-[640px] flex-col gap-5 pb-10">
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={`name-${member.id}`} className="font-medium">
                Name
              </label>
              {saveState !== 'idle' && (
                <span role="status" className="text-xs text-muted-foreground">
                  {saveState === 'saving' ? 'Saving…' : 'Saved'}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2.5">
              <Popover.Root>
                <Popover.Trigger asChild>
                  <button
                    type="button"
                    aria-label="Change icon and colour"
                    data-tip="Change icon and colour"
                    className="rounded-lg ring-1 ring-border ring-offset-2 ring-offset-background transition-shadow hover:ring-foreground/50"
                  >
                    <AgentAvatar
                      name={name.trim() || member.name}
                      color={effectiveColor}
                      icon={effectiveIcon}
                      size="md"
                    />
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    align="start"
                    sideOffset={6}
                    className="z-50 w-[320px] rounded-xl border bg-popover p-3 shadow-pop"
                  >
                    <AgentAppearancePicker
                      name={name.trim() || member.name}
                      color={effectiveColor}
                      icon={effectiveIcon}
                      onChange={(next) => {
                        setAppearanceDraft((prev) => ({ ...prev, ...next }));
                        enqueueSave(
                          projectRef.current,
                          memberRef.current.id,
                          (base, latest) =>
                            changeMember(base, latest.id, {
                              ...(next.color !== undefined && {
                                color: next.color,
                              }),
                              ...(next.icon !== undefined && {
                                icon: next.icon,
                              }),
                            }),
                          { kind: 'color' }
                        );
                      }}
                    />
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
              <Input
                id={`name-${member.id}`}
                value={name}
                onChange={(e) => {
                  const next = e.target.value;
                  setName(next);
                  scheduleTextSave(next, role);
                }}
                onBlur={() => commitText(name, role)}
                className="flex-1"
              />
            </div>
          </div>

          <MarkdownField
            entityKey={member.id}
            id={`role-${member.id}`}
            label="Role"
            rows={5}
            minHeightClass="min-h-[112px]"
            value={role}
            onChange={(next) => {
              setRole(next);
              scheduleTextSave(name, next);
            }}
            onBlur={() => commitText(name, role)}
            hint="Goes into every thread of this agent, whole. Changes save automatically and apply from its next thread."
          />

          <div className="grid grid-cols-2 gap-3 max-[560px]:grid-cols-1">
            <div className="flex flex-col gap-1.5">
              <span className="font-medium">Machine</span>
              <div className={box}>
                {clients.length > 1 ||
                clients.some(
                  (c) => (c.machine?.elasticMachines?.length ?? 0) > 0
                ) ? (
                  <MachinePicker chosen={chosen} clients={clients} />
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-2">
                    <MachineBadge
                      machine={member.machine}
                      client={pickedClient ?? client}
                      folder={member.folder}
                    />
                    {!placeTouched && !client
                      ? member.machine
                      : (pickedClient?.name ?? member.machine)}
                  </span>
                )}
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="font-medium">Folder</span>
              <div className={box}>
                <FolderPicker chosen={chosen} allowWorkspace={false} />
              </div>
              {needsFolderForMachine && (
                <p className="text-xs text-muted-foreground">
                  Choose a folder on {pickedClient!.name} to save the machine
                  change.
                </p>
              )}
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="font-medium">Model</span>
              <div className={box}>
                <ModelPicker
                  {...picker}
                  agents={agents}
                  onAgent={chooseAgent}
                  onOpen={() => pickedClient?.refresh()}
                  done
                />
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="font-medium">Permission</span>
              <div className={box}>
                <PermissionPicker {...picker} />
              </div>
            </div>
          </div>

          <Option
            role="checkbox"
            on={isHead}
            disabled={isHead}
            about={
              isHead
                ? `${member.name} is the head of staff now.`
                : headMember
                  ? `${headMember.name} is the head of staff now.`
                  : 'Can update project instructions, channels, and notes.'
            }
            className="!border-transparent !bg-transparent !p-0"
            onClick={makeHead}
          >
            Head of staff
          </Option>

          {problem && (
            <p role="alert" className="text-xs text-destructive-text">
              {problem}
            </p>
          )}
        </div>

        <section
          aria-label="Channels"
          className="flex flex-col gap-2 border-t pt-4"
        >
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              Channels · {memberChannels.length}
            </span>
            {explicitChannels.length > 0 && (
              <Popover.Root open={channelsOpen} onOpenChange={setChannelsOpen}>
                <Popover.Trigger asChild>
                  <IconButton
                    icon={Plus}
                    size={14}
                    label="Manage channel membership"
                    className="ml-auto h-6 w-6"
                  />
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    align="end"
                    sideOffset={6}
                    className="z-50 w-[240px] rounded-lg border bg-popover p-1.5 shadow-md"
                  >
                    <p className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                      Channels with chosen agents
                    </p>
                    <ul className="flex flex-col gap-0.5">
                      {explicitChannels.map((ch) => {
                        const inChannel = ch.members!.includes(member.id);
                        const soleMember =
                          inChannel &&
                          channelMembersOf(project, ch).length <= 1;
                        return (
                          <li key={ch.id}>
                            <span
                              className="flex w-full"
                              data-tip={
                                soleMember
                                  ? 'At least one agent must remain in this channel'
                                  : undefined
                              }
                            >
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={inChannel}
                                aria-label={`Member of #${ch.name}`}
                                disabled={soleMember}
                                className={cn(
                                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-accent',
                                  soleMember && 'cursor-not-allowed opacity-50'
                                )}
                                onClick={() => toggleChannel(ch)}
                              >
                                <Hash
                                  size={13}
                                  strokeWidth={2}
                                  className="shrink-0 text-muted-foreground"
                                />
                                <span className="min-w-0 flex-1 truncate">
                                  {ch.name}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                  {inChannel ? 'In' : 'Add'}
                                </span>
                              </button>
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            )}
          </div>
          {memberChannels.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">
              No channels in {project.name} yet.
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {memberChannels.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  className="inline-flex items-center gap-1 rounded-md border bg-card px-2.5 py-1 text-[12.5px] font-medium text-foreground transition-colors hover:bg-accent"
                  onClick={() =>
                    showPage({
                      kind: 'channel',
                      project: project.id,
                      id: ch.id,
                    })
                  }
                >
                  <Hash
                    size={12}
                    strokeWidth={2}
                    className="text-muted-foreground"
                  />
                  {ch.name}
                </button>
              ))}
            </div>
          )}
        </section>

        <section
          aria-label="Agent actions"
          className="flex flex-col gap-3 border-t pt-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card/50 px-3.5 py-3">
            <div className="min-w-0">
              <div className="text-[13.5px] font-medium text-foreground">
                {memberPaused ? 'Agent is paused' : 'Pause agent'}
              </div>
              <p className="text-xs text-muted-foreground">
                {project.paused
                  ? `${project.name} is paused as a whole. Resume the project to resume its agents.`
                  : memberPaused
                    ? 'New messages wait in the queue until you resume.'
                    : 'Finishes its current turn and holds new messages until resumed.'}
              </p>
            </div>
            <Button
              small
              kind="second"
              disabled={Boolean(project.paused)}
              onClick={togglePause}
            >
              {memberPaused ? (
                <>
                  <Play size={13} strokeWidth={2} />
                  Resume agent
                </>
              ) : (
                <>
                  <Pause size={13} strokeWidth={2} />
                  Pause agent
                </>
              )}
            </Button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-card/50 px-3.5 py-3">
            <div className="min-w-0">
              <div className="text-[13.5px] font-medium text-foreground">
                Remove from project
              </div>
              <p className="text-xs text-muted-foreground">
                Removes {member.name} from {project.name}. Past threads stay in
                history.
              </p>
            </div>
            <Button
              small
              kind="second"
              className="text-destructive-text hover:text-destructive-text"
              onClick={() => onAsk({ kind: 'remove-member', project, member })}
            >
              <Trash2 size={13} strokeWidth={1.75} />
              Remove agent…
            </Button>
          </div>
        </section>

        {!client && (
          <p className="text-xs text-muted-foreground">
            {member.machine} is not one of the machines of this app.
          </p>
        )}
      </div>
    </div>
  );
}

export function AgentPage({
  project,
  member,
  before,
  now,
  sidebar,
  moreThanOne,
}: {
  project: Project;
  member: Member;
  before: ReactNode;
  now: number;
  /** How wide the sidebar is, 0 while hidden: the room left for the panel. */
  sidebar: number;
  moreThanOne: boolean;
}) {
  const { all, open, openSignIn } = useWorld();
  const { clients, showPage } = useProjects();
  const client = clientOf(clients, member);
  const [tab, setTab] = useState<AgentTab>('messages');
  const [workFilter, setWorkFilter] = useState<WorkFilter>('all');
  const [ask, setAsk] = useState<Ask | null>(null);
  const [workMenu, setWorkMenu] = useState<{
    entry: Entry;
    at: { x: number; y: number };
    open: boolean;
  } | null>(null);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [more, setMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [workLimit, setWorkLimit] = useState(WORK_PAGE);
  const [queue, setQueue] = useState<Waiting[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [draggingPane, setDraggingPane] = useState(false);
  const feedBox = useRef<HTMLDivElement>(null);
  const workFeedBox = useRef<HTMLDivElement>(null);
  const mine = useMemo(() => threadsOf(all, member), [all, member]);
  const [shownId, setShownId] = useState(() => openTopics.get(member.id));
  const panelBox = useRef<HTMLElement>(null);
  const refocus = useRef<string | null>(null);
  const feedGen = useRef(0);

  useEffect(() => {
    feedGen.current++;
    setTab('messages');
    setTopics([]);
    setMore(false);
    setLoadingOlder(false);
    setQueue([]);
    setWorkLimit(WORK_PAGE);
    setWorkFilter('all');
    setProblem(null);
    setAsk(null);
    setTerminalOpen(false);
    setShownId(openTopics.get(member.id));
  }, [member.id]);

  const show = (id: string | undefined) => {
    if (id) openTopics.set(member.id, id);
    else openTopics.delete(member.id);
    const at = document.activeElement;
    refocus.current =
      !id &&
      shownId &&
      (!at || at === document.body || panelBox.current?.contains(at))
        ? shownId
        : null;
    setShownId(id);
  };
  useEffect(() => {
    const id = refocus.current;
    if (shownId || !id) return;
    refocus.current = null;
    const escaped = CSS.escape(id);
    document
      .querySelector<HTMLElement>(
        `[data-topic-trigger="${escaped}"], [data-work-thread="${escaped}"]`
      )
      ?.focus();
  }, [shownId]);

  const shown = shownId ? mine.find((e) => e.thread.id === shownId) : undefined;
  const panelVisible = Boolean(shown && tab !== 'setup');
  const room = useRoom(sidebar);
  const [panelWidth, setPanelWidth] = useStored('topic-panel', PANEL.usual);
  const most = Math.max(PANEL.least, useWindowWidth() - sidebar - PANEL.feed);
  const wide = Math.min(most, Math.max(PANEL.least, panelWidth));
  const resize = (to: number) =>
    setPanelWidth(Math.min(most, Math.max(PANEL.least, Math.round(to))));
  const shownKey = shown?.key;
  useEffect(() => {
    if (!panelVisible || !shownKey) return;
    const close = (e: KeyboardEvent) => {
      if (!escapes(e)) return;
      e.preventDefault();
      show(undefined);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- show closes over current member/shownId
  }, [panelVisible, shownKey, member.id, shownId]);

  const changes = mine
    .map(
      (e) =>
        `${e.thread.id}:${e.thread.status}:${e.thread.startedAt}:${e.thread.queued}`
    )
    .join();
  const online = client?.state === 'online';
  useEffect(() => {
    if (!client || !online) return;
    let cancelled = false;
    const gen = ++feedGen.current;
    client
      .call<Feed>('GET', `members/${member.id}/feed`)
      .then((feed) => {
        if (cancelled || gen !== feedGen.current) return;
        setTopics(feed.topics);
        setMore(feed.more);
        setQueue(feed.queue ?? []);
        setProblem(null);
      })
      .catch((e: Error) => {
        if (cancelled || gen !== feedGen.current) return;
        setProblem(e.message);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as it changes
  }, [member.id, changes, online]);

  const newest = topics[0]?.thread.id;
  useEffect(() => {
    const box = feedBox.current;
    if (tab === 'messages' && box) box.scrollTop = box.scrollHeight;
  }, [newest, tab]);

  const older = async () => {
    if (!client || !online || loadingOlder) return;
    const oldest = topics.at(-1)?.thread.createdAt;
    if (!oldest) return;
    const gen = feedGen.current;
    setLoadingOlder(true);
    try {
      const feed = await client.call<Feed>(
        'GET',
        `members/${member.id}/feed?before=${oldest}`
      );
      if (gen !== feedGen.current) return;
      setTopics((prev) => {
        const seen = new Set(prev.map((t) => t.thread.id));
        const extra = feed.topics.filter((t) => !seen.has(t.thread.id));
        return [...prev, ...extra];
      });
      setMore(feed.more);
      setProblem(null);
    } catch (e) {
      if (gen !== feedGen.current) return;
      setProblem((e as Error).message);
    } finally {
      if (gen === feedGen.current) setLoadingOlder(false);
    }
  };

  const busy = mine.find((e) => e.thread.status === 'working');
  const info = client?.machine?.agents.find((a) => a.kind === member.agent);
  const program = agentName(member.agent);
  const isElasticMember = Boolean(member.elasticMachine);
  const signedOut =
    !isElasticMember && Boolean(info?.installed && !info.signedIn && !info.off);
  const set = client && setsOf(client).find((s) => s.kind === member.agent);
  const paused = pausedOf(project, member);
  const why =
    queue.length > 0 && queue.every((w) => w.held)
      ? 'An agent with less access wrote. Send it now, or remove it.'
      : busy
        ? 'Next when this topic ends or waits.'
        : paused
          ? project.paused
            ? `Next when ${project.name} is resumed.`
            : `Next when ${member.name} is resumed.`
          : !isElasticMember && info?.off
            ? `Next when ${program} is on.`
            : signedOut
              ? `Next when ${program} is signed in.`
              : 'Next when its topic goes on.';

  // Every message sent from the agent DM composer starts a new topic (Board 3.1).
  const sendNewTopic = async (message: SendMessage) => {
    const key = `unanswered/member/${member.id}`;
    const what = JSON.stringify(message, (k, v: unknown) =>
      k === 'how' ? undefined : v
    );
    type Unanswered = {
      what: string;
      known?: string[];
      at?: number;
    };
    const stored = readStored<Unanswered | null>(key, null);
    const before = stored?.at && Date.now() - stored.at < AGAIN ? stored : null;
    const same = before?.what === what;
    const known = (same && before.known) || mine.map((e) => e.thread.id);
    const at = (same && before.at) || Date.now();
    localStorage.setItem(key, JSON.stringify({ what, known, at }));
    try {
      const thread = await client!.start(
        {
          agent: member.agent,
          member: member.id,
          message,
        },
        `member-new/${member.id}`
      );
      show(thread.id);
    } catch (error) {
      if ((error as { status?: number }).status) localStorage.removeItem(key);
      throw error;
    }
    localStorage.removeItem(key);
  };

  // Chronological DM list (oldest first), direct messages only (channel answers live in Work).
  const orderedTopics = useMemo(
    () => [...topics].reverse().filter((t) => !t.thread.channel),
    [topics]
  );
  const [collapsedDays, setCollapsedDays] = useState<Set<string>>(
    () => new Set()
  );
  const [collapsedWorkDays, setCollapsedWorkDays] = useState<Set<string>>(
    () => new Set()
  );
  useEffect(() => {
    setCollapsedDays(new Set());
    setCollapsedWorkDays(new Set());
  }, [member.id]);
  const dmDayGroups = useMemo(() => {
    const groups: { key: string; label: string; items: Topic[] }[] = [];
    for (const topic of orderedTopics) {
      const dl = dayLabel(topic.thread.createdAt, now);
      const last = groups.at(-1);
      if (last && last.key === dl.key) last.items.push(topic);
      else groups.push({ key: dl.key, label: dl.label, items: [topic] });
    }
    return groups;
  }, [orderedTopics, now]);
  const toggleDmDay = (key: string) =>
    setCollapsedDays((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const toggleWorkDay = (key: string) =>
    setCollapsedWorkDays((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const [firstUnreadId] = useState<string | undefined>(
    () =>
      mine
        .slice()
        .reverse()
        .find((e) => isUnread(e.thread))?.thread.id
  );

  // Index feed summaries by thread id for Work tab metadata.
  const topicById = useMemo(
    () => new Map(topics.map((t) => [t.thread.id, t])),
    [topics]
  );

  // Work tab: all topics of this agent, newest first, grouped by day (Board 3.2).
  const allWork = useMemo(() => {
    const byId = new Map<string, { thread: Thread; entry?: Entry }>();
    for (const entry of mine) {
      byId.set(entry.thread.id, { thread: entry.thread, entry });
    }
    for (const t of topics) {
      if (!byId.has(t.thread.id)) {
        byId.set(t.thread.id, { thread: t.thread });
      }
    }
    return [...byId.values()].sort(
      (a, b) =>
        b.thread.updatedAt - a.thread.updatedAt ||
        b.thread.createdAt - a.thread.createdAt
    );
  }, [mine, topics]);

  const filteredWork = useMemo(
    () =>
      allWork.filter(({ thread }) =>
        workFilter === 'all'
          ? true
          : workFilter === 'channels'
            ? Boolean(thread.channel)
            : !thread.channel
      ),
    [allWork, workFilter]
  );

  const visibleWork = filteredWork.slice(0, workLimit);
  const hasMoreWork = filteredWork.length > workLimit;

  const showOlderWork = () => {
    const nextLimit = workLimit + WORK_PAGE;
    setWorkLimit(nextLimit);
    if (more && online && topics.length < Math.min(allWork.length, nextLimit)) {
      void older();
    }
  };

  const workGroups = useMemo(() => {
    const groups: {
      key: string;
      label: string;
      items: typeof visibleWork;
    }[] = [];
    for (const item of visibleWork) {
      const { key, label } = dayLabel(item.thread.updatedAt, now);
      const last = groups.at(-1);
      if (last && last.key === key) last.items.push(item);
      else groups.push({ key, label, items: [item] });
    }
    return groups;
  }, [visibleWork, now]);

  const [terminalOpen, setTerminalOpen] = useState(false);
  useEffect(() => {
    const onToggle = (e: Event) => {
      if (e.defaultPrevented) return;
      setTerminalOpen((v) => !v);
    };
    window.addEventListener(TERMINAL_TOGGLE, onToggle);
    return () => window.removeEventListener(TERMINAL_TOGGLE, onToggle);
  }, []);

  const busyElapsed = elapsedOf(busy?.thread.startedAt, now);
  const memberNames = useMemo(
    () => project.members.map((m) => m.name),
    [project.members]
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="agent-page"
        data-panel={panelVisible ? (room ? 'beside' : 'over') : undefined}
        style={
          panelVisible && room
            ? { gridTemplateColumns: `minmax(0, 1fr) ${wide}px` }
            : undefined
        }
      >
        <div className="agent-feed flex min-h-0 min-w-0 flex-col">
          <Header before={before}>
            <nav
              aria-label="Way back"
              className="flex min-w-0 flex-1 items-center gap-2"
            >
              <button
                type="button"
                className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground hover:text-foreground"
                onClick={() => showPage({ kind: 'project', id: project.id })}
              >
                <ProjectBadge project={project} size="sm" />
                <span className="truncate">{project.name}</span>
              </button>
              <span className="text-muted-foreground">/</span>
              <AgentAvatar
                name={member.name}
                color={member.color}
                icon={member.icon}
                size="sm"
                offline={!online}
              />
              <h1 className="truncate font-medium">{member.name}</h1>
              {busy ? (
                <span className="ml-1 hidden min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground sm:inline-flex">
                  <Spin size={11} />
                  <span className="truncate">
                    Works on &ldquo;{busy.thread.title}&rdquo;
                    {busyElapsed ? ` · ${busyElapsed}` : ''}
                  </span>
                </span>
              ) : paused ? (
                <span className="ml-1 hidden text-xs text-muted-foreground sm:inline">
                  Paused
                </span>
              ) : null}
            </nav>
            {client && (
              <TerminalButton
                open={terminalOpen}
                disabled={!online}
                onClick={() => setTerminalOpen((v) => !v)}
              />
            )}
            <MemberMenu
              project={project}
              member={member}
              onAsk={setAsk}
              trigger={
                <IconButton
                  icon={Ellipsis}
                  label={`Actions for ${member.name}`}
                />
              }
            />
          </Header>

          <div role="tablist" aria-label="Agent sections" className="page-tabs">
            {(
              [
                ['messages', 'Messages'],
                ['work', 'Work'],
                ['setup', 'Setup'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === 'messages' && (
            <div
              className="relative flex min-h-0 flex-1 flex-col"
              onDragOver={(e) => {
                if (!client || !online) return;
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
              {draggingPane && (
                <div className="drop-overlay">
                  <Paperclip
                    size={24}
                    strokeWidth={1.75}
                    className="text-foreground"
                  />
                  <div className="text-[14px] font-semibold">
                    Drop files to send to {member.name}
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
                    {more && (
                      <Button
                        small
                        kind="quiet"
                        className="mb-3 ml-5 self-start"
                        disabled={loadingOlder || !online}
                        onClick={() => void older()}
                      >
                        {loadingOlder ? 'Loading…' : 'Show older topics'}
                      </Button>
                    )}
                    {problem && (
                      <p
                        role="alert"
                        className="mb-3 px-5 text-destructive-text"
                      >
                        {problem}
                      </p>
                    )}
                    {client && online && !more && orderedTopics.length > 0 && (
                      <div className="flex items-center gap-3 px-5 pb-3 pt-4">
                        <AgentAvatar
                          name={member.name}
                          color={member.color}
                          icon={member.icon}
                          size="md"
                        />
                        <div className="min-w-0">
                          <div className="text-[15px] font-semibold text-foreground">
                            {member.name}
                          </div>
                          <p className="truncate text-[13px] text-muted-foreground">
                            {member.role
                              ? member.role.split('\n')[0]
                              : `Direct messages with ${member.name}.`}
                          </p>
                        </div>
                      </div>
                    )}
                    {!orderedTopics.length && !problem && (
                      <p className="px-5 pt-10 text-muted-foreground">
                        {!client
                          ? `${member.machine} is not one of the machines of this app.`
                          : !online
                            ? `${member.machine} is offline. Reconnect to load messages.`
                            : more
                              ? `No direct messages in recent topics. Show older topics to check earlier ones.`
                              : `No messages yet. Message ${member.name} to start a topic.`}
                      </p>
                    )}
                    {client && (
                      <div
                        className="flex flex-col"
                        role="log"
                        aria-label={`Messages with ${member.name}`}
                      >
                        {dmDayGroups.map((group) => {
                          const collapsed = collapsedDays.has(group.key);
                          const unreadInGroup = group.items.filter((t) =>
                            isUnread(t.thread)
                          ).length;
                          return (
                            <div key={group.key} data-day-key={group.key}>
                              <DayDivider
                                label={group.label}
                                collapsed={collapsed}
                                hiddenCount={group.items.length}
                                unreadCount={unreadInGroup}
                                dayKey={group.key}
                                onToggle={() => toggleDmDay(group.key)}
                              />
                              {!collapsed &&
                                group.items.map((topic) => {
                                  const id = topic.thread.id;
                                  const showNew = id === firstUnreadId;
                                  return (
                                    <Fragment key={id}>
                                      {showNew && <NewLine />}
                                      <DirectMessageItem
                                        topic={topic}
                                        member={member}
                                        memberNames={memberNames}
                                        client={client}
                                        shown={id === shown?.thread.id}
                                        onShow={() =>
                                          show(
                                            id === shown?.thread.id
                                              ? undefined
                                              : id
                                          )
                                        }
                                      />
                                    </Fragment>
                                  );
                                })}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
                <UnreadJumpPill
                  scrollerRef={feedBox}
                  signature={orderedTopics
                    .filter((t) => isUnread(t.thread))
                    .map((t) => t.thread.id)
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

              {client && (
                <div className="w-full px-5 pb-4">
                  {queue.length > 0 && (
                    <div className="mb-2.5 rounded-lg border bg-card px-3.5 py-2.5">
                      <QueuePart
                        queue={queue}
                        why={why}
                        client={client}
                        onOpen={(id) => {
                          if (mine.some((m) => m.thread.id === id)) show(id);
                        }}
                        onEdit={(message) => {
                          addToDraft(
                            `member/${member.id}`,
                            writtenOf(message, client)
                          );
                        }}
                      />
                    </div>
                  )}
                  <div className="mb-2 flex flex-col gap-2 empty:hidden">
                    <ConnectionBanner client={client} />
                    {online && signedOut && (
                      <Banner
                        icon={CircleAlert}
                        tone="problem"
                        action={
                          set &&
                          canSignIn(set) && (
                            <Button
                              small
                              kind="quiet"
                              onClick={() => openSignIn(client, member.agent)}
                            >
                              Sign in
                            </Button>
                          )
                        }
                      >
                        {program} is not signed in on {client.name}. The
                        messages to {member.name} wait until it is.
                      </Banner>
                    )}
                  </div>
                  <Composer
                    client={client}
                    clients={clients}
                    draftKey={`member/${member.id}`}
                    folder={member.folder}
                    workspaceFolder={member.folder}
                    commands={[]}
                    placeholder={`Message ${member.name}`}
                    off={!online}
                    onSend={sendNewTopic}
                  />
                </div>
              )}
            </div>
          )}

          {tab === 'work' && (
            <div className="relative flex min-h-0 flex-1 flex-col">
              <div
                ref={workFeedBox}
                className="min-h-0 flex-1 overflow-y-auto py-3"
              >
                <div className="flex w-full flex-col pb-6">
                  {client && queue.length > 0 && (
                    <div className="mx-5 mb-2 rounded-lg border bg-card px-3.5 py-2.5">
                      <QueuePart
                        queue={queue}
                        why={why}
                        client={client}
                        onOpen={(id) => {
                          if (mine.some((m) => m.thread.id === id)) show(id);
                        }}
                        onEdit={(message) => {
                          setTab('messages');
                          addToDraft(
                            `member/${member.id}`,
                            writtenOf(message, client)
                          );
                        }}
                      />
                    </div>
                  )}

                  {problem && (
                    <p role="alert" className="px-5 text-destructive-text">
                      {problem}
                    </p>
                  )}

                  {allWork.length > 0 && (
                    <div
                      role="group"
                      aria-label="Work filter"
                      className="mb-1 flex flex-wrap items-center gap-1.5 px-5"
                    >
                      {(
                        [
                          ['all', 'All'],
                          ['direct', 'Direct'],
                          ['channels', 'Channels'],
                        ] as const
                      ).map(([key, label]) => {
                        const active = workFilter === key;
                        return (
                          <button
                            key={key}
                            type="button"
                            aria-pressed={active}
                            className={cn(
                              'rounded-full px-3 py-1 text-[13px] transition-colors',
                              active
                                ? 'bg-foreground font-medium text-background'
                                : 'border bg-background text-foreground hover:bg-accent'
                            )}
                            onClick={() => setWorkFilter(key)}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {!visibleWork.length && !problem ? (
                    <p className="px-5 pt-14 text-center text-muted-foreground">
                      {!client
                        ? `${member.machine} is not one of the machines of this app.`
                        : allWork.length > 0
                          ? `No ${workFilter === 'channels' ? 'channel answers' : 'direct topics'} yet.`
                          : `No work yet. Topics started in channels or Messages will appear here.`}
                    </p>
                  ) : (
                    <div aria-label="Work">
                      {workGroups.map((group) => {
                        const collapsed = collapsedWorkDays.has(group.key);
                        const unreadInGroup = group.items.filter((i) =>
                          isUnread(i.thread)
                        ).length;
                        return (
                          <section
                            key={group.key}
                            data-day-key={group.key}
                            aria-label={group.label}
                          >
                            <DayDivider
                              label={group.label}
                              collapsed={collapsed}
                              hiddenCount={group.items.length}
                              unreadCount={unreadInGroup}
                              dayKey={group.key}
                              onToggle={() => toggleWorkDay(group.key)}
                            />
                            {!collapsed && (
                              <ul className="work-list">
                                {group.items.map(({ thread, entry }) => {
                                  const ch = channelById(
                                    project,
                                    thread.channel
                                  );
                                  const isShown =
                                    thread.id === shown?.thread.id;
                                  const feedTopic = topicById.get(thread.id);
                                  const firstIn = feedTopic?.entries.find(
                                    (e) => e.kind === 'in'
                                  );
                                  const starter =
                                    firstIn?.kind === 'in' && firstIn.from
                                      ? firstIn.from
                                      : 'You';
                                  const msgEntries =
                                    feedTopic?.entries.filter(isMessage) ?? [];
                                  const replyCount = Math.max(
                                    0,
                                    msgEntries.length - (firstIn ? 1 : 0)
                                  );
                                  const lastMsg = msgEntries.at(-1);
                                  const lastActor =
                                    lastMsg?.kind === 'in'
                                      ? (lastMsg.from ?? 'You')
                                      : member.name;
                                  const waits =
                                    Boolean(feedTopic?.entries.length) &&
                                    feedTopic!.entries.every(
                                      (e) => e.kind === 'in' && e.queued
                                    );
                                  const asking = Boolean(thread.ask?.wanted);
                                  const isWorking = thread.status === 'working';
                                  const workElapsed = elapsedOf(
                                    thread.startedAt,
                                    now
                                  );
                                  const subtitle = asking
                                    ? `${member.name}: ${thread.ask!.text}`
                                    : replyCount > 0 && lastMsg
                                      ? `${count(replyCount, 'reply', 'replies')} · ${lastActor} ${clock(lastMsg.at)}`
                                      : null;

                                  const workState: HoverCardData['state'] =
                                    isWorking
                                      ? {
                                          label: workElapsed
                                            ? `Working · ${workElapsed}`
                                            : 'Working',
                                          tone: 'working',
                                        }
                                      : asking
                                        ? { label: 'Asks you', tone: 'paused' }
                                        : waits
                                          ? { label: 'Queued', tone: 'muted' }
                                          : thread.status === 'failed'
                                            ? {
                                                label: 'Failed',
                                                tone: 'paused',
                                              }
                                            : {
                                                label: ch ? 'Answered' : 'Done',
                                                tone: 'muted',
                                              };
                                  const opening =
                                    firstIn?.kind === 'in'
                                      ? firstIn.text.trim()
                                      : '';
                                  const hoverBody = asking
                                    ? thread.ask!.text
                                    : opening && opening !== thread.title
                                      ? opening
                                      : undefined;
                                  const starterMember =
                                    starter === 'You'
                                      ? undefined
                                      : project.members.find(
                                          (m) => m.name === starter
                                        );
                                  const starterColor = starterMember?.color;
                                  const starterIcon = starterMember?.icon;
                                  const workCard: HoverCardData = {
                                    title: thread.title,
                                    state: workState,
                                    body: hoverBody,
                                    meta: [
                                      {
                                        icon: ch ? (
                                          <Hash size={12} strokeWidth={2} />
                                        ) : (
                                          <MessageSquare
                                            size={12}
                                            strokeWidth={1.75}
                                          />
                                        ),
                                        text: ch
                                          ? `#${ch.name} · started by ${starter}`
                                          : `Direct message · started by ${starter}`,
                                      },
                                      ...(!asking && subtitle
                                        ? [
                                            {
                                              icon: (
                                                <History
                                                  size={12}
                                                  strokeWidth={1.75}
                                                />
                                              ),
                                              text: subtitle,
                                            },
                                          ]
                                        : []),
                                    ],
                                  };

                                  return (
                                    <WorkRow
                                      key={thread.id}
                                      thread={thread}
                                      card={workCard}
                                      isShown={isShown}
                                      starter={starter}
                                      starterColor={starterColor}
                                      starterIcon={starterIcon}
                                      channel={ch}
                                      subtitle={subtitle}
                                      isWorking={isWorking}
                                      workElapsed={workElapsed}
                                      asking={asking}
                                      waits={waits}
                                      onContextMenu={(e) => {
                                        if (!entry) return;
                                        e.preventDefault();
                                        setWorkMenu({
                                          entry,
                                          at: contextPoint(e),
                                          open: true,
                                        });
                                      }}
                                      onClick={(e) => {
                                        if (toPage(e)) {
                                          if (entry) open(entry.key);
                                          else if (client)
                                            open(keyOf(client, thread));
                                        } else if (entry) {
                                          show(isShown ? undefined : thread.id);
                                        } else if (client) {
                                          open(keyOf(client, thread));
                                        }
                                      }}
                                    />
                                  );
                                })}
                              </ul>
                            )}
                          </section>
                        );
                      })}
                    </div>
                  )}

                  {hasMoreWork && (
                    <div className="flex justify-center px-5 pt-3">
                      <Button
                        small
                        kind="second"
                        disabled={loadingOlder}
                        onClick={showOlderWork}
                      >
                        {loadingOlder ? 'Loading…' : 'Show older topics'}
                      </Button>
                    </div>
                  )}
                </div>
              </div>
              <UnreadJumpPill
                scrollerRef={workFeedBox}
                signature={visibleWork
                  .filter((i) => isUnread(i.thread))
                  .map((i) => i.thread.id)
                  .join(',')}
                singular="topic"
                plural="topics"
                onBeforeJump={(el) => {
                  const day = el.dataset.unreadDay;
                  if (day) {
                    setCollapsedWorkDays((prev) => {
                      if (!prev.has(day)) return prev;
                      const next = new Set(prev);
                      next.delete(day);
                      return next;
                    });
                  }
                }}
              />
            </div>
          )}

          {tab === 'setup' && (
            <AgentSetup
              project={project}
              member={member}
              client={client}
              onAsk={setAsk}
            />
          )}
        </div>

        {panelVisible && shown && (
          <aside
            ref={panelBox}
            className="topic-panel"
            aria-label={`Topic: ${shown.thread.title}`}
          >
            {room && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize the topic"
                aria-valuenow={wide}
                aria-valuemin={PANEL.least}
                aria-valuemax={most}
                tabIndex={0}
                className="panel-edge"
                onDoubleClick={() => setPanelWidth(PANEL.usual)}
                onKeyDown={(e) => {
                  const by =
                    e.key === 'ArrowLeft'
                      ? 16
                      : e.key === 'ArrowRight'
                        ? -16
                        : 0;
                  if (!by) return;
                  e.preventDefault();
                  resize(wide + by);
                }}
                onPointerDown={(e) =>
                  e.currentTarget.setPointerCapture(e.pointerId)
                }
                onPointerMove={(e) => {
                  const box = panelBox.current;
                  if (box && e.currentTarget.hasPointerCapture(e.pointerId))
                    resize(box.getBoundingClientRect().right - e.clientX);
                }}
              />
            )}
            <Safe
              key={shown.key}
              instead={
                <Failed
                  title="This topic could not be shown"
                  about="It goes on by itself. Open it in full view instead."
                  more={
                    <>
                      <Button
                        kind="second"
                        onClick={() => {
                          show(undefined);
                          open(shown.key);
                        }}
                      >
                        Open full view
                      </Button>
                      <Button kind="second" onClick={() => show(undefined)}>
                        Close
                      </Button>
                    </>
                  }
                />
              }
            >
              <ThreadView
                entry={shown}
                before={!room ? before : null}
                toRequest={0}
                moreThanOne={moreThanOne}
                panel={{
                  narrow: !room,
                  onClose: () => show(undefined),
                  onPage: () => {
                    show(undefined);
                    open(shown.key);
                  },
                }}
              />
            </Safe>
          </aside>
        )}
      </div>

      {client && (
        <TerminalDrawer
          client={client}
          folder={member.folder}
          open={terminalOpen}
          onClose={() => setTerminalOpen(false)}
        />
      )}
      {workMenu && (
        <ThreadMenu
          entry={workMenu.entry}
          selected={shown?.key === workMenu.entry.key}
          open={workMenu.open}
          at={workMenu.at}
          headless
          onRename={() => open(workMenu.entry.key)}
          onOpenChange={(next) => {
            setWorkMenu((prev) => (prev ? { ...prev, open: next } : null));
          }}
        />
      )}
      <Asked ask={ask} onClose={() => setAsk(null)} />
    </div>
  );
}

/** The waiting messages of all topics of an agent, with what may be done. */
export function QueuePart({
  queue,
  why,
  client,
  onOpen,
  onEdit,
}: {
  queue: Waiting[];
  why: string;
  client: Client;
  onOpen: (thread: string) => void;
  onEdit: (message: Message) => void;
}) {
  const online = client.state === 'online';
  const attempt = useAttempt();
  const take = (w: Waiting) =>
    client.call<Message>('DELETE', `threads/${w.thread}/queue/${w.id}`);
  return (
    <section aria-label="Queue" className="text-[13px]">
      <div className="page-label">Queue · {queue.length}</div>
      <p className="mb-1.5 text-xs text-muted-foreground">{why}</p>
      <ul className="flex flex-col gap-1.5">
        {queue.map((w) => (
          <li key={w.id} className="queue-line">
            <span className="flex items-baseline gap-1.5 text-xs text-muted-foreground">
              <span className="truncate">
                {w.from ?? 'You'} · {clock(w.at)}
                {w.held && ' · waits for you'}
              </span>
              <span className="ml-auto flex shrink-0">
                {w.sender === 'person' && (
                  <IconButton
                    icon={Pencil}
                    size={13}
                    label={`Edit: ${w.text}`}
                    tip="Edit"
                    className="h-5 w-5"
                    disabled={!online}
                    onClick={() =>
                      void attempt(take(w).then((message) => onEdit(message)))
                    }
                  />
                )}
                {w.held && (
                  <IconButton
                    icon={ArrowUp}
                    size={13}
                    label={`Send now: ${w.text}`}
                    tip="Send now"
                    className="h-5 w-5"
                    disabled={!online}
                    onClick={() =>
                      void attempt(
                        client.call('POST', `threads/${w.thread}/queue/${w.id}`)
                      )
                    }
                  />
                )}
                {(w.sender === 'person' ||
                  w.sender === 'schedule' ||
                  w.held) && (
                  <IconButton
                    icon={X}
                    size={13}
                    label={`Remove: ${w.text}`}
                    tip="Remove"
                    className="h-5 w-5"
                    disabled={!online}
                    onClick={() => void attempt(take(w))}
                  />
                )}
              </span>
            </span>
            <span className="block truncate">{w.text}</span>
            <button
              type="button"
              className="block max-w-full truncate text-xs text-muted-foreground hover:text-foreground"
              onClick={() => onOpen(w.thread)}
            >
              in {w.topic}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
