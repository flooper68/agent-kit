// The composer, for commands that come from elsewhere.
import { TO_START } from './Log.tsx';

/** Asks the composer to attach files or a folder. */
export const ATTACH = 'agent-kit:attach';

export const messageField = () =>
  document.querySelector<HTMLElement>('[aria-label="Message"]');
export const attachButton = () =>
  document.querySelector<HTMLButtonElement>('button[aria-label="Attach"]');

const logOf = () => document.querySelector<HTMLElement>('[role="log"]');

/**
 * Page Up and Page Down scroll the conversation from the message. ⌘↑ and ⌘↓
 * go to its beginning and end, but only when the message is empty: with text
 * they move the cursor. True when the key was used.
 */
export function scrollFromMessage(
  e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>,
  empty: boolean
) {
  const log = logOf();
  if (!log || e.shiftKey || e.altKey) return false;
  const command = window.desktop.platform === 'darwin' ? e.metaKey : e.ctrlKey;
  const other = window.desktop.platform === 'darwin' ? e.ctrlKey : e.metaKey;
  if (other) return false;
  if (!command && (e.key === 'PageUp' || e.key === 'PageDown')) {
    const by = log.clientHeight * 0.9;
    log.scrollBy({ top: e.key === 'PageUp' ? -by : by });
    return true;
  }
  if (!command || !empty) return false;
  if (e.key === 'ArrowUp') {
    // A long thread draws only a part: it draws its beginning first.
    window.dispatchEvent(new CustomEvent(TO_START));
    return true;
  }
  if (e.key === 'ArrowDown') {
    // In a long thread the end may not be drawn: Latest brings it.
    const latest =
      log.parentElement?.querySelector<HTMLElement>(':scope > button');
    if (latest) latest.click();
    else log.scrollTop = log.scrollHeight;
    return true;
  }
  return false;
}

/** The parts F6 goes around, in order, without those that are closed. */
const REGIONS: (() => HTMLElement | null | undefined)[] = [
  () => {
    const nav = document.querySelector<HTMLElement>(
      'nav[aria-label="Threads"]'
    );
    return (
      nav?.querySelector<HTMLElement>('ul [tabindex="0"]') ??
      nav?.querySelector<HTMLElement>('button, [tabindex="0"]')
    );
  },
  logOf,
  messageField,
  () => {
    const aside = document.querySelector<HTMLElement>('#activity');
    // A panel with nothing to focus is skipped.
    return aside?.querySelector<HTMLElement>(
      'button:not([disabled]), a[href], [tabindex="0"]'
    );
  },
];
const CONTAINERS = [
  'nav[aria-label="Threads"]',
  '[role="log"]',
  '[aria-label="Message"]',
  '#activity',
];

/** F6 and ⇧F6: the sidebar, the conversation, the message and the activity. */
export function nextRegion(back: boolean) {
  const at = CONTAINERS.findIndex((c) => document.activeElement?.closest(c));
  const count = REGIONS.length;
  for (let i = 1; i <= count; i++) {
    const index = (at + (back ? -i : i) + count * 2) % count;
    // From nowhere, F6 begins with the sidebar and ⇧F6 with the activity.
    const target = REGIONS[at === -1 ? (back ? count - i : i - 1) : index]!();
    if (!target?.getClientRects().length) continue;
    target.focus();
    // What cannot take the focus is passed by, never stuck on.
    if (document.activeElement === target) return;
  }
}
