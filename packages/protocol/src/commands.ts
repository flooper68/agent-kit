// Everything that can be done by name: the menu bar, the tooltips, the keys,
// the palette and the agents' tool read it here. A new command is written once,
// in this list.

export interface Command {
  id: string;
  /** In the window, and in the palette. */
  label: string;
  /** In the menu bar of a Mac, where words begin with capitals. */
  menu?: string;
  /** Its key by default, in Electron's words: `CmdOrCtrl+Shift+U`. */
  accelerator?: string;
  /** It ends or removes something, so the palette never marks it first. */
  ends?: true;
  /** Needs an open thread, and it then means that one. */
  thread?: true;
  /** An agent may give it keys when the person asks. A new command may not. */
  agent?: true;
}

/** The groups of Settings, Shortcuts. */
export const GROUPS = ['Threads', 'This thread', 'View', 'Settings'] as const;
export type Group = (typeof GROUPS)[number];

export const COMMANDS = [
  {
    id: 'new-thread',
    label: 'New thread',
    menu: 'New Thread',
    accelerator: 'CmdOrCtrl+N',
    agent: true,
  },
  {
    id: 'search',
    label: 'Search',
    menu: 'Search…',
    accelerator: 'CmdOrCtrl+K',
    agent: true,
  },
  {
    id: 'next-waiting',
    label: 'Next thread that needs you',
    menu: 'Next Thread That Needs You',
    accelerator: 'CmdOrCtrl+Shift+J',
    agent: true,
  },
  { id: 'go-home', label: 'Go to Home', menu: 'Home' },
  { id: 'go-inbox', label: 'Go to Inbox', menu: 'Inbox' },
  {
    id: 'next-thread',
    label: 'Next thread',
    menu: 'Next Thread',
    accelerator: 'CmdOrCtrl+Alt+Down',
    agent: true,
  },
  {
    id: 'previous-thread',
    label: 'Previous thread',
    menu: 'Previous Thread',
    accelerator: 'CmdOrCtrl+Alt+Up',
    agent: true,
  },
  {
    id: 'message',
    label: 'Go to the message',
    menu: 'Go to the Message',
    accelerator: 'CmdOrCtrl+L',
    agent: true,
  },
  {
    id: 'stop',
    label: 'Stop',
    menu: 'Stop',
    accelerator: 'CmdOrCtrl+.',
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
    thread: true,
    agent: true,
  },
  {
    id: 'find-next',
    label: 'Find the next place',
    menu: 'Find Next',
    accelerator: 'CmdOrCtrl+G',
    thread: true,
    agent: true,
  },
  {
    id: 'find-previous',
    label: 'Find the place before',
    menu: 'Find Previous',
    accelerator: 'Shift+CmdOrCtrl+G',
    thread: true,
    agent: true,
  },
  { id: 'rename', label: 'Rename…', thread: true, agent: true },
  { id: 'pin', label: 'Pin', thread: true, agent: true },
  { id: 'read', label: 'Mark as read', thread: true, agent: true },
  { id: 'unread', label: 'Mark as unread', thread: true, agent: true },
  { id: 'schedule', label: 'Schedule a message…', thread: true },
  { id: 'forward-port', label: 'Forward port…', thread: true },
  { id: 'settle', label: 'Settle', ends: true, thread: true },
  { id: 'compact', label: 'Compact', thread: true },
  { id: 'clear', label: 'Clear', ends: true, thread: true },
  { id: 'restart', label: 'Restart agent', ends: true, thread: true },
  { id: 'copy-session', label: 'Copy session id', thread: true },
  { id: 'delete', label: 'Delete…', ends: true, thread: true },
  { id: 'parent', label: 'Open the parent', thread: true, agent: true },
  { id: 'attach-files', label: 'Attach files…', agent: true },
  { id: 'attach-folder', label: 'Attach a folder…', agent: true },
  {
    id: 'toggle-sidebar',
    label: 'Show or hide the sidebar',
    menu: 'Toggle Sidebar',
    accelerator: 'CmdOrCtrl+B',
    agent: true,
  },
  {
    id: 'toggle-activity',
    label: 'Show or hide the activity',
    menu: 'Toggle Activity',
    accelerator: 'CmdOrCtrl+Alt+B',
    agent: true,
  },
  {
    id: 'toggle-terminal',
    label: 'Show or hide the terminal',
    menu: 'Toggle Terminal',
    accelerator: 'CmdOrCtrl+J',
    agent: true,
  },
  {
    id: 'overview',
    label: 'Overview',
    menu: 'Overview…',
    accelerator: 'CmdOrCtrl+Shift+U',
    agent: true,
  },
  {
    id: 'usage',
    label: 'Usage',
    menu: 'Usage…',
    accelerator: 'CmdOrCtrl+U',
    agent: true,
  },
  {
    id: 'settings',
    label: 'Settings',
    menu: 'Settings…',
    accelerator: 'CmdOrCtrl+,',
    agent: true,
  },
  { id: 'settings-machines', label: 'Machines', agent: true },
  { id: 'settings-providers', label: 'Providers', agent: true },
  { id: 'settings-threads', label: 'Threads', agent: true },
  { id: 'settings-alone', label: 'Working alone', agent: true },
  { id: 'settings-shortcuts', label: 'Shortcuts', agent: true },
  {
    id: 'settings-whats-new',
    label: "What's new",
    menu: "What's New…",
    agent: true,
  },
  { id: 'add-machine', label: 'Add a machine…', agent: true },
] as const satisfies readonly Command[];

