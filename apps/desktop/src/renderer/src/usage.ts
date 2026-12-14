import type {
  AgentKind,
  UsageHistory,
  UsageReport,
  UsageRow,
} from '@agent-kit/protocol';

// What the Usage page counts: parts of time, totals of several machines, and
// how the numbers are written.

export const KINDS: AgentKind[] = ['claude', 'codex', 'antigravity'];
export type Range = 1 | 7 | 30 | 90;
export const RANGES: Range[] = [1, 7, 30, 90];
export type Unit = 'cost' | 'tokens';

const HOUR = 3_600_000;

/**
 * The beginning of every day or hour, and the end of the last. Days begin at
 * midnight on this computer, so one can have 23 or 25 hours.
 */
export function edgesOf(range: Range, now: number): number[] {
  if (range === 1) {
    const hour = new Date(now).setMinutes(0, 0, 0);
    return Array.from({ length: 25 }, (_, i) => hour + (i - 23) * HOUR);
  }
  const today = new Date(now);
  return Array.from({ length: range + 1 }, (_, i) =>
    new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - range + 1 + i
    ).getTime()
  );
}

/** A report, with the times it was asked for. */
export interface Report extends UsageReport {
  edges: number[];
  at: number;
}

export interface Tokens {
  input: number;
  cached: number;
  written: number;
  output: number;
}
const PARTS = ['input', 'cached', 'written', 'output'] as const;
export const tokensOf = (row: UsageRow) =>
  row.input + row.cached + (row.written ?? 0) + row.output;
export const costOf = ({ cost }: UsageRow) =>
  cost ? PARTS.reduce((all, part) => all + cost[part], 0) : 0;

/** Rows of some machines, in the columns that are shown now. */
export function rowsOf(reports: Report[], edges: number[]): UsageRow[] {
  const column = new Map(edges.slice(0, -1).map((at, i) => [at, i]));
  return reports.flatMap((report) =>
    report.rows.flatMap((row) => {
      // An older report of a machine that is away began on another day.
      const part = column.get(report.edges[row.part]!);
      return part === undefined ? [] : [{ ...row, part }];
    })
  );
}

export interface Sum {
  tokens: number;
  cost: number;
}
export const sumOf = (rows: UsageRow[]): Sum => ({
  tokens: rows.reduce((all, row) => all + tokensOf(row), 0),
  cost: rows.reduce((all, row) => all + costOf(row), 0),
});

/** One number of each kind of tokens, in tokens or dollars. */
export function typesOf(rows: UsageRow[], unit: Unit): Tokens {
  const all = { input: 0, cached: 0, written: 0, output: 0 };
  for (const row of rows)
    for (const part of PARTS)
      all[part] += (unit === 'tokens' ? row[part] : row.cost?.[part]) ?? 0;
  return all;
}

/** The same for every model of every provider, the highest first. */
export function modelsOf(rows: UsageRow[], unit: Unit) {
  const found = new Map<
    string,
    { kind: AgentKind; name: string; rows: UsageRow[] }
  >();
  for (const row of rows) {
    const name = modelTitle(row.model);
    const key = `${row.kind}/${name}`;
    const model = found.get(key) ?? { kind: row.kind, name, rows: [] };
    model.rows.push(row);
    found.set(key, model);
  }
  return [...found.values()]
    .map(({ kind, name, rows }) => ({
      kind,
      name,
      ...sumOf(rows),
      priced: rows.every((r) => r.cost),
    }))
    .sort((a, b) => b[unit] - a[unit] || b.tokens - a.tokens);
}

