import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import type {
  Channel,
  Feed,
  FeedEntry,
  Member,
  Project,
  SendMessage,
  SummaryVersions,
  Thread,
  Topic,
  Waiting,
} from '@agent-kit/protocol';
import { Dialog, DropdownMenu } from '@agent-kit/ui';
import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  CircleAlert,
  Hash,
  History,
  Layers,
  MessagesSquare,
  Pencil,
  User,
  X,
} from 'lucide-react';
import { addToDraft } from './drafts.ts';
import { newIndex, type Message } from './messages.ts';
import { writtenOf } from './Queue.tsx';
import { AgentIcon } from './AgentIcon.tsx';
import { SearchField, SearchHits } from './AgentSearch.tsx';
import { AGAIN, type Client } from './client.ts';
import { Composer, ENTER, NEW, QUEUE } from './Composer.tsx';
import { Asked, historyOf, Versions, type Ask } from './Projects.tsx';
import {
  channelById,
  clientOf,
  pausedOf,
  saveProject,
  summaryOf,
  threadsOf,
  useProjects,
} from './projects.ts';
import { ConnectionBanner } from './Service.tsx';
import { Header, NO_ACTIVITY, ThreadView } from './ThreadView.tsx';
import {
  TERMINAL_TOGGLE,
  TerminalButton,
  TerminalDrawer,
} from './TerminalDrawer.tsx';
import { useRoom, useWindowWidth } from './Activity.tsx';
import { Failed, Safe } from './Safe.tsx';
import { readStored, useAttempt, useStored } from './hooks.ts';
import { Banner, Button, IconButton, MenuItem, TextArea } from './ui.tsx';
import { isUnread, When } from './When.tsx';
import { NewLine } from './Timeline.tsx';
import { agentName, brief, clock, count, dayAndTime } from './words.ts';
import { canSignIn, setsOf } from './standing.ts';
import { keyOf, useWorld, type Entry } from './world.ts';

// The life of an agent: its topics, oldest on top, the role and the summary
// beside them, and a message box that goes on in the newest topic.

/** How a topic card shows: its head only, its last messages, or all. */
export type Fold = 'folded' | 'last' | 'all';

/** An open card shows this many of its latest messages. */
export const LAST = 3;

/** The width of the topic panel: at first, at least, and what the feed keeps. */
export const PANEL = { usual: 430, least: 360, feed: 400 };

/** The topic open in the panel, per agent, while the app runs. */
const openTopics = new Map<string, string>();

/** A click that asks for the thread's own page instead of the panel. */
export const toPage = (e: { ctrlKey: boolean; metaKey: boolean }) =>
  e.ctrlKey || e.metaKey;

/** Escape closes the panel, unless a menu, a dialog or a list has it. */
export const escapes = (e: KeyboardEvent) =>
  e.key === 'Escape' &&
  !e.defaultPrevented &&
  !document.querySelector(
    '[role="menu"], [role="dialog"], [role="listbox"], [role="alertdialog"]'
  );

/** How long an open card is on screen, with the window in front, to be read. */
const READ_MS = 1000;

/** Read means: an open card on screen for a moment, the window in front. */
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
        // A tall card counts once a good part of it shows.
        setSeen(
          Boolean(
            e?.isIntersecting &&
              e.intersectionRect.height >=
                Math.min(80, e.boundingClientRect.height)
          )
        ),
      // Fine steps, so that a card many screens tall reports as it comes in.
      { threshold: Array.from({ length: 101 }, (_, i) => i / 100) }
    );
    watch.observe(box);
    return () => watch.disconnect();
  }, [card]);
  const reads = seen && open && isUnread(thread) && client.state === 'online';
  useEffect(() => {
    if (!reads) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (document.hasFocus())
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
  }, [reads, client, thread.id]);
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

