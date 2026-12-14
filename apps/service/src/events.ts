import { relative, sep } from 'node:path';
import type { AgentKind } from '@agent-kit/protocol';
import type { Db } from './db.ts';

/** What can happen, and the reasons there are for it. Never free text. */
export interface Reasons {
  started: never;
  stopped: never;
  /** The time before this start had no end. */
  'ended unexpectedly': never;
  'turn failed': 'limit' | 'did not start' | 'program ended' | 'agent said so';
  'program ended': never;
  'signed out': never;
  'app connected': never;
  'access refused': never;
  'machine away': 'no answer' | 'refused';
  'machine back': never;
  'message given up': never;
  'request failed': never;
  'tool failed': never;
  'install failed': 'error' | 'same version';
  'update failed': 'error' | 'same version';
}
export type EventKind = keyof Reasons;

export interface LogEvent {
  at: number;
  kind: EventKind;
  agent?: AgentKind;
  code?: Reasons[EventKind];
  /** Where in our own code an error came from, such as `threads.ts:212:9`. */
  place?: string;
  /** How often in a row, when more than once. `at` is the last time. */
  times?: number;
}

const MOST = 50;

/** The first place in our own code, relative to it. Never the text of the error. */
export const placeOf = (error: unknown, own = import.meta.dirname) => {
  const stack = error instanceof Error ? (error.stack ?? '') : '';
  for (const [, path, at] of stack.matchAll(
    /^\s+at .*?\(?(?:file:\/\/)?(\/[^():]*):(\d+:\d+)\)?$/gm
  )) {
    const inside = relative(own, path!);
    if (inside.startsWith('..') || inside.includes('node_modules')) continue;
    return `${inside.split(sep).join('/')}:${at}`;
  }
};

export const eventLine = ({ kind, agent, code, place }: LogEvent) =>
  [kind, agent, code, place].filter(Boolean).join(' · ');

export type Events = ReturnType<typeof createEvents>;

/**
 * The last things that happened, as facts that may be passed on: no name, no
 * path, nothing that somebody wrote. They are stored, so that they are still
 * there after a crash.
 */
export function createEvents(db: Db, log: (line: string) => void) {
  const list = JSON.parse(db.getMeta('events') ?? '[]') as LogEvent[];
  const store = () => db.setMeta('events', JSON.stringify(list));

  const event = <K extends EventKind>(
    kind: K,
    about: { agent?: AgentKind; code?: Reasons[K]; error?: unknown } = {}
  ) => {
    const { agent, code, error } = about;
    const place = placeOf(error);
    const next: LogEvent = {
      at: Date.now(),
      kind,
      ...(agent && { agent }),
      ...(code && { code }),
      ...(place && { place }),
    };
    const last = list.at(-1);
    // An app that is refused tries again for ever.
    if (last && eventLine(last) === eventLine(next)) {
      last.at = next.at;
      last.times = (last.times ?? 1) + 1;
    } else {
      list.push(next);
      list.splice(0, list.length - MOST);
      log(eventLine(next));
    }
    store();
  };

  return {
    event,
    list: () => structuredClone(list),
    start() {
      if (db.getMeta('running') === 'true') event('ended unexpectedly');
      db.setMeta('running', 'true');
      event('started');
    },
    stop() {
      db.setMeta('running', 'false');
      event('stopped');
    },
  };
}
