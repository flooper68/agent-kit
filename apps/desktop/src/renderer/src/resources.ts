import type { Resources } from '@agent-kit/protocol';

// Numbers of a machine, the way the page Overview shows them.

const [MB, GB] = [1024 ** 2, 1024 ** 3];

/** `600 MB`, `1.4 GB`, `64 GB` */
export function memoryText(bytes: number) {
  const gb = bytes / GB;
  if (gb >= 19.95) return `${Math.round(gb)} GB`;
  if (gb >= 0.995) return `${gb.toFixed(1)} GB`;
  return `${Math.round(bytes / MB / 10) * 10} MB`;
}
/** Disks are sold in thousands: `212 GB`, `1.4 TB`. */
export function diskText(bytes: number) {
  const gb = bytes / 1e9;
  if (gb >= 999.5) return `${(gb / 1000).toFixed(1)} TB`;
  return gb >= 9.95 || gb < 0.05
    ? `${Math.round(gb)} GB`
    : `${gb.toFixed(1)} GB`;
}
export const percentText = (percent: number) =>
  percent > 0 && percent < 1 ? '<1%' : `${Math.round(percent)}%`;

/** One answer of a machine, for the thin lines. Both are percent. */
export interface Point {
  at: number;
  processor?: number;
  memory?: number;
}
/** What a machine said last. */
export interface Known {
  /** Its service does not know the question. */
  old?: boolean;
  /** When it was asked for the first time. */
  since: number;
  at?: number;
  report?: Resources;
  points: Point[];
}

/** How long the lines are. */
export const LINE_MS = 5 * 60_000;
/** Without an answer for so long, the numbers are not the ones of now. */
export const SILENT_MS = 15_000;

export const withAnswer = (
  known: Known | undefined,
  report: Resources,
  at: number
): Known => {
  const { processor, memory } = report;
  return {
    since: known?.since ?? at,
    at,
    report,
    points: [
      ...(known?.points ?? []).filter((p) => at - p.at <= LINE_MS),
      { at, processor, memory: memory && (memory.used / memory.total) * 100 },
    ],
  };
};

/** The line of one number, 52 by 14. The right end is now. */
export function lineOf(points: Point[], key: 'processor' | 'memory') {
  const end = points.at(-1)?.at ?? 0;
  let before = -Infinity;
  return points
    .flatMap((point) => {
      const value = point[key];
      if (value === undefined) return [];
      const x = 52 - ((end - point.at) / LINE_MS) * 52;
      // The page was not in sight for a while.
      const starts = point.at - before > SILENT_MS;
      before = point.at;
      return `${starts ? 'M' : 'L'}${x.toFixed(1)} ${(13.5 - value * 0.13).toFixed(1)}`;
    })
    .join('');
}

/**
 * The machine with the most memory left, as a hint for the next thread. Only
 * one that is not busy, and only when there is a choice.
 */
export function mostRoom(
  machines: { id: string; known: Known | undefined }[],
  now: number
) {
  if (machines.length < 2) return null;
  const left = ({ known }: { known: Known | undefined }) => {
    const { processor = 100, memory } = known?.report ?? {};
    return !memory || processor >= 80 || now - known!.at! > SILENT_MS
      ? 0
      : memory.total - memory.used;
  };
  const [best] = [...machines].sort((a, b) => left(b) - left(a));
  return left(best!) > 0 ? best!.id : null;
}
