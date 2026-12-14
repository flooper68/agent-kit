import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@agent-kit/ui';
import {
  ChartNoAxesColumn,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  Gauge,
  Clock,
  Laptop,
  PanelLeft,
  Pin,
  Search,
  Settings,
  SquarePen,
  SquareTerminal,
  TriangleAlert,
  WifiOff,
} from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import type { Client } from './client.ts';
import { useNow, useStored } from './hooks.ts';
import { shortOf } from './Short.tsx';
import { onName, ThreadMenu, TitleField } from './ThreadMenu.tsx';
import { IconButton, Spin } from './ui.tsx';
import {
  agentName,
  ago,
  brief,
  count,
  dayAndTime,
  soon,
  threadFolder,
} from './words.ts';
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

export const WIDTH = { usual: 260, least: 200, most: 420 };

/** The state, or else the time: one thing at the end of a row. */
export function When({
  thread,
  now,
}: {
  thread: Entry['thread'];
  now: number;
}) {
  const { status, startedAt, updatedAt } = thread;
  const resume = resumeOf(thread);
  if (resume)
    return (
      <span title={`Continues ${dayAndTime(resume.next)}`} className="when">
        <Clock size={12} strokeWidth={2} />
        <span className="sr-only">Continues</span>
        {soon(resume.next, now)}
      </span>
    );
  const content = {
    working: (
      <>
        <Spin size={13} />
        <span className="sr-only">Working</span>
        {brief(now - (startedAt ?? updatedAt))}
      </>
    ),
    needs_you: (
      <>
        <CircleHelp size={13} strokeWidth={2} />
        Needs you
      </>
    ),
    failed: (
      <>
        <CircleAlert size={13} strokeWidth={2} />
        Failed
      </>
    ),
    idle: (
      <>
        {thread.background ? (
          <>
            <SquareTerminal size={13} strokeWidth={2} />
            <span className="sr-only">Runs something in the background</span>
            {brief(now - updatedAt)}
          </>
        ) : (
          ago(updatedAt, now)
        )}
        {thread.unread && (
          <span
            role="img"
            aria-label="Unread"
            className="h-2 w-2 rounded-full bg-info"
          />
        )}
      </>
    ),
  };
  return (
    <span
      data-state={status}
      title={
        thread.background
          ? 'Its turn ended, but it still runs something in the background'
          : (thread.statusReason ?? undefined)
      }
      className="when"
    >
      {content[status]}
    </span>
  );
}

/** The strongest state among folded children. */
function Mark({ below }: { below: Entry[] }) {
  const has = (status: string) =>
    below.some((e) => e.thread.status === status && !resumeOf(e.thread));
  if (has('needs_you'))
    return (
      <CircleHelp
        size={12}
        strokeWidth={2}
        aria-label="One needs you"
        className="text-warning-text"
      />
    );
  if (has('failed'))
    return (
      <CircleAlert
        size={12}
        strokeWidth={2}
        aria-label="One failed"
        className="text-destructive-text"
      />
    );
  if (has('working')) return <Spin size={12} />;
  return below.some((e) => e.thread.background) ? (
    <SquareTerminal
      size={12}
      strokeWidth={2}
      aria-label="One runs something in the background"
    />
  ) : null;
}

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
  `${name}: ${STATES[state]}${lastSeen ? `. Last seen ${dayAndTime(lastSeen)}` : ''}`;

/** Beside a machine's name. */
const Away = ({ client, text }: { client: Client; text?: string }) =>
  text && (
    <span
      className={cn('-ml-0.5 shrink-0', asks(client) && 'text-warning-text')}
    >
      · {text}
    </span>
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
  fold?: { open: boolean; below: Entry[]; count: number; toggle: () => void };
}

