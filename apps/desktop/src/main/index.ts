import { join } from 'node:path';
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  session,
  shell,
  Tray,
  type MenuItemConstructorOptions,
} from 'electron';
import type {
  MenuCommand,
  NewMachine,
  ThreadSummary,
  ToOpen,
  WindowState,
} from '../shared.ts';
import trayIcon from '../../resources/trayTemplate.png?inline';
import trayIcon2x from '../../resources/trayTemplate@2x.png?inline';
import { addMachine, remoteConnections, removeMachine } from './machines.ts';
import { openFile, removeOldCopies } from './open.ts';
import { installService, localConnection } from './service.ts';

// Tests and trials beside the installed app use their own folder.
if (process.env.AGENT_KIT_APP_DATA)
  app.setPath('userData', process.env.AGENT_KIT_APP_DATA);

let window: BrowserWindow | null = null;
let tray: Tray | null = null;
let threads: ThreadSummary[] = [];
let quitting = false;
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
      additionalArguments: [`--locale=${region()}`],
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
    if (/^(https?|mailto):/.test(url)) void shell.openExternal(url);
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

const menu: MenuItemConstructorOptions[] = [
  {
    label: app.name,
    submenu: [
      { role: 'about' },
      { type: 'separator' },
      {
        label: 'Settings…',
        accelerator: 'CmdOrCtrl+,',
        click: command('settings'),
      },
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
      {
        label: 'New Thread',
        accelerator: 'CmdOrCtrl+N',
        click: command('new-thread'),
      },
      {
        label: 'Search…',
        accelerator: 'CmdOrCtrl+K',
        click: command('search'),
      },
      { label: 'Stop', accelerator: 'CmdOrCtrl+.', click: command('stop') },
      { type: 'separator' },
      {
        label: 'Next Thread',
        accelerator: 'CmdOrCtrl+Alt+Down',
        click: command('next-thread'),
      },
      {
        label: 'Previous Thread',
        accelerator: 'CmdOrCtrl+Alt+Up',
        click: command('previous-thread'),
      },
      {
        label: 'Next Thread That Needs You',
        accelerator: 'CmdOrCtrl+J',
        click: command('next-waiting'),
      },
      { type: 'separator' },
      { role: 'close' },
    ],
  },
  { role: 'editMenu' },
  {
    label: 'View',
    submenu: [
      {
        label: 'Toggle Sidebar',
        accelerator: 'CmdOrCtrl+B',
        click: command('toggle-sidebar'),
      },
      {
        label: 'Toggle Activity',
        accelerator: 'CmdOrCtrl+Alt+B',
        click: command('toggle-activity'),
      },
      {
        label: 'Overview…',
        accelerator: 'CmdOrCtrl+Shift+U',
        click: command('overview'),
      },
      {
        label: 'Usage…',
        accelerator: 'CmdOrCtrl+U',
        click: command('usage'),
      },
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
    // Drafts reach the disk late: without this the last words are lost. To hold
    // back the event instead would also hold back a Mac that is shutting down.
    session.defaultSession.flushStorageData();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WRITE_MS);
  });
  // Closing the window leaves the app in the menu bar.
  app.on('window-all-closed', () => {});

  ipcMain.handle('connections', async () => {
    const local = await localConnection();
    return [...(local ? [local] : []), ...remoteConnections()];
  });
  ipcMain.handle('install-service', installService);
  ipcMain.handle('add-machine', (_, machine: NewMachine) =>
    addMachine(machine)
  );
  ipcMain.handle('remove-machine', (_, id: string) => removeMachine(id));
  ipcMain.handle('open-file', (_, what: ToOpen) => openFile(what));
  ipcMain.on('show-threads', (_, next: ThreadSummary[]) => {
    threads = next;
    drawStatus();
  });
  ipcMain.on('notify', (_, notice) => notify(notice));

  void removeOldCopies();
  void app.whenReady().then(() => {
    Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
    const icon = nativeImage.createFromDataURL(trayIcon);
    icon.addRepresentation({ scaleFactor: 2, dataURL: trayIcon2x });
    icon.setTemplateImage(true);
    tray = new Tray(icon);
    drawStatus();
    window = createWindow();
  });
}
