import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@agent-kit/ui';
import {
  Bot,
  ChartNoAxesColumn,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Gauge,
  Clock,
  House,
  Inbox as Tray,
  Laptop,
  PanelLeft,
  Plus,
  Search,
  Settings,
  SquarePen,
  TriangleAlert,
  WifiOff,
} from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import type { Client } from './client.ts';
import { useDrag, type Dragged, type Spot } from './drag.ts';
import { useAttempt, useNow, useStored } from './hooks.ts';
import { keysOf } from './keys.ts';
import {
  Asked,
  ProjectsSection,
  unreadChannelUpdates,
  useMarkRead,
  type Ask,
} from './Projects.tsx';
import {
  moveTo,
  PIN_ORDER,
  step,
  THREAD_ORDER,
  topLevel,
  withNew,
} from './order.ts';
import {
  channelsOf,
  membersOf,
  moveMember,
  ofAgent,
  saveProject,
  useProjects,
} from './projects.ts';
import { useRows } from './rows.ts';
import { shortOf } from './Short.tsx';
import { markChannelTopicsRead, useChannelStats } from './slack.tsx';
import { onName, ThreadMenu, TitleField, usePlace } from './ThreadMenu.tsx';
import { contextPoint, IconButton, MenuItem, PointMenu } from './ui.tsx';
import { childrenText, Dot, dotOf, isUnread, marksOf, When } from './When.tsx';
import { agentWithModel, dayAndTime, threadFolder } from './words.ts';
import {
  descendants,
  isActive,
  resumeOf,
  toTree,
  useWorld,
  waitingForYou,
  type Entry,
  type Node,
} from './world.ts';

/** The key that a row dropped at `spot` goes before, or null for the end. */
export function beforeOf(
  shown: string[],
  key: string,
  { key: at, after }: Spot
): string | null {
  const rest = shown.filter((k) => k !== key);
  if (at === null) return rest[0] ?? null;
  const i = rest.indexOf(at);
  if (i < 0) return null;
  return after ? (rest[i + 1] ?? null) : at;
}

export const WIDTH = { usual: 280, least: 200, most: 420 };
/** Below it a child leaves out its machine, and a state is only an icon. */
const SLIM = 240;

/** A short gap in the connection is not worth a word. */
const PATIENCE_MS = 2000;
export const STATES = {
  connecting: 'Connecting…',
  offline: 'Offline',
  refused: 'Not accepted',
  mismatch: 'Update needed',
  online: undefined,
};
const awayAt = (client: Client, now: number) =>
  now - client.since < PATIENCE_MS ? undefined : STATES[client.state];

/** Only a person can change it. */
const asks = ({ state }: Client) => state === 'refused' || state === 'mismatch';

const awayTip = ({ name, state, lastSeen }: Client) =>
  `${name}: ${STATES[state]}${lastSeen ? `, last seen ${dayAndTime(lastSeen)}` : ''}`;

const AwayIcon = ({ client }: { client: Client }) =>
  asks(client) ? (
    <CircleAlert size={14} strokeWidth={2} className="text-warning-text" />
  ) : (
    <WifiOff size={14} strokeWidth={2} />
  );

interface RowProps {
  entry: Entry;
  selected: boolean;
  now: number;
  /** Set on a child, which has one line and names its machine only when it differs. */
  parent?: Entry;
  /** There is more than one machine. */
  many: boolean;
  /** Why its machine cannot be used now. */
  away?: string;
  onOpen: () => void;
  /** It may go to another place or away, and the focus has to follow. */
  onMoves: (how: 'stays' | 'leaves') => void;
  onMenuClosed: () => void;
  fold?: { open: boolean; below: Entry[]; count: number; toggle: () => void };
  /** What lets it be dragged to another place. */
  drag?: object;
  /** One place up or down in its section, where there is one. */
  move?: Move;
}

export interface Move {
  up?: () => void;
  down?: () => void;
}

