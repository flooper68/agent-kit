import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CircleHelp, PanelLeft, SquarePen } from 'lucide-react';
import type { AgentKind } from '@agent-kit/protocol';
import type { MenuCommand, ThreadSummary } from '../../shared.ts';
import { useActivity } from './Activity.tsx';
import type { Client } from './client.ts';
import { useStored } from './hooks.ts';
import { NeedsYou } from './NeedsYou.tsx';
import { NewThread } from './NewThread.tsx';
import { Overview } from './Overview.tsx';
import { choosePlace } from './places.tsx';
import { Search } from './Search.tsx';
import { Settings, type Section, type Start } from './Settings.tsx';
import { forgetFailure } from './Service.tsx';
import { Setup } from './Setup.tsx';
import { Sidebar, WIDTH } from './Sidebar.tsx';
import { Header, ThreadView } from './ThreadView.tsx';
import { IconButton } from './ui.tsx';
import { Usage } from './Usage.tsx';
import { useClients } from './useClients.ts';
import { count } from './words.ts';
import {
  descendants,
  keyOf,
  toTree,
  waitingForYou,
  WorldContext,
  type Entry,
} from './world.ts';

type Pane = 'new' | 'search' | 'needs';

/** Reading a thread means having it open in the window in front. */
function useReading(current: Entry | undefined) {
  const unread = current?.thread.unread ? current : null;
  useEffect(() => {
    if (!unread) return;
    const { client, thread } = unread;
    const read = () => {
      if (document.hasFocus())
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
  const [selected, setSelected] = useStored<string | null>('selected', null);
  const [pane, setPane] = useState<Pane>('new');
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
  /** The panel over the window, and where it begins. */
  const [settings, setSettings] = useState<Start | null>(null);
  /** Until the app quits, Settings opens where it was left. */
  const lastSection = useRef<Section>('machines');
  const onSection = useCallback(
    (section: Section) => void (lastSection.current = section),
    []
  );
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
      setGoTo(itemId);
      closeCard();
    },
    [setSelected, closeCard]
  );
  const show = useCallback(
    (next: Pane) => {
      setSelected(null);
      setPane(next);
      closeCard();
      if (next === 'new') setComposing((n) => n + 1);
    },
    [setSelected, closeCard]
  );
  // Drawn again with every change of a machine, so always current.
  const world = { all, open, openLimits, openOverview, openSignIn };
  useReading(current);
  useOutside(clients, all, selected);

  const runsHere = clients.some((c) => c.local && c.state === 'online');
  useEffect(() => void (runsHere && forgetFailure()), [runsHere]);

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

  const step = (by: number) => {
    const keys = toTree(all)
      .flatMap((node) => [node.entry, ...descendants(node)])
      .map((e) => e.key);
    if (!keys.length) return;
    const at = selected ? keys.indexOf(selected) : by > 0 ? -1 : 0;
    open(keys[(at + by + keys.length) % keys.length]!);
  };
  const commands: Record<MenuCommand, () => void> = {
    'new-thread': () => show('new'),
    search: () => show('search'),
    settings: () => {
      setUsage(null);
      setOverview(false);
      setSettings(lastSection.current);
    },
    overview: () => {
      setSettings(null);
      setUsage(null);
      setOverview(true);
    },
    usage: () => {
      setSettings(null);
      setOverview(false);
      setUsage('open');
    },
    'toggle-sidebar': () => setHidden(!hidden),
    'toggle-activity': () => current && activity.toggle(),
    'next-thread': () => step(1),
    'previous-thread': () => step(-1),
    stop: () => {
      if (current)
        current.client
          .call('POST', `threads/${current.thread.id}/stop`)
          .catch(() => {});
    },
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
  const waiting = hidden ? waitingForYou(all).length : 0;
  const needs = `${count(waiting, 'thread')} ${waiting === 1 ? 'needs' : 'need'} you`;
  const before = useMemo(
    () =>
      hidden ? (
        <>
          <IconButton
            icon={PanelLeft}
            label="Show the sidebar"
            onClick={() => setHidden(false)}
          />
          {waiting > 0 && (
            <button
              type="button"
              aria-label={needs}
              title={needs}
              data-warn
              className="pick h-6 shrink-0 gap-1 px-1.5 text-xs font-medium tabular-nums"
              onClick={() => show('needs')}
            >
              <CircleHelp size={14} strokeWidth={2} />
              {waiting}
            </button>
          )}
          <IconButton
            icon={SquarePen}
            label="New thread"
            onClick={() => show('new')}
          />
        </>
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
      <div className="flex h-full select-none bg-background text-foreground">
        {!hidden && (
          <Sidebar
            clients={clients}
            selected={selected}
            pane={current ? null : pane}
            width={width}
            onResize={setWidth}
            onHide={() => setHidden(true)}
            onPane={show}
            onSettings={() => setSettings(lastSection.current)}
            onOverview={openOverview}
            onUsage={() => setUsage('open')}
          />
        )}
        <main className="flex min-w-0 flex-1 flex-col">
          {current ? (
            <ThreadView
              key={current.key}
              entry={current}
              before={before}
              goTo={goTo}
              activity={activity}
              moreThanOne={clients.length > 1}
            />
          ) : (
            <>
              <Header before={before} />
              {pane === 'search' ? (
                <Search clients={clients} query={query} onQuery={setQuery} />
              ) : pane === 'needs' ? (
                <NeedsYou />
              ) : (
                <NewThread
                  key={composing}
                  clients={clients}
                  onAddMachine={() => setSettings('add')}
                />
              )}
            </>
          )}
        </main>
        {settings && (
          <Settings
            clients={clients}
            start={settings}
            onSection={onSection}
            onChanged={refresh}
            onClose={() => setSettings(null)}
          />
        )}
        {overview && (
          <Overview
            clients={clients}
            onNeeds={() => show('needs')}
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
      </div>
    </WorldContext.Provider>
  );
}