function Row({
  entry,
  selected,
  now,
  parent,
  many,
  away,
  onOpen,
  fold,
}: RowProps) {
  const { client, thread } = entry;
  const line = Boolean(parent);
  const [menu, setMenu] = useState(false);
  /** Where the mouse asked for the menu. */
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const resume = resumeOf(thread);
  const calm =
    thread.status !== 'needs_you' && (thread.status !== 'failed' || resume);
  const hot = thread.unread || !calm;
  const elsewhere = parent && parent.client !== client ? client.name : null;
  const title = renaming ? (
    <TitleField
      entry={entry}
      className="relative z-[1] -ml-[7px]"
      onDone={() => setRenaming(false)}
    />
  ) : (
    <button
      type="button"
      title={[thread.title, away ? awayTip(client) : elsewhere]
        .filter(Boolean)
        .join(' · ')}
      className={cn(
        'row-open min-w-0 flex-1 truncate text-left',
        hot && 'font-medium'
      )}
      onClick={onOpen}
      onDoubleClick={(e) => {
        if (client.state === 'online' && onName(e)) setRenaming(true);
      }}
    >
      {thread.title}
    </button>
  );
  // Above the button that covers the row, for their tooltips.
  const mark = (
    <span
      role="img"
      aria-label={agentName(thread.agent)}
      title={agentName(thread.agent)}
      className={cn(
        'relative z-[1] shrink-0 text-foreground/75',
        away && 'opacity-50'
      )}
      onClick={onOpen}
    >
      <AgentIcon kind={thread.agent} size={13} />
    </span>
  );
  // The time that stands in place of the state says it already.
  const clock = thread.schedules[0] && thread.schedules[0] !== resume && (
    <span
      role="img"
      aria-label="Scheduled"
      title={`Next message ${dayAndTime(thread.schedules[0].next)}`}
      className="relative z-[1] shrink-0 text-muted-foreground"
      onClick={onOpen}
    >
      <Clock size={12} strokeWidth={2} />
    </span>
  );
  const folding = fold && (
    <button
      type="button"
      aria-expanded={fold.open}
      aria-label={count(fold.count, 'child thread')}
      className="relative z-[1] flex shrink-0 items-center gap-0.5 rounded text-xs text-muted-foreground hover:text-foreground"
      onClick={fold.toggle}
    >
      {!fold.open && <Mark below={fold.below} />}
      {fold.count}
      {fold.open ? (
        <ChevronDown size={13} strokeWidth={1.75} />
      ) : (
        <ChevronRight size={13} strokeWidth={1.75} />
      )}
    </button>
  );
  return (
    <div
      data-selected={selected || undefined}
      data-line={line || undefined}
      aria-current={selected ? 'page' : undefined}
      data-away={away ? true : undefined}
      className="row group"
      onContextMenu={(e) => {
        e.preventDefault();
        // Asked for with a key, it has no place of its own.
        setAt(e.button < 0 ? null : { x: e.clientX, y: e.clientY });
        setMenu(true);
      }}
    >
      <div
        className={cn(
          'flex h-[18px] items-center',
          line ? 'gap-[5px]' : 'gap-2'
        )}
      >
        {line && mark}
        {thread.pinned && !line && (
          <Pin
            size={12}
            strokeWidth={2}
            aria-label="Pinned"
            className="text-muted-foreground"
          />
        )}
        {title}
        {line && away && <span className="sr-only">{away}</span>}
        {elsewhere && calm && (
          <span className="roomy shrink-0 text-xs text-muted-foreground">
            {elsewhere}
          </span>
        )}
        {line && folding}
        {line && clock}
        <span
          className={cn(
            'contents group-has-[:focus-visible]:hidden group-hover:hidden',
            menu && 'hidden'
          )}
        >
          <When thread={thread} now={now} />
        </span>
        <ThreadMenu
          entry={entry}
          selected={selected}
          align="start"
          open={menu}
          at={at}
          onOpenChange={(open) => {
            if (open) setAt(null);
            setMenu(open);
          }}
          onRename={() => setRenaming(true)}
          className={cn(
            'relative z-[1] hidden h-[18px] w-[22px] rounded-[5px] group-has-[:focus-visible]:flex group-hover:flex',
            menu && 'flex',
            renaming && '!hidden'
          )}
        />
      </div>
      {!line && (
        <div className="flex h-4 items-center gap-1.5 text-xs text-muted-foreground">
          {/* A long folder gets shorter before the machine does. */}
          <span
            className={cn(
              'min-w-[22px] shrink-[100000] truncate',
              many && away && 'roomy'
            )}
          >
            {threadFolder(thread)}
          </span>
          {many && (
            <>
              <span className="flex min-w-3 items-center gap-1">
                <Laptop size={12} strokeWidth={2} className="shrink-0" />
                <span className="truncate">{client.name}</span>
              </span>
              <Away client={client} text={away} />
            </>
          )}
          <span className="flex-1" />
          {clock}
          {folding}
          {mark}
        </div>
      )}
    </div>
  );
}

