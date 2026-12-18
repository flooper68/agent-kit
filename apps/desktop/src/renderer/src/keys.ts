import {
  keysOfAll,
  keysText,
  type CommandId,
  type Shortcuts,
} from '../../commands.ts';

// The keys of the commands as they are now: the person's, else the defaults.
let current = keysOfAll();

export function setOwnKeys(own: Shortcuts['keys'] = {}) {
  current = keysOfAll(own);
}

/** The keys of a command, as a person reads them. */
export const keysOf = (id: CommandId) => keysText(current[id]);

/** The Electron accelerator of a command, or null when cleared. */
export const acceleratorOf = (id: CommandId) => current[id] ?? null;

const CODE_FOR: Record<string, string> = {
  '`': 'Backquote',
  '-': 'Minus',
  '=': 'Equal',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  ';': 'Semicolon',
  "'": 'Quote',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
};

/** Whether a DOM keydown event matches an Electron accelerator string. */
export function matchesAccelerator(
  event: Pick<
    KeyboardEvent,
    'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'
  >,
  accelerator: string | null | undefined,
  mac: boolean
): boolean {
  if (!accelerator) return false;
  const parts = accelerator.split('+');
  const rawKey = parts.pop();
  if (!rawKey) return false;
  let wantCtrl = false;
  let wantMeta = false;
  let wantAlt = false;
  let wantShift = false;
  for (const mod of parts) {
    switch (mod) {
      case 'CmdOrCtrl':
        if (mac) wantMeta = true;
        else wantCtrl = true;
        break;
      case 'Ctrl':
      case 'Control':
        wantCtrl = true;
        break;
      case 'Cmd':
      case 'Command':
      case 'Super':
      case 'Meta':
        wantMeta = true;
        break;
      case 'Alt':
      case 'Option':
        wantAlt = true;
        break;
      case 'Shift':
        wantShift = true;
        break;
      default:
        return false;
    }
  }
  if (
    event.ctrlKey !== wantCtrl ||
    event.metaKey !== wantMeta ||
    event.altKey !== wantAlt ||
    event.shiftKey !== wantShift
  )
    return false;
  const k = rawKey.toLowerCase();
  if (k === 'plus') return event.key === '+' || event.code === 'Equal';
  const mappedCode = CODE_FOR[k];
  if (mappedCode)
    return (
      event.key.toLowerCase() === k ||
      event.key === mappedCode ||
      event.code === mappedCode
    );
  if (/^[a-z]$/.test(k))
    return (
      event.key.toLowerCase() === k || event.code === `Key${k.toUpperCase()}`
    );
  if (/^[0-9]$/.test(k)) return event.key === k || event.code === `Digit${k}`;
  return event.key.toLowerCase() === k;
}