export type CommandId = (typeof COMMANDS)[number]['id'];

export const commandOf = (id: string): Command | undefined =>
  COMMANDS.find((c) => c.id === id);

export const groupOf = (id: string): Group => {
  if (id === 'settings' || id.startsWith('settings-') || id === 'add-machine')
    return 'Settings';
  if (
    [
      'toggle-sidebar',
      'toggle-activity',
      'toggle-terminal',
      'overview',
      'usage',
    ].includes(id)
  )
    return 'View';
  if (
    [
      'new-thread',
      'search',
      'next-waiting',
      'go-home',
      'go-inbox',
      'next-thread',
      'previous-thread',
    ].includes(id)
  )
    return 'Threads';
  return 'This thread';
};

// --- the person's own keys

/** What a person changed: only the changes. `null` takes the key away. */
export interface Shortcuts {
  /** When it was changed, so that the newest one wins on every machine. */
  at: number;
  keys: Record<string, string | null>;
}

const MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'CmdOrCtrl'] as const;
const SIGNS: Record<string, string> = {
  Ctrl: '⌃',
  Alt: '⌥',
  Shift: '⇧',
  CmdOrCtrl: '⌘',
  Up: '↑',
  Down: '↓',
  Left: '←',
  Right: '→',
  Plus: '+',
};
const NAMES: Record<string, string> = {
  CmdOrCtrl: 'Ctrl',
  Ctrl: 'Ctrl',
  Alt: 'Alt',
  Shift: 'Shift',
};
const ARROWS: Record<string, string> = {
  Up: '↑',
  Down: '↓',
  Left: '←',
  Right: '→',
};
const KEY =
  /^([A-Z0-9]|F([1-9]|1[0-9])|Up|Down|Left|Right|Plus|[-=[\]\\;',./`])$/;

/** `CmdOrCtrl+Shift+U`, with its parts in a fixed order. Null when it is no key. */
export function parseKeys(text: string) {
  if (typeof text !== 'string' || text.length > 40) return null;
  const parts = text.split('+');
  // `+` itself is written Plus, so the last part is the key.
  const key = parts.pop()!;
  if (!KEY.test(key)) return null;
  const mods = parts.map((p) =>
    p === 'Cmd' || p === 'Command' ? 'CmdOrCtrl' : p
  );
  if (!mods.every((m) => (MODIFIERS as readonly string[]).includes(m)))
    return null;
  if (new Set(mods).size !== mods.length) return null;
  const ordered = MODIFIERS.filter((m) => mods.includes(m));
  return { mods: ordered, key, text: [...ordered, key].join('+') };
}

/** As a person reads it: `⇧⌘U`. */
export function keysText(accelerator: string | null | undefined) {
  const parsed = accelerator ? parseKeys(accelerator) : null;
  if (!parsed) return undefined;
  if (onMac)
    return [...parsed.mods, parsed.key].map((p) => SIGNS[p] ?? p).join('');
  const mods = ['Ctrl', 'Alt', 'Shift'].filter((name) =>
    parsed.mods.some((m) => NAMES[m] === name)
  );
  return [...mods, ARROWS[parsed.key] ?? parsed.key].join('+');
}

let onMac = true;
/** Keys are written with signs on a Mac, and with their names elsewhere. */
export function writeKeysFor(platform: string) {
  onMac = platform === 'darwin';
}
/** What to press with a key so that it is a command: `⌘` or `Ctrl`. */
export const commandKey = () => (onMac ? '⌘' : 'Ctrl+');

/** Whether two parsed key strings denote the same shortcut on this platform. */
const sameKeys = (a: string | undefined, b: string | undefined) =>
  Boolean(a && b) && (a === b || (!onMac && keysText(a) === keysText(b)));

/** The key of each command: the person's, else the default when nobody took it. */
export function keysOfAll(own: Shortcuts['keys'] = {}) {
  const result: Record<string, string> = {};
  const taken = Object.values(own).filter((k): k is string => Boolean(k));
  for (const { id, accelerator } of COMMANDS as readonly Command[]) {
    const mine = Object.hasOwn(own, id) ? own[id] : undefined;
    const given = accelerator && parseKeys(accelerator)!.text;
    if (mine) result[id] = mine;
    else if (
      mine === undefined &&
      given &&
      !taken.some((t) => sameKeys(t, given))
    )
      result[id] = given;
  }
  return result;
}

/** Needed by the system or for writing. */
const RESERVED = [
  'CmdOrCtrl+Q',
  'CmdOrCtrl+W',
  'CmdOrCtrl+H',
  'CmdOrCtrl+M',
  'CmdOrCtrl+C',
  'CmdOrCtrl+X',
  'CmdOrCtrl+V',
  'CmdOrCtrl+A',
  'CmdOrCtrl+Z',
  'Shift+CmdOrCtrl+Z',
  'CmdOrCtrl+R',
  'CmdOrCtrl+Plus',
  'CmdOrCtrl+-',
  'CmdOrCtrl+0',
  'Ctrl+CmdOrCtrl+F',
  ...'ABDEFHKNPT'.split('').map((k) => `Ctrl+${k}`),
];

/** Why these keys cannot be given to `id`. Null when they can. */
export function shortcutProblem(
  id: string,
  keys: string,
  own: Shortcuts['keys'] = {}
): { problem: string; usedBy?: string } | null {
  const parsed = parseKeys(keys);
  if (!parsed) return { problem: 'These are no keys.' };
  const { mods, key, text } = parsed;
  const shown = keysText(text)!;
  if (
    !/^F\d/.test(key) &&
    !mods.includes('CmdOrCtrl') &&
    !mods.includes('Ctrl')
  )
    return {
      problem: `Add ${onMac ? '⌘ or ⌃' : 'Ctrl'}. Otherwise you could not type it any more.`,
    };
  if (RESERVED.includes(text))
    return { problem: `${shown} is needed by the system.` };
  const all = keysOfAll(own);
  const usedBy = Object.keys(all).find(
    (other) => other !== id && sameKeys(all[other], text)
  );
  if (usedBy)
    return {
      problem: `${shown} is ${commandOf(usedBy)!.label.replace(/…$/, '')}.`,
      usedBy,
    };
  return null;
}

/** Why an agent cannot give these keys to `id`. Null when it can. */
export function agentProblem(
  id: string,
  keys: string | null,
  own: Shortcuts['keys'] = {}
): string | null {
  const command = (COMMANDS as readonly Command[]).find((c) => c.id === id);
  if (!command) return `There is no command ${id}.`;
  if (!command.agent)
    return `Only the person can give keys to ${command.label.replace(/…$/, '')}, in Settings, Shortcuts.`;
  if (keys === null) return null;
  const parsed = parseKeys(keys);
  // A habit of stopping must not hit something else.
  if (parsed?.text === 'CmdOrCtrl+.')
    return `${keysText(parsed.text)} stops a thread. Choose another.`;
  const found = shortcutProblem(id, keys, own);
  if (!found) return null;
  return found.usedBy
    ? `${found.problem} Ask the person which one they want, or choose another.`
    : found.problem;
}

/** What a service keeps: the form and the size, nothing about what the commands do. */
export function checkShortcuts(value: unknown): Shortcuts {
  const { at, keys } = (value ?? {}) as Partial<Shortcuts>;
  if (
    typeof at !== 'number' ||
    !Number.isFinite(at) ||
    !keys ||
    typeof keys !== 'object' ||
    Object.keys(keys).length > 200
  )
    throw new Error('These are no shortcuts.');
  const clean: Shortcuts['keys'] = {};
  for (const [id, each] of Object.entries(keys)) {
    if (!/^[a-z0-9-]{1,60}$/.test(id)) throw new Error(`${id} is no command.`);
    if (each === null) clean[id] = null;
    else {
      const parsed = parseKeys(String(each));
      if (!parsed) throw new Error(`${String(each)} are no keys.`);
      clean[id] = parsed.text;
    }
  }
  return { at, keys: clean };
}
