import type { MenuCommand } from '../../shared.ts';

/** How the keys of the menu bar are written in the window. */
const KEYS: Partial<Record<MenuCommand, string>> = {
  'new-thread': '⌘N',
  search: '⌘K',
  settings: '⌘,',
  overview: '⇧⌘U',
  usage: '⌘U',
  stop: '⌘.',
  'next-waiting': '⌘J',
  'toggle-sidebar': '⌘B',
  'toggle-activity': '⌥⌘B',
};
export const keysOf = (command: MenuCommand) => KEYS[command];
