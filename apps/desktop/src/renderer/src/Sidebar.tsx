import { useRef, useState, type ReactNode } from 'react';
import { cn } from '@agent-kit/ui';
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  Clock,
  PanelLeft,
  Pin,
  Plus,
  Search,
  Settings,
  SquarePen,
} from 'lucide-react';
import { NewAgent } from './AgentDialog.tsx';
import type { Client } from './client.ts';
import { useNow, useStored } from './hooks.ts';
import { ThreadMenu, TitleField } from './ThreadMenu.tsx';
import { IconButton, Spin } from './ui.tsx';
import {
  agentName,
  ago,
  brief,
  count,
  dayAndTime,
  threadFolder,
} from './words.ts';
import {
  descendants,
  toTree,
  useWorld,
  type Entry,
  type Node,
} from './world.ts';

export const WIDTH = { usual: 260, least: 200, most: 420 };

const needsYou = ({ client, thread }: Entry) =>
  client.state === 'online' && thread.status === 'needs_you';

/** The state, or else the time: one thing at the end of a row. */
function When({ thread, now }: { thread: Entry['thread']; now: number }) {
  const { status, startedAt, updatedAt } = thread;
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
        {ago(updatedAt, now)}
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
      title={thread.statusReason ?? undefined}
      className="when"
    >
      {content[status]}
    </span>
  );
}

/** The strongest state among folded children. */
function Mark({ below }: { below: Entry[] }) {
  const has = (status: string) => below.some((e) => e.thread.status === status);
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
  return has('working') ? <Spin size={12} /> : null;
}

interface RowProps {
  entry: Entry;
  selected: boolean;
  now: number;
  /** A child, on one line. The machine is named when it differs. */
  line?: boolean;
  parent?: Entry;
  /** This machine is not named, because most threads are here. */
  home?: Client;
  onOpen: () => void;
  fold?: { open: boolean; below: Entry[]; count: number; toggle: () => void };
}

