import type { Machine, Resources } from '@agent-kit/protocol';

// Says when a machine is short of memory or disk. Each has a limit where the
// warning begins and a better one where it ends, so that it does not flicker.

/** What the service looks at once a minute. */
export interface Check extends Pick<Resources, 'memory' | 'disk'> {
  /** What macOS says: 1 is normal, 2 a warning, 4 critical. */
  pressure?: number;
}
export type Short = NonNullable<Machine['short']>;

type State = 'bad' | 'good' | 'between';
const GB = 1e9;

/**
 * A Mac uses nearly all memory also when it is well, and swaps much: 11 GB of
 * swap were in use with a normal pressure. So there only its own word counts.
 * Linux has no such word in every kernel. An idle thread needs 200 to 300 MB,
 * a working one 500 MB and more. Of 16 GB, a tenth is room for about three, and
 * the way back to 15% is longer than one thread that comes and goes.
 */
const memoryState = ({ pressure, memory }: Check): State => {
  if (pressure !== undefined) return pressure >= 2 ? 'bad' : 'good';
  if (!memory) return 'between';
  const left = 1 - memory.used / memory.total;
  return left < 0.1 ? 'bad' : left >= 0.15 ? 'good' : 'between';
};

/**
 * A project with its packages and what it builds takes 2 to 3 GB, so 10 GB are
 * soon gone. Small disks count in percent. The end is half as much again, more
 * than one such project that is deleted and installed again.
 */
const diskState = ({ disk }: Check): State => {
  if (!disk) return 'between';
  const begins = Math.min(10 * GB, disk.total * 0.05);
  return disk.free < begins
    ? 'bad'
    : disk.free >= begins * 1.5
      ? 'good'
      : 'between';
};

/** Turns on after so many bad checks in a row, and off after so many good ones. */
const turning = (bad: number, good: number) => {
  let on = false;
  let last: State = 'between';
  let times = 0;
  return (state: State) => {
    times = state === last ? times + 1 : 1;
    last = state;
    if (state === 'bad' && times >= bad) on = true;
    if (state === 'good' && times >= good) on = false;
    return on;
  };
};

/** Takes a check each minute. A short peak of memory says nothing. */
export function createJudge() {
  const memory = turning(2, 3);
  const disk = turning(1, 3);
  return (check: Check): Short => [
    ...(memory(memoryState(check)) ? (['memory'] as const) : []),
    ...(disk(diskState(check)) ? (['disk'] as const) : []),
  ];
}
