import type { CommandId } from './commands.ts';
// What the window may ask of the main process. Everything else goes straight
// from the window to the services.

import type { McpAppCsp, Running } from '@agent-kit/protocol';

export interface SshConnectionInfo {
  /** SSH host alias from ~/.ssh/config or user@host[:port]. */
  target: string;
  /** Remote loopback port where Agent Kit listens (default 4780). */
  remotePort: number;
}

export interface SshHost {
  alias: string;
  hostName?: string;
  user?: string;
  port?: number;
}

export interface Connection {
  /** Short and stable; part of every thread's address in the app. */
  id: string;
  url: string;
  token: string;
  /** Present for machines reached through a supervised local SSH tunnel. */
  ssh?: SshConnectionInfo;
}

export interface NewMachine {
  /** What the person typed: a name in Tailscale, a whole address, or an SSH host. */
  address: string;
  code: string;
  /** The address and the name of the service on this computer. */
  own: string | null;
  localName: string | null;
  /** Stored machines that have another name now: their id is not their name. */
  renamed?: string[];
  /** Connect over a supervised local SSH tunnel instead of Tailscale. */
  transport?: 'tailscale' | 'ssh';
  /** Remote service loopback port when using SSH (default 4780). */
  remotePort?: number;
}
export type AddResult =
  | { id: string }
  | { problem: string; field: 'address' | 'code' | 'remotePort' };

export interface ThreadSummary {
  /** `<connection id>/<thread id>` */
  key: string;
  title: string;
  state: 'working' | 'needs_you' | 'unread' | 'failed';
}

export type Installed =
  | { ok: true }
  /** `busy`: what runs and would be interrupted. Empty when that is not known. */
  | { ok: false; output: string; busy?: Running[] };

/** What the menu bar asks the window to do. */
export type MenuCommand = CommandId;

export interface WindowState {
  /** The three buttons of macOS lie over the window, at the top left. */
  lights: boolean;
  /** Somebody can see it. */
  shown: boolean;
}

/** A file that a conversation names, or one that was attached to a message. */
export type ToOpen = {
  connection: string;
  /** Its name, for people. */
  machine: string;
} & (
  | { thread: string; folder: string; path: string }
  | { file: string; name: string }
);

export interface DesktopApi {
  platform: string;
  /** The region of this computer, such as `en-CZ`. */
  locale: string;
  /** The name of this computer, which machines know this app by. */
  computer: string;
  /** The services this app knows. The token of the local one is new at every start. */
  connections(): Promise<Connection[]>;
  /** Installs the background service on this computer and starts it. */
  installService(): Promise<Installed>;
  /** Lets this app into another machine, with a code from there. */
  addMachine(machine: NewMachine): Promise<AddResult>;
  removeMachine(id: string): Promise<void>;
  /** Discovered host aliases from ~/.ssh/config for SSH connections. */
  sshHosts(): Promise<SshHost[]>;
  /** Reconciles local loopback listeners for a remote machine's port forwards. */
  syncForwards(
    connectionId: string,
    forwards: { id: string; port: number }[]
  ): Promise<Record<string, number>>;
  /** Registers an untrusted MCP App HTML payload under the isolated `mcp-app://` protocol. */
  registerMcpApp(
    html: string,
    csp?: McpAppCsp
  ): Promise<{ id: string; url: string }>;
  /** Releases a previously registered `mcp-app://` payload when its frame unmounts. */
  releaseMcpApp(id: string): void;
  /** What the menu bar and the Dock show. */
  showThreads(threads: ThreadSummary[]): void;
  notify(notice: { key: string; title: string; body: string }): void;
  /** Where a file or a folder is that a person dropped or pasted. */
  pathOf(file: File): string;
  /** Opens it in its own program. Gives back why not, or null. */
  openFile(what: ToOpen): Promise<string | null>;
  /** The running desktop app version from package.json. */
  appVersion(): Promise<string>;
  /** Why a machine does not answer at this address. */
  reasonOf(
    address: string
  ): Promise<'name' | 'silent' | 'refused' | 'other' | 'answers'>;
  /** The person's own keys: the menu is built again with them. */
  setShortcuts(own: Record<string, string | null>): void;
  /** Keys go to the window, not to the menu, while this is on. */
  recordKeys(on: boolean): void;
  onCommand(handle: (command: MenuCommand) => void): () => void;
  onOpenThread(handle: (key: string) => void): () => void;
  /** How the window stands: told at the start and with every change. */
  onWindow(handle: (state: WindowState) => void): () => void;
  /** Fired when a background SSH tunnel comes online so clients can connect immediately. */
  onSshReady(handle: (id: string) => void): () => void;
}
