import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  COMMANDS,
  commandOf,
  groupOf,
  keysOfAll,
  type CommandId,
  type Shortcuts,
} from '../commands.ts';
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  protocol,
  session,
  shell,
  Tray,
  type MenuItemConstructorOptions,
} from 'electron';
import type { McpAppCsp } from '@agent-kit/protocol';
import type {
  MenuCommand,
  NewMachine,
  ThreadSummary,
  ToOpen,
  WindowState,
} from '../shared.ts';
import trayIcon from '../../resources/trayTemplate.png?inline';
import trayIcon2x from '../../resources/trayTemplate@2x.png?inline';
import {
  addMachine,
  computerName,
  remoteConnection,
  remoteConnections,
  removeMachine,
} from './machines.ts';
import { PortForwardManager, type ForwardSpec } from './forwards.ts';
import { McpAppStore } from './mcpApps.ts';
import { openFile, removeOldCopies } from './open.ts';
import { reasonOf } from './reason.ts';
import { installService, localConnection } from './service.ts';
import { sshTunnels } from './ssh.ts';
import { readSshConfigHosts } from './sshConfig.ts';

// Tests and trials beside the installed app use their own folder.
if (process.env.AGENT_KIT_APP_DATA)
  app.setPath('userData', process.env.AGENT_KIT_APP_DATA);

// Register isolated `mcp-app://` scheme before app.ready so sandboxed MCP App
// iframes receive their own independent CSP header without weakening the host CSP.
protocol.registerSchemesAsPrivileged([
  { scheme: 'mcp-app', privileges: { standard: true, secure: true } },
]);

let window: BrowserWindow | null = null;
let tray: Tray | null = null;
let threads: ThreadSummary[] = [];
let quitting = false;
const mcpAppStore = new McpAppStore();
/** Enough for the drafts. Nobody notices it when the app quits. */
const WRITE_MS = 200;

/** macOS writes English with the times of another region as `en-US@rg=czzzzz`. */
function region() {
  const [language = 'en', chosen] = app.getSystemLocale().split('@rg=');
  const tag = chosen
    ? `${language.split(/[-_]/)[0]}-${chosen.slice(0, 2).toUpperCase()}`
    : language.replace(/@.*/, '').replace(/_/g, '-');
  return Intl.DateTimeFormat.supportedLocalesOf(tag)[0] ?? 'en';
}

function createWindow() {
  const created = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 640,
    minHeight: 400,
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 17 },
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true,
      additionalArguments: [
        `--locale=${region()}`,
        // The name this app gives itself when it is added to a machine.
        `--computer=${encodeURIComponent(computerName())}`,
      ],
      // A hidden window still notices when a thread needs you.
      backgroundThrottling: false,
    },
  });
  created.once('ready-to-show', () => created.show());
  const tell = () => {
    const state: WindowState = {
      lights: process.platform === 'darwin' && !created.isFullScreen(),
      shown: created.isVisible() && !created.isMinimized(),
    };
    created.webContents.send('window', state);
  };
  created.webContents.on('did-finish-load', tell);
  // A recording of keys that was not ended must not keep the menu deaf.
  created.on('blur', () => created.webContents.setIgnoreMenuShortcuts(false));
  created.on('enter-full-screen', tell);
  created.on('leave-full-screen', tell);
  created.on('show', tell);
  created.on('hide', tell);
  created.on('minimize', tell);
  created.on('restore', tell);
  created.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    created.hide();
  });
  created.on('closed', () => (window = null));

  // Links open in the browser. The window itself never leaves the app.
  const openOutside = (url: string) => {
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
  };
  created.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });
  created.webContents.on('will-navigate', (event) => {
    // Its own page again, after a part of it failed.
    if (event.url === created.webContents.getURL()) return;
    event.preventDefault();
    openOutside(event.url);
  });
  // Block untrusted MCP App iframes from navigating to the host renderer or unknown URLs.
  created.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return;
    if (
      event.url === 'about:blank' ||
      event.url === 'about:srcdoc' ||
      mcpAppStore.hasUrl(event.url)
    )
      return;
    event.preventDefault();
  });
  created.webContents.on('did-start-navigation', (_, __, ___, isMainFrame) => {
    if (isMainFrame) mcpAppStore.clear();
  });
  created.webContents.on('render-process-gone', () => {
    mcpAppStore.clear();
  });

  const address = process.env.ELECTRON_RENDERER_URL;
  if (address && !app.isPackaged) void created.loadURL(address);
  else
    void created.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  return created;
}

