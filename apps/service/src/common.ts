import { randomInt } from 'node:crypto';
import type { PermissionLevel } from '@agent-kit/protocol';

/** An error whose text may be shown to the person or agent that caused it. */
export class UserError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Adapters do not know the machine's name, and the person may sit elsewhere. */
export const nameMachine = (text: string, machine: string) =>
  text.replace('this machine', () => machine);

export const LEVELS: PermissionLevel[] = ['ask', 'edits', 'auto', 'full'];
export const less = (a: PermissionLevel, b: PermissionLevel) =>
  LEVELS.indexOf(a) < LEVELS.indexOf(b);

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const newId = (prefix: string, length = 8) =>
  `${prefix}_${Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`;

export const titleFrom = (text: string) => {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return 'New thread';
  if (line.length <= 60) return line;
  return `${line.slice(0, 60).replace(/\s+\S*$/, '')}…`;
};
