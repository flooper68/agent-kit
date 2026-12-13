import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTheme } from '@agent-kit/ui/console';
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Bot,
  Boxes,
  ChartNoAxesColumn,
  Check,
  ChevronRight,
  ChevronsUpDown,
  CircleUserRound,
  FlaskConical,
  Globe,
  Keyboard,
  KeyRound,
  LifeBuoy,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Search,
  Settings2,
  Sun,
  Workflow,
  X,
} from 'lucide-react';
import { bindConfirmation } from './workspace';

const groups = [
  [
    'App',
    [
      [
        '/settings',
        'General',
        Settings2,
        'enter send return shortcut split orientation',
      ],
      [
        '/settings?tab=profile',
        'Profile',
        CircleUserRound,
        'name account owner log out',
      ],
      [
        '/settings?tab=appearance',
        'Appearance',
        Sun,
        'theme light dark system',
      ],
      [
        '/settings?tab=keys',
        'Keyboard shortcuts',
        Keyboard,
        'keys commands palette',
      ],
    ],
  ],
  [
    'Agents',
    [
      [
        '/machines',
        'Connections',
        Globe,
        'mac machines device ssh pair mcp clients credentials',
      ],
      [
        '/providers',
        'Providers',
        KeyRound,
        'subscriptions tokens accounts secrets rotate expiry',
      ],
      [
        '/credentials',
        'Environment credentials',
        KeyRound,
        'github tokens secrets',
      ],
      ['/environments', 'Environments', Boxes, 'runtime network connectors'],
      ['/roles', 'Roles', Bot, 'decisions approval'],
      ['/workflows', 'Workflows', Workflow, 'triggers schedules webhook'],
      [
        '/limits',
        'Limits & audit',
        ChartNoAxesColumn,
        'tokens budget usage costs',
      ],
      ['/cases', 'Test cases', FlaskConical, 'fixtures development support'],
    ],
  ],
  [
    'Help',
    [
      [
        '/settings?tab=help',
        'User guide',
        BookOpen,
        'support pairing getting started',
      ],
    ],
  ],
] as const;
const path = location.pathname,
  tab = new URLSearchParams(location.search).get('tab');
export const isSettings =
  path === '/connections' ||
  groups.some(([, rows]) => rows.some(([href]) => href === path));
export function backToApp() {
  const saved = sessionStorage.getItem('ak.workspace');
  location.assign(saved && /^\/(app|threads)\?/.test(saved) ? saved : '/app');
}
export function signOut() {
  for (const key of Object.keys(sessionStorage))
    if (key.startsWith('ak.')) sessionStorage.removeItem(key);
  (document.getElementById('owner-logout') as HTMLFormElement).requestSubmit();
}
const display = (name?: string) =>
  localStorage.getItem('ak.display') || name || 'Owner';
