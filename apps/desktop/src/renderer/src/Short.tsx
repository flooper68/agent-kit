import { TriangleAlert } from 'lucide-react';
import type { Client } from './client.ts';
import { shortText } from './resources.ts';

/** Says that a machine is short of memory or disk. It is never in the way. */
export const shortOf = ({ state, machine }: Client) =>
  state === 'online' ? shortText(machine?.short) : null;

/** The triangle and the words, beside the name of the machine. */
export const ShortHint = ({ text }: { text: string }) => (
  <span className="flex shrink-0 items-center gap-[5px] text-xs text-warning-text">
    <TriangleAlert size={13} strokeWidth={2} aria-hidden />
    <span className="short-words">{text}</span>
  </span>
);
