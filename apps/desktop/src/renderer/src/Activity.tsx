import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  estimateTokens,
  tokensText,
  type ContextDetail,
  type Schedule,
  type Sender,
  type SessionContextMessage,
  type SessionInjectedContext,
} from '@agent-kit/protocol';
import { cn } from '@agent-kit/ui';
import {
  BookOpen,
  Bot,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleHelp,
  CircleX,
  Clock,
  CornerLeftUp,
  FileText,
  Folder,
  FolderX,
  Gauge,
  Globe,
  Hash,
  Laptop,
  MessageSquare,
  PanelRight,
  Plug,
  Plus,
  Puzzle,
  ScrollText,
  Search,
  SquareTerminal,
  StickyNote,
  UserCog,
  WandSparkles,
  X,
  Zap,
} from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import type { Timeline } from './client.ts';
import { useAttempt, useNow, useSignal, useStored } from './hooks.ts';
import { besides, currentPlan, usedOf, type Beside } from './messages.ts';
import { ICONS } from './Pickers.tsx';
import { Schedules } from './Schedules.tsx';
import { keysOf } from './keys.ts';
import { STATES } from './Sidebar.tsx';
import { CopyButton, IconButton, Spin, WithCode } from './ui.tsx';
import { When } from './When.tsx';
import {
  agentName,
  brief,
  clock,
  dayAndTime,
  effortName,
  firstLine,
  folderName,
  modelName,
  modelsOf,
  PERMISSIONS,
  shortPath,
  soon,
  whenText,
} from './words.ts';
import { findEntry, startedBy, useWorld, type Entry } from './world.ts';
import { lineageNote, lineageOf, statusOf, type Line } from './lineage.ts';
import { memberOf, useProjects } from './projects.ts';
import { computer } from './computer.ts';
import { ContextCard } from './ContextCard.tsx';
import { TextViewer, type ViewerDoc } from './TextViewer.tsx';

/** Beside the sidebar. From here on the panel is a column, below it a card. */
const ROOM = 900;

const onResize = (listener: () => void) => {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
};

/** Whether there is room beside the sidebar for a column. */
export const useRoom = (sidebar: number) =>
  useSyncExternalStore(onResize, () => window.innerWidth - sidebar >= ROOM);

/** The width of the window, as it changes. */
export const useWindowWidth = () =>
  useSyncExternalStore(onResize, () => window.innerWidth);

/** Whether the panel is open is kept, but a card is only for the moment. */
export function useActivity(sidebar: number) {
  const room = useRoom(sidebar);
  const [kept, setKept] = useStored('activity', false);
  const [card, setCard] = useState(false);
  useEffect(() => setCard(false), [room]);
  const closeCard = useCallback(() => setCard(false), []);
  return {
    shape: room
      ? kept
        ? ('column' as const)
        : null
      : card
        ? ('card' as const)
        : null,
    toggle: () => (room ? setKept(!kept) : setCard(!card)),
    closeCard,
  };
}
export type ActivityState = ReturnType<typeof useActivity>;

/** Stays at its place in the corner, or inline when rendered inside a side panel header. */
export function ActivityButton({
  activity: { shape, toggle },
  button,
  inline = false,
}: {
  activity: ActivityState;
  button: RefObject<HTMLButtonElement>;
  inline?: boolean;
}) {
  if (inline) {
    return (
      <IconButton
        ref={button}
        icon={PanelRight}
        label={`${shape ? 'Hide' : 'Show'} activity`}
        aria-expanded={Boolean(shape)}
        aria-controls="activity"
        data-state={shape ? 'open' : undefined}
        className="shrink-0"
        onClick={toggle}
      />
    );
  }
  return (
    <>
      {shape !== 'column' && <span className="w-7 shrink-0" />}
      <IconButton
        ref={button}
        icon={PanelRight}
        label={`${shape ? 'Hide' : 'Show'} activity`}
        keys={keysOf('toggle-activity')}
        aria-expanded={Boolean(shape)}
        aria-controls="activity"
        data-state={shape ? 'open' : undefined}
        className="absolute right-3 top-2.5 z-20"
        onClick={toggle}
      />
    </>
  );
}

const FEW = 5;

/**
 * A title and its rows. Every section folds with a click on its title, and
 * keeps that for the app. Long lists show the first rows, and the rest on a
 * click; those that may never be hidden stay.
 */
