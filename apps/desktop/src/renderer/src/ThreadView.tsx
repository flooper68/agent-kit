import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  AgentKind,
  Command,
  SendMessage,
  Thread,
} from '@agent-kit/protocol';
import { cn } from '@agent-kit/ui';
import {
  ArrowLeft,
  Box,
  CirclePause,
  Clock,
  ChevronLeft,
  CornerLeftUp,
  Gauge,
  Maximize2,
  Power,
  Server,
  SquareTerminal,
  X,
} from 'lucide-react';
import {
  Activity,
  ActivityButton,
  FINISHED_KEY,
  type ActivityState,
} from './Activity.tsx';
import { ThreadCard } from './ThreadCard.tsx';
import {
  clearThreadManuallyUnread,
  isThreadManuallyUnread,
  markThreadUnreadState,
} from './slack.tsx';
import {
  TERMINAL_TOGGLE,
  TerminalButton,
  TerminalDrawer,
} from './TerminalDrawer.tsx';
import { isOlder, type Client } from './client.ts';
import { Composer, ENTER, QUEUE } from './Composer.tsx';
import { useAttempt, useNow, useSignal } from './hooks.ts';
import { addToDraft, type Written } from './drafts.ts';
import { inOrder, isKind, type Message } from './messages.ts';
import { ModelPicker } from './ModelPicker.tsx';
import { ContextRing, PermissionPicker } from './Pickers.tsx';
import { syntheticElasticAgent } from './places.tsx';
import { Queue, writtenOf } from './Queue.tsx';
import { EARLY_MS, LetThrough, nothingFocused, Request } from './Request.tsx';
import { ConnectionBanner } from './Service.tsx';
import { onName, ThreadMenu, TitleField } from './ThreadMenu.tsx';
import { ForwardPortDialog, PortForwardsBar } from './PortForwards.tsx';
import { Schedules } from './Schedules.tsx';
import { PlaceContext } from './opening.tsx';
import { Timeline } from './Timeline.tsx';
import { FindBar, type FindPlace } from './FindBar.tsx';
import { useRestart } from './restart.tsx';
import { Banner, Button, IconButton, Spin } from './ui.tsx';
import {
  agentName,
  brief,
  capital,
  dayAndTime,
  less,
  threadFolder,
} from './words.ts';
import { Dot, dotOf } from './When.tsx';
import { channelById, memberOf, threadsOf, useProjects } from './projects.ts';
import { findEntry, threadsBelow, useWorld, type Entry } from './world.ts';
import type { Choices } from './choices.ts';

/** The strip that moves the window, with what the pane is about. */
export const Header = ({
  before,
  children,
}: {
  /** The sidebar buttons, while the sidebar is hidden. */
  before: ReactNode;
  children?: ReactNode;
}) => (
  <header
    className={cn(
      'drag col-start-1 row-start-1 flex h-12 shrink-0 items-center gap-2 pr-3',
      before ? 'beside-lights' : 'pl-5'
    )}
  >
    {before}
    {children}
  </header>
);

/** Reading a thread means having it open in the window in front. */
export function useReading(current: Entry | undefined) {
  const prevKey = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (prevKey.current && prevKey.current !== current?.key) {
      clearThreadManuallyUnread(prevKey.current);
    }
    prevKey.current = current?.key;
  }, [current?.key]);
  const unread = current?.thread.unread ? current : null;
  useEffect(() => {
    if (!unread || isThreadManuallyUnread(unread.key)) return;
    const { client, thread } = unread;
    const read = () => {
      if (document.hasFocus() && !isThreadManuallyUnread(unread.key))
        client
          .call('PATCH', `threads/${thread.id}`, { unread: false })
          .catch(() => {});
    };
    read();
    window.addEventListener('focus', read);
    return () => window.removeEventListener('focus', read);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per thread and change
  }, [unread?.key]);
}

/** A topic open beside the feed of its agent, instead of on its own page. */
export type InPanel = {
  /** The window is too narrow for both: the topic covers the feed. */
  narrow: boolean;
  /** Optional back button label shown in PanelHead (e.g. "Back to topic"). */
  backLabel?: string;
  onClose: () => void;
  /** Opens the thread's own page, and closes the panel. */
  onPage: () => void;
};

