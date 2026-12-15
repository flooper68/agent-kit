import type { Beside } from './messages.ts';
import type { Entry } from './world.ts';

// The threads that a thread started and its helpers, as the thread card and
// the activity panel list them.

/** One of them: a thread it started, or a helper. */
export type Line =
  | { kind: 'thread'; entry: Entry; rank: number; at: number }
  | { kind: 'helper'; row: Beside; rank: number; at: number };

/** What a machine that is away did last says nothing about now. */
export const statusOf = ({ client, thread }: Entry) =>
  client.state === 'online' ? thread.status : 'idle';

/** Needs you, failed, working, background work; then the ones that ended. */
export const NEEDS = 0;
export const FAILED = 1;
export const WORKING = 2;
export const BEHIND = 3;
const ENDED = 4;

/** A thread on a machine that is away keeps its place, as last known. */
const rankOf = (entry: Entry) => {
  const { status } = entry.thread;
  if (status === 'needs_you') return NEEDS;
  if (status === 'failed') return FAILED;
  if (status === 'working') return WORKING;
  return entry.thread.background ? BEHIND : ENDED;
};

/**
 * What still goes on, first what asks for you, the oldest on top; then what
 * ended, the newest first.
 */
export function lineageOf(
  children: Entry[],
  helpers: Beside[],
  /** The machine of the thread itself, where its helpers run, is online. */
  online = true
) {
  const lines: Line[] = [
    ...children.map(
      (entry): Line => ({
        kind: 'thread',
        entry,
        rank: rankOf(entry),
        at: entry.thread.startedAt ?? entry.thread.updatedAt,
      })
    ),
    ...helpers.map(
      (row): Line => ({
        kind: 'helper',
        row,
        rank:
          row.state === 'runs'
            ? WORKING
            : row.state === 'failed'
              ? FAILED
              : ENDED,
        at: row.startedAt,
      })
    ),
  ];
  const active = lines
    .filter((l) => l.rank < ENDED)
    .sort((a, b) => a.rank - b.rank || a.at - b.at);
  const finished = lines
    .filter((l) => l.rank === ENDED)
    .sort((a, b) => endOf(b) - endOf(a));
  /** What works or needs you now, as far as the app can see. */
  const card = active.filter(
    (l) =>
      (l.rank === NEEDS || l.rank === WORKING) &&
      (l.kind === 'helper' ? online : l.entry.client.state === 'online')
  );
  return {
    active,
    finished,
    needs: card.filter((l) => l.rank === NEEDS).length,
    running: card.filter((l) => l.rank === WORKING).length,
    /** What the card above the composer shows. */
    card,
  };
}

const endOf = (line: Line) =>
  line.kind === 'thread' ? line.entry.thread.updatedAt : line.at;

/** "1 needs you · 2 running", or nothing. */
export const lineageNote = ({
  needs,
  running,
}: {
  needs: number;
  running: number;
}) =>
  [needs && `${needs} needs you`, running && `${running} running`]
    .filter(Boolean)
    .join(' · ');