function show() {
  window ??= createWindow();
  window.show();
  window.focus();
}

const openThread = (key: string) => {
  show();
  window?.webContents.send('open-thread', key);
};

const command = (name: MenuCommand) => () => {
  show();
  window?.webContents.send('command', name);
};

const STATES = {
  needs_you: 'Needs you',
  failed: 'Failed',
  working: 'Working',
  unread: 'Finished',
} as const;

function drawStatus() {
  const count = (state: ThreadSummary['state']) =>
    threads.filter((t) => t.state === state).length;
  const needsYou = count('needs_you');
  const working = count('working');
  app.setBadgeCount(needsYou);
  tray?.setTitle(
    [working && `${working}`, needsYou && `${needsYou}?`]
      .filter(Boolean)
      .join(' ')
  );
  tray?.setToolTip(`${working} working, ${needsYou} need you`);
  const states = Object.keys(STATES) as (keyof typeof STATES)[];
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      ...states.flatMap((state): MenuItemConstructorOptions[] => {
        const found = threads.filter((t) => t.state === state);
        if (!found.length) return [];
        return [
          { label: STATES[state], enabled: false },
          ...found.slice(0, 10).map(({ key, title }) => ({
            label: title,
            click: () => openThread(key),
          })),
          { type: 'separator' },
        ];
      }),
      { label: 'New Thread', click: command('new-thread') },
      { label: 'Open Agent Kit', click: show },
      { type: 'separator' },
      { label: 'Quit Agent Kit', click: () => app.quit() },
    ])
  );
}

// --- the keys, the person's own where they chose them

const keysFile = () => join(app.getPath('userData'), 'shortcuts.json');
/** The last ones, so that they count before a machine answers. */
const savedKeys = (): Shortcuts['keys'] => {
  try {
    return JSON.parse(readFileSync(keysFile(), 'utf8')) as Shortcuts['keys'];
  } catch {
    return {};
  }
};
let keys: Record<string, string> = {};

/** An entry of the menu bar, as the list of commands says it. */
const item = (id: CommandId): MenuItemConstructorOptions => {
  const { label, menu } = commandOf(id)!;
  return { label: menu ?? label, accelerator: keys[id], click: command(id) };
};
/** A command that has a key only because the person gave it one. */
const extra = (shown: CommandId[], groups: string[]) =>
  COMMANDS.filter(
    (c) => keys[c.id] && !shown.includes(c.id) && groups.includes(groupOf(c.id))
  ).map((c) => item(c.id));

const IN_APP: CommandId[] = ['settings', 'settings-whats-new'];
const IN_THREAD: CommandId[] = [
  'new-thread',
  'search',
  'message',
  'stop',
  'find',
  'find-next',
  'find-previous',
  'next-thread',
  'previous-thread',
  'next-waiting',
];
const IN_VIEW: CommandId[] = [
  'toggle-sidebar',
  'toggle-activity',
  'toggle-terminal',
  'overview',
  'usage',
];

const menu = (): MenuItemConstructorOptions[] => [
  {
    label: app.name,
    submenu: [
      { role: 'about' },
      { type: 'separator' },
      item('settings'),
      item('settings-whats-new'),
      ...extra(IN_APP, ['Settings']),
      { type: 'separator' },
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit' },
    ],
  },
  {
    label: 'Thread',
    submenu: [
      item('new-thread'),
      item('search'),
      item('message'),
      item('stop'),
      { type: 'separator' },
      item('find'),
      item('find-next'),
      item('find-previous'),
      { type: 'separator' },
      item('next-thread'),
      item('previous-thread'),
      item('next-waiting'),
      ...extra(IN_THREAD, ['Threads', 'This thread']),
      { type: 'separator' },
      { role: 'close' },
    ],
  },
  { role: 'editMenu' },
  {
    label: 'View',
    submenu: [
      item('toggle-sidebar'),
      item('toggle-activity'),
      item('toggle-terminal'),
      item('overview'),
      item('usage'),
      ...extra(IN_VIEW, ['View']),
      { type: 'separator' },
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' },
      { type: 'separator' },
      { role: 'reload' },
      { role: 'toggleDevTools' },
      { role: 'togglefullscreen' },
    ],
  },
  { role: 'windowMenu' },
];

