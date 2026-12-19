import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '@agent-kit/ui';
import { PanelLeft, Search as Glass, SquarePen } from 'lucide-react';
import type { AgentKind } from '@agent-kit/protocol';
import type { MenuCommand, ThreadSummary } from '../../shared.ts';
import { useActivity } from './Activity.tsx';
import { APP_VERSION, SEEN_VERSION_KEY } from './changelog.ts';
import type { Client } from './client.ts';
import { readStored, useNow, useSignal, useStored } from './hooks.ts';
import {
  arrange,
  moveTo,
  PIN_ORDER,
  PROJECT_ORDER,
  THREAD_ORDER,
  topLevel,
  withNew,
} from './order.ts';
import { keysOf } from './keys.ts';
import { useShortcuts } from './Shortcuts.tsx';
import { NewThread } from './NewThread.tsx';
import { known as windowClients } from './Diagnostics.tsx';
import { Overview } from './Overview.tsx';
import { choosePlace } from './places.tsx';
import { Previews } from './Preview.tsx';
import { AgentPage } from './AgentPage.tsx';
import { ChannelPage } from './ChannelPage.tsx';
import { Home } from './Projects.tsx';
import { ProjectPage } from './ProjectPage.tsx';
import { InboxPage } from './Inbox.tsx';
import {
  channelOf,
  memberOf,
  outbox,
  ProjectContext,
  projectsOf,
  syncProjects,
  type Page,
} from './projects.ts';
import { Failed, Safe } from './Safe.tsx';
import { Search, type Possible } from './Search.tsx';
import { openActions } from './actions.ts';
import { ATTACH, attachButton, messageField, nextRegion } from './composing.ts';
import { FIND, type FindAsk } from './FindBar.tsx';
import type { CommandId } from '../../commands.ts';
import { Settings, type Section, type Start } from './Settings.tsx';
import { forgetFailure } from './Service.tsx';
import { Setup } from './Setup.tsx';
import { Sidebar, WIDTH } from './Sidebar.tsx';
import { useChannelStats } from './slack.tsx';
import { TERMINAL_TOGGLE } from './TerminalDrawer.tsx';
import { Header, ThreadView, useReading } from './ThreadView.tsx';
import { IconButton } from './ui.tsx';
import { Usage } from './Usage.tsx';
import { useClients } from './useClients.ts';
import { Dot } from './When.tsx';
import {
  descendants,
  keyOf,
  nextWaiting,
  opensInInbox,
  toTree,
  waitingForYou,
  WorldContext,
  type Entry,
} from './world.ts';

/** The menu bar, the Dock and notifications. */
function useOutside(clients: Client[], all: Entry[], selected: string | null) {
  const waiting = new Set(waitingForYou(all));
  const summaries = JSON.stringify(
    all.flatMap((entry): ThreadSummary[] => {
      const { key, client, thread } = entry;
      const { title, status, archived, unread } = thread;
      if (archived) return [];
      if (waiting.has(entry)) return [{ key, title, state: 'needs_you' }];
      // What a machine that is away did last says nothing about now.
      if (client.state !== 'online' && status !== 'idle') return [];
      if (status !== 'idle' && !(status === 'failed' && !unread))
        return [{ key, title, state: status }];
      return unread ? [{ key, title, state: 'unread' }] : [];
    })
  );
  useEffect(
    () => window.desktop.showThreads(JSON.parse(summaries) as ThreadSummary[]),
    [summaries]
  );

  const selectedNow = useRef(selected);
  selectedNow.current = selected;
  for (const client of clients)
    client.onStatus = (thread, before) => {
      const { status, title, statusReason, unread, parent } = thread;
      const key = keyOf(client, thread);
      if (document.hasFocus() && selectedNow.current === key) return;
      // An agent wrote to you: its thread stays idle.
      const { ask } = thread;
      if (before && ask && ask.at !== before.ask?.at && !thread.archived)
        return window.desktop.notify({
          key,
          title,
          body: `${ask.wanted ? 'Asks you' : 'Tells you'}: ${ask.text.slice(0, 200)}`,
        });
      if (before?.status === status || status === 'working') return;
      // The parent gets a report about a child that ended.
      if (parent && status !== 'needs_you') return;
      if (status === 'idle' && !(unread && before)) return;
      const where = clients.length > 1 ? ` on ${client.name}` : '';
      const body =
        status === 'needs_you'
          ? `Needs you${where}${statusReason ? `: ${statusReason}` : ''}`
          : status === 'failed'
            ? `Failed${statusReason ? `: ${statusReason}` : ''}`
            : thread.background
              ? 'Ended its turn, but still runs something'
              : 'Finished';
      window.desktop.notify({ key, title, body });
    };
}