/** How the topic is doing, in words, at the head of the panel. */
export function stateOf(thread: Thread, now: number) {
  if (thread.status === 'working')
    return `Works · ${brief(now - (thread.startedAt ?? thread.updatedAt))}`;
  const dot = dotOf(thread);
  if (dot && dot.kind !== 'unread') return dot.text.replace(/:.*$/, '');
  return 'Ended';
}

/** Its state at the head of the panel, by the second while it works. */
function PanelState({ thread }: { thread: Thread }) {
  const working = thread.status === 'working';
  const now = useNow(working);
  const dot = dotOf(thread);
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
      {working ? (
        <Spin size={13} />
      ) : (
        dot && dot.kind !== 'unread' && <Dot kind={dot.kind} />
      )}
      {stateOf(thread, now)}
    </span>
  );
}

/** The head of the panel: full-height draggable strip, with traffic-light clearance when covering the pane. */
const PanelHead = ({
  before,
  children,
}: {
  before?: ReactNode;
  children?: ReactNode;
}) => (
  <header
    className={cn(
      'drag topic-panel-head col-start-1 row-start-1',
      before && 'beside-lights'
    )}
  >
    {before}
    {children}
  </header>
);

const WAKE_LABELS: Record<string, string> = {
  queued: 'Queued…',
  creating: 'Creating container…',
  waking: 'Waking…',
  restoring: 'Restoring session…',
  booting: 'Booting…',
  connecting: 'Connecting…',
};

function ElasticStatusPill({
  client,
  thread,
}: {
  client: Client;
  thread: Thread;
}) {
  useSignal(client.elasticChanged);
  if (!thread.elastic) return null;
  const isManaged = thread.elastic.kind === 'managed';
  const inst = client.elasticInstanceOf(
    thread.id,
    thread.elastic.machineId,
    thread.elastic.kind
  );
  const phase = inst?.phase ?? inst?.state ?? thread.elastic.state;
  const wakingLabel = WAKE_LABELS[phase];
  const running = phase === 'running';
  const paused = phase === 'sleeping';
  const failed = phase === 'failed';
  const destroying = phase === 'destroying';
  const destroyed = phase === 'destroyed';
  const Icon = isManaged ? Server : Box;
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border bg-muted/50 px-2 py-0.5 text-xs text-muted-foreground"
      data-tip={
        wakingLabel
          ? `${thread.elastic.machineName} — ${wakingLabel}`
          : running
            ? isManaged
              ? `Running on managed machine ${thread.elastic.machineName}`
              : `Running in container on ${thread.elastic.machineName}`
            : failed
              ? `Container failed on ${thread.elastic.machineName}`
              : destroying
                ? `Stopping container on ${thread.elastic.machineName}`
                : destroyed
                  ? `Container stopped on ${thread.elastic.machineName}`
                  : isManaged
                    ? `Paused — wakes automatically on next message (${thread.elastic.machineName})`
                    : `Container sleeping on ${thread.elastic.machineName}`
      }
    >
      {wakingLabel ? (
        <Spin size={11} />
      ) : running ? (
        <i aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-success" />
      ) : failed ? (
        <i
          aria-hidden="true"
          className="h-1.5 w-1.5 rounded-full bg-destructive"
        />
      ) : (
        <Icon size={11} strokeWidth={1.75} />
      )}
      <span className="max-w-[160px] truncate">
        {wakingLabel
          ? wakingLabel
          : isManaged && paused
            ? `${thread.elastic.machineName} · Paused`
            : thread.elastic.machineName}
      </span>
    </span>
  );
}

/** For a view that has no activity panel. */
const NO_ACTIVITY: ActivityState = {
  shape: null,
  toggle: () => {},
  closeCard: () => {},
};

function ProviderOff({
  client,
  kind,
  working,
}: {
  client: Client;
  kind: AgentKind;
  working: boolean;
}) {
  const attempt = useAttempt();
  const [busy, setBusy] = useState(false);
  return (
    <Banner
      icon={Power}
      tone="quiet"
      action={
        <Button
          small
          kind="second"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void attempt(
              client.call('PATCH', `providers/${kind}`, { enabled: true })
            ).finally(() => setBusy(false));
          }}
        >
          Turn on
        </Button>
      }
    >
      {agentName(kind)} is off on {client.name}.{' '}
      {working
        ? 'This turn finishes, then you can only read this thread.'
        : 'You can read this thread, not continue it.'}
    </Banner>
  );
}

