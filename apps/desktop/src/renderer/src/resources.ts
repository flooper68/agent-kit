import type { AgentKind, Machine, Resources, Use } from '@agent-kit/protocol';

// Numbers of a machine, the way the page Overview shows them.

const [MB, GB] = [1024 ** 2, 1024 ** 3];

/** `600 MB`, `1.4 GB`, `64 GB` */
export function memoryText(bytes: number) {
  const gb = bytes / GB;
  if (gb >= 19.95) return `${Math.round(gb)} GB`;
  if (gb >= 0.995) return `${gb.toFixed(1)} GB`;
  return `${Math.round(bytes / MB / 10) * 10} MB`;
}
/** All the memory of a machine: `16 GB`, `15.5 GB`. */
export const totalText = (bytes: number) =>
  memoryText(bytes).replace('.0 ', ' ');
/** Before `of 16 GB`, which has the unit. */
export const amountText = (bytes: number) =>
  memoryText(bytes).replace(/ GB$/, '');
/** Disks are sold in thousands: `212 GB`, `1.4 TB`. */
export function diskText(bytes: number) {
  const gb = bytes / 1e9;
  if (gb >= 999.5) return `${(gb / 1000).toFixed(1)} TB`;
  return `${gb >= 9.95 ? Math.round(gb) : Number(gb.toFixed(1))} GB`;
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
/** `Memory is short`, as the machine's service says it. Null when all is well. */
export const shortText = (short: Machine['short']) =>
  !short?.length
    ? null
    : short.length > 1
      ? 'Memory and disk short'
      : `${short[0] === 'memory' ? 'Memory' : 'Disk'} is short`;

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
 * one that is not busy or short of something, and only when there is a choice.
 */
export function mostRoom(
  machines: { id: string; known: Known | undefined; short?: boolean }[],
  now: number
) {
  if (machines.length < 2) return null;
  const left = ({ known, short }: (typeof machines)[number]) => {
    const { processor = 100, memory } = known?.report ?? {};
    return short || !memory || processor >= 80 || now - known!.at! > SILENT_MS
      ? 0
      : memory.total - memory.used;
  };
  const [best] = [...machines].sort((a, b) => left(b) - left(a));
  return left(best!) > 0 ? best!.id : null;
}

// --- whose numbers these are

/** Missing where nothing is known. */
export const sumOf = (uses: (Use | undefined)[]): Use => {
  const sum = (part: keyof Use) => {
    const known = uses.flatMap((use) => use?.[part] ?? []);
    return known.length ? known.reduce((a, b) => a + b, 0) : undefined;
  };
  return { processor: sum('processor'), memory: sum('memory') };
};

/** A thread with an open program. */
export interface Open {
  id: string;
  agent: AgentKind;
  works: boolean;
}

/**
 * The parts of a machine, which add up to what is in use there. Null when its
 * service only knows the numbers of the whole machine.
 */
export function partsOf(
  { processor, memory, threads, codex }: Resources,
  open: Open[]
) {
  if (!threads) return null;
  const inCodex = open.filter((t) => t.agent === 'codex');
  // One alone uses all of it.
  const shared = inCodex.length > 1;
  const numbersOf = ({ id, agent }: Pick<Open, 'id' | 'agent'>) =>
    agent !== 'codex' ? threads[id] : shared ? undefined : codex;
  const codexWorks = inCodex.some((t) => t.works);
  const others = open.filter((t) => !shared || t.agent !== 'codex');
  const working = (agent: AgentKind) =>
    agent === 'codex' && shared
      ? codexWorks
        ? codex
        : undefined
      : sumOf(
          others.filter((t) => t.works && t.agent === agent).map(numbersOf)
        );
  const idle = others.filter((t) => !t.works);
  const idleUse = sumOf(idle.map(numbersOf));
  const kinds = (['claude', 'codex', 'antigravity', 'fake'] as const).map(
    (agent) => [agent, working(agent) ?? {}] as const
  );
  const resting = shared && !codexWorks ? codex : undefined;
  const known = sumOf([...kinds.map(([, use]) => use), idleUse, resting]);
  const left = (all: number | undefined, part: number | undefined) =>
    all === undefined ? undefined : Math.max(0, all - (part ?? 0));
  return {
    numbersOf,
    codex: shared
      ? { use: codex, count: inCodex.length, works: codexWorks }
      : null,
    /** Without those of a shared Codex. */
    idle: idle.map((t) => t.id),
    idleUse,
    kinds,
    /** Everything that holds memory without a turn. */
    quiet: sumOf([idleUse, resting]),
    others: {
      processor: left(processor, known.processor),
      memory: left(memory?.used, known.memory),
    } as Use,
  };
}
export type Parts = NonNullable<ReturnType<typeof partsOf>>;
