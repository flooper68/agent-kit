import type { LucideIcon } from 'lucide-react';
import type { CommandId } from '../../commands.ts';

// What can be done with the open thread, as its menu has it. The palette finds
// them here, so that both do exactly the same.

export interface Action {
  id: CommandId;
  label: string;
  icon: LucideIcon;
  run: () => void;
  /** Why it cannot be done now. */
  why?: string;
  disabled?: boolean;
  note?: string | number;
  danger?: boolean;
  /** It ends or removes something. Without it the list of commands says. */
  ends?: boolean;
  /** Only in the palette. */
  hidden?: boolean;
}

let open: { key: string; title: string; actions: Action[] } | null = null;

/** The menu of the open thread says what it offers now. */
export const publish = (now: typeof open) => void (open = now);
export const unpublish = (key: string) => {
  if (open?.key === key) open = null;
};
export const openActions = () => open;