export function ThreadView({
  entry,
  before,
  goTo,
  toRequest,
  activity: activityHere,
  moreThanOne,
  panel,
}: {
  entry: Entry;
  before: ReactNode;
  /** The message to begin at, instead of the end. */
  goTo?: string;
  /** Another number puts the focus on the request that waits. */
  toRequest: number;
  activity?: ActivityState;
  /** With several machines the header names this one. */
  moreThanOne: boolean;
  /** Shown in a side panel (Agent Messages/Work or Channel Inspect run). */
  panel?: InPanel;
}) {
  const { client, thread } = entry;
  const [panelActivityOpen, setPanelActivityOpen] = useState(false);
  const closePanelActivity = useCallback(() => setPanelActivityOpen(false), []);
  const panelActivity = useMemo<ActivityState>(
    () => ({
      shape: panelActivityOpen ? 'card' : null,
      toggle: () => setPanelActivityOpen((v) => !v),
      closeCard: closePanelActivity,
    }),
    [panelActivityOpen, closePanelActivity]
  );
  const activity = panel ? panelActivity : (activityHere ?? NO_ACTIVITY);
  const Head = panel ? PanelHead : Header;
  // In the panel it is read as on its own page.
  useReading(panel ? entry : undefined);
  const { projects, showPage } = useProjects();
  const of = memberOf(projects, thread.member);
  const channel = of ? channelById(of.project, thread.channel) : undefined;
  const { all, open } = useWorld();
  /** Another topic of the same agent works: this one waits for it. */
  const worksOn =
    of &&
    threadsOf(all, of.member).find(
      (e) => e.thread.id !== thread.id && e.thread.status === 'working'
    );
  const attempt = useAttempt();
  const items = client.timeline(thread.id);
  useSignal(items.changed);
  const [follow, setFollow] = useState(0);
  // Opened unread, it keeps its "New" line until it is left.
  const sinceOf = () =>
    thread.unread && !thread.archived ? (thread.readAt ?? null) : undefined;
  const [opened, setOpened] = useState(() => ({
    key: entry.key,
    since: sinceOf(),
  }));
  if (opened.key !== entry.key) setOpened({ key: entry.key, since: sinceOf() });
  const [commands, setCommands] = useState<Command[]>([]);
  const [helper, setHelper] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [forwarding, setForwarding] = useState(false);
  /** Open while the find bar is; the place it shows, if any. */
  const [finding, setFinding] = useState<FindPlace | null | false>(false);
  const button = useRef<HTMLButtonElement>(null);
  const { shape, closeCard } = activity;
  const column = shape === 'column';
  const openHelper = useCallback(
    (callId: string) => {
      setHelper(callId);
      closeCard();
    },
    [closeCard]
  );
  const path = `threads/${thread.id}`;
  const online = client.state === 'online';
  const working = thread.startedAt !== null;

  const setupSkills = thread.setup?.skills.length ?? 0;
  useEffect(() => {
    if (online)
      client
        .call<Command[]>('GET', `${path}/commands`)
        .then(setCommands, () => {});
  }, [client, path, online, working, setupSkills]);

  const call = (method: string, to: string, body?: object) =>
    attempt(client.call(method, to, body));
  /** Another agent, chosen for the next message. Until then nothing changed. */
  const [next, setNext] = useState<
    | (Partial<Choices> & {
        agent: AgentKind;
      })
    | null
  >(null);
  const send = async (message: SendMessage) => {
    if (next) {
      const changed = await client.call<Thread>('PATCH', path, next);
      // An older service does not know it.
      if (changed.agent !== next.agent)
        throw new Error(
          `Update Agent Kit on ${client.name} to change the agent.`
        );
      setNext(null);
    }
    // In a service before settled threads its message would wait.
    if (thread.archived) await client.call('PATCH', path, { archived: false });
    await client.once(`${path}/messages`, message);
    setFollow((n) => n + 1);
  };

  const sendNow = useRef(send);
  sendNow.current = send;
  const askItem = thread.ask?.item;
  const asking = useMemo(
    () => ({
      open: askItem,
      answer: (text: string) => sendNow.current({ text }),
    }),
    [askItem]
  );

  const list = inOrder(items.items.values());
  const requests = list.filter(
    (i) =>
      i.state === 'open' && (isKind(i, 'approval') || isKind(i, 'question'))
  );
  const request = requests[0];
  const queued = list.filter(
    (i): i is Message => i.state === 'queued' && isKind(i, 'user')
  );
  /** Messages that a person has to let through. During a turn it is early. */
  const held = working ? [] : queued.filter((i) => i.content.held);
  const toLet = request ? undefined : held[0];
  const asked = requests.length + held.length;
  const requestId = (request ?? toLet)?.id;
  /** The focus was in a request that is answered now. */
  const answered = useRef(false);
  const [toMessage, setToMessage] = useState(0);
  const toComposer = useCallback(() => setToMessage((n) => n + 1), []);
  const [taken, setTaken] = useState(0);
  const [unopened, setUnopened] = useState<{ text: string } | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const terminalOpenRef = useRef(terminalOpen);
  terminalOpenRef.current = terminalOpen;
  useEffect(() => {
    const onToggle = (e: Event) => {
      if (panel) {
        const focusedInPanel = Boolean(
          document.activeElement?.closest('aside.topic-panel')
        );
        if (!terminalOpenRef.current && !panel.narrow && !focusedInPanel)
          return;
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      setTerminalOpen((v) => !v);
    };
    window.addEventListener(TERMINAL_TOGGLE, onToggle, Boolean(panel));
    return () =>
      window.removeEventListener(TERMINAL_TOGGLE, onToggle, Boolean(panel));
  }, [panel, panel?.narrow]);
  /** Where the links to files are. Beside a helper there is no composer. */
  const [inThread, inHelper] = useMemo(() => {
    const where = { client, thread: thread.id, folder: thread.folder };
    return [
      { ...where, onProblem: (text: string) => setUnopened({ text }) },
      {
        ...where,
        onProblem: (text: string) =>
          void attempt(Promise.reject(new Error(text))),
      },
    ];
  }, [client, thread.id, thread.folder, attempt]);
  useEffect(() => {
    if (!answered.current) return;
    // The next one may come soon and takes the focus then. And a second Enter
    // must not land in the message.
    const timer = setTimeout(
      () => {
        answered.current = false;
        if (!requestId && nothingFocused()) toComposer();
      },
      requestId ? 0 : EARLY_MS
    );
    return () => clearTimeout(timer);
  }, [requestId, toComposer]);
  /** Somebody came for the request, which may still be on its way. */
  const comes = useRef(false);
  useEffect(() => {
    if (!toRequest) return;
    comes.current = true;
    const stays = () => (comes.current = false);
    window.addEventListener('keydown', stays);
    window.addEventListener('pointerdown', stays);
    return () => {
      window.removeEventListener('keydown', stays);
      window.removeEventListener('pointerdown', stays);
    };
  }, [toRequest]);
  useEffect(() => {
    if (!comes.current || !requestId) return;
    comes.current = false;
    document.querySelector<HTMLElement>('.request')?.focus();
  }, [toRequest, requestId]);
  /** Answers the card, and remembers whether the focus was in it. */
  const reply = async (method: string, to: string, body?: object) => {
    answered.current = Boolean(document.activeElement?.closest('.request'));
    const done = await call(method, `${path}/${to}`, body);
    if (!done) answered.current = false;
    return done;
  };
  const turn = list.findLast((i) => isKind(i, 'turn'));
  const stopped =
    isKind(turn, 'turn') && turn.content.outcome === 'interrupted';
  const restart = useRestart(entry);
  const behind = thread.tasks;
  const edit = (written: Written) => {
    addToDraft(entry.key, written);
    setTaken((n) => n + 1);
  };
  /** Edit had no answer. What the list says later tells how it went. */
  const unsure = useRef<Message | null>(null);
  useEffect(() => {
    const item = unsure.current;
    const state = item && items.items.get(item.id)?.state;
    if (!item || state === 'queued') return;
    unsure.current = null;
    if (state === 'cancelled')
      edit(
        writtenOf(
          item,
          client,
          (ref) => findEntry(all, ref, client)?.thread.title
        )
      );
  });
  const parent = thread.parent
    ? findEntry(all, thread.parent, client)
    : undefined;
  const helperItem = helper
    ? list.find((i) => isKind(i, 'tool') && i.content.callId === helper)
    : undefined;
  const top = (() => {
    let at: Entry = entry;
    for (let i = 0; i < 20 && at.thread.parent; i++)
      at = findEntry(all, at.thread.parent, at.client) ?? {
        ...at,
        thread: { ...at.thread, parent: null },
      };
    return at;
  })();
  const { usage, limit, schedules } = thread;
  const resume = schedules.find((s) => s.resume);
  const hostAgent = client.machine?.agents.find((a) => a.kind === thread.agent);
  const elasticSummary = thread.elastic
    ? client.machine?.elasticMachines?.find(
        (m) => m.id === thread.elastic!.machineId
      )
    : undefined;
  const agent = thread.elastic
    ? syntheticElasticAgent(thread.agent, hostAgent)
    : hostAgent;
  /** The owner turned its provider off. Elastic threads run their own provider in-container. */
  const closed = online && !thread.elastic && Boolean(hostAgent?.off);
  const choose = async (change: Partial<Choices>) => {
    const { permission } = change;
    const before = thread.permission;
    if (!(await call('PATCH', path, change))) return;
    if (!permission || !less(permission, before)) return;
    // Each service reaches only its own threads.
    for (const child of threadsBelow(all, entry.key))
      if (child.client !== client && less(permission, child.thread.permission))
        void attempt(
          child.client.call('PATCH', `threads/${child.thread.id}`, {
            permission,
            withParent: true,
          })
        );
  };
  // Another agent may take over; one that is off only if it works here.
  const agents = thread.elastic
    ? (elasticSummary?.agents.length
        ? elasticSummary.agents
        : [thread.agent]
      ).map((kind) =>
        syntheticElasticAgent(
          kind,
          client.machine?.agents.find((a) => a.kind === kind)
        )
      )
    : (client.machine?.agents ?? []).filter(
        (a) => !a.off || a.kind === thread.agent
      );
  const here = agentName(thread.agent);
  const locked =
    working || thread.status === 'needs_you'
      ? (kind: AgentKind) =>
          `${here} works here now. Stop it first, then ${agentName(kind)} can go on.`
      : thread.background || thread.tasks?.length
        ? () =>
            `${here} still runs something in the background. Wait for it, or choose Restart agent in the menu of the thread.`
        : null;
  const picker = {
    agent,
    value: thread,
    disabled: !online || closed,
    working,
    onChange: (change: Partial<Choices>) => void choose(change),
  };
  const place = {
    client,
    folder: thread.folder,
    agent: thread.agent,
    onHelper: setHelper,
    seenBy: of?.member,
    unread: Boolean(thread.unread),
    onToggleUnread: online
      ? (next: boolean) =>
          markThreadUnreadState(
            entry.client,
            entry.thread.id,
            entry.key,
            next,
            true
          )
      : undefined,
  };
  const where = [moreThanOne && client.name, agentName(thread.agent)]
    .filter(Boolean)
    .join(' · ');

  const toggle = (
    <ActivityButton
      activity={activity}
      button={button}
      inline={Boolean(panel)}
    />
  );
  // The find bar takes the place of the card until it closes.
  const activityPanel = shape && !(finding !== false && shape === 'card') && (
    <Activity
      entry={entry}
      shape={shape}
      helper={helperItem ? helper : null}
      button={button}
      onHelper={openHelper}
      onClose={closeCard}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* The button of the panel stands in its corner, whatever else is open. */}
      <div className="relative flex min-h-0 flex-1">
        {/* Header, conversation and composer. A card lies over the conversation. */}
        <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto]">
          {isKind(helperItem, 'tool') && (
            <div className="contents">
              <Head before={before}>
                <IconButton
                  icon={ArrowLeft}
                  label="Back to the thread"
                  className="-ml-2"
                  onClick={() => setHelper(null)}
                />
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <button
                    type="button"
                    className="min-w-0 truncate text-muted-foreground"
                    onClick={() => setHelper(null)}
                  >
                    {thread.title}
                  </button>
                  <span className="text-muted-foreground">/</span>
                  <h1 className="truncate font-medium">
                    {String(helperItem.content.input.description ?? 'Helper')}
                  </h1>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">
                  Helper ·{' '}
                  {helperItem.state === 'open'
                    ? 'working'
                    : helperItem.content.isError
                      ? 'failed'
                      : 'finished'}
                </span>
                {toggle}
              </Head>
              <PlaceContext.Provider value={inHelper}>
                <Timeline
                  key={helper}
                  items={items}
                  within={helper!}
                  from={thread.title}
                  follow={0}
                  {...place}
                />
              </PlaceContext.Provider>
              <p className="col-start-1 row-start-3 px-4 pb-6 pt-2 text-center text-xs text-muted-foreground">
                This helper works inside {thread.title}. Write to that thread to
                change what it does.
              </p>
            </div>
          )}
          <div
            className={
              helperItem
                ? 'hidden'
                : cn('contents', finding !== false && 'finding')
            }
          >
            {panel ? (
              <PanelHead before={panel.narrow ? before : null}>
                {(panel.narrow || panel.backLabel) && (
                  <Button
                    small
                    kind="quiet"
                    className="-ml-2 shrink-0"
                    onClick={panel.onClose}
                  >
                    <ChevronLeft size={14} strokeWidth={1.75} />
                    {panel.backLabel ?? 'Topics'}
                  </Button>
                )}
                {renaming ? (
                  <TitleField
                    entry={entry}
                    className="h-6 min-w-0 flex-1 font-medium"
                    onDone={() => setRenaming(false)}
                  />
                ) : (
                  <h2
                    className="min-w-0 flex-1 truncate font-medium"
                    data-tip={thread.title}
                    data-tip-cut
                    onDoubleClick={(e) => {
                      if (online && onName(e)) setRenaming(true);
                    }}
                  >
                    {thread.title}
                  </h2>
                )}
                <ElasticStatusPill client={client} thread={thread} />
                <PanelState thread={thread} />
                {schedules[0] && (
                  <button
                    type="button"
                    data-tip="Scheduled messages"
                    aria-label="Scheduled messages"
                    className="pick h-6 shrink-0 text-xs"
                    onClick={() => setScheduling(true)}
                  >
                    <Clock size={13} strokeWidth={1.75} />
                  </button>
                )}
                <ThreadMenu
                  entry={entry}
                  selected
                  onRename={() => setRenaming(true)}
                />
                {!helperItem && (
                  <TerminalButton
                    open={terminalOpen}
                    disabled={!online}
                    onClick={() => setTerminalOpen((v) => !v)}
                  />
                )}
                {!helperItem && toggle}
                <IconButton
                  icon={Maximize2}
                  label="Open full view"
                  className="shrink-0"
                  onClick={panel.onPage}
                />
                <IconButton
                  icon={X}
                  label="Close the topic"
                  tip="Close"
                  className="-mr-1.5 shrink-0"
                  onClick={panel.onClose}
                />
              </PanelHead>
            ) : (
              <Header before={before}>
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  {of ? (
                    // The way back to the agent and its project.
                    <>
                      <button
                        type="button"
                        className="min-w-10 shrink-[999] truncate text-muted-foreground hover:text-foreground"
                        onClick={() =>
                          showPage({ kind: 'project', id: of.project.id })
                        }
                      >
                        {of.project.name}
                      </button>
                      {channel && (
                        <>
                          <span className="text-muted-foreground">/</span>
                          <button
                            type="button"
                            className="min-w-10 shrink-[99] truncate text-muted-foreground hover:text-foreground"
                            onClick={() =>
                              showPage({
                                kind: 'channel',
                                project: of.project.id,
                                id: channel.id,
                              })
                            }
                          >
                            #{channel.name}
                          </button>
                        </>
                      )}
                      <span className="text-muted-foreground">/</span>
                      <button
                        type="button"
                        className="min-w-10 shrink-[99] truncate text-muted-foreground hover:text-foreground"
                        onClick={() =>
                          showPage({ kind: 'member', id: of.member.id })
                        }
                      >
                        {of.member.name}
                      </button>
                    </>
                  ) : (
                    /* Too narrow: the folder gets shorter first, then the title. */
                    <span
                      className={cn(
                        'truncate text-muted-foreground',
                        // A short name needs no room beyond its own.
                        threadFolder(thread).length > 5
                          ? 'min-w-10 shrink-[999]'
                          : 'shrink-0'
                      )}
                      data-tip={thread.folder}
                    >
                      {threadFolder(thread)}
                    </span>
                  )}
                  <span className="text-muted-foreground">/</span>
                  {renaming ? (
                    <TitleField
                      entry={entry}
                      className="h-6 max-w-[360px] font-medium"
                      onDone={() => setRenaming(false)}
                    />
                  ) : (
                    <h1
                      className="truncate font-medium"
                      data-tip={thread.title}
                      data-tip-cut
                      onDoubleClick={(e) => {
                        if (online && onName(e)) setRenaming(true);
                      }}
                    >
                      {thread.title}
                    </h1>
                  )}
                  {parent && !column && (
                    <button
                      type="button"
                      aria-label={`Back to ${parent.thread.title}`}
                      className="pick ml-1 h-6 shrink text-xs"
                      onClick={() => open(parent.key)}
                    >
                      <CornerLeftUp size={13} strokeWidth={1.75} />
                      <span className="truncate">{parent.thread.title}</span>
                    </button>
                  )}
                </div>
                {schedules[0] && !column && (
                  <button
                    type="button"
                    data-tip="Scheduled messages"
                    className="pick h-6 shrink-0 text-xs"
                    onClick={() => setScheduling(true)}
                  >
                    <Clock size={13} strokeWidth={1.75} />
                    <span className="max-[800px]:sr-only">
                      {capital(dayAndTime(schedules[0].next))}
                    </span>
                  </button>
                )}
                <ElasticStatusPill client={client} thread={thread} />
                {!column && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {where}
                  </span>
                )}
                <ThreadMenu
                  entry={entry}
                  selected
                  onRename={() => setRenaming(true)}
                  published
                />
                {!helperItem && (
                  <TerminalButton
                    open={terminalOpen}
                    disabled={!online}
                    onClick={() => setTerminalOpen((v) => !v)}
                  />
                )}
                {!helperItem && toggle}
              </Header>
            )}
            {scheduling && (
              <Schedules entry={entry} onClose={() => setScheduling(false)} />
            )}
            {forwarding && (
              <ForwardPortDialog
                entry={entry}
                onClose={() => setForwarding(false)}
              />
            )}
            <PlaceContext.Provider value={inThread}>
              <Timeline
                key={entry.key}
                items={items}
                follow={follow}
                goTo={goTo}
                since={opened.since}
                found={finding || undefined}
                asking={asking}
                {...place}
              />
            </PlaceContext.Provider>
            {!panel && (
              <FindBar
                client={client}
                threadId={thread.id}
                onOpen={() => setHelper(null)}
                onPlace={setFinding}
              />
            )}
            {/* Never taller than the window below the head: a question that
              scrolls gives the room, the composer keeps its own. */}
            <div className="column col-start-1 row-start-3 flex max-h-[calc(100vh-3rem)] flex-col gap-2 pb-4">
              <ConnectionBanner client={client} />
              {closed && (
                <ProviderOff
                  client={client}
                  kind={thread.agent}
                  working={working}
                />
              )}
              {online && !closed && limit && (
                <Banner
                  icon={resume ? Clock : Gauge}
                  tone={resume ? 'quiet' : 'warning'}
                  action={
                    resume ? (
                      <Button
                        small
                        kind="second"
                        onClick={() =>
                          void call('DELETE', `${path}/schedules/${resume.id}`)
                        }
                      >
                        Do not continue
                      </Button>
                    ) : (
                      limit.resetsAt &&
                      !working && (
                        <Button
                          small
                          onClick={() =>
                            void call('POST', `${path}/schedules`, {
                              resume: true,
                            })
                          }
                        >
                          Continue after the reset
                        </Button>
                      )
                    )
                  }
                >
                  {limit.text.replace(/\.?$/, '.')}
                  {resume
                    ? ` This thread continues by itself ${dayAndTime(resume.next)}.`
                    : limit.resetsAt &&
                      ` It resets ${dayAndTime(limit.resetsAt)}.`}
                </Banner>
              )}
              {online && top.thread.paused && (
                <Banner
                  icon={CirclePause}
                  tone="warning"
                  action={
                    <Button
                      small
                      onClick={() =>
                        void attempt(
                          top.client.call(
                            'POST',
                            `threads/${top.thread.id}/continue`
                          )
                        )
                      }
                    >
                      Continue
                    </Button>
                  }
                >
                  These threads ran {top.client.machine?.settings.maxTurnsAlone}{' '}
                  turns without you. New turns wait until you continue.
                </Banner>
              )}
              {online && stopped && !working && behind && (
                <Banner
                  icon={SquareTerminal}
                  tone="quiet"
                  action={
                    <Button small kind="second" onClick={restart.restart}>
                      Restart agent
                    </Button>
                  }
                >
                  {behind.length > 1
                    ? `${behind.length} things still run in the background. Restarting the agent ends them.`
                    : `A ${behind[0]!.kind} still runs in the background. Restarting the agent ends it.`}
                </Banner>
              )}
              {request && (
                <Request
                  key={request.id}
                  item={request}
                  focus={answered.current}
                  off={!online}
                  folder={thread.folder}
                  note={asked > 1 ? `1 of ${asked}` : undefined}
                  onAnswer={(answer) =>
                    reply('POST', `requests/${request.id}`, answer)
                  }
                />
              )}
              {toLet && (
                <LetThrough
                  key={toLet.id}
                  item={toLet}
                  focus={answered.current}
                  off={!online}
                  closed={closed}
                  older={isOlder(client.machine) ? client.name : undefined}
                  note={asked > 1 ? `1 of ${asked}` : undefined}
                  onAnswer={(send) =>
                    reply(send ? 'POST' : 'DELETE', `queue/${toLet.id}`)
                  }
                />
              )}
              {!shape && (
                <ThreadCard
                  entry={entry}
                  items={items}
                  onPanel={(at) => {
                    // The panel reads its folds when it opens.
                    if (at) localStorage.setItem('activity:threads', 'false');
                    if (at?.finished)
                      localStorage.setItem(FINISHED_KEY, 'true');
                    activity.toggle();
                  }}
                  onHelper={openHelper}
                />
              )}
              <PortForwardsBar
                entry={entry}
                onAdd={() => setForwarding(true)}
              />
              <div>
                <Queue
                  key={thread.id}
                  client={client}
                  path={path}
                  messages={queued.filter((i) => !held.includes(i))}
                  working={working}
                  closed={closed}
                  stands={
                    online &&
                    !closed &&
                    !working &&
                    !top.thread.paused &&
                    (worksOn
                      ? `Waits in the queue of ${of!.member.name}. It starts when “${worksOn.thread.title}” ends or waits.`
                      : true)
                  }
                  onEdit={edit}
                  onUnsure={(item) => (unsure.current = item)}
                  onLeave={toComposer}
                />
                <Composer
                  client={client}
                  draftKey={entry.key}
                  self={entry.key}
                  // A folder the service made is no place to look for others.
                  folder={thread.ownFolder ? null : thread.folder}
                  workspaceFolder={thread.ownFolder ? null : thread.folder}
                  commands={commands}
                  focus={toMessage}
                  taken={taken}
                  problem={unopened}
                  working={working}
                  off={!online}
                  closed={closed}
                  placeholder={
                    !online
                      ? 'You can write now and send later'
                      : closed
                        ? `${agentName(thread.agent)} is off`
                        : working
                          ? `Steer this turn, or ${QUEUE} for the next one`
                          : thread.status === 'failed' || top.thread.paused
                            ? 'Write a message to continue'
                            : 'Write a message'
                  }
                  onSend={send}
                  onStop={() => void call('POST', `${path}/stop`)}
                  who={of?.member.name}
                  left={
                    <PermissionPicker
                      {...picker}
                      next={thread.permissionNext}
                    />
                  }
                  right={
                    <>
                      {usage && <ContextRing entry={entry} usage={usage} />}
                      <ModelPicker
                        {...picker}
                        {...(next && {
                          agent: agents.find((a) => a.kind === next.agent),
                          value: { ...thread, fast: false, ...next },
                          onChange: (change: Partial<Choices>) =>
                            setNext({ ...next, ...change }),
                        })}
                        conversation={list.some((i) => isKind(i, 'turn'))}
                        agents={agents}
                        // Another agent may be the way out of a problem.
                        disabled={!online}
                        own={thread.agent}
                        locked={locked}
                        onAgent={(kind, model) => {
                          setNext(
                            kind === thread.agent
                              ? null
                              : { agent: kind, model, effort: null }
                          );
                          if (kind === thread.agent && model !== thread.model)
                            void choose({ model, effort: null });
                        }}
                        onOpen={() => client.refresh()}
                      />
                    </>
                  }
                />
                {panel && online && !closed && working && (
                  <p className="keys-line" role="note" aria-label="Keys">
                    {ENTER} steers · {QUEUE} queues
                  </p>
                )}
              </div>
            </div>
          </div>
          {!column && activityPanel}
        </div>
        {column && activityPanel}
      </div>
      <TerminalDrawer
        client={client}
        threadId={thread.id}
        folder={thread.folder}
        open={terminalOpen}
        onClose={() => setTerminalOpen(false)}
      />
    </div>
  );
}
