import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  CommandPalette,
  ThemeProvider,
  ThemeToggle,
  TooltipProvider,
} from '@agent-kit/ui/console';
import {
  Activity,
  Bot,
  Boxes,
  ChartNoAxesColumn,
  ChevronRight,
  Columns2,
  FlaskConical,
  FolderKanban,
  KeyRound,
  LayoutList,
  FolderOpen,
  PanelLeft,
  PanelsTopLeft,
  Search,
  Server,
  Settings2,
  SquarePen,
  Workflow,
  MessagesSquare,
  RefreshCw,
  SlidersHorizontal,
  ArrowLeft,
  Rows2,
  ArrowRightLeft,
} from 'lucide-react';
import { bindConfirmation } from './workspace';
import { enhanceThreads } from './threads';
import {
  address,
  keyFor,
  readLayout,
  status,
  useInbox,
  type Layout,
  type PaneSpec,
  type Thread,
} from './model';
import { Pane } from './Chat';
import '@agent-kit/ui/styles.css';
import './console.css';
import './desk.css';
import './settings.css';
import { Profile, Settings, backToApp, isSettings } from './Settings';

const pages = [
  ['/settings', 'Settings', Settings2],
  ['/threads', 'All threads', LayoutList],
  ['/missions', 'Missions', FolderKanban],
  ['/overview', 'Overview', PanelsTopLeft],
  ['/activity', 'Activity', Activity],
  ['/workflows', 'Workflows', Workflow],
  ['/roles', 'Roles', Bot],
  ['/environments', 'Environments', Boxes],
  ['/machines', 'Machines', Server],
  ['/limits', 'Limits & audit', ChartNoAxesColumn],
  ['/connections', 'Connections', KeyRound],
  ['/providers', 'Providers', KeyRound],
  ['/credentials', 'Environment credentials', KeyRound],
  ['/cases', 'Cases', FlaskConical],
] as const;
const root = document.getElementById('console-shell'),
  workspace = document.getElementById('workspace')!;
const desk = root?.dataset.desk === 'true';
const last = 'ak.workspace';
const initial = () => readLayout(new URL(location.href));
const preferredSplit = () =>
  localStorage.getItem('ak.orientation') === 'vertical';