// A notification that nobody holds is collected, and then a click on it is lost.
const notices = new Set<Notification>();

function notify({
  key,
  title,
  body,
}: Record<'key' | 'title' | 'body', string>) {
  const notice = new Notification({ title, body });
  notices.add(notice);
  notice.on('click', () => openThread(key));
  notice.on('close', () => notices.delete(notice));
  notice.show();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', show);
  app.on('activate', show);
  app.on('before-quit', () => {
    quitting = true;
    mcpAppStore.clear();
    portForwards.stopAll();
    sshTunnels.stopAll();
    // Drafts reach the disk late: without this the last words are lost. To hold
    // back the event instead would also hold back a Mac that is shutting down.
    session.defaultSession.flushStorageData();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WRITE_MS);
  });
  // Closing the window leaves the app in the menu bar.
  app.on('window-all-closed', () => {});

  const portForwards = new PortForwardManager(async (id) =>
    id === 'local' ? await localConnection() : (remoteConnection(id) ?? null)
  );

  sshTunnels.onReady((id) => window?.webContents.send('ssh-ready', id));

  ipcMain.handle('connections', async () => {
    const local = await localConnection();
    return [...(local ? [local] : []), ...remoteConnections()];
  });
  ipcMain.handle('install-service', installService);
  ipcMain.handle('add-machine', (_, machine: NewMachine) =>
    addMachine(machine)
  );
  ipcMain.handle('remove-machine', (_, id: string) => {
    const res = removeMachine(id);
    portForwards.stopForConnection(id);
    return res;
  });
  ipcMain.handle('ssh-hosts', () => readSshConfigHosts());
  ipcMain.handle(
    'sync-forwards',
    (_, connectionId: string, forwards: ForwardSpec[]) =>
      portForwards.sync(connectionId, forwards)
  );
  ipcMain.handle('register-mcp-app', (_, html: string, csp?: McpAppCsp) =>
    mcpAppStore.register(html, csp)
  );
  ipcMain.on('release-mcp-app', (_, id: string) => mcpAppStore.release(id));
  ipcMain.handle('open-file', (_, what: ToOpen) => openFile(what));
  ipcMain.handle('reason-of', (_, address: string) => reasonOf(address));
  ipcMain.handle('app-version', () => app.getVersion());
  ipcMain.on('show-threads', (_, next: ThreadSummary[]) => {
    threads = next;
    drawStatus();
  });
  ipcMain.on('notify', (_, notice) => notify(notice));
  ipcMain.on('set-shortcuts', (_, own: Shortcuts['keys']) => {
    const next = keysOfAll(own);
    if (JSON.stringify(next) === JSON.stringify(keys)) return;
    keys = next;
    writeFileSync(keysFile(), JSON.stringify(own));
    Menu.setApplicationMenu(Menu.buildFromTemplate(menu()));
  });
  // While Settings waits for new keys, they go to the window and not to the menu.
  ipcMain.on('record-keys', (_, on: boolean) =>
    window?.webContents.setIgnoreMenuShortcuts(on)
  );

  void removeOldCopies();
  void app.whenReady().then(() => {
    protocol.handle('mcp-app', (req) => mcpAppStore.handle(req));
    keys = keysOfAll(savedKeys());
    Menu.setApplicationMenu(Menu.buildFromTemplate(menu()));
    const icon = nativeImage.createFromDataURL(trayIcon);
    icon.addRepresentation({ scaleFactor: 2, dataURL: trayIcon2x });
    icon.setTemplateImage(true);
    tray = new Tray(icon);
    drawStatus();
    window = createWindow();
  });
}