const FAMILIES = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/;
const OLD = /^claude-(\d+)(?:-(\d{1,2}))?-([a-z]+)(?:-\d{8})?$/;
/** `claude-opus-5-5` is `Opus 5.5`, `gpt-6.1-sol` is `GPT-6.1-Sol`. */
export function modelTitle(id: string) {
  const plain = id.replace(/\[.*\]$/, '').replace(/^.*\//, '');
  const upper = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
  const name = FAMILIES.exec(plain);
  if (name)
    return `${upper(name[1]!)} ${[name[2], name[3]].filter(Boolean).join('.')}`;
  const old = OLD.exec(plain);
  if (old)
    return `${upper(old[3]!)} ${[old[1], old[2]].filter(Boolean).join('.')}`;
  if (/^gpt-/i.test(plain))
    return `GPT-${plain.slice(4).split('-').map(upper).join('-')}`;
  if (/^gemini-/i.test(plain)) return plain.split('-').map(upper).join(' ');
  return plain || 'Unknown model';
}

// --- what is missing

/** What several machines know about one provider. */
export function historyOf(kind: AgentKind, reports: Report[]) {
  const all = reports.flatMap((r) =>
    r.histories.filter((h) => h.kind === kind)
  );
  const on = all.filter((h) => !h.off);
  const least = (times: (number | null | undefined)[]) => {
    const known = times.filter((t) => typeof t === 'number');
    return known.length ? Math.min(...known) : null;
  };
  return {
    /** Some machine knows this provider. */
    known: all.length > 0,
    off: all.length > 0 && !on.length,
    sessions: on.reduce((sum, h) => sum + h.sessions, 0),
    from: least(on.map((h) => h.from)),
    problem: least(on.map((h) => h.problem?.since)),
    never: on.length > 0 && on.every((h) => h.problem?.never),
  };
}
export type History = ReturnType<typeof historyOf>;

/** Everything after it is read on all of them. Null when all is read. */
export function readSince(histories: UsageHistory[]) {
  const reading = histories.flatMap((h) => h.reading ?? []);
  if (!reading.length) return null;
  return Math.max(...reading.map((r) => r.since ?? Infinity));
}

// --- the chart

export interface Column {
  at: number;
  /** Null when it is not known. */
  values: Map<AgentKind, number | null>;
}

/**
 * One column for each part of the time. Nothing in it is 0, but not before the
 * history of Claude begins, which deletes its old files, and not after the
 * last day that could be read.
 */
export function columnsOf(
  rows: UsageRow[],
  edges: number[],
  kinds: AgentKind[],
  histories: Map<AgentKind, History>,
  unit: Unit
): Column[] {
  const columns = edges.slice(0, -1).map((at, i): Column => {
    const end = edges[i + 1]!;
    return {
      at,
      values: new Map(
        kinds.map((kind) => {
          const { from, problem } = histories.get(kind)!;
          const unknown =
            (kind === 'claude' && from !== null && end <= from) ||
            (problem !== null && end > problem);
          return [kind, unknown ? null : 0];
        })
      ),
    };
  });
  for (const row of rows) {
    const values = columns[row.part]?.values;
    if (values?.has(row.kind))
      values.set(
        row.kind,
        (values.get(row.kind) ?? 0) +
          (unit === 'tokens' ? tokensOf(row) : costOf(row))
      );
  }
  return columns;
}

/** The distance between two lines of the scale: 1, 2, 2.5 or 5, at most six. */
export function stepOf(most: number) {
  if (most <= 0) return 1;
  const base = 10 ** Math.floor(Math.log10(most / 3));
  return [1, 2, 2.5, 5, 10]
    .map((x) => x * base)
    .find((step) => most / step <= 5.2)!;
}

export type Point = [x: number, y: number];
/** How the curve goes on from one point to the next: two handles and the end. */
export type Curve = [Point, Point, Point];

/**
 * A curve through every point that never leaves the range of two neighbours, so
 * it does not show a value that was not there (Fritsch and Carlson, 1980).
 */
export function curveOf(points: Point[]): Curve[] {
  const n = points.length;
  if (n < 2) return [];
  const width = points.slice(1).map((p, i) => p[0] - points[i]![0]);
  const slope = points
    .slice(1)
    .map((p, i) => (p[1] - points[i]![1]) / width[i]!);
  const tangent = points.map((_, i) => {
    if (i === 0) return slope[0]!;
    if (i === n - 1) return slope[n - 2]!;
    const [a, b] = [slope[i - 1]!, slope[i]!];
    return a * b <= 0 ? 0 : (a + b) / 2;
  });
  slope.forEach((s, i) => {
    if (!s) {
      tangent[i] = tangent[i + 1] = 0;
      return;
    }
    const [a, b] = [tangent[i]! / s, tangent[i + 1]! / s];
    const far = a * a + b * b;
    if (far <= 9) return;
    const back = 3 / Math.sqrt(far);
    tangent[i] = back * a * s;
    tangent[i + 1] = back * b * s;
  });
  return slope.map((_, i) => {
    const [from, to] = [points[i]!, points[i + 1]!];
    const third = width[i]! / 3;
    return [
      [from[0] + third, from[1] + tangent[i]! * third],
      [to[0] - third, to[1] - tangent[i + 1]! * third],
      to,
    ];
  });
}

// --- words

export const dollars = (x: number) =>
  x === 0
    ? '$0'
    : x < 0.01
      ? '<$0.01'
      : x < 99.995
        ? `$${x.toFixed(2)}`
        : `$${Math.round(x).toLocaleString('en-US')}`;

/** `640`, `12K`, `4.2M`, `45M`, `1.11B` */
export const short = (x: number) =>
  x < 1000
    ? String(Math.round(x))
    : x < 999_500
      ? `${Math.round(x / 1e3)}K`
      : x < 9_950_000
        ? `${(x / 1e6).toFixed(1)}M`
        : x < 999_500_000
          ? `${Math.round(x / 1e6)}M`
          : `${(x / 1e9).toFixed(2)}B`;

export const inUnit = (unit: Unit, x: number) =>
  unit === 'tokens' ? short(x) : dollars(x);

/** On the scale, where 2.5 and 12.5 must not be rounded. */
export function onScale(unit: Unit, x: number) {
  if (x === 0) return '0';
  if (unit === 'cost') {
    const digits = Number.isInteger(x) ? 0 : x < 0.1 ? 3 : 2;
    return `$${x.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  }
  const [by, letter] =
    x >= 1e9
      ? [1e9, 'B']
      : x >= 1e6
        ? [1e6, 'M']
        : x >= 1e3
          ? [1e3, 'K']
          : [1, ''];
  return `${Number((x / by).toPrecision(4))}${letter}`;
}

export const share = (part: number, all: number) => {
  const percent = all ? (part / all) * 100 : 0;
  return percent > 0 && percent < 1 ? '<1%' : `${Math.round(percent)}%`;
};

const word = (at: number, options: Intl.DateTimeFormatOptions) =>
  new Date(at).toLocaleDateString('en-US', options);
/** `14 Nov` */
export const shortDay = (at: number) =>
  `${new Date(at).getDate()} ${word(at, { month: 'short' })}`;
/** `Wed 2 Dec` */
export const longDay = (at: number) =>
  `${word(at, { weekday: 'short' })} ${shortDay(at)}`;
/** `14 December` */
export const longDate = (at: number) =>
  `${new Date(at).getDate()} ${word(at, { month: 'long' })}`;
