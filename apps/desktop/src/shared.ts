// What the window may ask of the main process. Everything else goes straight
// from the window to the services.

export interface Connection {
  /** Short and stable; part of every thread's address in the app. */
  id: string;
  url: string;
  token: string;
}

export interface ThreadSummary {
  /** `<connection id>/<thread id>` */
  key: string;
  title: string;
  state: 'working' | 'needs_you' | 'unread' | 'failed';
}

export type MenuCommand =
  | 'new-thread'
  | 'settings'
  | 'stop'
  | 'next-thread'
  | 'previous-thread'
  | 'toggle-sidebar';

export interface DesktopApi {
  platform: string;
  /** The region of this computer, such as `en-CZ`. */
  locale: string;
  /** The services this app knows. The token of the local one is read again each time. */
  connections(): Promise<Connection[]>;
  /** Installs the background service on this computer and starts it. */
  installService(): Promise<{ ok: boolean; output: string }>;
  pickFolder(): Promise<string | null>;
  /** What the menu bar and the Dock show. */
  showThreads(threads: ThreadSummary[]): void;
  notify(notice: { key: string; title: string; body: string }): void;
  onCommand(handle: (command: MenuCommand) => void): () => void;
  onOpenThread(handle: (key: string) => void): () => void;
}
