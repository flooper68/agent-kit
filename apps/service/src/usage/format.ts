import type { DatabaseSync } from 'node:sqlite';
import type { AgentKind, UsageRow } from '@agent-kit/protocol';

/** What one answer of a model used. */
export interface Answer {
  /** The same wherever this answer is written down. */
  key: string;
  session: string;
  at: number;
  model: string;
  speed: UsageRow['speed'];
  /** Not from the cache and not written to it. */
  input: number;
  cached: number;
  /** Written to the cache for five minutes, and for an hour. */
  written: number;
  writtenHour: number;
  /** With what the model thought. */
  output: number;
}

interface Files {
  kind: AgentKind;
  /** Higher after a change: files with something unreadable are read again. */
  version: number;
  /** Where the files are, under the program's own folder. */
  folders: (home: string) => string[];
  matches: (name: string) => boolean;
}

/** A program that writes a JSON object in each line. */
export interface LineFormat extends Files {
  /** A line without any of these has nothing to count. */
  markers: string[];
  /**
   * Null when the line should have numbers but does not fit. What `memory` gets
   * is there again for the next lines of the same file.
   */
  read: (
    line: Record<string, unknown>,
    memory: Record<string, unknown>
  ) => Answer[] | null;
}

/** A program that writes a database for each session. */
export interface DatabaseFormat extends Files {
  read: (
    sql: DatabaseSync,
    session: string
  ) => {
    answers: Answer[];
    /** Something in it does not fit. */
    unread: boolean;
    /** Something in it is not finished. */
    open: boolean;
  };
}

/** How one program writes down what it used. */
export type Format = LineFormat | DatabaseFormat;

export const asObject = (value: unknown) =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** A number of tokens, or null for everything that cannot be one. */
export const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;

export const time = (value: unknown) => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(at) && at > 0 ? at : null;
};