function TopicCard({
  topic,
  member,
  client,
  now,
  fold,
  onFold,
  shown,
  onShow,
  channel,
  onChannel,
}: {
  topic: Topic;
  member: Member;
  client: Client;
  now: number;
  fold: Fold;
  onFold: (fold: Fold) => void;
  /** Open in the panel beside the feed. */
  shown: boolean;
  /** Opens it in the panel, or closes the panel when it is open there. */
  onShow: () => void;
  channel?: Channel;
  onChannel?: () => void;
}) {
  const { open } = useWorld();
  // The thread as the app knows it now, else as the feed brought it.
  const thread = client.threads.get(topic.thread.id) ?? topic.thread;
  const first = topic.entries.find((e) => e.kind === 'in');
  // Nothing of it ran yet: its opening message waits for another topic.
  const waits =
    topic.entries.length > 0 &&
    topic.entries.every((e) => e.kind === 'in' && e.queued);
  // Open, it shows from its third last message on, and says what is above.
  const starts = topic.entries.flatMap((e, i) => (isMessage(e) ? [i] : []));
  const from = fold === 'last' && starts.length > LAST ? starts.at(-LAST)! : 0;
  const hidden = topic.entries.slice(0, from).filter(isMessage).length;
  const folded = fold === 'folded';
  const card = useRef<HTMLElement>(null);
  useReadOnScreen(card, client, thread, !folded);
  // Unread when the page opened: its "New" line stays while the page does.
  const [since] = useState(() =>
    isUnread(thread) ? (thread.readAt ?? null) : undefined
  );
  const fresh = since === undefined ? -1 : newIndex(topic.entries, since);
  // New ones above the shown: the line stands at the top of what shows.
  const lineAt = fresh < 0 ? -1 : Math.max(fresh, from);
  return (
    <section
      ref={card}
      className="card topic"
      data-folded={folded || undefined}
      data-shown={shown || undefined}
      data-thread={thread.id}
      aria-label={thread.title}
    >
      <div className="flex items-center gap-1">
        <IconButton
          icon={folded ? ChevronRight : ChevronDown}
          size={14}
          label={folded ? 'Unfold' : 'Fold'}
          aria-expanded={!folded}
          className="-ml-1.5 h-[22px] w-[22px] shrink-0"
          onClick={() => onFold(folded ? 'last' : 'folded')}
        />
        <button
          type="button"
          className="topic-head"
          aria-expanded={shown}
          onClick={(e) => (toPage(e) ? open(keyOf(client, thread)) : onShow())}
        >
          <b className="truncate font-medium">{thread.title}</b>
          <span className="shrink-0 text-muted-foreground">
            {first?.kind === 'in' && `from ${first.from ?? 'you'} · `}
            {clock(thread.createdAt)}
          </span>
          <span className="ml-auto" />
          {waits ? (
            <span className="shrink-0 text-xs text-muted-foreground">
              Waits in the queue
            </span>
          ) : (
            <When thread={thread} now={now} />
          )}
          <ChevronRight
            size={14}
            strokeWidth={1.75}
            className="shrink-0 text-muted-foreground"
          />
        </button>
        {channel && onChannel && (
          <button
            type="button"
            className="channel-pill"
            data-tip={`Open #${channel.name}`}
            onClick={onChannel}
          >
            <Hash size={11} strokeWidth={2} />
            <span className="max-w-[110px] truncate">{channel.name}</span>
          </button>
        )}
      </div>
      {!folded && (
        <>
          {hidden > 0 && (
            <button
              type="button"
              className="feed-line hover:text-foreground"
              onClick={() => (shown ? onFold('all') : onShow())}
            >
              <ChevronsUpDown size={13} strokeWidth={1.75} />
              {count(hidden, 'earlier message')}
            </button>
          )}
          <ul>
            {topic.entries.slice(from).map((entry, i) => (
              <Fragment key={from + i}>
                {from + i === lineAt && (
                  <li>
                    <NewLine />
                  </li>
                )}
                <EntryLine entry={entry} member={member} />
              </Fragment>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** About 12 lines of the summary show in the panel; the rest fades. */
function SummaryPart({
  project,
  member,
  client,
}: {
  project: Project;
  member: Member;
  client: Client | undefined;
}) {
  const { clients } = useProjects();
  const summary = summaryOf(clients, member);
  /** The dialog with the whole summary, and how it opens. */
  const [shown, setShown] = useState<Shown | null>(null);
  const [capped, setCapped] = useState(false);
  const text = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const box = text.current;
    if (!box) return;
    const measure = () => setCapped(box.scrollHeight > box.clientHeight + 1);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [summary?.text]);
  const online = client?.state === 'online';
  return (
    <section aria-label="Summary">
      <div className="page-label">
        Summary
        {summary && (
          <span className="ml-auto font-normal">
            by {summary.by === 'owner' ? 'you' : member.name},{' '}
            {dayAndTime(summary.at).replace(/^today at /, '')}
          </span>
        )}
        <IconButton
          icon={History}
          size={14}
          label="Earlier summaries"
          className={summary ? 'h-6 w-6' : 'ml-auto h-6 w-6'}
          disabled={!online}
          onClick={() => setShown('versions')}
        />
        <IconButton
          icon={Pencil}
          size={14}
          label="Edit the summary"
          className="h-6 w-6"
          disabled={!online}
          onClick={() => setShown('editing')}
        />
      </div>
      {summary ? (
        <>
          <p
            ref={text}
            className="summary-cap"
            data-capped={capped || undefined}
          >
            {summary.text}
          </p>
          {capped && client && (
            <button
              type="button"
              className="mt-1 text-[13px] text-info-text hover:underline"
              onClick={() => setShown('text')}
            >
              Show all
            </button>
          )}
        </>
      ) : (
        <p className="text-[13px] text-muted-foreground">
          No summary yet. {member.name} writes it, in its own words.
        </p>
      )}
      {shown && client && (
        <SummaryDialog
          project={project}
          member={member}
          client={client}
          from={shown}
          onClose={() => setShown(null)}
        />
      )}
    </section>
  );
}

/** What the summary dialog shows first. */
type Shown = 'text' | 'editing' | 'versions';

/** The whole summary, in the frame of Settings: where it is changed. */
function SummaryDialog({
  project,
  member,
  client,
  from,
  onClose,
}: {
  project: Project;
  member: Member;
  client: Client;
  from: Shown;
  onClose: () => void;
}) {
  const { clients } = useProjects();
  const summary = summaryOf(clients, member);
  const [editing, setEditing] = useState(from === 'editing');
  const [versions, setVersions] = useState(from === 'versions');
  const [text, setText] = useState(summary?.text ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const online = client.state === 'online';
  const write = async (next: string) => {
    try {
      await client.call('PUT', `members/${member.id}/summary`, { text: next });
      setEditing(false);
      setVersions(false);
      setProblem(null);
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content
        className="panel panel-alone h-[min(640px,100vh-96px)] w-[min(880px,100vw-64px)] max-w-none bg-background p-0 max-[759px]:h-[min(640px,100vh-64px)] max-[759px]:w-[calc(100vw-32px)]"
        // What is typed is not lost by a click beside the dialog.
        onPointerDownOutside={(e) => editing && e.preventDefault()}
        // Escape first leaves the edit, then the dialog.
        onEscapeKeyDown={(e) => {
          if (!editing) return;
          e.preventDefault();
          setEditing(false);
        }}
      >
        <div className="panel-head">
          <Dialog.Title className="shrink-0 font-medium">
            Summary · {member.name}
          </Dialog.Title>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {summary &&
              `by ${summary.by === 'owner' ? 'you' : member.name} · ${dayAndTime(summary.at)}`}
          </span>
          <Button
            small
            kind="second"
            disabled={!online}
            aria-pressed={versions}
            onClick={() => setVersions(!versions)}
          >
            <History size={14} strokeWidth={1.75} />
            Earlier versions
          </Button>
          <Button
            small
            kind="second"
            disabled={!online || editing}
            onClick={() => {
              setText(summary?.text ?? '');
              setEditing(true);
            }}
          >
            <Pencil size={14} strokeWidth={1.75} />
            Edit
          </Button>
          <IconButton icon={X} label="Close" onClick={onClose} />
        </div>
        <div className="panel-body text-[13px] leading-[19px]">
          {editing ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void write(text);
              }}
            >
              <TextArea
                autoFocus
                aria-label="Summary"
                rows={16}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <p className="mt-1 text-xs text-muted-foreground">
                {member.name} gets your text with its next thread. It can change
                it again.
              </p>
              {problem && (
                <p role="alert" className="mt-1 text-xs text-destructive-text">
                  {problem}
                </p>
              )}
              <div className="mt-2 flex justify-end gap-2">
                <Button kind="second" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
                <Button type="submit">Save</Button>
              </div>
            </form>
          ) : summary ? (
            <p className="max-w-[640px] whitespace-pre-wrap">{summary.text}</p>
          ) : (
            <p className="text-muted-foreground">
              No summary yet. {member.name} writes it, in its own words.
            </p>
          )}
          {versions && (
            <Versions
              project={project}
              what="the summary"
              load={async () => {
                const { current, earlier } = await client.call<SummaryVersions>(
                  'GET',
                  `members/${member.id}/summary`
                );
                return [...(current ? [current] : []), ...earlier].map((s) => ({
                  text: s.text,
                  at: s.at,
                  by: s.by === 'owner' ? 'owner' : member.id,
                }));
              }}
              after={`${member.name} gets it with its next thread.`}
              onUse={(old) => void write(old)}
              onClose={() => setVersions(false)}
            />
          )}
        </div>
      </Dialog.Content>
    </Dialog>
  );
}

function RolePart({
  project,
  member,
  onAsk,
}: {
  project: Project;
  member: Member;
  onAsk: (ask: Ask) => void;
}) {
  const { clients } = useProjects();
  const [versions, setVersions] = useState(false);
  return (
    <section aria-label="Role">
      <div className="page-label">
        Role
        <IconButton
          icon={History}
          size={14}
          label="Earlier roles"
          className="ml-auto h-6 w-6"
          onClick={() => setVersions(!versions)}
        />
        <IconButton
          icon={Pencil}
          size={14}
          label="Edit the role"
          className="h-6 w-6"
          onClick={() => onAsk({ kind: 'edit', project, member })}
        />
      </div>
      <p className="whitespace-pre-wrap text-[13px] leading-[19px]">
        {member.role || (
          <span className="text-muted-foreground">No role yet.</span>
        )}
      </p>
      {versions && (
        <Versions
          project={project}
          what="the role"
          load={async (all) =>
            (await historyOf(all, project)).roles[member.id] ?? []
          }
          after={`${member.name} gets it with its next thread.`}
          onUse={(old) => {
            // As the dialog would: the whole record, newer.
            const next = {
              ...project,
              members: project.members.map((m) =>
                m.id === member.id ? { ...m, role: old } : m
              ),
              updated: Math.max(Date.now(), project.updated + 1),
            };
            void saveProject(clients, next).then(() => setVersions(false));
          }}
          onClose={() => setVersions(false)}
        />
      )}
    </section>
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
  const { all } = useWorld();
  const { clients, showPage } = useProjects();
  const client = clientOf(clients, member);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [more, setMore] = useState(false);
  const [queue, setQueue] = useState<Waiting[]>([]);
  /** The topic a message goes into; null: a new one; undefined: the newest. */
  const [target, setTarget] = useState<string | null | undefined>(undefined);
  /** How the person folded topic cards, while the page is open. */
  const [folds, setFolds] = useState<Record<string, Fold>>({});
  const [problem, setProblem] = useState<string | null>(null);
  /** What is searched for in its topics; empty: the feed. */
  const [words, setWords] = useState('');
  const feedBox = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const mine = threadsOf(all, member);
  /** The topic open in the panel beside the feed. */
  const [shownId, setShownId] = useState(() => openTopics.get(member.id));
  const panelBox = useRef<HTMLElement>(null);
  /** The card whose head gets the focus back when the panel closes. */
  const refocus = useRef<string | null>(null);
  const show = (id: string | undefined) => {
    if (id) openTopics.set(member.id, id);
    else openTopics.delete(member.id);
    // The focus was in the panel, which goes: back to the topic's card.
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
    document
      .querySelector<HTMLElement>(
        `section.topic[data-thread="${CSS.escape(id)}"] .topic-head`
      )
      ?.focus();
  }, [shownId]);
  const shown = shownId ? mine.find((e) => e.thread.id === shownId) : undefined;
  const room = useRoom(sidebar);
  const [panelWidth, setPanelWidth] = useStored('topic-panel', PANEL.usual);
  // The feed keeps its room: a narrower window makes the panel narrower.
  const most = Math.max(PANEL.least, useWindowWidth() - sidebar - PANEL.feed);
  const wide = Math.min(most, Math.max(PANEL.least, panelWidth));
  const resize = (to: number) =>
    setPanelWidth(Math.min(most, Math.max(PANEL.least, Math.round(to))));
  const shownKey = shown?.key;
  useEffect(() => {
    if (!shownKey) return;
    const close = (e: KeyboardEvent) => {
      if (!escapes(e)) return;
      e.preventDefault();
      show(undefined);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- show keeps its meaning
  }, [shownKey]);
  // Loaded again when a topic starts, or one of them changes its state.
  const changes = mine
    .map(
      (e) =>
        `${e.thread.id}:${e.thread.status}:${e.thread.startedAt}:${e.thread.queued}`
    )
    .join();
  const online = client?.state === 'online';
  useEffect(() => {
    if (!client || !online) return;
    client
      .call<Feed>('GET', `members/${member.id}/feed`)
      .then((feed) => {
        setTopics(feed.topics);
        setMore(feed.more);
        setQueue(feed.queue ?? []);
        setProblem(null);
      })
      .catch((e: Error) => setProblem(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as it changes
  }, [member.id, changes, online]);
  const searching = Boolean(words.trim());
  // To the end when the feed opens and when a new topic comes, not when older
  // ones load above or a topic changes while the person reads back.
  const newest = topics[0]?.thread.id;
  useEffect(() => {
    // Only the feed's own box: scrollIntoView would move the app's frame too.
    const box = feedBox.current;
    if (!searching && box) box.scrollTop = box.scrollHeight;
  }, [newest, searching]);
  const older = async () => {
    const oldest = topics.at(-1)?.thread.createdAt;
    const feed = await client!.call<Feed>(
      'GET',
      `members/${member.id}/feed?before=${oldest}`
    );
    setTopics([...topics, ...feed.topics]);
    setMore(feed.more);
  };
  const today = new Date().setHours(0, 0, 0, 0);
  const busy = mine.find((e) => e.thread.status === 'working');
  const working = Boolean(busy);
  const { open, openSignIn } = useWorld();
  const info = client?.machine?.agents.find((a) => a.kind === member.agent);
  const program = agentName(member.agent);
  // Its messages wait while the program is signed out (0.3 step 2).
  const signedOut = Boolean(info?.installed && !info.signedIn && !info.off);
  const set = client && setsOf(client).find((s) => s.kind === member.agent);
  const paused = pausedOf(project, member);
  // Held messages wait for a person whatever else happens.
  const why =
    queue.length > 0 && queue.every((w) => w.held)
      ? 'An agent with less access wrote. Send it now, or remove it.'
      : busy
        ? 'Next when this topic ends or waits.'
        : paused
          ? project.paused
            ? `Next when ${project.name} is resumed.`
            : `Next when ${member.name} is resumed.`
          : info?.off
            ? `Next when ${program} is on.`
            : signedOut
              ? `Next when ${program} is signed in.`
              : 'Next when its topic goes on.';
  // The choice of where a message goes: the newest topic, a new one, the one
  // that works, or one of the five latest others.
  // A topic that waits for your answer comes first among the others.
  const asked = (e: Entry) => Boolean(e.thread.ask?.wanted);
  // Default to the newest 1:1 topic so writing on an agent's page never
  // accidentally posts into a shared project channel.
  const direct = mine.filter((e) => !e.thread.channel);
  const latest = direct.reduce<Entry | undefined>(
    (a, e) => (a && a.thread.createdAt >= e.thread.createdAt ? a : e),
    undefined
  );
  const others = mine
    .filter((e) => e !== busy && e !== latest)
    .sort((a, b) => Number(asked(b)) - Number(asked(a)))
    .slice(0, 5);
  const into =
    target === undefined
      ? latest
      : target === null
        ? undefined
        : // A chosen topic that is gone gives way to the newest.
          (mine.find((e) => e.thread.id === target) ?? latest);
  /** A message sent into a topic, or starting one, opens it in the panel. */
  const follow = (e: Entry) => show(e.thread.id);
  const about = (e: Entry) => {
    const ch = channelById(project, e.thread.channel);
    const status =
      e === busy
        ? `The topic ${member.name} works on. It reads this after its current step.`
        : asked(e)
          ? 'Answers its question to you.'
          : working
            ? 'Waits in the queue.'
            : undefined;
    return (
      [ch && `#${ch.name}`, status].filter(Boolean).join(' · ') || undefined
    );
  };
  const topicItem = (e: Entry) => (
    <MenuItem
      key={e.thread.id}
      chosen={into === e}
      about={about(e)}
      onSelect={() => setTarget(e.thread.id)}
    >
      In {e.thread.title}
    </MenuItem>
  );
  /** The message goes into the topic that works: Enter steers it. */
  const steers = Boolean(into) && into === busy;
  const enter = into
    ? steers
      ? `${ENTER} steers`
      : `${ENTER} sends`
    : `${ENTER} starts a new topic`;
  const keysLine = [
    enter,
    steers && `${QUEUE} queues`,
    into && `${NEW} starts a new topic`,
  ]
    .filter(Boolean)
    .join(' · ');
  /**
   * Sends into a topic, or starts one ('new'). A message without an answer may
   * have arrived, so the same message sent again keeps its id where it went
   * first, for a while (`AGAIN`): a retry comes soon, and a message with the
   * same text much later is a new one. When the person picked nothing
   * (`picked` false: "the newest"), it goes where it went first while that
   * topic is still there, whatever topics came meanwhile and whatever "Where
   * it goes" shows now (QA-56, QA-61). When they picked a place by hand, the
   * place itself is compared (QA-58): the same topic, or the one topic that
   * came since a start without an answer (starting again with the same id gets
   * the topic it made). Another place, a topic picked among several that came,
   * or a topic that is gone gets the message anew.
   */
  const send = async (
    message: SendMessage,
    chosen: string,
    picked: boolean
  ) => {
    const key = `unanswered/member/${member.id}`;
    const what = JSON.stringify(message, (k, v: unknown) =>
      k === 'how' ? undefined : v
    );
    type Unanswered = {
      what: string;
      to: string;
      known?: string[];
      at?: number;
    };
    const stored = readStored<Unanswered | null>(key, null);
    const before = stored?.at && Date.now() - stored.at < AGAIN ? stored : null;
    const came = before?.known
      ? mine.filter((e) => !before.known!.includes(e.thread.id))
      : [];
    const there =
      before?.to === 'new' || mine.some((e) => e.thread.id === before?.to);
    const same =
      before?.what === what &&
      (picked
        ? chosen === before.to ||
          (before.to === 'new' &&
            came.length === 1 &&
            came[0]!.thread.id === chosen)
        : there);
    const to = same ? before.to : chosen;
    const known = (same && before.known) || mine.map((e) => e.thread.id);
    const at = (same && before.at) || Date.now();
    localStorage.setItem(key, JSON.stringify({ what, to, known, at }));
    try {
      await deliver(message, to);
    } catch (error) {
      // The service answered: nothing was made, the next try is a new one.
      if ((error as { status?: number }).status) localStorage.removeItem(key);
      throw error;
    }
    localStorage.removeItem(key);
  };
  const deliver = async (message: SendMessage, to: string) => {
    if (to === 'new') {
      const thread = await client!.start({
        agent: member.agent,
        member: member.id,
        message,
      });
      // The next message goes on in that topic, now the newest, and it opens
      // in the panel like a topic sent into. Sent again, the start gives the
      // same topic, which is already open.
      setTarget(undefined);
      show(thread.id);
    } else {
      const e = mine.find((m) => m.thread.id === to);
      // Into the topic that works it steers, or with Ctrl/⌘ waits for its
      // turn to end; elsewhere it waits.
      await client!.once(`threads/${to}/messages`, {
        ...message,
        how: e && e === busy ? message.how : 'queue',
      });
      if (e) follow(e);
    }
  };
  const choose = (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label="Where it goes"
        >
          <MessagesSquare size={13} strokeWidth={1.75} className="shrink-0" />
          <span className="truncate">
            {into
              ? `In ${into.thread.title}${asked(into) ? ' · Answers its question to you' : ''}`
              : 'New topic'}
          </span>
          <ChevronDown size={13} strokeWidth={1.75} className="shrink-0" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content side="top" align="start" className="w-[340px]">
        {latest && topicItem(latest)}
        <MenuItem
          icon={MessagesSquare}
          chosen={!into}
          about={
            working
              ? 'Waits in the queue and starts a fresh thread.'
              : 'Starts a fresh thread.'
          }
          note={latest && NEW}
          onSelect={() => setTarget(null)}
        >
          New topic
        </MenuItem>
        {busy && busy !== latest && topicItem(busy)}
        {others.map(topicItem)}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
  const [scope, setScope] = useState<'all' | 'direct' | 'channels'>('all');
  const hasChannelTopics = mine.some((e) => Boolean(e.thread.channel));
  const effectiveScope = hasChannelTopics ? scope : 'all';
  const visibleTopics =
    effectiveScope === 'direct'
      ? topics.filter((t) => !t.thread.channel)
      : effectiveScope === 'channels'
        ? topics.filter((t) => Boolean(t.thread.channel))
        : topics;
  const visibleNewest = visibleTopics[0]?.thread.id;
  const [terminalOpen, setTerminalOpen] = useState(false);
  useEffect(() => {
    const onToggle = () => setTerminalOpen((v) => !v);
    window.addEventListener(TERMINAL_TOGGLE, onToggle);
    return () => window.removeEventListener(TERMINAL_TOGGLE, onToggle);
  }, []);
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
          <h1 className="truncate font-medium">{member.name}</h1>
        </nav>
        {client && (
          <TerminalButton
            open={terminalOpen}
            disabled={!online}
            onClick={() => setTerminalOpen((v) => !v)}
          />
        )}
      </Header>
      <div
        className="agent-page"
        data-panel={shown ? (room ? 'beside' : 'over') : undefined}
        style={
          shown && room
            ? { gridTemplateColumns: `minmax(0, 1fr) ${wide}px` }
            : undefined
        }
      >
        <div className="agent-feed flex min-h-0 min-w-0 flex-col">
          {client && (
            <div className="px-6">
              <SearchField
                inputRef={field}
                member={member}
                words={words}
                onWords={setWords}
              />
              {hasChannelTopics && !searching && (
                <div
                  role="tablist"
                  aria-label="Topic filter"
                  className="channel-filter"
                >
                  {(
                    [
                      ['all', 'All'],
                      ['direct', '1:1'],
                      ['channels', 'Channels'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={effectiveScope === key}
                      onClick={() => setScope(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div
            ref={feedBox}
            className="min-h-0 flex-1 overflow-y-auto px-6 pb-4"
          >
            {client && searching ? (
              <div className="mx-auto max-w-[680px]">
                <SearchHits
                  client={client}
                  member={member}
                  words={words}
                  now={now}
                  onOpen={(thread, item) => {
                    const e = mine.find((m) => m.thread.id === thread);
                    if (e) open(e.key, item);
                  }}
                  onBack={() => {
                    setWords('');
                    field.current?.focus();
                  }}
                />
              </div>
            ) : (
              <div className="mx-auto flex max-w-[680px] flex-col gap-4">
                {more && (
                  <Button
                    small
                    kind="quiet"
                    className="self-center"
                    onClick={() => void older()}
                  >
                    Older topics
                  </Button>
                )}
                {problem && (
                  <p role="alert" className="text-destructive-text">
                    {problem}
                  </p>
                )}
                {!visibleTopics.length && !problem && (
                  <p className="pt-16 text-center text-muted-foreground">
                    {topics.length > 0
                      ? effectiveScope === 'direct'
                        ? `No 1:1 topic with ${member.name} yet.`
                        : `No channel topic for ${member.name} yet.`
                      : `No topic yet. A message to ${member.name} opens one: a fresh thread that starts with its role and summary.`}
                  </p>
                )}
                {client &&
                  [...visibleTopics].reverse().map((topic) => {
                    const id = topic.thread.id;
                    const ch = channelById(project, topic.thread.channel);
                    return (
                      <TopicCard
                        key={id}
                        topic={topic}
                        member={member}
                        client={client}
                        now={now}
                        // The newest visible topic starts open, older ones folded.
                        fold={
                          folds[id] ??
                          (id === visibleNewest ? 'last' : 'folded')
                        }
                        onFold={(fold) => setFolds({ ...folds, [id]: fold })}
                        shown={id === shown?.thread.id}
                        onShow={() =>
                          show(id === shown?.thread.id ? undefined : id)
                        }
                        channel={ch}
                        onChannel={
                          ch
                            ? () =>
                                showPage({
                                  kind: 'channel',
                                  project: project.id,
                                  id: ch.id,
                                })
                            : undefined
                        }
                      />
                    );
                  })}
              </div>
            )}
          </div>
          {client && (
            <div className="mx-auto w-full max-w-[720px] px-4 pb-4">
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
                    {program} is not signed in on {client.name}. The messages to{' '}
                    {member.name} wait until it is.
                  </Banner>
                )}
              </div>
              <Composer
                client={client}
                draftKey={`member/${member.id}`}
                folder={member.folder}
                workspaceFolder={member.folder}
                commands={[]}
                placeholder={`Write to ${member.name}`}
                off={!online}
                left={choose}
                steers={steers}
                onSend={(message) =>
                  send(
                    message,
                    into ? into.thread.id : 'new',
                    target !== undefined
                  )
                }
                onNew={(message) => send(message, 'new', true)}
              />
              {online && (
                <p className="keys-line" role="note" aria-label="Keys">
                  {keysLine}
                </p>
              )}
            </div>
          )}
          {!client && (
            <p className="px-6 pb-6 text-muted-foreground">
              {member.machine} is not one of the machines of this app.
            </p>
          )}
        </div>
        {shown && (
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
                // A stop for Tab: ← and → change the width.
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
                  about="It goes on by itself. Open it as a page instead."
                  more={
                    <>
                      <Button
                        kind="second"
                        onClick={() => {
                          show(undefined);
                          open(shown.key);
                        }}
                      >
                        Open as page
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
                before={null}
                toRequest={0}
                activity={NO_ACTIVITY}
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
        {/* The topic takes the place of the details while it is open. */}
        {!shown && (
          <aside className="agent-rail" aria-label="Details">
            <RolePart project={project} member={member} onAsk={setAsk} />
            <section aria-label="Now" className="text-[13px]">
              <div className="page-label">Now</div>
              <p className="flex items-center gap-1.5">
                <AgentIcon kind={member.agent} size={13} />
                {working ? 'Works' : 'Idle'}
                {paused &&
                  (working ? ', paused after this turn' : ' · Paused')}{' '}
                · {member.machine}
              </p>
              <p className="text-muted-foreground">
                {count(
                  mine.filter((e) => e.thread.createdAt >= today).length,
                  'topic'
                )}{' '}
                today
              </p>
            </section>
            {client && queue.length > 0 && (
              <QueuePart
                queue={queue}
                why={why}
                client={client}
                onOpen={(id) => {
                  if (mine.some((m) => m.thread.id === id)) show(id);
                }}
                onEdit={(message) => {
                  setTarget(message.threadId);
                  addToDraft(`member/${member.id}`, writtenOf(message, client));
                }}
              />
            )}
            <SummaryPart project={project} member={member} client={client} />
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