function Section({
  title,
  note,
  folded,
  onFold,
}: {
  title: string;
  note?: ReactNode;
  folded?: boolean;
  onFold?: () => void;
}) {
  return (
    <div className="section">
      {onFold ? (
        <button
          type="button"
          aria-expanded={!folded}
          className="flex items-center gap-1 hover:text-foreground"
          onClick={onFold}
        >
          {title}
          {folded ? (
            <ChevronRight size={13} strokeWidth={1.75} />
          ) : (
            <ChevronDown size={13} strokeWidth={1.75} />
          )}
        </button>
      ) : (
        <h2>{title}</h2>
      )}
      <span className="ml-auto pr-1 font-normal">{note}</span>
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
  onPane: (pane: 'new' | 'search' | 'needs') => void;
  onSettings: () => void;
  onOverview: () => void;
  onUsage: () => void;
}) {
  const { all, open } = useWorld();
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
    all.some((e) => e.thread.startedAt) ||
    clients.some((c) => c.state !== 'online');
  const now = useNow(true, busy ? 1000 : 20_000);

  // Nothing jumps away while you point at the list.
  const pointing = useRef(false);
  const places = useRef(new Map<string, number>());
  const place = ({ key }: Entry) => places.current.get(key) ?? -1;
  const nodes = toTree(
    all,
    pointing.current
      ? (a, b) =>
          Number(b.thread.pinned) - Number(a.thread.pinned) ||
          place(a) - place(b)
      : undefined
  );
  if (!pointing.current) {
    const order = nodes.flatMap((node) => [node.entry, ...descendants(node)]);
    places.current = new Map(order.map((e, i) => [e.key, i]));
  }

  /** Children stay in sight after their work, until the app starts again. */
  const shown = useRef(new Set<string>());
  const many = clients.length > 1;
  const rows = (list: Node[], parent?: Entry): ReactNode =>
    list.map(({ entry, children, ...node }) => {
      const { key } = entry;
      const below = descendants({ entry, children, ...node });
      const usual = below.some((e) => e.key === selected || isActive(e));
      if (usual) shown.current.add(key);
      const unfolded =
        folds[key] === undefined ? shown.current.has(key) : !folds[key];
      return (
        <li key={key}>
          <Row
            entry={entry}
            selected={key === selected}
            now={now}
            parent={parent}
            many={many}
            away={awayAt(entry.client, now)}
            onOpen={() => open(key)}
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
  /** These wait for you, or no row could say that they are away. */
  const named = clients.filter(
    (client) =>
      many &&
      awayAt(client, now) &&
      (asks(client) ||
        !all.some((e) => e.client === client && !e.thread.archived))
  );
  const known = clients.every(
    (client) => client.state !== 'connecting' && !awayAt(client, now)
  );

  const waiting = waitingForYou(all).length;
  const settled = all
    .filter((e) => e.thread.archived)
    .sort((a, b) => b.thread.updatedAt - a.thread.updatedAt);
  const showSettled = folds.settled === false;

  return (
    <nav
      aria-label="Threads"
      style={{ width }}
      data-slim={width < 240 || undefined}
      className="relative flex shrink-0 flex-col border-r border-sidebar-border bg-sidebar"
      onPointerEnter={() => (pointing.current = true)}
      onPointerLeave={() => (pointing.current = false)}
    >
      <div className="drag flex h-12 shrink-0 items-center justify-end px-2">
        <IconButton
          icon={PanelLeft}
          label="Hide the sidebar"
          onClick={onHide}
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
          <SquarePen size={16} strokeWidth={1.75} />
          New thread
          <kbd className="ml-auto font-sans text-xs font-normal text-muted-foreground">
            ⌘N
          </kbd>
        </button>
        <button
          type="button"
          aria-label="Search"
          aria-current={pane === 'search' ? 'page' : undefined}
          className="nav font-medium"
          onClick={() => onPane('search')}
        >
          <Search size={16} strokeWidth={1.75} />
          Search
          <kbd className="ml-auto font-sans text-xs font-normal text-muted-foreground">
            ⌘K
          </kbd>
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 pt-1">
        {waiting > 0 && (
          <button
            type="button"
            aria-current={pane === 'needs' ? 'page' : undefined}
            className="nav mb-1 font-medium"
            onClick={() => onPane('needs')}
          >
            <CircleHelp
              size={16}
              strokeWidth={1.75}
              className="text-warning-text"
            />
            Needs you
            <span className="ml-auto inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-warning/15 px-[5px] text-[11px] tabular-nums text-warning-text">
              {waiting}
            </span>
          </button>
        )}
        <Section
          title="Threads"
          note={
            !many && (
              <span className={cn(asks(clients[0]!) && 'text-warning-text')}>
                {awayAt(clients[0]!, now)}
              </span>
            )
          }
        />
        <ul>{rows(nodes)}</ul>
        {!nodes.length && known && (
          <p className="px-2 py-0.5 text-xs text-muted-foreground">
            No threads yet
          </p>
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
              <ul>
                {settled.map((entry) => (
                  <li key={entry.key}>
                    <Row
                      entry={entry}
                      selected={entry.key === selected}
                      now={now}
                      many={many}
                      away={awayAt(entry.client, now)}
                      onOpen={() => open(entry.key)}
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
            title={`${awayTip(client)}. Opens Settings`}
            className="nav h-[30px] px-[9px] text-xs"
            onClick={onSettings}
          >
            {asks(client) ? (
              <CircleAlert
                size={14}
                strokeWidth={2}
                className="shrink-0 text-warning-text"
              />
            ) : (
              <WifiOff
                size={14}
                strokeWidth={2}
                className="shrink-0 text-muted-foreground"
              />
            )}
            <span className="truncate font-medium">{client.name}</span>
            <span className="-ml-1 text-muted-foreground">
              <Away client={client} text={awayAt(client, now)} />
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
                title={`${client.name}: ${text}. Opens Overview`}
                className="nav h-[30px] px-[9px] text-xs"
                onClick={onOverview}
              >
                <TriangleAlert
                  size={14}
                  strokeWidth={2}
                  className="shrink-0 text-warning-text"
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
            <Settings size={16} strokeWidth={1.75} />
            Settings
          </button>
          <IconButton
            icon={Gauge}
            label="Overview"
            title="Overview ⇧⌘U"
            className="h-8 w-8"
            onClick={onOverview}
          />
          <IconButton
            icon={ChartNoAxesColumn}
            label="Usage"
            title="Usage ⌘U"
            className="h-8 w-8"
            onClick={onUsage}
          />
        </div>
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the sidebar"
        className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize after:absolute after:inset-y-0 after:left-[2px] after:w-[3px] after:transition-colors hover:after:bg-ring/30 active:after:bg-ring/70"
        onDoubleClick={() => onResize(WIDTH.usual)}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            onResize(Math.min(WIDTH.most, Math.max(WIDTH.least, e.clientX)));
        }}
      />
    </nav>
  );
}