function Shell() {
  const slot = useRef<HTMLDivElement>(null),
    splitter = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout>(initial);
  const { panes, active, stack } = layout;
  const latest = useRef(layout);
  useLayoutEffect(() => {
    latest.current = layout;
  }, [layout]);
  const multi = panes.length === 2;
  const [width, resize] = useState(innerWidth);
  const mobile = width < 760;
  const [collapsed, collapse] = useState(
    () => localStorage.getItem('ak.collapsed') === 'yes'
  );
  const [drawer, openDrawer] = useState(false);
  const [palette, setPalette] = useState(false);

  const [filter, setFilter] = useState('Open');
  const [fold, foldTree] = useState<string[]>([]);
  const [percent, setPercent] = useState(
    () => Number(localStorage.getItem('ak.split')) || 50
  );
  const { inbox, problem, refresh } = useInbox(layout, desk);
  const threads = inbox?.threads || [];
  const find = (id: string) => threads.find((t) => t.id === id);
  const caption = (p: PaneSpec) =>
    p.id
      ? find(p.id)?.title || 'Thread'
      : p.parent
        ? 'New child'
        : 'New thread';
  const visible = !collapsed && !mobile && !(multi && width < 1110 && !stack);
  const nav = visible || drawer;
  const toggle = () => {
    if (mobile || (multi && width < 1110 && !stack)) {
      openDrawer(!drawer);
      return;
    }
    localStorage.setItem('ak.collapsed', !collapsed ? 'yes' : 'no');
    collapse(!collapsed);
  };
  function change(next: Layout, replace = false) {
    const href = address(next);
    if (!desk) {
      location.assign(href);
      return;
    }
    if (replace) history.replaceState(null, '', href);
    else history.pushState(null, '', href);
    latest.current = next;
    setLayout(next);
    openDrawer(false);
  }
  function focus(index: number) {
    if (index !== active) change({ ...layout, active: index }, true);
  }
  function open(p: PaneSpec, index = active, beside = false) {
    const same = panes.findIndex((v) => keyFor(v) === keyFor(p));
    if (desk && same >= 0 && p.id) {
      focus(same);
      openDrawer(false);
      return;
    }
    const dest = !desk ? 0 : beside ? 1 - index : index;
    const next = desk ? [...panes] : [];
    next[dest] = p;
    change({
      panes: next,
      active: dest,
      stack: !multi && next.length > 1 ? preferredSplit() : stack,
    });
  }
  // A send may finish after a resize, swap or a second launch. Resolve its
  // source by identity so an old callback cannot replace the other conversation.
  function sent(source: string, id: string, forward: boolean) {
    const current = latest.current;
    const sourceIndex = current.panes.findIndex((p) => keyFor(p) === source);
    if (sourceIndex < 0) return;
    const dest = current.panes.findIndex((p) => p.id === id);
    if (dest >= 0) {
      change({ ...current, active: dest }, true);
      return;
    }
    const updated = [...current.panes];
    const index = forward ? 1 - sourceIndex : sourceIndex;
    updated[index] = { id };
    change(
      {
        ...current,
        panes: updated,
        active: forward ? index : current.active,
        stack:
          current.panes.length === 1 && updated.length === 2
            ? preferredSplit()
            : current.stack,
      },
      !forward
    );
  }
  function start(index = active, parent?: string, beside = false) {
    const draft = parent
      ? 'child-' + parent
      : desk && panes.some((v) => !v.id)
        ? crypto.randomUUID()
        : 'new';
    const existing = panes.findIndex((p) => keyFor(p) === draft);
    if (existing >= 0 && desk) {
      focus(existing);
      openDrawer(false);
      return;
    }
    open({ id: '', draft, parent }, index, beside);
  }
  function ratio(n: number) {
    const value = Math.min(65, Math.max(35, n));
    setPercent(value);
    localStorage.setItem('ak.split', String(value));
  }
  useLayoutEffect(() => {
    if (!desk) {
      slot.current!.append(workspace);
      bindConfirmation(workspace);
      if (location.pathname === '/threads') enhanceThreads();
      document.getElementById(location.hash.slice(1))?.scrollIntoView();
    } else {
      workspace.hidden = true;
      if (location.hash === '#checks') location.replace('/overview#checks');
    }
  }, []);
  useEffect(() => {
    if (desk) sessionStorage.setItem(last, address(layout));
  }, [layout]);
  useEffect(() => {
    const measure = () => {
      resize(innerWidth);
      if (innerWidth >= 1110) openDrawer(false);
    };
    const back = () => {
      setLayout(initial());
      openDrawer(false);
    };
    const keys = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        location.assign('/settings');
        return;
      }
      if (e.key === 'Escape') {
        openDrawer(false);
      }
      if (
        (e.metaKey || e.ctrlKey) &&
        ['k', 'p'].includes(e.key.toLowerCase())
      ) {
        e.preventDefault();
        setPalette(true);
      }
    };
    addEventListener('popstate', back);
    addEventListener('keydown', keys);
    addEventListener('resize', measure);

    return () => {
      removeEventListener('popstate', back);
      removeEventListener('keydown', keys);
      removeEventListener('resize', measure);
    };
  }, []);
  const commands = [
    {
      id: 'new',
      label: 'New thread',
      icon: <SquarePen />,
      onSelect: () => start(),
    },
    ...(desk
      ? [
          {
            id: 'split',
            label: 'Split with new thread',
            icon: <Columns2 />,
            onSelect: () => start(active, undefined, true),
          },
        ]
      : []),
    ...threads.map((t) => ({
      id: t.id,
      label: t.title,
      description: t.role + ' · ' + status(t),
      icon: <MessagesSquare />,
      onSelect: () => open({ id: t.id }),
    })),
    ...pages.map(([id, label, Icon]) => ({
      id,
      label,
      icon: <Icon />,
      onSelect: () => location.assign(id),
    })),
  ];
  const shown = threads.filter((t) =>
    filter === 'Open' ? t.state !== 'archived' : status(t) === filter
  );
  const rows = new Set(shown.map((t) => t.id));
  const children = new Map<string, Thread[]>();
  for (const t of shown) {
    const parent = t.parent_id && rows.has(t.parent_id) ? t.parent_id : '';
    children.set(parent, [...(children.get(parent) || []), t]);
  }
  const tree = (parent: string, level = 0): React.ReactNode =>
    children.get(parent)?.map((t) => {
      const selected = desk && panes[active]?.id === t.id;
      const has = children.has(t.id),
        closed = fold.includes(t.id);
      return (
        <div key={t.id} className={level ? 'ak-nest' : ''}>
          <div
            className="ak-link"
            data-current={
              selected
                ? 'focus'
                : desk && panes.some((p) => p.id === t.id)
                  ? 'open'
                  : undefined
            }
          >
            {has && (
              <button
                aria-label={(closed ? 'Expand ' : 'Collapse ') + t.title}
                aria-expanded={!closed}
                className="ak-fold"
                onClick={() =>
                  foldTree(
                    closed ? fold.filter((v) => v !== t.id) : [...fold, t.id]
                  )
                }
              >
                {closed ? <ChevronRight /> : <FolderOpen />}
              </button>
            )}
            <a
              href={'/threads?id=' + t.id}
              aria-current={selected ? 'page' : undefined}
              title={t.title + ' · ' + status(t) + ' · ' + t.harness}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey) return;
                e.preventDefault();
                open({ id: t.id }, active, e.shiftKey);
              }}
            >
              <span>{t.title}</span>
              {status(t) !== 'Open' && status(t) !== 'Archived' && (
                <small>
                  <i
                    className="signal"
                    data-state={status(t)}
                    title={status(t)}
                    aria-label={status(t)}
                  />
                </small>
              )}
            </a>
            {desk && !selected && (
              <button
                className="ak-beside"
                title="Open beside current thread"
                aria-label={'Open beside · ' + t.title}
                onClick={() => open({ id: t.id }, active, true)}
              >
                <Columns2 />
              </button>
            )}
          </div>
          {has && !closed && level < 3 && tree(t.id, level + 1)}
        </div>
      );
    });
  const warnings =
    inbox?.credentials?.filter((c) => c.status !== 'Active') ?? [];
  const pageTitle = caption(panes[active]!);
  useEffect(() => {
    if (desk) document.title = pageTitle + ' · Agent Kit';
  }, [pageTitle]);
  const menuButton = (
    <button
      className="icon-btn"
      title="Toggle sidebar"
      aria-label="Toggle sidebar"
      onClick={toggle}
    >
      <PanelLeft />
    </button>
  );
  return (
    <TooltipProvider>
      <div className="ak-shell">
        {drawer && !visible && (
          <button
            className="ak-scrim"
            aria-label="Close sidebar"
            onClick={() => openDrawer(false)}
          />
        )}
        {nav && (
          <aside
            className={'ak-rail' + (!visible ? ' floating' : '')}
            aria-label="Workspace"
          >
            <div className="ak-brand">
              {menuButton}
              <a href="/app">Agent Kit</a>
              <button
                className="icon-btn"
                onClick={() => setPalette(true)}
                title="Search (⌘ K)"
                aria-label="Search"
              >
                <Search />
              </button>
            </div>
            <div className="ak-nav">
              <button
                className="new-thread"
                aria-current={desk && !panes[active]?.id ? 'page' : undefined}
                onClick={() => start()}
              >
                <SquarePen />
                New thread
              </button>
              <a
                href="/missions"
                aria-current={
                  location.pathname === '/missions' ? 'page' : undefined
                }
              >
                <FolderKanban />
                Missions
              </a>
              <a
                href="/overview"
                aria-current={
                  location.pathname === '/overview' ? 'page' : undefined
                }
              >
                <PanelsTopLeft />
                Overview
              </a>
            </div>
            <div className="ak-list-head">
              <a href="/threads" title="View all threads">
                {filter === 'Open' ? 'Threads' : filter}{' '}
              </a>
              <label className="ak-picker" title="Filter threads">
                <SlidersHorizontal size={15} />
                <select
                  aria-label="Filter threads"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  {[
                    'Open',
                    'Running',
                    'Queued',
                    'Sleeping',
                    'At limit',
                    'Archived',
                  ].map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="ak-tree">
              {tree('')}
              {inbox && !shown.length && filter !== 'Open' && (
                <p>No matching threads</p>
              )}
            </div>
            <Profile owner={inbox?.owner} />
          </aside>
        )}
        <div className="ak-stage">
          {desk && warnings.length > 0 && (
            <a
              className="credential-warning"
              role="status"
              href={
                warnings[0]?.provider === 'claude'
                  ? '/providers'
                  : '/credentials'
              }
            >
              <KeyRound size={15} />
              <span>
                {warnings.map((c) => c.alias + ' · ' + c.status).join(' / ')}
              </span>{' '}
              Manage credentials ↗
            </a>
          )}
          {problem && (
            <button className="reconnect" onClick={refresh}>
              <RefreshCw size={14} />
              Couldn’t refresh threads. Retry
            </button>
          )}
          {!desk ? (
            <>
              <header className="ak-utility">
                {!visible && menuButton}
                <button onClick={backToApp}>
                  <ArrowLeft size={16} />
                  Workspace
                </button>
              </header>
              <main className="ak-pages" ref={slot} />
            </>
          ) : (
            <>
              {mobile && multi && (
                <div className="ak-mobile-tabs">
                  {menuButton}
                  {panes.map((p, i) => (
                    <button
                      key={i}
                      aria-pressed={i === active}
                      onClick={() => focus(i)}
                    >
                      {caption(p)}
                    </button>
                  ))}
                </div>
              )}
              <main
                className={
                  'ak-panes' +
                  (multi ? ' multi' : '') +
                  (stack ? ' stacked' : '') +
                  (mobile ? ' mobile' : '')
                }
                ref={splitter}
                style={{ '--size': percent + '%' } as React.CSSProperties}
              >
                {panes.map((spec, i) => (
                  <Pane
                    key={keyFor(spec)}
                    {...{ inbox, spec, refresh, multi, mobile }}
                    selected={active === i}
                    focus={() => focus(i)}
                    other={panes[1 - i]?.id}
                    sent={(id, forward) => sent(keyFor(spec), id, forward)}
                    leading={
                      !visible &&
                      (!multi || !mobile) &&
                      i === (mobile ? active : 0)
                        ? menuButton
                        : null
                    }
                    choose={(id) => open({ id }, i)}
                    beside={(id) => open({ id }, i, true)}
                    child={() => start(i, spec.id, true)}
                    split={() => start(i, undefined, true)}
                    close={() =>
                      change({
                        panes: [panes[1 - i]!],
                        active: 0,
                        stack: false,
                      })
                    }
                    layoutActions={
                      multi && !mobile ? (
                        <>
                          <button
                            title={stack ? 'Split side by side' : 'Stack panes'}
                            aria-label={
                              stack ? 'Split side by side' : 'Stack panes'
                            }
                            onClick={() => change({ ...layout, stack: !stack })}
                          >
                            {stack ? <Columns2 /> : <Rows2 />}
                            {stack ? 'Side by side' : 'Stack panes'}
                          </button>
                          <button
                            title="Swap panes"
                            aria-label="Swap panes"
                            onClick={() =>
                              change({
                                ...layout,
                                panes: [...panes].reverse(),
                                active: 1 - i,
                              })
                            }
                          >
                            <ArrowRightLeft />
                            Swap panes
                          </button>
                        </>
                      ) : null
                    }
                  />
                ))}
                {multi && !mobile && (
                  <div
                    className="ak-divider"
                    role="separator"
                    aria-label="Resize panes"
                    aria-orientation={stack ? 'horizontal' : 'vertical'}
                    aria-valuemin={35}
                    aria-valuemax={65}
                    aria-valuenow={Math.round(percent)}
                    tabIndex={0}
                    onDoubleClick={() => ratio(50)}
                    onKeyDown={(e) => {
                      if (
                        [
                          'ArrowLeft',
                          'ArrowUp',
                          'ArrowDown',
                          'ArrowRight',
                        ].includes(e.key)
                      ) {
                        e.preventDefault();
                        ratio(
                          percent +
                            (['ArrowLeft', 'ArrowUp'].includes(e.key) ? -3 : 3)
                        );
                      }
                    }}
                    onPointerDown={(e) =>
                      e.currentTarget.setPointerCapture(e.pointerId)
                    }
                    onPointerMove={(e) => {
                      if (!e.currentTarget.hasPointerCapture(e.pointerId))
                        return;
                      const r = splitter.current!.getBoundingClientRect();
                      ratio(
                        100 *
                          (stack
                            ? (e.clientY - r.top) / r.height
                            : (e.clientX - r.left) / r.width)
                      );
                    }}
                  />
                )}
              </main>
            </>
          )}
        </div>
        <CommandPalette
          open={palette}
          onOpenChange={setPalette}
          commands={commands}
          placeholder="Find a page, action or thread…"
        />
      </div>
    </TooltipProvider>
  );
}
if (root)
  createRoot(root).render(
    <ThemeProvider>
      {isSettings ? (
        <Settings workspace={workspace} owner={root.dataset.owner} />
      ) : (
        <Shell />
      )}
    </ThemeProvider>
  );
const theme = document.getElementById('theme-control');
if (theme)
  createRoot(theme).render(
    <ThemeProvider>
      <ThemeToggle />
    </ThemeProvider>
  );