function Section({
  name,
  title,
  note,
  hot,
  folded: first = false,
  action,
  always = 0,
  whole: all = false,
  children,
}: {
  /** Where the fold is kept. */
  name: string;
  title: string;
  /** What a folded title still says at its right. */
  note?: ReactNode;
  /** The note asks for you. */
  hot?: boolean;
  /** Folded at first. */
  folded?: boolean;
  action?: ReactNode;
  /** How many of the first rows may never be folded. */
  always?: number;
  /** All rows, also when there are many. */
  whole?: boolean;
  children: ReactNode[];
}) {
  const id = useId();
  const [folded, setFolded] = useStored(`activity:${name}`, first);
  const [whole, setWhole] = useState(all);
  const few = Math.max(FEW, always);
  const more = children.length - few;
  const Fold = folded ? ChevronRight : ChevronDown;
  return (
    <section aria-labelledby={id} data-folded={folded || undefined}>
      <header>
        <h2>
          <button
            type="button"
            id={id}
            className="fold"
            aria-expanded={!folded}
            onClick={() => setFolded(!folded)}
          >
            {title}
            <Fold size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </h2>
        {folded
          ? note !== undefined && (
              <span
                className={cn(
                  'pr-1.5 tabular-nums',
                  hot && 'font-medium text-warning-text'
                )}
              >
                {note}
              </span>
            )
          : action}
      </header>
      {!folded && (
        <>
          <ul>{whole ? children : children.slice(0, few)}</ul>
          {more > 0 && !all && (
            <button
              type="button"
              className="text-muted-foreground"
              data-row
              onClick={() => setWhole(!whole)}
            >
              {whole ? 'Show less' : `Show ${more} more`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

/** The small grey title of a group of rows. */
const Group = ({ title }: { title: string }) => (
  <li className="group-title" key={`group:${title}`}>
    {title}
  </li>
);

/** One line, with a second one that explains it. A button when it leads somewhere. */
function Row({
  icon,
  title,
  long,
  tip,
  about,
  end,
  beside,
  hot,
  away,
  on,
  expanded,
  depth = 0,
  onOpen,
}: {
  /** Inside a fold. */
  depth?: number;
  icon: ReactNode;
  title: ReactNode;
  /** The title may take two lines. */
  long?: boolean;
  tip?: string;
  about?: ReactNode;
  end?: ReactNode;
  /** A button of its own, after the row. */
  beside?: ReactNode;
  hot?: boolean;
  away?: boolean;
  on?: boolean;
  /** Set on a row that folds others. */
  expanded?: boolean;
  onOpen?: () => void;
}) {
  const inside = (
    <>
      <span className={cn('mt-px flex shrink-0', away && 'opacity-50')}>
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            long ? 'line-clamp-2' : 'truncate',
            hot && 'font-medium',
            away && 'text-muted-foreground'
          )}
        >
          {title}
        </span>
        {about && <span className="about">{about}</span>}
      </span>
      {end && <span className="when leading-[18px]">{end}</span>}
    </>
  );
  return (
    <li className={cn('group flex items-start', depth > 0 && 'pl-4')}>
      {onOpen ? (
        <button
          type="button"
          data-row
          data-on={on || undefined}
          aria-current={on || undefined}
          aria-expanded={expanded}
          data-tip={tip}
          onClick={onOpen}
        >
          {inside}
        </button>
      ) : (
        <div data-row data-tip={tip}>
          {inside}
        </div>
      )}
      {beside}
    </li>
  );
}

const icon = {
  size: 15,
  strokeWidth: 1.75,
  className: 'text-muted-foreground',
} as const;

/** Where it runs and with what: read only, changing stays in the composer. */
function Setup({ entry }: { entry: Entry }) {
  const { client, thread } = entry;
  const { state, lastSeen, name, local, machine } = client;
  const online = state === 'online';
  const agent = machine?.agents.find((a) => a.kind === thread.agent);
  const { folder, usage, permission, permissionNext } = thread;
  const above = shortPath(folder.slice(0, folder.lastIndexOf('/')) || '/');
  const model = modelName(modelsOf(machine, thread.agent), thread.model);
  const shownModel = model === 'Default model' ? 'Default' : model;
  const Permission = ICONS[permission];
  const percent =
    usage && Math.min(100, Math.round((usage.used / usage.total) * 100));
  return (
    <Section name="setup" title="Setup" note={`${name} · ${shownModel}`} whole>
      {[
        <Row
          key="machine"
          icon={<Laptop {...icon} />}
          title={name}
          away={!online}
          about={!online && lastSeen && `Last seen ${dayAndTime(lastSeen)}`}
          end={
            !online ? (
              STATES[state]
            ) : local ? (
              `This ${computer()}`
            ) : (
              <>
                <i className="h-[7px] w-[7px] rounded-full bg-success" />
                Online
              </>
            )
          }
        />,
        thread.ownFolder ? (
          <Row key="folder" icon={<FolderX {...icon} />} title="No folder" />
        ) : (
          <Row
            key="folder"
            icon={<Folder {...icon} />}
            tip={folder}
            title={
              <>
                {folderName(folder)}
                <span className="text-muted-foreground"> · {above}</span>
              </>
            }
            beside={
              <CopyButton
                text={folder}
                label="Copy the path"
                className="mr-1 mt-1 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
              />
            }
          />
        ),
        <Row
          key="model"
          icon={<AgentIcon kind={thread.agent} size={15} />}
          tip={agentName(thread.agent)}
          title={
            <>
              {shownModel}
              {thread.effort && (
                <span className="text-muted-foreground">
                  {' '}
                  · {effortName(thread.effort)}
                </span>
              )}
            </>
          }
          about={
            online &&
            agent?.problem && (
              <span className="whitespace-normal text-warning-text">
                <WithCode text={agent.problem} />
              </span>
            )
          }
        />,
        ...(thread.agent === 'claude'
          ? [
              <Row
                key="fast"
                icon={<Zap {...icon} />}
                title="Fast"
                end={thread.fast ? 'On' : 'Off'}
              />,
            ]
          : []),
        <Row
          key="permission"
          icon={<Permission {...icon} />}
          title={PERMISSIONS[permission].label}
          about={
            permissionNext &&
            permissionNext !== permission &&
            `From the next turn: ${PERMISSIONS[permissionNext].label}`
          }
        />,
        ...(usage && percent !== null
          ? [
              <li key="context" className="group flex items-start">
                <ContextCard
                  entry={entry}
                  side="left"
                  trigger={
                    <button
                      type="button"
                      data-row
                      aria-label={`Context ${percent}%`}
                    >
                      <span className="mt-px flex shrink-0">
                        <Gauge {...icon} />
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate">Context</span>
                        <span className="about">
                          <span
                            className="context-bar"
                            data-full={percent >= 80 || undefined}
                          >
                            <i style={{ width: `${percent}%` }} />
                          </span>
                        </span>
                      </span>
                      <span
                        className={cn(
                          'when leading-[18px]',
                          percent >= 80 && 'text-warning-text'
                        )}
                      >
                        {percent}%
                      </span>
                    </button>
                  }
                />
              </li>,
            ]
          : []),
      ]}
    </Section>
  );
}

/** The thread that started this one, when the app cannot open it. */
function LostParent({ items }: { items: Timeline }) {
  useSignal(items.changed);
  const first = [...items.items.values()]
    .sort((a, b) => a.order - b.order)
    .find(({ content: c }) => c.kind === 'user' && c.from.kind === 'thread');
  const from = first?.content.kind === 'user' && first.content.from;
  return (
    <Row
      away
      icon={<CornerLeftUp {...icon} />}
      title={from && from.kind === 'thread' ? from.title : 'Another thread'}
      about="Started this thread · not in this app"
    />
  );
}

/** Where the fold of the finished threads is kept. */
export const FINISHED_KEY = 'activity:finished';

function Threads({
  entry,
  items,
  shown,
  onHelper,
}: {
  entry: Entry;
  items: Timeline;
  shown: string | null;
  onHelper: (callId: string) => void;
}) {
  const { all, open } = useWorld();
  const { projects } = useProjects();
  const { client, thread } = entry;
  useSignal(items.changed);
  const helpers = besides(items.items.values(), thread.tasks).filter(
    (row) => row.kind === 'helper'
  );
  const started = useMemo(() => startedBy(all), [all]);
  const children = started.get(entry.key) ?? [];
  const lineage = lineageOf(children, helpers);
  const [unfolded, setUnfolded] = useStored(FINISHED_KEY, false);
  const parent = thread.parent
    ? findEntry(all, thread.parent, client)
    : undefined;
  const now = useNow(
    true,
    lineage.active.length || parent?.thread.startedAt ? 1000 : 20_000
  );
  if (!thread.parent && !children.length && !helpers.length) return null;

  const waits = ({ key }: Entry, depth = 0): boolean =>
    depth < 20 &&
    (started.get(key) ?? []).some(
      (e) => statusOf(e) === 'needs_you' || waits(e, depth + 1)
    );
  const line = (each: Entry, depth = 0) => {
    const { status, statusReason, unread, agent, title, member } = each.thread;
    const away = each.client.state !== 'online';
    const asks = !away && (status === 'needs_you' || status === 'failed');
    const name = memberOf(projects, member)?.member.name;
    const about = [
      name && title,
      each === parent && 'Started this thread',
      each.client !== client && each.client.name,
      asks
        ? statusReason
        : each !== parent && waits(each) && 'One of its threads needs you',
    ];
    return (
      <Row
        key={each.key}
        icon={
          each === parent ? (
            <CornerLeftUp {...icon} />
          ) : (
            <AgentIcon kind={agent} size={15} />
          )
        }
        title={name ?? title}
        tip={title}
        about={about.filter(Boolean).join(' · ')}
        hot={asks || unread}
        away={away}
        depth={depth}
        end={
          away ? (
            STATES[each.client.state]
          ) : (
            <When thread={each.thread} now={now} />
          )
        }
        onOpen={() => open(each.key)}
      />
    );
  };
  const helper = (row: Beside, depth = 0) => (
    <BesideRow
      key={row.id}
      row={row}
      now={now}
      depth={depth}
      away={client.state !== 'online'}
      on={shown === row.callId}
      onOpen={row.callId ? () => onHelper(row.callId!) : undefined}
    />
  );
  const of = (l: Line, depth = 0) =>
    l.kind === 'thread' ? line(l.entry, depth) : helper(l.row, depth);
  const { finished } = lineage;
  const Fold = unfolded ? ChevronDown : ChevronRight;
  return (
    <Section
      name="threads"
      title="Threads"
      hot={lineage.needs > 0}
      note={lineageNote(lineage) || String(children.length + helpers.length)}
      whole
    >
      {[
        ...(thread.parent && !parent
          ? [<LostParent key="parent" items={client.timeline(thread.id)} />]
          : []),
        ...(parent ? [line(parent)] : []),
        ...lineage.active.map((l) => of(l)),
        ...(finished.length
          ? [
              <Row
                key="finished"
                icon={
                  <Fold
                    size={15}
                    strokeWidth={1.75}
                    className="text-muted-foreground"
                  />
                }
                title={<span className="text-muted-foreground">Finished</span>}
                end={finished.length}
                expanded={unfolded}
                onOpen={() => setUnfolded(!unfolded)}
              />,
              ...(unfolded ? finished.map((l) => of(l, 1)) : []),
            ]
          : []),
      ]}
    </Section>
  );
}

/** With more steps than this, those that are done become one line. */
const LONG = 6;

/** What the agent means to do, in its own words. Not every agent has one. */
function Plan({ items }: { items: Timeline }) {
  useSignal(items.changed);
  const [unfolded, setUnfolded] = useState(false);
  const plan = currentPlan(items.items.values());
  if (!plan) return null;
  const { steps, done, running } = plan;
  const folds = steps.length > LONG && done > 0;
  const rows = steps.flatMap(({ text, status }, i) => {
    const over = status === 'completed';
    const now = status === 'in_progress' && running;
    if (over && folds && !unfolded) return [];
    const state = over ? 'Done' : now ? 'Current step' : 'Open';
    return (
      <Row
        key={i}
        away={over}
        icon={
          <span role="img" aria-label={state} data-tip={state} className="flex">
            {over ? (
              <CircleCheck {...icon} />
            ) : now ? (
              <Spin size={15} />
            ) : (
              <Circle {...icon} />
            )}
          </span>
        }
        title={text}
        tip={text}
      />
    );
  });
  const Fold = unfolded ? ChevronDown : ChevronRight;
  return (
    <Section
      name="plan"
      title="Plan"
      note={`${done} of ${steps.length}`}
      action={
        <span className="pr-1.5 tabular-nums">
          {done} of {steps.length}
        </span>
      }
      always={unfolded || steps.length <= LONG ? steps.length + 1 : 0}
    >
      {[
        ...(folds
          ? [
              <Row
                key="done"
                icon={<CircleCheck {...icon} />}
                title={
                  <span className="text-muted-foreground">{done} done</span>
                }
                end={<Fold size={13} strokeWidth={1.75} />}
                expanded={unfolded}
                onOpen={() => setUnfolded(!unfolded)}
              />,
            ]
          : []),
        ...rows,
      ]}
    </Section>
  );
}

/** A helper or a command beside the conversation, with its time or how it ended. */
function BesideRow({
  row: { kind, title, state, startedAt, earlier, command },
  now,
  away,
  on,
  depth,
  onOpen,
}: {
  depth?: number;
  row: Beside;
  now: number;
  away: boolean;
  on?: boolean;
  onOpen?: () => void;
}) {
  const runs = state === 'runs';
  const tip = [
    command ?? title,
    runs &&
      `Started ${clock(startedAt)}${earlier ? ', in an earlier turn' : ''}`,
  ].filter(Boolean);
  return (
    <Row
      icon={
        kind === 'command' ? (
          <SquareTerminal {...icon} />
        ) : runs ? (
          <Spin size={15} />
        ) : state === 'failed' ? (
          <CircleX {...icon} className="text-destructive-text" />
        ) : (
          <Bot {...icon} />
        )
      }
      title={title}
      long={kind === 'command'}
      tip={tip.join('. ')}
      away={away}
      on={on}
      depth={depth}
      end={
        runs ? (
          <>
            <span className="sr-only">Working</span>
            {brief(now - startedAt)}
          </>
        ) : state === 'failed' ? (
          <span className="font-medium text-destructive-text">Failed</span>
        ) : state === 'stopped' ? (
          'Stopped'
        ) : (
          'Finished'
        )
      }
      onOpen={onOpen}
    />
  );
}

/** Commands that go on beside the conversation. Helpers are in Threads. */
function Background({
  entry: { client, thread },
  items,
}: {
  entry: Entry;
  items: Timeline;
}) {
  useSignal(items.changed);
  const rows = besides(items.items.values(), thread.tasks).filter(
    (row) => row.kind === 'command'
  );
  const now = useNow(rows.length > 0);
  if (!rows.length) return null;
  return (
    <Section
      name="background"
      title="In the background"
      note={rows.length}
      always={rows.length}
    >
      {rows.map((row) => (
        <BesideRow
          key={row.id}
          row={row}
          now={now}
          away={client.state !== 'online'}
        />
      ))}
    </Section>
  );
}

function Scheduled({ entry }: { entry: Entry }) {
  const { client, thread } = entry;
  const attempt = useAttempt();
  const [form, setForm] = useState<Schedule | 'new' | null>(null);
  const off = client.state !== 'online';
  const schedules = [...thread.schedules].sort((a, b) => a.next - b.next);
  return (
    <>
      {schedules.length > 0 && (
        <Section
          name="scheduled"
          title="Scheduled"
          note={soon(schedules[0]!.next)}
          action={
            <IconButton
              icon={Plus}
              size={15}
              label="Schedule a message"
              className="h-6 w-6 rounded-md"
              disabled={off}
              onClick={() => setForm('new')}
            />
          }
        >
          {schedules.map((schedule) => {
            const { id, text, when, next, resume } = schedule;
            return (
              <Row
                key={id}
                icon={<Clock {...icon} />}
                title={resume ? 'Continue after the limit' : firstLine(text)}
                tip={when.kind === 'once' ? text : `${text}\n${whenText(when)}`}
                away={off}
                end={soon(next)}
                onOpen={resume || off ? undefined : () => setForm(schedule)}
                beside={
                  resume && (
                    <IconButton
                      icon={X}
                      size={14}
                      label="Remove"
                      className="mr-0.5 mt-[3px] h-6 w-6 rounded-md"
                      disabled={off}
                      onClick={() =>
                        void attempt(
                          client.call(
                            'DELETE',
                            `threads/${thread.id}/schedules/${id}`
                          )
                        )
                      }
                    />
                  )
                }
              />
            );
          })}
        </Section>
      )}
      {form && (
        <Schedules
          entry={entry}
          change={form === 'new' ? undefined : form}
          onClose={() => setForm(null)}
        />
      )}
    </>
  );
}

/** A file by its name, and the folder it is in, in grey. */
function FileName({ path }: { path: string }) {
  const at = path.lastIndexOf('/');
  return (
    <>
      {folderName(path)}
      {at > 0 && (
        <span className="text-muted-foreground">
          {' '}
          · {folderName(path.slice(0, at))}
        </span>
      )}
    </>
  );
}

/** A web address as a short title and its site. */
const pageOf = (url: string) => {
  try {
    const { hostname, pathname } = new URL(url);
    const last = decodeURIComponent(
      pathname.split('/').filter(Boolean).at(-1) ?? ''
    );
    return { title: last || hostname, site: hostname.replace(/^www\./, '') };
  } catch {
    return { title: url, site: '' };
  }
};

/** Where the thread looked: the web, pages and files. */
function Sources({
  entry: { thread },
  items,
}: {
  entry: Entry;
  items: Timeline;
}) {
  useSignal(items.changed);
  const { searches, pages, files } = usedOf(items.items.values());
  // Codex reads with shell commands too, so a list of its files would be wrong.
  const read = thread.agent === 'codex' ? [] : files;
  const count = searches.length + pages.length + read.length;
  if (!count) return null;
  return (
    <Section name="sources" title="Sources" folded note={count} whole>
      {[
        ...(searches.length
          ? [<Group key="g1" title="Searched the web" />]
          : []),
        ...searches.map((query) => (
          <Row
            key={`s:${query}`}
            icon={<Search {...icon} />}
            title={query}
            tip={query}
          />
        )),
        ...(pages.length ? [<Group key="g2" title="Opened" />] : []),
        ...pages.map((url) => {
          const { title, site } = pageOf(url);
          return (
            <Row
              key={`p:${url}`}
              icon={<Globe {...icon} />}
              tip={url}
              title={
                <>
                  {title}
                  {site && (
                    <span className="text-muted-foreground"> · {site}</span>
                  )}
                </>
              }
            />
          );
        }),
        ...(read.length ? [<Group key="g3" title="Read" />] : []),
        ...read.map((path) => (
          <Row
            key={`r:${path}`}
            icon={<FileText {...icon} />}
            tip={path}
            title={<FileName path={path} />}
          />
        )),
      ]}
    </Section>
  );
}

const PROBLEM = {
  ready: null,
  'sign-in': (
    <span className="font-medium text-warning-text">Needs sign-in</span>
  ),
  failed: (
    <span className="font-medium text-destructive-text">Unreachable</span>
  ),
};

/** MCP servers, skills and plugins: what it used, and what it has. */
function Tools({
  entry: { thread },
  items,
}: {
  entry: Entry;
  items: Timeline;
}) {
  useSignal(items.changed);
  const { servers, skills, helpers } = usedOf(items.items.values());
  const { setup } = thread;
  const untold = thread.agent === 'antigravity';
  const used = servers.length + skills.length + (helpers ? 1 : 0);
  if (!used && !setup) return null;
  const counted = (key: string, Icon: typeof Plug, name: string, n: number) => (
    <Row key={key} icon={<Icon {...icon} />} title={name} end={n} />
  );
  const listed = (
    key: string,
    Icon: typeof Plug,
    name: string,
    names: string[]
  ) =>
    names.length > 0 && (
      <Row
        key={key}
        icon={<Icon {...icon} />}
        title={name}
        tip={names.join(', ')}
        about={names.join(', ')}
        end={names.length}
      />
    );
  return (
    <Section name="tools" title="Tools" folded note={`${used} used`} whole>
      {[
        ...(used ? [<Group key="g1" title="Used" />] : []),
        ...servers.map(([name, n]) => counted(`u:${name}`, Plug, name, n)),
        ...skills.map(([name, n]) =>
          counted(`k:${name}`, WandSparkles, name, n)
        ),
        ...(helpers ? [counted('helpers', Bot, 'Helpers', helpers)] : []),
        ...(setup || untold ? [<Group key="g2" title="Available" />] : []),
        ...(untold
          ? [
              <Row
                key="untold"
                icon={<CircleHelp {...icon} />}
                title={
                  <span className="text-muted-foreground">
                    Not told by Antigravity
                  </span>
                }
              />,
            ]
          : []),
        ...(setup?.servers ?? []).map(({ name, state }) => (
          <Row
            key={`a:${name}`}
            icon={<Plug {...icon} />}
            title={
              <span
                className={cn(state !== 'ready' && 'text-muted-foreground')}
              >
                {name}
              </span>
            }
            tip={state === 'ready' ? `${name}: connected` : undefined}
            end={PROBLEM[state]}
          />
        )),
        ...[
          setup && listed('skills', WandSparkles, 'Skills', setup.skills),
          setup && listed('plugins', Puzzle, 'Plugins', setup.plugins),
        ].filter(Boolean),
      ]}
    </Section>
  );
}

function senderLabel(from: Sender): string {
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
}

function formatNotesDoc(
  notes: NonNullable<SessionInjectedContext['notes']>
): string {
  const parts: string[] = [];
  if (notes.items.length > 0) {
    for (const n of notes.items) {
      const who = n.byName || (n.by === 'owner' ? 'You' : n.by);
      parts.push(`- **${who}** (${dayAndTime(n.at)}): ${n.text}`);
    }
  } else if (notes.legacySummary) {
    parts.push('### Legacy summary\n\n' + notes.legacySummary);
  } else {
    parts.push('_No project notes were injected into this session._');
  }
  if (notes.omittedCount > 0) {
    parts.push(
      `\n---\n_${notes.omittedCount} older ${notes.omittedCount === 1 ? 'note was' : 'notes were'} omitted outside the ${notes.budgetTokens.toLocaleString()}-token budget._`
    );
  }
  return parts.join('\n\n');
}

function formatMessagesDoc(messages: SessionContextMessage[]): string {
  return messages
    .map(
      (m, i) =>
        `### ${i + 1}. ${m.from} · ${dayAndTime(m.at)} (~${tokensText(m.tokens)} tok)\n\n${m.text}`
    )
    .join('\n\n---\n\n');
}

/** What actually went into this session's context (project, role, notes, channel, message history). */
function SessionContext({
  entry,
  items,
  onView,
}: {
  entry: Entry;
  items: Timeline;
  onView: (doc: ViewerDoc) => void;
}) {
  const { client, thread } = entry;
  const itemsRev = useSignal(items.changed);
  useSignal(client.changed);
  const [injected, setInjected] = useState<SessionInjectedContext | null>(null);
  const working = thread.startedAt !== null;
  const isProjectThread = Boolean(thread.project || thread.member);

  useEffect(() => {
    setInjected(null);
  }, [client, thread.id]);

  useEffect(() => {
    let live = true;
    if (!isProjectThread || client.state !== 'online') return;
    client
      .call<ContextDetail>('GET', `threads/${thread.id}/context`)
      .then((detail) => {
        if (live) setInjected(detail.injected ?? null);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [
    client,
    client.state,
    isProjectThread,
    thread.id,
    thread.updatedAt,
    thread.instructions,
    working,
  ]);

  // Fallback message history from live timeline when talking to an older service.
  const fallbackMessages = useMemo<SessionContextMessage[]>(() => {
    void itemsRev;
    const ordered = [...items.items.values()].sort((a, b) => a.order - b.order);
    let afterOrder = 0;
    for (const item of ordered) {
      if (item.content.kind === 'notice' && item.content.start) {
        afterOrder = item.order;
      }
    }
    const out: SessionContextMessage[] = [];
    for (const item of ordered) {
      if (item.order <= afterOrder) continue;
      if (
        item.content.kind !== 'user' ||
        item.state === 'queued' ||
        item.state === 'cancelled'
      )
        continue;
      out.push({
        id: item.id,
        from: senderLabel(item.content.from),
        text: item.content.text,
        at: item.createdAt,
        tokens: estimateTokens(item.content.text),
      });
    }
    return out;
  }, [items, itemsRev]);

  const hasProjectContext = Boolean(
    thread.project ||
      thread.member ||
      injected?.project ||
      injected?.channel ||
      injected?.role ||
      injected?.notes
  );
  if (!hasProjectContext) return null;

  const messages = injected?.messages ?? fallbackMessages;
  const rows: ReactNode[] = [];

  if (injected?.project) {
    const p = injected.project;
    const text = p.instructions || 'No project instructions were set.';
    rows.push(
      <Row
        key="ctx-project"
        icon={<BookOpen {...icon} />}
        title={`Project · ${p.name}`}
        about={p.instructions ? firstLine(p.instructions) : 'No instructions'}
        end={p.tokens > 0 ? `~${tokensText(p.tokens)}` : undefined}
        tip="Click to view project instructions"
        onOpen={() =>
          onView({
            title: `Project instructions · ${p.name}`,
            subtitle: `~${tokensText(p.tokens)} tokens · captured ${dayAndTime(injected.capturedAt)}`,
            text,
            markdown: true,
          })
        }
      />
    );
  }

  if (injected?.channel) {
    const ch = injected.channel;
    const text = [
      `# #${ch.name}`,
      ch.description || undefined,
      `This topic is in the shared project channel #${ch.name}.`,
    ]
      .filter(Boolean)
      .join('\n\n');
    rows.push(
      <Row
        key="ctx-channel"
        icon={<Hash {...icon} />}
        title={`Channel · #${ch.name}`}
        about={ch.description || `Shared project channel #${ch.name}`}
        end={ch.tokens > 0 ? `~${tokensText(ch.tokens)}` : undefined}
        tip="Click to view channel context"
        onOpen={() =>
          onView({
            title: `Channel context · #${ch.name}`,
            subtitle: `~${tokensText(ch.tokens)} tokens · captured ${dayAndTime(injected.capturedAt)}`,
            text,
            markdown: true,
          })
        }
      />
    );
  }

  if (injected?.role) {
    const r = injected.role;
    const text = [
      r.isHead
        ? '_Head of staff: coordinates the project, can delegate to other agents, and can remove outdated project notes._'
        : undefined,
      r.text || 'No role was set.',
    ]
      .filter(Boolean)
      .join('\n\n');
    rows.push(
      <Row
        key="ctx-role"
        icon={<UserCog {...icon} />}
        title={`Role · ${r.memberName}`}
        about={
          r.isHead
            ? `Head of staff${r.text ? ` · ${firstLine(r.text)}` : ''}`
            : r.text
              ? firstLine(r.text)
              : 'No role'
        }
        end={r.tokens > 0 ? `~${tokensText(r.tokens)}` : undefined}
        tip="Click to view agent role"
        onOpen={() =>
          onView({
            title: `Agent role · ${r.memberName}`,
            subtitle: `${r.isHead ? 'Head of staff · ' : ''}~${tokensText(r.tokens)} tokens`,
            text,
            markdown: true,
          })
        }
      />
    );
  }

  if (injected?.notes) {
    const n = injected.notes;
    const includedCount = n.items.length;
    const subtitleParts = [
      `${includedCount} ${includedCount === 1 ? 'note' : 'notes'}`,
      `~${tokensText(n.usedTokens)} / ${tokensText(n.budgetTokens)} tok`,
      ...(n.omittedCount > 0 ? [`${n.omittedCount} omitted`] : []),
    ];
    rows.push(
      <Row
        key="ctx-notes"
        icon={<StickyNote {...icon} />}
        title={
          includedCount > 0
            ? `Project notes (${includedCount})`
            : n.legacySummary
              ? 'Legacy summary'
              : 'Project notes (0)'
        }
        about={
          n.omittedCount > 0
            ? `${n.omittedCount} older ${n.omittedCount === 1 ? 'note' : 'notes'} outside ${tokensText(n.budgetTokens)} budget`
            : includedCount > 0
              ? firstLine(n.items[0]!.text)
              : 'None injected'
        }
        end={n.usedTokens > 0 ? `~${tokensText(n.usedTokens)}` : '0'}
        tip="Click to view injected project notes"
        onOpen={() =>
          onView({
            title: 'Injected project notes',
            subtitle: subtitleParts.join(' · '),
            text: formatNotesDoc(n),
            markdown: true,
          })
        }
      />
    );
  }

  if (messages.length > 0) {
    const msgTokens = messages.reduce((sum, m) => sum + m.tokens, 0);
    rows.push(
      <Row
        key="ctx-messages"
        icon={<MessageSquare {...icon} />}
        title={`Message history (${messages.length})`}
        about={firstLine(messages[0]!.text)}
        end={msgTokens > 0 ? `~${tokensText(msgTokens)}` : undefined}
        tip="Click to view injected message history"
        onOpen={() =>
          onView({
            title: 'Session message history',
            subtitle: `${messages.length} ${messages.length === 1 ? 'message' : 'messages'} · ~${tokensText(msgTokens)} tokens`,
            text: formatMessagesDoc(messages),
            markdown: true,
          })
        }
      />
    );
  }

  if (!rows.length) return null;
  const totalTok =
    injected?.totalTokens ??
    messages.reduce((sum, m) => sum + m.tokens, 0) +
      estimateTokens(thread.instructions ?? '');
  return (
    <Section
      name="session-context"
      title="Session context"
      note={totalTok > 0 ? `~${tokensText(totalTok)}` : rows.length}
      whole
    >
      {rows}
    </Section>
  );
}

/** What it was told to do, and the instruction files it loaded. */
function Instructions({
  entry: { thread },
  onView,
}: {
  entry: Entry;
  onView: (doc: ViewerDoc) => void;
}) {
  const files = thread.setup?.files ?? [];
  const untold = thread.agent === 'antigravity';
  const count = (thread.instructions ? 1 : 0) + files.length;
  if (!count) return null;
  const instTokens = thread.instructions
    ? estimateTokens(thread.instructions)
    : 0;
  return (
    <Section name="instructions" title="Instructions" note={count} whole>
      {[
        ...(thread.instructions
          ? [
              <Row
                key="text"
                icon={<ScrollText {...icon} />}
                title={thread.instructions}
                tip="Click to open full instructions in viewer"
                long
                onOpen={() =>
                  onView({
                    title: 'Session instructions',
                    subtitle: `~${tokensText(instTokens)} tokens`,
                    text: thread.instructions!,
                    markdown: true,
                  })
                }
              />,
            ]
          : []),
        ...files.map((path) => (
          <Row
            key={path}
            icon={<FileText {...icon} />}
            tip={path}
            title={<FileName path={path} />}
          />
        )),
        ...(untold
          ? [
              <Row
                key="untold"
                icon={<CircleHelp {...icon} />}
                title={
                  <span className="text-muted-foreground">
                    Files: not told by Antigravity
                  </span>
                }
              />,
            ]
          : []),
      ]}
    </Section>
  );
}

/**
 * What belongs to a thread besides its conversation. Drawn apart from the
 * conversation, which changes many times a second while an agent writes.
 */
export const Activity = memo(function Activity({
  entry,
  shape,
  helper,
  button,
  onHelper,
  onClose,
}: {
  entry: Entry;
  shape: 'column' | 'card';
  /** The helper whose work is shown in place of the conversation. */
  helper: string | null;
  button: RefObject<HTMLButtonElement>;
  onHelper: (callId: string) => void;
  /** Closes a card. */
  onClose: () => void;
}) {
  const items = entry.client.timeline(entry.thread.id);
  const box = useRef<HTMLElement>(null);
  const [viewerDoc, setViewerDoc] = useState<ViewerDoc | null>(null);
  useEffect(() => {
    setViewerDoc(null);
  }, [entry.key]);
  useLayoutEffect(() => {
    const panel = box.current!;
    return () => {
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the one shown now
      if (panel.contains(document.activeElement)) button.current?.focus();
    };
  }, [button]);
  useEffect(() => {
    if (shape !== 'card' || viewerDoc) return;
    const onKey = (e: KeyboardEvent) => {
      // A menu or a dialog above it closes first.
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !document.querySelector(
          '[role="menu"], [role="dialog"], [role="listbox"], [role="alertdialog"]'
        )
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    const onPointer = (e: PointerEvent) => {
      if ((e.target as Element).closest('.log')) onClose();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [shape, onClose, viewerDoc]);

  return (
    <aside
      ref={box}
      id="activity"
      aria-label="Activity"
      data-shape={shape}
      className="activity"
    >
      {/* Moves the window, but not where the button lies. */}
      {shape === 'column' && <div className="drag mr-12 h-12 shrink-0" />}
      <div className="sections">
        <Setup entry={entry} />
        <SessionContext entry={entry} items={items} onView={setViewerDoc} />
        <Threads
          entry={entry}
          items={items}
          shown={helper}
          onHelper={onHelper}
        />
        <Plan items={items} />
        <Background entry={entry} items={items} />
        <Scheduled entry={entry} />
        <Sources entry={entry} items={items} />
        <Tools entry={entry} items={items} />
        <Instructions entry={entry} onView={setViewerDoc} />
      </div>
      {viewerDoc && (
        <TextViewer doc={viewerDoc} onClose={() => setViewerDoc(null)} />
      )}
    </aside>
  );
});