function Row({
  entry,
  selected,
  now,
  line,
  parent,
  home,
  onOpen,
  fold,
}: RowProps) {
  const { client, thread } = entry;
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const hot =
    thread.unread ||
    thread.status === 'needs_you' ||
    thread.status === 'failed';
  const calm = thread.status !== 'needs_you' && thread.status !== 'failed';
  const elsewhere =
    parent && parent.client !== client && calm ? client.name : null;
  const title = renaming ? (
    <TitleField
      entry={entry}
      className="relative z-[1] -ml-[7px]"
      onDone={() => setRenaming(false)}
    />
  ) : (
    <button
      type="button"
      title={thread.title}
      className={cn(
        'row-open min-w-0 flex-1 truncate text-left',
        hot && 'font-medium'
      )}
      onClick={onOpen}
    >
      {thread.title}
    </button>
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
      className={cn('row group', client.state !== 'online' && 'opacity-55')}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu(true);
      }}
    >
      <div className="flex h-[18px] items-center gap-2">
        {thread.pinned && !thread.name && !line && (
          <Pin
            size={12}
            strokeWidth={2}
            aria-label="Pinned"
            className="text-muted-foreground"
          />
        )}
        {title}
        {elsewhere && (
          <span className="shrink-0 text-xs text-muted-foreground">
            {elsewhere}
          </span>
        )}
        {line && folding}
        {thread.schedules[0] && !thread.archived && (
          <span
            role="img"
            aria-label="Scheduled"
            title={`Next message ${dayAndTime(thread.schedules[0].next)}`}
            className="relative z-[1] shrink-0 text-muted-foreground"
          >
            <Clock size={12} strokeWidth={2} />
          </span>
        )}
        <span
          className={cn(
            'contents group-focus-within:hidden group-hover:hidden',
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
          onOpenChange={setMenu}
          onRename={() => setRenaming(true)}
          className={cn(
            'relative z-[1] hidden h-[18px] w-[22px] rounded-[5px] group-focus-within:flex group-hover:flex',
            menu && 'flex',
            renaming && '!hidden'
          )}
        />
      </div>
      {!line && (
        <div className="flex h-4 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">
            {[
              threadFolder(thread),
              agentName(thread.agent),
              home && client !== home && client.name,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {folding}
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
  action,
}: {
  title: string;
  note?: string;
  folded?: boolean;
  onFold?: () => void;
  action?: ReactNode;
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
      {action}
    </div>
  );
}

const STATES = {
  connecting: 'Connecting…',
  offline: 'Offline',
  refused: 'Not accepted',
  mismatch: 'Update needed',
  online: undefined,
};

export function Sidebar({
  clients,
  selected,
  pane,
  width,
  onResize,
  onHide,
  onPane,
}: {
  clients: Client[];
  selected: string | null;
  pane: string | null;
  width: number;
  onResize: (width: number) => void;
  onHide: () => void;
  onPane: (pane: 'new' | 'search' | 'needs' | 'settings') => void;
}) {
  const { all, open } = useWorld();
  const [folds, setFolds] = useStored<Record<string, boolean>>('folds', {});
  const [adding, setAdding] = useState(false);
  const toggle = (key: string, folded: boolean) =>
    setFolds({ ...folds, [key]: !folded });
  const now = useNow(true, all.some((e) => e.thread.startedAt) ? 1000 : 20_000);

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
  const home = clients.length > 1 ? clients[0] : undefined;
  const rows = (list: Node[], parent?: Entry): ReactNode =>
    list.map(({ entry, children, ...node }) => {
      const { key } = entry;
      const below = descendants({ entry, children, ...node });
      const usual = below.some(
        (e) =>
          e.key === selected ||
          e.thread.status === 'working' ||
          e.thread.status === 'needs_you'
      );
      if (usual) shown.current.add(key);
      const unfolded =
        folds[key] === undefined ? shown.current.has(key) : !folds[key];
      return (
        <li key={key}>
          <Row
            entry={entry}
            selected={key === selected}
            now={now}
            line={Boolean(parent)}
            parent={parent}
            home={entry.thread.name ? home : undefined}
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
  const empty = (text: string) => (
    <p className="px-2 py-0.5 text-xs text-muted-foreground">{text}</p>
  );

  const agents = nodes.filter((n) => n.entry.thread.name);
  const threads = nodes.filter((n) => !n.entry.thread.name);
  const waiting = all.filter((e) => !e.thread.archived && needsYou(e)).length;
  const archived = all
    .filter((e) => e.thread.archived)
    .sort((a, b) => b.thread.updatedAt - a.thread.updatedAt);
  const showArchived = folds.archived === false;

  return (
    <nav
      aria-label="Threads"
      style={{ width }}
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
          className="nav"
          onClick={() => onPane('search')}
        >
          <Search size={16} strokeWidth={1.75} />
          Search
          <kbd className="ml-auto font-sans text-xs text-muted-foreground">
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
          title="Agents"
          action={
            <IconButton
              icon={Plus}
              size={14}
              label="New agent"
              className="h-6 w-6"
              disabled={!clients.some((c) => c.state === 'online')}
              onClick={() => setAdding(true)}
            />
          }
        />
        {agents.length ? <ul>{rows(agents)}</ul> : empty('None yet')}
        {clients.map((client) => {
          const key = `machine:${client.connection.id}`;
          const folded = folds[key] === true;
          const own = threads.filter((n) => n.entry.client === client);
          const note = STATES[client.state];
          return (
            <div key={key}>
              {home ? (
                <Section
                  title={client.name}
                  note={note}
                  folded={folded}
                  onFold={() => toggle(key, folded)}
                />
              ) : (
                <Section title="Threads" note={note} />
              )}
              {!folded &&
                (own.length ? <ul>{rows(own)}</ul> : empty('No threads yet'))}
            </div>
          );
        })}
        {archived.length > 0 && (
          <>
            <Section
              title="Archived"
              note={`${archived.length}`}
              folded={!showArchived}
              onFold={() => toggle('archived', !showArchived)}
            />
            {showArchived && (
              <ul>
                {archived.map((entry) => (
                  <li key={entry.key}>
                    <Row
                      entry={entry}
                      selected={entry.key === selected}
                      now={now}
                      home={home}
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
        <button
          type="button"
          aria-current={pane === 'settings' ? 'page' : undefined}
          className="nav"
          onClick={() => onPane('settings')}
        >
          <Settings size={16} strokeWidth={1.75} />
          Settings
        </button>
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
      {adding && (
        <NewAgent clients={clients} onClose={() => setAdding(false)} />
      )}
    </nav>
  );
}
