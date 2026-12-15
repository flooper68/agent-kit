// Everything that can be done by name: the menu bar, the tooltips, the keys and
// the palette read it here. A new command is written once, in this list.

export interface Command {
  id: string;
  /** In the window, and in the palette. */
  label: string;
  /** In the menu bar of a Mac, where words begin with capitals. */
  menu?: string;
  /** For Electron, and the same written as a person sees it. */
  accelerator?: string;
  keys?: string;
  /** It ends or removes something, so the palette never marks it first. */
  ends?: true;
  /** Needs an open thread, and it then means that one. */
  thread?: true;
}

export const COMMANDS = [
  {
    id: 'new-thread',
    label: 'New thread',
    menu: 'New Thread',
    accelerator: 'CmdOrCtrl+N',
    keys: '⌘N',
  },
  {
    id: 'search',
    label: 'Search',
    menu: 'Search…',
    accelerator: 'CmdOrCtrl+K',
    keys: '⌘K',
  },
  {
    id: 'next-waiting',
    label: 'Next thread that needs you',
    menu: 'Next Thread That Needs You',
    accelerator: 'CmdOrCtrl+J',
    keys: '⌘J',
  },
  {
    id: 'next-thread',
    label: 'Next thread',
    menu: 'Next Thread',
    accelerator: 'CmdOrCtrl+Alt+Down',
    keys: '⌥⌘↓',
  },
  {
    id: 'previous-thread',
    label: 'Previous thread',
    menu: 'Previous Thread',
    accelerator: 'CmdOrCtrl+Alt+Up',
    keys: '⌥⌘↑',
  },
  {
    id: 'message',
    label: 'Go to the message',
    menu: 'Go to the Message',
    accelerator: 'CmdOrCtrl+L',
    keys: '⌘L',
  },
  {
    id: 'stop',
    label: 'Stop',
    menu: 'Stop',
    accelerator: 'CmdOrCtrl+.',
    keys: '⌘.',
    ends: true,
    thread: true,
  },
  {
    id: 'stop-all',
    label: 'Stop with all its children',
    ends: true,
    thread: true,
  },
  {
    id: 'find',
    label: 'Find in this thread…',
    menu: 'Find in Thread…',
    accelerator: 'CmdOrCtrl+F',
    keys: '⌘F',
    thread: true,
  },
  {
    id: 'find-next',
    label: 'Find the next place',
    menu: 'Find Next',
    accelerator: 'CmdOrCtrl+G',
    keys: '⌘G',
    thread: true,
  },
  {
    id: 'find-previous',
    label: 'Find the place before',
    menu: 'Find Previous',
    accelerator: 'Shift+CmdOrCtrl+G',
    keys: '⇧⌘G',
    thread: true,
  },
  { id: 'rename', label: 'Rename…', thread: true },
  { id: 'pin', label: 'Pin', thread: true },
  { id: 'unread', label: 'Mark as unread', thread: true },
  { id: 'schedule', label: 'Schedule a message…', thread: true },
  { id: 'settle', label: 'Settle', ends: true, thread: true },
  { id: 'compact', label: 'Compact', thread: true },
  { id: 'clear', label: 'Clear', ends: true, thread: true },
  { id: 'restart', label: 'Restart agent', ends: true, thread: true },
  { id: 'delete', label: 'Delete…', ends: true, thread: true },
  { id: 'parent', label: 'Open the parent', thread: true },
  { id: 'attach-files', label: 'Attach files…' },
  { id: 'attach-folder', label: 'Attach a folder…' },
  {
    id: 'toggle-sidebar',
    label: 'Show or hide the sidebar',
    menu: 'Toggle Sidebar',
    accelerator: 'CmdOrCtrl+B',
    keys: '⌘B',
  },
  {
    id: 'toggle-activity',
    label: 'Show or hide the activity',
    menu: 'Toggle Activity',
    accelerator: 'CmdOrCtrl+Alt+B',
    keys: '⌥⌘B',
  },
  {
    id: 'overview',
    label: 'Overview',
    menu: 'Overview…',
    accelerator: 'CmdOrCtrl+Shift+U',
    keys: '⇧⌘U',
  },
  {
    id: 'usage',
    label: 'Usage',
    menu: 'Usage…',
    accelerator: 'CmdOrCtrl+U',
    keys: '⌘U',
  },
  {
    id: 'settings',
    label: 'Settings',
    menu: 'Settings…',
    accelerator: 'CmdOrCtrl+,',
    keys: '⌘,',
  },
  { id: 'settings-machines', label: 'Machines' },
  { id: 'settings-providers', label: 'Providers' },
  { id: 'settings-threads', label: 'Threads' },
  { id: 'settings-alone', label: 'Working alone' },
  { id: 'add-machine', label: 'Add a machine…' },
] as const satisfies readonly Command[];

export type CommandId = (typeof COMMANDS)[number]['id'];

export const commandOf = (id: CommandId): Command =>
  COMMANDS.find((c) => c.id === id)!;

/** The keys of a command, as a person reads them. */
export const keysOf = (id: CommandId) => commandOf(id).keys;
