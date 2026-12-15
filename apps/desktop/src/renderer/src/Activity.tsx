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
import type { Schedule } from '@agent-kit/protocol';
import { cn } from '@agent-kit/ui';
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleX,
  Clock,
  CornerLeftUp,
  Folder,
  FolderX,
  Laptop,
  PanelRight,
  Plus,
  SquareTerminal,
  X,
} from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import type { Timeline } from './client.ts';
import { useAttempt, useNow, useSignal, useStored } from './hooks.ts';
import { besides, currentPlan } from './messages.ts';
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
  firstLine,
  folderName,
  shortPath,
  soon,
  whenText,
} from './words.ts';
import { findEntry, startedBy, useWorld, type Entry } from './world.ts';
import { computer } from './computer.ts';

/** Beside the sidebar. From here on the panel is a column, below it a card. */
const ROOM = 900;

const onResize = (listener: () => void) => {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
};

/** Whether the panel is open is kept, but a card is only for the moment. */
export function useActivity(sidebar: number) {
  const room = useSyncExternalStore(
    onResize,
    () => window.innerWidth - sidebar >= ROOM
  );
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

/** Stays at its place in the corner, also over the open column. */
export function ActivityButton({
  activity: { shape, toggle },
  button,
}: {
  activity: ActivityState;
  button: RefObject<HTMLButtonElement>;
}) {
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

/** A title and its rows. The first ones stay when the rest is folded. */
function Section({
  title,
  action,
  always = 0,
  children,
}: {
  title: string;
  action?: ReactNode;
  /** How many of the first rows may never be folded. */
  always?: number;
  children: ReactNode[];
}) {
  const id = useId();
  const [whole, setWhole] = useState(false);
  const few = Math.max(FEW, always);
  const more = children.length - few;
  return (
    <section aria-labelledby={id}>
      <header>
        <h2 id={id}>{title}</h2>
        {action}
      </header>
      <ul>{whole ? children : children.slice(0, few)}</ul>
      {more > 0 && (
        <button
          type="button"
          className="text-muted-foreground"
          data-row
          onClick={() => setWhole(!whole)}
        >
          {whole ? 'Show less' : `Show ${more} more`}
        </button>
      )}
    </section>
  );
}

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
  onOpen,
}: {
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
    <li className="group flex items-start">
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

function Environment({ entry: { client, thread } }: { entry: Entry }) {
  const { state, lastSeen, name, local, machine } = client;
  const online = state === 'online';
  const agent = machine?.agents.find((a) => a.kind === thread.agent);
  const { folder } = thread;
  const above = shortPath(folder.slice(0, folder.lastIndexOf('/')) || '/');
  return (
    <Section title="Environment">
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
          key="agent"
          icon={<AgentIcon kind={thread.agent} size={15} />}
          title={agentName(thread.agent)}
          about={
            online &&
            agent?.problem && (
              <span className="whitespace-normal text-warning-text">
                <WithCode text={agent.problem} />
              </span>
            )
          }
        />,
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

/** What asks for you comes first, then what runs. */
const ORDER = { needs_you: 0, failed: 1, working: 2, idle: 3 };
/** What a machine that is away did last says nothing about now. */
const statusOf = ({ client, thread }: Entry) =>
  client.state === 'online' ? thread.status : 'idle';

function Threads({ entry }: { entry: Entry }) {
  const { all, open } = useWorld();
  const { client, thread } = entry;
  const started = useMemo(() => startedBy(all), [all]);
  const children = [...(started.get(entry.key) ?? [])].sort(
    (a, b) =>
      ORDER[statusOf(a)] - ORDER[statusOf(b)] ||
      Number(b.thread.background ?? false) -
        Number(a.thread.background ?? false) ||
      b.thread.updatedAt - a.thread.updatedAt
  );
  const parent = thread.parent
    ? findEntry(all, thread.parent, client)
    : undefined;
  const rows = [...(parent ? [parent] : []), ...children];
  const now = useNow(
    true,
    rows.some((e) => e.thread.startedAt) ? 1000 : 20_000
  );
  if (!thread.parent && !children.length) return null;

  const waits = ({ key }: Entry, depth = 0): boolean =>
    depth < 20 &&
    (started.get(key) ?? []).some(
      (e) => statusOf(e) === 'needs_you' || waits(e, depth + 1)
    );
  const line = (each: Entry) => {
    const { status, statusReason, unread, agent, title } = each.thread;
    const away = each.client.state !== 'online';
    const asks = !away && (status === 'needs_you' || status === 'failed');
    const about = [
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
        title={title}
        tip={title}
        about={about.filter(Boolean).join(' · ')}
        hot={asks || unread}
        away={away}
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
  return (
    <Section
      title="Threads"
      always={
        (thread.parent ? 1 : 0) +
        children.filter((e) => statusOf(e) !== 'idle' || e.thread.background)
          .length
      }
    >
      {[
        ...(thread.parent && !parent
          ? [<LostParent key="parent" items={client.timeline(thread.id)} />]
          : []),
        ...rows.map(line),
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
      title="Plan"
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

/** Commands and helpers that go on beside the conversation. */
function Background({
  entry: { client, thread },
  items,
  shown,
  onOpen,
}: {
  entry: Entry;
  items: Timeline;
  shown: string | null;
  onOpen: (callId: string) => void;
}) {
  useSignal(items.changed);
  const rows = besides(items.items.values(), thread.tasks);
  const running = rows.filter((row) => row.state === 'runs').length;
  const now = useNow(running > 0);
  if (!rows.length) return null;
  return (
    <Section title="In the background" always={running}>
      {rows.map(
        ({ id, kind, title, state, startedAt, earlier, callId, command }) => {
          const runs = state === 'runs';
          const tip = [
            command ?? title,
            runs &&
              `Started ${clock(startedAt)}${earlier ? ', in an earlier turn' : ''}`,
          ].filter(Boolean);
          return (
            <Row
              key={id}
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
              away={client.state !== 'online'}
              on={kind === 'helper' && shown === callId}
              end={
                runs ? (
                  <>
                    <span className="sr-only">Working</span>
                    {brief(now - startedAt)}
                  </>
                ) : state === 'failed' ? (
                  <span className="font-medium text-destructive-text">
                    Failed
                  </span>
                ) : state === 'stopped' ? (
                  'Stopped'
                ) : (
                  'Finished'
                )
              }
              onOpen={
                kind === 'helper' && callId ? () => onOpen(callId) : undefined
              }
            />
          );
        }
      )}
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
          title="Scheduled"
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
  useLayoutEffect(() => {
    const panel = box.current!;
    return () => {
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the one shown now
      if (panel.contains(document.activeElement)) button.current?.focus();
    };
  }, [button]);
  useEffect(() => {
    if (shape !== 'card') return;
    const onKey = (e: KeyboardEvent) => {
      // A menu or a dialog above it closes first.
      if (e.key === 'Escape' && !e.defaultPrevented) onClose();
    };
    const onPointer = (e: PointerEvent) => {
      if ((e.target as Element).closest('.log')) onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [shape, onClose]);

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
        <Environment entry={entry} />
        <Threads entry={entry} />
        <Plan items={items} />
        <Background
          entry={entry}
          items={items}
          shown={helper}
          onOpen={onHelper}
        />
        <Scheduled entry={entry} />
      </div>
    </aside>
  );
});