function Row({
  entry,
  selected,
  now,
  parent,
  many,
  away,
  onOpen,
  onMoves,
  onMenuClosed,
  fold,
  drag,
  move,
}: RowProps) {
  const { client, thread } = entry;
  const line = Boolean(parent);
  const box = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  /** Where the mouse asked for the menu. */
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const { pin, settle, question } = usePlace(entry);
  const dot = dotOf(thread);
  const elsewhere = parent && parent.client !== client ? client.name : null;
  const next = thread.schedules[0];
  const marks = fold && !fold.open ? marksOf(fold.below) : null;

  const mark = (
    <span
      role="img"
      aria-label={agentWithModel(thread, client.machine)}
      data-tip={agentWithModel(thread, client.machine)}
      className="row-mark"
    >
      <AgentIcon kind={thread.agent} size={14} />
    </span>
  );
  // The time that stands in place of the state says it already.
  const sends = next && `Sends a message ${dayAndTime(next.next)}`;
  const clock = next && next !== resumeOf(thread) && (
    <span
      role="img"
      aria-label={sends}
      data-tip={sends}
      className="shrink-0 text-muted-foreground"
    >
      <Clock size={13} strokeWidth={2} />
    </span>
  );
  const folding = fold && (
    <button
      type="button"
      tabIndex={-1}
      aria-expanded={fold.open}
      aria-label={childrenText(fold.count, marks?.text)}
      data-tip={childrenText(fold.count, marks?.text)}
      className="row-fold"
      onClick={fold.toggle}
    >
      {marks?.mark}
      {fold.count}
      {fold.open ? (
        <ChevronDown size={14} strokeWidth={1.75} />
      ) : (
        <ChevronRight size={14} strokeWidth={1.75} />
      )}
    </button>
  );
  return (
    <div
      ref={box}
      data-key={entry.key}
      data-selected={selected || undefined}
      data-line={line || undefined}
      data-hot={dot ? true : undefined}
      data-unread={isUnread(thread) || undefined}
      data-menu={menu || undefined}
      data-away={away ? true : undefined}
      aria-current={selected ? 'page' : undefined}
      data-tip={thread.title}
      data-tip-more={[
        threadFolder(thread),
        away ? awayTip(client) : (many || elsewhere) && client.name,
      ]
        .filter(Boolean)
        .join(' · ')}
      data-tip-cut
      className="row"
      {...(renaming ? {} : drag)}
      onClick={(e) => {
        const on = e.target as Element;
        // Not on one of its buttons, nor in a dialog that it opened.
        if (!box.current!.contains(on)) return;
        if (!on.closest('button:not(.row-open), input')) onOpen();
      }}
      onContextMenu={(e) => {
        if (!box.current!.contains(e.target as Element)) return;
        e.preventDefault();
        // Asked for with a key, it has no place of its own.
        setAt(e.button < 0 ? null : { x: e.clientX, y: e.clientY });
        onMoves('stays');
        setMenu(true);
      }}
    >
      <div className="row-first">
        {line && mark}
        {renaming && (
          <TitleField
            entry={entry}
            className="row-name"
            onDone={() => setRenaming(false)}
          />
        )}
        <button
          type="button"
          data-cut
          tabIndex={-1}
          className={cn(
            'row-open',
            folding && 'flex-initial',
            renaming && 'invisible'
          )}
          onDoubleClick={(e) => {
            if (client.state === 'online' && onName(e)) setRenaming(true);
          }}
        >
          {thread.title}
        </button>
        {!renaming && folding}
        {folding && <span className="min-w-0 flex-1" />}
        {away && <span className="sr-only">{away}</span>}
        {elsewhere && <span className="row-elsewhere">{elsewhere}</span>}
        <span className={cn('row-end', renaming && 'invisible')}>
          <When thread={thread} now={now} unread={isUnread(thread)} />
          {!renaming && (
            <span className="row-buttons">
              {dot && dot.kind !== 'unread' && <Dot {...dot} again />}
              {[
                ...(line || thread.archived ? [] : [{ ...pin, how: 'stays' }]),
                { ...settle, how: thread.archived ? 'stays' : 'leaves' },
              ].map(({ icon, label, why, run, how }) => (
                <IconButton
                  key={how + label}
                  icon={icon}
                  size={15}
                  tabIndex={-1}
                  label={why ? `${label.replace('…', '')}: ${why}` : label}
                  aria-disabled={Boolean(why)}
                  onClick={(e) => {
                    // The second one of a double click is on another row.
                    if (why || e.detail > 1) return;
                    onMoves(how as 'stays' | 'leaves');
                    run();
                  }}
                />
              ))}
              <ThreadMenu
                entry={entry}
                selected={selected}
                align="start"
                tip="More"
                size={15}
                tabIndex={-1}
                open={menu}
                at={at}
                onOpenChange={(open) => {
                  if (open) {
                    setAt(null);
                    onMoves('stays');
                  }
                  setMenu(open);
                }}
                onClosed={onMenuClosed}
                onRename={() => setRenaming(true)}
                move={move}
              />
            </span>
          )}
        </span>
        {line && clock}
      </div>
      {!line && (
        <div className="row-second">
          {/* Too narrow: the folder gets shorter, then it wraps out of sight,
              and only then the machine gets shorter. */}
          <span className="row-place">
            <span
              data-cut
              data-tip={thread.ownFolder ? undefined : thread.folder}
              data-tip-cut
              className="row-folder"
            >
              {threadFolder(thread)}
            </span>
            {many && (
              <span
                data-tip={away ? awayTip(client) : client.name}
                className="row-machine"
              >
                <Laptop
                  size={13}
                  strokeWidth={2}
                  className={away && 'row-roomy'}
                />
                {away && (
                  <span className="row-slim">
                    <AwayIcon client={client} />
                  </span>
                )}
                <span data-cut className="truncate">
                  {client.name}
                </span>
                {away && (
                  <span
                    className={cn(
                      'row-roomy shrink-0',
                      asks(client) && 'text-warning-text'
                    )}
                  >
                    · {away}
                  </span>
                )}
              </span>
            )}
          </span>
          <span className="-ml-2 flex-1" />
          {clock}
          {mark}
        </div>
      )}
      {question}
    </div>
  );
}