function Identity({ name }: { name?: string }) {
  const value = display(name);
  return (
    <>
      <span className="identity">
        {value
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((s) => s[0])
          .join('')
          .toUpperCase()}
      </span>
      <span className="display-name">{value}</span>
    </>
  );
}
export function Profile({ owner }: { owner?: string }) {
  const [open, toggle] = useState(false);
  const [help, show] = useState(false);
  const box = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (e.target instanceof Node && !box.current?.contains(e.target))
        toggle(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        toggle(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('focusin', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('focusin', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div className="ak-settings" ref={box}>
      {open && (
        <div className="ak-pop profile-pop" onMouseLeave={() => show(false)}>
          <a
            className="profile-id"
            href="/settings?tab=profile"
            onMouseEnter={() => show(false)}
          >
            <Identity name={owner} />
            <small>Workspace owner</small>
          </a>
          <a href="/settings?tab=profile" onMouseEnter={() => show(false)}>
            <CircleUserRound />
            Profile
          </a>
          <a href="/settings" onMouseEnter={() => show(false)}>
            <Settings2 />
            Settings<kbd aria-hidden="true">⌘ ,</kbd>
          </a>
          <div className="help-trigger" onMouseLeave={() => show(false)}>
            <button
              aria-expanded={help}
              onMouseEnter={() => {
                if (matchMedia('(hover:hover)').matches) show(true);
              }}
              onClick={() => show(true)}
            >
              <LifeBuoy />
              Help
              <ChevronRight />
            </button>
            {help && (
              <div className="ak-pop help-flyout">
                <a href="/settings?tab=help">
                  <BookOpen />
                  User guide
                </a>
                <a href="/settings?tab=keys">
                  <Keyboard />
                  Keyboard shortcuts
                </a>
                <a href="/machines?pair=1">
                  <Monitor />
                  Pair a machine
                </a>
              </div>
            )}
          </div>
          <button onClick={signOut} onMouseEnter={() => show(false)}>
            <LogOut />
            Log out
          </button>
        </div>
      )}
      <button
        ref={trigger}
        className="profile-button"
        aria-label="Profile menu"
        aria-expanded={open}
        onClick={() => {
          show(false);
          toggle(!open);
        }}
      >
        <Identity name={owner} />
        <ChevronsUpDown />
      </button>
    </div>
  );
}
function SettingsPage({ name }: { name?: string }) {
  const { theme, setTheme } = useTheme();
  const [label, rename] = useState(display(name));
  const [saved, save] = useState(false);
  const [enter, setEnter] = useState(
    localStorage.getItem('ak.enter') || 'enter'
  );
  const [direction, orient] = useState(
    localStorage.getItem('ak.orientation') || 'horizontal'
  );
  if (tab === 'appearance')
    return (
      <>
        <h1>Appearance</h1>
        <h2>Theme</h2>
        <div className="theme-list">
          {(
            [
              ['system', Monitor],
              ['light', Sun],
              ['dark', Moon],
            ] as const
          ).map(([v, Icon]) => (
            <button
              key={v}
              aria-label={v}
              aria-pressed={theme === v}
              onClick={() => setTheme(v)}
            >
              <Icon />
              {v}
              {v === theme && <Check />}
            </button>
          ))}
        </div>
      </>
    );
  if (tab === 'profile')
    return (
      <>
        <h1>Profile</h1>
        <div className="pref-row">
          <span>
            Account<small>Only the owner can sign in.</small>
          </span>
          <strong>{name || 'Owner'}</strong>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            localStorage.setItem('ak.display', label.trim());
            save(true);
          }}
          className="pref-row"
        >
          <label htmlFor="nickname">
            Display name<small>Shown in this browser.</small>
          </label>
          <div>
            <input
              id="nickname"
              value={label}
              maxLength={60}
              onChange={(e) => {
                save(false);
                rename(e.target.value);
              }}
            />
            <button disabled={!label.trim() || saved}>
              {saved ? 'Saved' : 'Save'}
            </button>
          </div>
        </form>
        <div className="pref-row">
          <span>Current session</span>
          <button onClick={signOut}>Log out</button>
        </div>
      </>
    );
  if (tab === 'keys')
    return (
      <>
        <h1>Keyboard shortcuts</h1>
        {[
          ['Search threads and commands', '⌘ K'],
          ['Open settings', '⌘ ,'],
          ['Send message', enter === 'enter' ? 'Enter' : '⌘ Enter'],
          ['Insert a new line', 'Shift Enter'],
          ['Open beside the current thread', 'Shift click'],
          ['Resize a focused divider', 'Arrow keys'],
          ['Close a menu', 'Esc'],
        ].map(([label, key]) => (
          <div key={label} className="pref-row">
            {label}
            <kbd>{key}</kbd>
          </div>
        ))}
        <p>Use Ctrl in place of ⌘ on Windows and Linux.</p>
      </>
    );
  if (tab === 'help')
    return (
      <>
        <h1>User guide</h1>
        <h2>Send a first message</h2>
        <p>
          Choose Manual and Owner inbox to test delivery without a model. Use +
          for a role, a title or a token target. Press Enter to send with the
          default keyboard setting.
        </p>
        <h2>Prepare a workspace from Chat</h2>
        <p>
          Start in Chat without a repository. Ask for a GitHub repository, ref,
          packages and setup checks. Inspect the verified commit, then choose
          Start thread. Cloud reviews need a configured provider. Private
          checkouts need a GitHub credential for that revision.
        </p>
        <h2>Review a repository on Cloudflare</h2>
        <p>
          <a href="/environments?new=1&cloud=1">Publish a review environment</a>
          , then test its checkout. Start a thread from that revision or select
          Cloudflare above the composer. Sending starts the review
          automatically. Follow-ups use the same commit and the last four
          completed exchanges.
        </p>
        <h2>Run on a Mac</h2>
        <p>
          <a href="/machines?pair=1">Pair a machine</a>, then choose its name
          and a harness in the composer. From the repository root, start the
          controller and review the request locally.
        </p>
        <pre className="log">node platform/controller/ak.mjs watch</pre>
        <p>
          Type ACK for manual delivery. RUN approves one fixture or a model turn
          that may use your subscription.
        </p>
        <h2>Delegate and compare</h2>
        <p>
          Open + in a thread to start a child or send a handoff. Shift-click a
          sidebar thread to open it alongside the current one. Drag the divider
          to resize or double-click it to reset. The two panes become tabs on a
          phone.
        </p>
      </>
    );
  return (
    <>
      <h1>General</h1>
      <h2>Threads</h2>
      <label className="pref-row">
        Send messages with
        <select
          value={enter}
          onChange={(e) => {
            setEnter(e.target.value);
            localStorage.setItem('ak.enter', e.target.value);
          }}
        >
          <option value="enter">Enter</option>
          <option value="modifier">⌘ / Ctrl + Enter</option>
        </select>
      </label>
      <label className="pref-row">
        Open new splits
        <select
          value={direction}
          onChange={(e) => {
            orient(e.target.value);
            localStorage.setItem('ak.orientation', e.target.value);
          }}
        >
          <option value="horizontal">Side by side</option>
          <option value="vertical">Stacked</option>
        </select>
      </label>
      <h2>Workspace</h2>
      <a href="/machines" className="pref-row">
        <span>
          Connections
          <small>Manage machines, SSH, API keys and MCP clients.</small>
        </span>
        <ChevronRight />
      </a>
      <a href="/limits" className="pref-row">
        <span>
          Limits & audit<small>Set token targets and concurrent turns.</small>
        </span>
        <ChevronRight />
      </a>
      <a className="pref-row" href="/overview">
        Overview
        <ArrowUpRight />
      </a>
      <a className="pref-row" href="/activity">
        Activity
        <ArrowUpRight />
      </a>
    </>
  );
}
export function Settings({
  workspace,
  owner,
}: {
  workspace: HTMLElement;
  owner?: string;
}) {
  const [q, filter] = useState('');
  const [drawer, open] = useState(false);
  const mount = useRef<HTMLDivElement>(null);
  const quick = path === '/settings';
  const current =
    quick && tab
      ? '/settings?tab=' + tab
      : path === '/connections'
        ? '/machines'
        : path;
  useLayoutEffect(() => {
    if (quick) workspace.hidden = true;
    else {
      mount.current!.append(workspace);
      bindConfirmation(workspace);
      document.getElementById(location.hash.slice(1))?.scrollIntoView();
    }
  }, [quick, workspace]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') open(false);
    };
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, []);
  const list = groups
    .map(([group, items]) => ({
      group,
      items: items.filter(([, label, , terms]) =>
        (label + ' ' + terms).toLowerCase().includes(q.trim().toLowerCase())
      ),
    }))
    .filter((g) => g.items.length);
  return (
    <div className="ak-shell preferences">
      {drawer && (
        <button
          aria-label="Dismiss navigation"
          className="ak-scrim"
          onClick={() => open(false)}
        />
      )}
      <aside className={'ak-rail preference-nav' + (drawer ? ' show-nav' : '')}>
        <div className="pref-back">
          <button onClick={backToApp}>
            <ArrowLeft />
            Back to app
          </button>
          <button
            aria-label="Close settings navigation"
            onClick={() => open(false)}
          >
            <X />
          </button>
        </div>
        <label className="pref-search">
          <Search />
          <input
            type="search"
            autoComplete="off"
            placeholder="Search settings"
            aria-label="Search settings"
            value={q}
            onChange={(e) => filter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && list[0]?.items[0])
                location.assign(list[0].items[0][0]);
            }}
          />
        </label>
        <nav aria-label="Settings">
          {list.map(({ group, items }) => (
            <div key={group}>
              <h2>{group}</h2>
              {items.map(([id, label, Icon]) => (
                <a
                  key={id}
                  href={id}
                  aria-current={current === id ? 'page' : undefined}
                >
                  <Icon />
                  {label}
                </a>
              ))}
            </div>
          ))}
          {!list.length && <p>No matching settings</p>}
        </nav>
      </aside>
      <main className="ak-pages">
        <div className="pref-mobile">
          <button onClick={() => open(true)} aria-label="Settings navigation">
            <Menu />
            Settings
          </button>
          <button onClick={backToApp}>
            <ArrowLeft />
            Back to app
          </button>
        </div>
        {quick ? (
          <div id="workspace-settings" className="pref-content">
            <SettingsPage name={owner} />
          </div>
        ) : (
          <div ref={mount} />
        )}
      </main>
    </div>
  );
}
