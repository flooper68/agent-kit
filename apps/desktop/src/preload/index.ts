import {
  contextBridge,
  ipcRenderer,
  webUtils,
  type IpcRendererEvent,
} from 'electron';
import type { DesktopApi } from '../shared.ts';

const listen = (channel: string, handle: (value: never) => void) => {
  const listener = (_: IpcRendererEvent, value: unknown) =>
    handle(value as never);
  ipcRenderer.on(channel, listener);
  return () => void ipcRenderer.off(channel, listener);
};

const api: DesktopApi = {
  platform: process.platform,
  locale: process.argv.find((a) => a.startsWith('--locale='))?.slice(9) || 'en',
  computer: (() => {
    const given =
      process.argv.find((a) => a.startsWith('--computer='))?.slice(11) ?? '';
    try {
      return decodeURIComponent(given);
    } catch {
      return given;
    }
  })(),
  connections: () => ipcRenderer.invoke('connections'),
  installService: () => ipcRenderer.invoke('install-service'),
  addMachine: (machine) => ipcRenderer.invoke('add-machine', machine),
  removeMachine: (id) => ipcRenderer.invoke('remove-machine', id),
  sshHosts: () => ipcRenderer.invoke('ssh-hosts'),
  syncForwards: (connectionId, forwards) =>
    ipcRenderer.invoke('sync-forwards', connectionId, forwards),
  registerMcpApp: (html, csp) =>
    ipcRenderer.invoke('register-mcp-app', html, csp),
  releaseMcpApp: (id) => ipcRenderer.send('release-mcp-app', id),
  showThreads: (threads) => ipcRenderer.send('show-threads', threads),
  notify: (notice) => ipcRenderer.send('notify', notice),
  pathOf: (file) => webUtils.getPathForFile(file),
  openFile: (what) => ipcRenderer.invoke('open-file', what),
  appVersion: () => ipcRenderer.invoke('app-version'),
  reasonOf: (address) => ipcRenderer.invoke('reason-of', address),
  setShortcuts: (own) => ipcRenderer.send('set-shortcuts', own),
  recordKeys: (on) => ipcRenderer.send('record-keys', on),
  onCommand: (handle) => listen('command', handle),
  onOpenThread: (handle) => listen('open-thread', handle),
  onWindow: (handle) => listen('window', handle),
  onSshReady: (handle) => listen('ssh-ready', handle),
};

contextBridge.exposeInMainWorld('desktop', api);