export function App() {
  const { clients, known, refresh } = useClients();
  useShortcuts(clients);
  windowClients.clients = clients;
  const [selected, setSelected] = useStored<string | null>('selected', null);
  /** Shown when no thread is open: Home or a project. */
  const [page, setPage] = useStored<Page | null>('page', null);
  useSignal(outbox.changed);
  const [projectOrder, setProjectOrder] = useStored<string[] | null>(
    PROJECT_ORDER,
    null
  );
  const projects = arrange(
    projectsOf(clients),
    (p) => p.id,
    projectOrder ?? [],
    'last'
  );
  const activeProjectIds = projects.filter((p) => !p.archived).map((p) => p.id);
  const currentProjectOrder = () => {
    const order = withNew(projectOrder ?? [], activeProjectIds, 'last');
    const allOnline =
      clients.length > 0 &&
      clients.every((c) => c.state === 'online' && c.machine?.projects);
    if (!allOnline) return order;
    const knownIds = new Set(projects.map((p) => p.id));
    return order.some((id) => !knownIds.has(id))
      ? order.filter((id) => knownIds.has(id))
      : order;
  };
  useEffect(() => {
    const next = currentProjectOrder();
    if (projectOrder === null || next !== projectOrder) setProjectOrder(next);
  });
  const moveProject = (id: string, before: string | null) =>
    setProjectOrder(
      moveTo(currentProjectOrder(), activeProjectIds, id, before)
    );
  useEffect(() => syncProjects(clients));
  const now = useNow(true, 20_000);
  const [searching, setSearching] = useState(false);
  const [width, setWidth] = useStored('sidebar-width', WIDTH.usual);
  const [hidden, setHidden] = useStored(
    'sidebar-hidden',
    window.innerWidth < 800
  );
  const activity = useActivity(hidden ? 0 : width);
  const { closeCard } = activity;
  const [composing, setComposing] = useState(0);
  const [query, setQuery] = useState('');
  /** The message to show, when a search led to it. */
  const [goTo, setGoTo] = useState<string | undefined>();
  /** Set when somebody came for what the open thread asks. */
  const [toRequest, setToRequest] = useState(0);
  const came = useRef(0);
  const { addToast } = useToast();
  /** The panel over the window, and where it begins. */
  const [settings, setSettingsState] = useState<{
    start: Start;
    at: number;
  } | null>(null);
  const setSettings = useCallback(
    (next: Start | null) =>
      setSettingsState((prev) =>
        next ? { start: next, at: (prev?.at ?? 0) + 1 } : null
      ),
    []
  );
  const [appVersion, setAppVersion] = useState(APP_VERSION);
  useEffect(() => {
    void window.desktop
      .appVersion()
      .then((v) => {
        if (v) setAppVersion(v);
      })
      .catch(() => {});
  }, []);
  const [seenVersion, setSeenVersion] = useStored<string | null>(
    SEEN_VERSION_KEY,
    null
  );
  const unseenWhatsNew = seenVersion !== appVersion;
  const markWhatsNewSeen = useCallback(
    () => setSeenVersion(appVersion),
    [appVersion, setSeenVersion]
  );
  /** Until the app quits, Settings opens where it was left. */
  const lastSection = useRef<Section>('machines');
  const onSection = useCallback((section: Section) => {
    if (section !== 'whatsNew') lastSection.current = section;
  }, []);
  const [usage, setUsage] = useState<'open' | 'limits' | null>(null);
  const [overview, setOverview] = useState(false);
  const openLimits = useCallback(() => {
    setSettings(null);
    setOverview(false);
    setUsage('limits');
  }, []);

  const openOverview = useCallback(() => setOverview(true), []);

  const openSignIn = useCallback(
    (client: Client, kind: AgentKind) =>
      setSettings({ machine: client.connection.id, kind, page: 'signin' }),
    []
  );

  const all = clients.flatMap((client) =>
    [...client.threads.values()].map(
      (thread): Entry => ({
        client,
        thread,
        key: keyOf(client, thread),
      })
    )
  );
  const current = all.find(({ key }) => key === selected);
  const open = useCallback(
    (key: string, itemId?: string) => {
      setSelected(key);
      setPage(null);
      setGoTo(itemId);
      setToRequest(0);
      closeCard();
    },
    [setSelected, setPage, closeCard]
  );
  const show = useCallback(
    (next: 'new' | 'home' | 'inbox') => {
      setSelected(null);
      closeCard();
      if (next !== 'new') return setPage({ kind: next });
      setPage(null);
      setComposing((n) => n + 1);
    },
    [setSelected, setPage, closeCard]
  );
  const showPage = useCallback(
    (next: Page) => {
      setSelected(null);
      closeCard();
      setPage(next);
    },
    [setSelected, setPage, closeCard]
  );
  const shownProject =
    page?.kind === 'project'
      ? projects.find((p) => p.id === page.id)
      : undefined;
  const shownChannel =
    page?.kind === 'channel'
      ? channelOf(projects, page.project, page.id)
      : undefined;
  const shownMember =
    page?.kind === 'member' ? memberOf(projects, page.id) : undefined;
  // Drawn again with every change of a machine, so always current.
  const world = { all, open, openLimits, openOverview, openSignIn };
  useReading(current);
  useOutside(clients, all, selected);

  const runsHere = clients.some((c) => c.local && c.state === 'online');
  useEffect(() => void (runsHere && forgetFailure()), [runsHere]);

  // F6 goes around the parts of the window, while no panel is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F6' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      nextRegion(e.shiftKey);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Below 800 px there is room for one of the two.
  const narrow = useRef(window.innerWidth < 800);
  useEffect(() => {
    const onResize = () => {
      const now = window.innerWidth < 800;
      if (now !== narrow.current) setHidden(now);
      narrow.current = now;
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [setHidden]);

  // Down the sidebar as it is shown: Pinned unless it is folded, then Threads.
  const step = (by: number) => {
    const { pinned, threads } = topLevel(
      toTree(all),
      (node) => node.entry.key,
      (node) => node.entry.thread.pinned,
      readStored<string[] | null>(PIN_ORDER, null) ?? [],
      readStored<string[] | null>(THREAD_ORDER, null) ?? []
    );
    const folded = readStored<Record<string, boolean>>('folds', {}).pinned;
    const keys = [...(folded ? [] : pinned), ...threads]
      .flatMap((node) => [node.entry, ...descendants(node)])
      .map((e) => e.key);
    if (!keys.length) return;
    const at = selected ? keys.indexOf(selected) : by > 0 ? -1 : 0;
    open(keys[(at + by + keys.length) % keys.length]!);
  };
  /**
   * To what waits longest for a person, then to the one after it, in the order
   * of the Inbox: a message of an agent beside the list, the rest in its thread.
   */
  const goWaiting = () => {
    const at = page?.kind === 'inbox' ? (page.key ?? null) : selected;
    const next = nextWaiting(all, at);
    if (!next) return void addToast({ message: 'Nothing waits for you.' });
    setSettings(null);
    setOverview(false);
    setUsage(null);
    if (opensInInbox(next))
      return showPage({ kind: 'inbox', key: next.entry.key });
    open(next.entry.key);
    setToRequest((came.current += 1));
  };
  const toPanel = (panel: 'settings' | 'usage' | 'overview' | null) => {
    if (panel !== 'settings') setSettings(null);
    if (panel !== 'usage') setUsage(null);
    if (panel !== 'overview') setOverview(false);
  };
  /** What the menu of the open thread offers. */
  const ofThread = (id: CommandId) => () => {
    const action = openActions()?.actions.find((a) => a.id === id);
    if (action && !action.why && !action.disabled) action.run();
  };
  const toComposer = (what: 'files' | 'folder') => () =>
    window.dispatchEvent(new CustomEvent(ATTACH, { detail: what }));
  const toFind = (ask: FindAsk) => () => {
    if (!current) return;
    toPanel(null);
    // After a panel has given way to the thread.
    setTimeout(() =>
      window.dispatchEvent(new CustomEvent(FIND, { detail: ask }))
    );
  };
  const commands: Record<MenuCommand, () => void> = {
    'new-thread': () => {
      toPanel(null);
      show('new');
    },
    search: () => {
      // Search goes to threads, so a panel gives way first.
      if (!searching) toPanel(null);
      setSearching(!searching);
    },
    settings: () => {
      toPanel('settings');
      setSettings(lastSection.current);
    },
    'settings-machines': () => {
      toPanel('settings');
      setSettings('machines');
    },
    'settings-providers': () => {
      toPanel('settings');
      setSettings('providers');
    },
    'settings-threads': () => {
      toPanel('settings');
      setSettings('threads');
    },
    'settings-alone': () => {
      toPanel('settings');
      setSettings('alone');
    },
    'settings-shortcuts': () => {
      toPanel('settings');
      setSettings('shortcuts');
    },
    'settings-whats-new': () => {
      toPanel('settings');
      setSettings('whatsNew');
    },
    'add-machine': () => {
      toPanel('settings');
      setSettings('add');
    },
    overview: () => {
      toPanel('overview');
      setOverview(true);
    },
    usage: () => {
      toPanel('usage');
      setUsage('open');
    },
    'toggle-sidebar': () => setHidden(!hidden),
    'toggle-activity': () => current && activity.toggle(),
    'toggle-terminal': () => {
      if (settings || usage || overview) return;
      if (current || shownMember || shownChannel)
        window.dispatchEvent(new CustomEvent(TERMINAL_TOGGLE));
    },
    'next-thread': () => {
      toPanel(null);
      step(1);
    },
    'previous-thread': () => {
      toPanel(null);
      step(-1);
    },
    'next-waiting': goWaiting,
    'go-home': () => {
      toPanel(null);
      show('home');
    },
    'go-inbox': () => {
      toPanel(null);
      show('inbox');
    },
    message: () => {
      toPanel(null);
      messageField()?.focus();
    },
    'attach-files': toComposer('files'),
    'attach-folder': toComposer('folder'),
    find: toFind('open'),
    'find-next': toFind('next'),
    'find-previous': toFind('previous'),
    stop: () => {
      if (current)
        current.client
          .call('POST', `threads/${current.thread.id}/stop`)
          .catch(() => {});
    },
    'stop-all': ofThread('stop-all'),
    rename: ofThread('rename'),
    pin: ofThread('pin'),
    read: ofThread('read'),
    unread: ofThread('unread'),
    schedule: ofThread('schedule'),
    'forward-port': ofThread('forward-port'),
    settle: ofThread('settle'),
    compact: ofThread('compact'),
    clear: ofThread('clear'),
    restart: ofThread('restart'),
    'copy-session': ofThread('copy-session'),
    delete: ofThread('delete'),
    parent: () => {
      toPanel(null);
      ofThread('parent')();
    },
  };
  /** What the palette offers besides the actions of the open thread. */
  const possible = (): Possible[] => {
    const field = messageField();
    const ids: (CommandId | false)[] = [
      'new-thread',
      waitingForYou(all).length > 0 && 'next-waiting',
      'go-inbox',
      'go-home',
      'overview',
      Boolean(field) && 'message',
      Boolean(current) && 'find',
      Boolean(field) && !attachButton()?.disabled && 'attach-files',
      Boolean(field) && !attachButton()?.disabled && 'attach-folder',
      all.length > 1 && 'next-thread',
      all.length > 1 && 'previous-thread',
      'toggle-sidebar',
      Boolean(current) && 'toggle-activity',
      Boolean(current || shownMember || shownChannel) && 'toggle-terminal',
      'usage',
      'settings',
      'settings-machines',
      'settings-providers',
      'settings-threads',
      'settings-alone',
      'settings-shortcuts',
      'settings-whats-new',
      'add-machine',
    ];
    return ids
      .filter((id): id is CommandId => Boolean(id))
      .map((id) => ({
        id,
        run: () => latestCommands.current[id](),
        context: id.startsWith('settings-') ? 'Settings' : undefined,
      }));
  };
  const latestCommands = useRef(commands);
  latestCommands.current = commands;
  useEffect(
    () => window.desktop.onCommand((name) => latestCommands.current[name]()),
    []
  );
  useEffect(() => window.desktop.onOpenThread((key) => open(key)), [open]);

  // A machine that never answered has nothing to show but the way to set it up.
  const first = clients[0];
  const ready = clients.some(
    (c) =>
      c.machine ||
      c.threads.size ||
      c.state === 'mismatch' ||
      // This Mac needs no service of its own when there is another machine.
      (!c.local && (c.state === 'offline' || c.state === 'refused'))
  );
  const away =
    known && (!first || ['offline', 'refused'].includes(first.state));
  const channelStats = useChannelStats(projects, clients);
  const archivedMembers = new Set(
    projects
      .filter((p) => p.archived)
      .flatMap((p) => p.members.map((m) => m.id))
  );
  const totalChannelMentions = [...channelStats.values()].reduce(
    (sum, s) => sum + s.mentions,
    0
  );
  const waiting = hidden
    ? waitingForYou(all).filter(
        (e) => !e.thread.member || !archivedMembers.has(e.thread.member)
      ).length + totalChannelMentions
    : 0;
  const needs = `${waiting} ${waiting === 1 ? 'waits' : 'wait'} for your answer`;
  const before = useMemo(
    () =>
      hidden ? (
        <div className="flex shrink-0 items-center gap-1">
          <IconButton
            icon={PanelLeft}
            label="Show the sidebar"
            keys={keysOf('toggle-sidebar')}
            onClick={() => setHidden(false)}
          />
          <IconButton
            icon={SquarePen}
            label="New thread"
            keys={keysOf('new-thread')}
            onClick={() => show('new')}
          />
          <IconButton
            icon={Glass}
            label="Search"
            keys={keysOf('search')}
            onClick={() => setSearching(true)}
          />
          {waiting > 0 && (
            <button
              type="button"
              aria-label={needs}
              data-tip={needs}
              data-tip-keys={keysOf('next-waiting')}
              className="waits"
              onClick={() => latestCommands.current['next-waiting']()}
            >
              <Dot kind="needs" />
              {waiting}
            </button>
          )}
        </div>
      ) : null,
    [hidden, waiting, needs, setHidden, show]
  );

  if (!ready)
    return (
      <main className="flex h-full flex-col bg-background">
        <Header before={null} />
        {away && <Setup clients={clients} onDone={refresh} />}
      </main>
    );
  return (
    <WorldContext.Provider value={world}>
      <ProjectContext.Provider
        value={{ clients, projects, page, showPage, moveProject }}
      >
        <Previews>
          <div className="flex h-full select-none bg-background text-foreground">
            {!hidden && (
              <Sidebar
                clients={clients}
                selected={selected}
                pane={
                  current
                    ? null
                    : page
                      ? page.kind === 'home' || page.kind === 'inbox'
                        ? page.kind
                        : null
                      : 'new'
                }
                width={width}
                onResize={setWidth}
                onHide={() => setHidden(true)}
                onPane={show}
                onSearch={() => setSearching(true)}
                onSettings={() => setSettings(lastSection.current)}
                onOverview={openOverview}
                onUsage={() => setUsage('open')}
              />
            )}
            <main className="flex min-w-0 flex-1 flex-col">
              {current ? (
                <Safe
                  key={current.key}
                  instead={
                    <>
                      <Header before={before} />
                      <Failed
                        title="This thread could not be shown"
                        about="It goes on by itself. Reload tries to show it again."
                      />
                    </>
                  }
                >
                  <ThreadView
                    entry={current}
                    before={before}
                    goTo={goTo}
                    toRequest={toRequest}
                    activity={activity}
                    moreThanOne={clients.length > 1}
                  />
                </Safe>
              ) : shownChannel ? (
                <ChannelPage
                  key={shownChannel.channel.id}
                  project={shownChannel.project}
                  channel={shownChannel.channel}
                  before={before}
                  now={now}
                  sidebar={hidden ? 0 : width}
                  moreThanOne={clients.length > 1}
                />
              ) : shownMember ? (
                <AgentPage
                  key={shownMember.member.id}
                  project={shownMember.project}
                  member={shownMember.member}
                  before={before}
                  now={now}
                  sidebar={hidden ? 0 : width}
                  moreThanOne={clients.length > 1}
                />
              ) : shownProject ? (
                <ProjectPage
                  key={shownProject.id}
                  project={shownProject}
                  before={before}
                  now={now}
                  editInstructions={
                    page?.kind === 'project' ? page.editInstructions : undefined
                  }
                />
              ) : page?.kind === 'inbox' ? (
                <InboxPage
                  before={before}
                  now={now}
                  openKey={page.key}
                  onNext={goWaiting}
                />
              ) : page ? (
                <Home before={before} now={now} />
              ) : (
                <>
                  <Header before={before} />
                  <NewThread
                    key={composing}
                    clients={clients}
                    onAddMachine={() => setSettings('add')}
                  />
                </>
              )}
            </main>
            {settings && (
              <Settings
                clients={clients}
                start={settings.start}
                startKey={settings.at}
                version={appVersion}
                unseenWhatsNew={unseenWhatsNew}
                onSeenWhatsNew={markWhatsNewSeen}
                onSection={onSection}
                onChanged={refresh}
                onOverview={() => {
                  toPanel('overview');
                  setOverview(true);
                }}
                onClose={() => setSettings(null)}
              />
            )}
            {overview && (
              <Overview
                clients={clients}
                onNeeds={goWaiting}
                onNew={(client) => {
                  choosePlace(client.connection.id);
                  show('new');
                }}
                onMachines={() => setSettings('machines')}
                onClose={() => setOverview(false)}
              />
            )}
            {usage && (
              <Usage
                clients={clients}
                start={usage === 'limits' ? 'limits' : undefined}
                onSettings={(section) => {
                  setUsage(null);
                  setSettings(section);
                }}
                onClose={() => setUsage(null)}
              />
            )}
            {searching && (
              <Search
                clients={clients}
                selected={current ? selected : null}
                query={query}
                possible={possible()}
                onQuery={setQuery}
                onClose={() => setSearching(false)}
              />
            )}
          </div>
        </Previews>
      </ProjectContext.Provider>
    </WorldContext.Provider>
  );
}