function Section({
  title,
  note,
  action,
  folded,
  onFold,
  drop,
}: {
  title: string;
  note?: ReactNode;
  action?: ReactNode;
  folded?: boolean;
  onFold?: () => void;
  /** A row dragged onto the heading lands first in the section. */
  drop?: object;
}) {
  return (
    <div className="section" {...drop}>
      {onFold ? (
        <button
          type="button"
          aria-expanded={!folded}
          className="flex items-center gap-1 hover:text-foreground"
          onClick={onFold}
        >
          {title}
          {folded ? (
            <ChevronRight size={14} strokeWidth={1.75} />
          ) : (
            <ChevronDown size={14} strokeWidth={1.75} />
          )}
        </button>
      ) : (
        <h2>{title}</h2>
      )}
      {(note || action) && (
        <span className="ml-auto flex items-center gap-1 font-normal">
          {note && <span className="pr-1">{note}</span>}
          {action}
        </span>
      )}
    </div>
  );
}

export function Sidebar({
  clients,
  selected,
  pane,
  width,
  onResize,
  onHide,
  onPane,
  onSearch,
  onSettings,
  onOverview,
  onUsage,
}: {
  clients: Client[];
  selected: string | null;
  pane: string | null;
  width: number;
  onResize: (width: number) => void;
  onHide: () => void;
  onPane: (pane: 'new' | 'home' | 'inbox') => void;
  onSearch: () => void;
  onSettings: () => void;
  onOverview: () => void;
  onUsage: () => void;
}) {
  const { all: everything, open } = useWorld();
  const { projects, moveProject, showPage } = useProjects();
  const channelStats = useChannelStats(projects, clients);
  const archivedMembers = new Set(
    projects
      .filter((p) => p.archived)
      .flatMap((p) => p.members.map((m) => m.id))
  );
  const threadWaiting = waitingForYou(everything).filter(
    (e) => !e.thread.member || !archivedMembers.has(e.thread.member)
  ).length;
  const channelMentions = [...channelStats.values()].reduce(
    (sum, s) => sum + s.mentions,
    0
  );
  const waiting = threadWaiting + channelMentions;
  const [ask, setAsk] = useState<Ask | null>(null);
  // A thread of an agent of a project is under the agent.
  const ofProject = ofAgent(projects);
  const all = everything.filter((e) => !ofProject(e));
  const [folds, setFolds] = useStored<Record<string, boolean>>('folds', {});
  const toggle = (key: string, folded: boolean) =>
    setFolds({ ...folds, [key]: !folded });
  // From when every machine had a heading of its own.
  useEffect(() => {
    const kept = Object.entries(folds).filter(([k]) => !/^machine:/.test(k));
    setFolds(Object.fromEntries(kept));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once
  }, []);
  const busy =
    everything.some((e) => e.thread.startedAt) ||
    clients.some((c) => c.state !== 'online');
  const now = useNow(true, busy ? 1000 : 20_000);

  // Nothing jumps away while you point at the list.
  const pointing = useRef(false);
  const places = useRef(new Map<string, number>());
  const place = ({ key }: Entry) => places.current.get(key) ?? -1;
  // The threads that a thread started keep the order of their activity.
  const nodes = toTree(
    all,
    pointing.current ? (a, b) => place(a) - place(b) : undefined
  );
  if (!pointing.current) {
    const order = nodes.flatMap((node) => [node.entry, ...descendants(node)]);
    places.current = new Map(order.map((e, i) => [e.key, i]));
  }

  // The top level stands in the order the person gave it, on this computer:
  // a new thread on top of Threads, a thread pinned elsewhere last in Pinned.
  const [threadOrder, setThreadOrder] = useStored<string[] | null>(
    THREAD_ORDER,
    null
  );
  const [pinOrder, setPinOrder] = useStored<string[] | null>(PIN_ORDER, null);
  /** Pinned or not by dragging, until its machine says so too. */
  const [pinning, setPinning] = useState<Record<string, boolean>>({});
  const pinnedOf = ({ key, thread }: Entry) => pinning[key] ?? thread.pinned;
  const keyOfNode = (node: Node) => node.entry.key;
  const { pinned: pinnedNodes, threads: threadNodes } = topLevel(
    nodes,
    keyOfNode,
    (node) => pinnedOf(node.entry),
    pinOrder ?? [],
    threadOrder ?? []
  );
  const shownIn = (zone: string) =>
    (zone === 'pinned' ? pinnedNodes : threadNodes).map(keyOfNode);
  /**
   * What each order should hold now: the new keys at their place. Pinned
   * forgets a thread that is unpinned, so that pinned again it goes last;
   * Threads keeps the place of a pinned one, where it goes back when it is
   * unpinned. A key goes when its machine is here and does not have the
   * thread any more.
   */
  const orderOf = (zone: string) => {
    const pinned = zone === 'pinned';
    const order = withNew(
      (pinned ? pinOrder : threadOrder) ?? [],
      shownIn(zone),
      pinned ? 'last' : 'first'
    );
    const other = new Set(pinned ? shownIn('threads') : []);
    const online = new Set(
      clients.filter((c) => c.state === 'online').map((c) => c.connection.id)
    );
    const known = new Set(everything.map((e) => e.key));
    const gone = (key: string) =>
      other.has(key) ||
      (online.has(key.slice(0, key.lastIndexOf('/'))) && !known.has(key));
    return order.some(gone) ? order.filter((key) => !gone(key)) : order;
  };
  const setOrder = (zone: string, order: string[]) =>
    zone === 'pinned' ? setPinOrder(order) : setThreadOrder(order);
  // After every change of the threads. It writes only when an order changes:
  // `orderOf` gives the stored list itself when nothing is new or gone.
  useEffect(() => {
    for (const [zone, stored] of [
      ['pinned', pinOrder],
      ['threads', threadOrder],
    ] as const) {
      const order = orderOf(zone);
      if (stored === null || order !== stored) setOrder(zone, order);
    }
  });
  // What the machines say wins once they say it.
  useEffect(() => {
    const done = Object.keys(pinning).filter((key) => {
      const entry = everything.find((e) => e.key === key);
      return !entry || entry.thread.pinned === pinning[key];
    });
    if (done.length)
      setPinning(
        Object.fromEntries(
          Object.entries(pinning).filter(([key]) => !done.includes(key))
        )
      );
  }, [pinning, everything]);

  const attempt = useAttempt();
  /** Puts a thread at a place of its zone, pinning or unpinning it. */
  const putAt = (key: string, zone: string, before: string | null) => {
    const entry = everything.find((e) => e.key === key);
    if (!entry) return;
    const pinned = zone === 'pinned';
    setOrder(zone, moveTo(orderOf(zone), shownIn(zone), key, before));
    if (pinnedOf(entry) === pinned) return;
    setPinning((now) => ({ ...now, [key]: pinned }));
    void attempt(
      entry.client.call('PATCH', `threads/${entry.thread.id}`, { pinned })
    ).then((done) => {
      if (!done)
        setPinning((now) =>
          Object.fromEntries(Object.entries(now).filter(([k]) => k !== key))
        );
    });
  };
  const drag = useDrag({
    accepts: (from, to) => {
      if (from.zone === 'projects') return to === 'projects';
      if (from.zone.startsWith('agents:')) return from.zone === to;
      if (to !== 'pinned' && to !== 'threads') return false;
      // Pinning needs the machine.
      const entry = everything.find((e) => e.key === from.key);
      return from.zone === to || entry?.client.state === 'online';
    },
    onDrop: (from: Dragged, spot: Spot) => {
      if (from.zone === 'projects') {
        const shown = projects.filter((p) => !p.archived).map((p) => p.id);
        moveProject(from.key, beforeOf(shown, from.key, spot));
        return;
      }
      const project = from.zone.startsWith('agents:')
        ? projects.find((p) => `agents:${p.id}` === from.zone)
        : undefined;
      const shown = project
        ? membersOf(project).map((m) => m.id)
        : shownIn(spot.zone);
      const before = beforeOf(shown, from.key, spot);
      if (project)
        void attempt(
          saveProject(clients, moveMember(project, from.key, before))
        );
      else putAt(from.key, spot.zone, before);
    },
  });
  const moveIn = (zone: string, key: string): Move => {
    const shown = shownIn(zone);
    const by = (to: -1 | 1) => {
      const at = step(shown, key, to);
      return at ? () => putAt(key, zone, at.before) : undefined;
    };
    return { up: by(-1), down: by(1) };
  };

  /** Children stay in sight after their work, until the app starts again. */
  const shown = useRef(new Set<string>());
  const many = clients.length > 1;
  const rows = (list: Node[], parent?: Entry, zone?: string): ReactNode =>
    list.map(({ entry, children, ...node }) => {
      const { key } = entry;
      const below = descendants({ entry, children, ...node });
      const usual = below.some((e) => e.key === selected || isActive(e));
      if (usual) shown.current.add(key);
      const unfolded =
        folds[key] === undefined ? shown.current.has(key) : !folds[key];
      return (
        <li key={key} {...(zone ? drag.target(zone, key) : {})}>
          <Row
            entry={entry}
            selected={key === selected}
            now={now}
            parent={parent}
            many={many}
            away={awayAt(entry.client, now)}
            onOpen={() => open(key)}
            onMoves={(how) => moves(key, how)}
            onMenuClosed={follow}
            drag={zone ? drag.source(zone, key) : undefined}
            move={zone ? moveIn(zone, key) : undefined}
            fold={
              children.length
                ? {
                    open: unfolded,
                    below,
                    count: children.length,
                    toggle: () => toggle(key, !unfolded),
                  }
                : undefined
            }
          />
          {unfolded && children.length > 0 && (
            <ul className="kids">{rows(children, entry)}</ul>
          )}
        </li>
      );
    });
  const list = useRef<HTMLDivElement>(null);
  const { keys, moves, follow } = useRows(list);

  /** These wait for you, or no row could say that they are away. */
  const named = clients.filter(
    (client) =>
      many &&
      awayAt(client, now) &&
      (asks(client) ||
        !all.some((e) => e.client === client && !e.thread.archived))
  );
  const ready = clients.every(
    (client) => client.state !== 'connecting' && !awayAt(client, now)
  );

  const settled = all
    .filter((e) => e.thread.archived)
    .sort((a, b) => b.thread.updatedAt - a.thread.updatedAt);
  const showSettled = folds.settled === false;
  const showPinned = !folds.pinned;
  const showThreads = !folds.threads;
  const hasActiveProjects = projects.some((p) => !p.archived);
  const [inboxMenuAt, setInboxMenuAt] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const { clients: projectClients } = useProjects();
  const markRead = useMarkRead();
  const unreadInboxThreads = everything.filter(
    (e) =>
      e.client.state === 'online' &&
      !e.thread.archived &&
      !(e.thread.member && archivedMembers.has(e.thread.member)) &&
      isUnread(e.thread)
  );
  const informationalAsks = everything.filter(
    (e) =>
      e.client.state === 'online' &&
      !e.thread.archived &&
      !(e.thread.member && archivedMembers.has(e.thread.member)) &&
      Boolean(e.thread.ask && !e.thread.ask.wanted)
  );
  const activeChannelIds = projects
    .filter((p) => !p.archived)
    .flatMap((p) => channelsOf(p).map((c) => c.id));
  const unreadInboxChannels = unreadChannelUpdates(
    projectClients,
    activeChannelIds
  );
  const hasUnreadInbox =
    unreadInboxThreads.length > 0 ||
    unreadInboxChannels.length > 0 ||
    informationalAsks.length > 0;
  const markAllInboxRead = () => {
    if (unreadInboxThreads.length) markRead(unreadInboxThreads);
    if (unreadInboxChannels.length) markChannelTopicsRead(unreadInboxChannels);
    for (const { client, thread } of informationalAsks) {
      void client.call('DELETE', `threads/${thread.id}/ask`).catch(() => {});
    }
  };
  const showThreadsSection =
    !hasActiveProjects ||
    threadNodes.length > 0 ||
    pinnedNodes.length > 0 ||
    (!many && Boolean(awayAt(clients[0]!, now)));

  return (
    <nav
      aria-label="Threads"
      style={{ width }}
      data-slim={width < SLIM || undefined}
      className="side relative flex shrink-0 flex-col border-r border-sidebar-border bg-sidebar"
      onPointerEnter={() => (pointing.current = true)}
      onPointerLeave={() => (pointing.current = false)}
    >
      <div className="drag side-head">
        <IconButton
          icon={PanelLeft}
          label="Hide the sidebar"
          keys={keysOf('toggle-sidebar')}
          onClick={onHide}
        />
        <span className="brand">
          <span className="brand-mark">
            <Bot size={15} strokeWidth={2} />
          </span>
          <b>Agent Kit</b>
        </span>
        <IconButton
          icon={Search}
          label="Search"
          keys={keysOf('search')}
          onClick={onSearch}
        />
      </div>
      <div className="px-2">
        <button
          type="button"
          aria-label="New thread"
          aria-current={pane === 'new' ? 'page' : undefined}
          className="nav font-medium"
          onClick={() => onPane('new')}
        >
          <SquarePen size={17} strokeWidth={1.75} />
          New thread
          <kbd className="ml-auto font-sans text-[13px] font-normal text-muted-foreground">
            {keysOf('new-thread')}
          </kbd>
        </button>
        <button
          type="button"
          aria-current={pane === 'home' ? 'page' : undefined}
          className="nav font-medium"
          onClick={() => onPane('home')}
        >
          <House size={17} strokeWidth={1.75} />
          Home
        </button>
        <button
          type="button"
          aria-current={pane === 'inbox' ? 'page' : undefined}
          aria-label={
            waiting
              ? `Inbox, ${waiting} ${waiting === 1 ? 'waits' : 'wait'} for your answer`
              : 'Inbox'
          }
          className="nav font-medium"
          onClick={() => onPane('inbox')}
          onContextMenu={(e) => {
            e.preventDefault();
            setInboxMenuAt(contextPoint(e));
          }}
          onKeyDown={(e) => {
            if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
              e.preventDefault();
              const r = e.currentTarget.getBoundingClientRect();
              setInboxMenuAt({ x: r.left + 12, y: r.bottom + 2 });
            }
          }}
        >
          <Tray size={17} strokeWidth={1.75} />
          Inbox
          {waiting > 0 && (
            <span className="ml-auto flex items-center gap-[7px] text-[13px] tabular-nums">
              <Dot kind="needs" />
              {waiting}
            </span>
          )}
        </button>
        <PointMenu at={inboxMenuAt} onClose={() => setInboxMenuAt(null)}>
          <MenuItem
            icon={CheckCheck}
            about={hasUnreadInbox ? undefined : 'Nothing new to read'}
            disabled={!hasUnreadInbox}
            onSelect={markAllInboxRead}
          >
            Mark all as read
          </MenuItem>
        </PointMenu>
      </div>
      <div
        ref={list}
        data-tips-beside
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 pt-1"
        {...keys}
        {...drag.area}
      >
        {pinnedNodes.length > 0 && (
          <>
            <Section
              title="Pinned"
              folded={!showPinned}
              onFold={() => toggle('pinned', !showPinned)}
              drop={drag.target('pinned', null)}
            />
            {showPinned && (
              <ul className="rows">{rows(pinnedNodes, undefined, 'pinned')}</ul>
            )}
          </>
        )}
        <ProjectsSection
          now={now}
          selected={selected}
          channelStats={channelStats}
          onAsk={(next) => {
            if (next.kind === 'description') {
              showPage({
                kind: 'project',
                id: next.project.id,
                editInstructions: true,
              });
              return;
            }
            setAsk(next);
          }}
          drag={drag}
          onMoves={(key) => moves(key, 'stays')}
          onMenuClosed={follow}
        />
        {showThreadsSection && (
          <>
            <Section
              title="Threads"
              folded={!showThreads}
              onFold={() => toggle('threads', !showThreads)}
              note={
                !many && (
                  <span
                    className={cn(asks(clients[0]!) && 'text-warning-text')}
                  >
                    {awayAt(clients[0]!, now)}
                  </span>
                )
              }
              action={
                <IconButton
                  icon={Plus}
                  size={14}
                  label="New thread"
                  className="section-add"
                  onClick={() => onPane('new')}
                />
              }
              drop={drag.target('threads', null)}
            />
            {showThreads && (
              <>
                <ul className="rows">
                  {rows(threadNodes, undefined, 'threads')}
                </ul>
                {!nodes.length && ready && (
                  <p className="px-3 py-0.5 text-[13px] text-muted-foreground">
                    No threads yet
                  </p>
                )}
              </>
            )}
          </>
        )}
        {settled.length > 0 && (
          <>
            <Section
              title="Settled"
              note={`${settled.length}`}
              folded={!showSettled}
              onFold={() => toggle('settled', !showSettled)}
            />
            {showSettled && (
              <ul className="rows">
                {settled.map((entry) => (
                  <li key={entry.key}>
                    <Row
                      entry={entry}
                      selected={entry.key === selected}
                      now={now}
                      many={many}
                      away={awayAt(entry.client, now)}
                      onOpen={() => open(entry.key)}
                      onMoves={(how) => moves(entry.key, how)}
                      onMenuClosed={follow}
                    />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      <div className="shrink-0 p-2">
        {named.map((client) => (
          <button
            key={client.connection.id}
            type="button"
            data-tip={`${awayTip(client)}. Opens Settings`}
            className="side-line"
            onClick={onSettings}
          >
            <AwayIcon client={client} />
            <span className="truncate font-medium">{client.name}</span>
            <span
              className={cn(
                '-ml-1 shrink-0',
                asks(client) ? 'text-warning-text' : 'text-muted-foreground'
              )}
            >
              · {awayAt(client, now)}
            </span>
          </button>
        ))}
        {clients.map((client) => {
          const text = shortOf(client);
          return (
            text && (
              <button
                key={client.connection.id}
                type="button"
                data-tip={`${client.name}: ${text}. Opens Overview`}
                className="side-line"
                onClick={onOverview}
              >
                <TriangleAlert
                  size={15}
                  strokeWidth={2}
                  className="text-warning-text"
                />
                <span className="truncate font-medium">{client.name}</span>
                <span className="-ml-1 shrink-0 text-warning-text">
                  · {text}
                </span>
              </button>
            )
          );
        })}
        <div className="flex items-center gap-0.5">
          <button type="button" className="nav flex-1" onClick={onSettings}>
            <Settings size={17} strokeWidth={1.75} />
            Settings
          </button>
          <IconButton
            icon={Gauge}
            label="Overview"
            keys={keysOf('overview')}
            className="h-8 w-8"
            onClick={onOverview}
          />
          <IconButton
            icon={ChartNoAxesColumn}
            label="Usage"
            keys={keysOf('usage')}
            className="h-8 w-8"
            onClick={onUsage}
          />
        </div>
      </div>
      <Asked ask={ask} onClose={() => setAsk(null)} />
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the sidebar"
        aria-valuenow={width}
        aria-valuemin={WIDTH.least}
        aria-valuemax={WIDTH.most}
        // A stop for Tab: ← and → change the width.
        tabIndex={0}
        className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize outline-none after:absolute after:inset-y-0 after:left-[2px] after:w-[3px] after:transition-colors hover:after:bg-ring/30 focus-visible:after:bg-ring active:after:bg-ring/70"
        onDoubleClick={() => onResize(WIDTH.usual)}
        onKeyDown={(e) => {
          const by =
            e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
          if (!by) return;
          e.preventDefault();
          onResize(Math.min(WIDTH.most, Math.max(WIDTH.least, width + by)));
        }}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            onResize(Math.min(WIDTH.most, Math.max(WIDTH.least, e.clientX)));
        }}
      />
    </nav>
  );
}
