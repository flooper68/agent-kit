import { useState } from 'react';
import type { AgentKind } from '@agent-kit/protocol';
import { ChartColumn, ChartSpline } from 'lucide-react';
import { Segments } from './ui.tsx';
import {
  curveOf,
  inUnit,
  KINDS,
  longDay,
  onScale,
  shortDay,
  stepOf,
  type Column,
  type Point,
  type Unit,
} from './usage.ts';
import { agentName, clock } from './words.ts';

// Tokens or cost over time, as bars on each other or as curves beside each other.

export const colorOf = (kind: AgentKind) =>
  `var(--use-${kind === 'fake' ? 'codex' : kind})`;
export const Square = ({ kind }: { kind?: AgentKind }) => (
  <i
    className="use-square"
    style={{ background: kind ? colorOf(kind) : 'hsl(var(--border))' }}
  />
);

const SHAPES = [
  {
    key: 'bars',
    name: 'Bars',
    text: <ChartColumn size={15} strokeWidth={1.75} />,
  },
  {
    key: 'curves',
    name: 'Curves',
    text: <ChartSpline size={15} strokeWidth={1.75} />,
  },
];

interface Props {
  unit: Unit;
  columns: Column[];
  kinds: AgentKind[];
  hourly: boolean;
  shape: string;
  onShape: (shape: string) => void;
  /** Before this column not everything is read. */
  readFrom: number;
  /** The column where the history of Claude begins. */
  since: { column: number; text: string[] } | null;
}

const totalOf = ({ values }: Column) =>
  [...values.values()].reduce<number>((all, v) => all + (v ?? 0), 0);
const round = (x: number) => Number(x.toFixed(2));

/** Which columns have their day written below them. */
function labelsOf(
  columns: Column[],
  hourly: boolean,
  x: (i: number) => number
) {
  const n = columns.length;
  const labels: { x: number; text: string; end?: boolean }[] = [];
  columns.forEach(({ at }, i) => {
    const day = new Date(at);
    if (hourly) {
      if (day.getHours() === 0) labels.push({ x: x(i), text: longDay(at) });
      else if (day.getHours() % 4 === 0)
        labels.push({ x: x(i), text: clock(at) });
    } else if (n <= 7)
      labels.push({ x: x(i), text: i === n - 1 ? 'Today' : longDay(at) });
    else if (
      n - i > 3 &&
      (n > 31 ? [1, 15].includes(day.getDate()) : day.getDay() === 1)
    )
      labels.push({ x: x(i), text: shortDay(at) });
  });
  if (!hourly && n > 7) labels.push({ x: 100, text: 'Today', end: true });
  return labels;
}

/** One line for each provider. Where a value is not known there is none. */
function Curves({
  columns,
  kinds,
  top,
  readFrom,
  hover,
  x,
}: Pick<Props, 'columns' | 'kinds' | 'readFrom'> & {
  top: number;
  hover: number | null;
  x: (i: number) => number;
}) {
  const runs = kinds.flatMap((kind) => {
    const runs: { kind: AgentKind; points: Point[]; first: number }[] = [];
    let open = false;
    columns.forEach(({ values }, i) => {
      const value = values.get(kind);
      if (value === null || value === undefined) {
        open = false;
        return;
      }
      if (!open) runs.push({ kind, points: [], first: i });
      open = true;
      runs.at(-1)!.points.push([x(i), 100 - (value / top) * 100]);
    });
    return runs;
  });
  const path = (parts: Point[]) =>
    `C${parts.map((p) => `${round(p[0])} ${round(p[1])}`).join(' ')}`;
  const dots: { kind: AgentKind; at: Point; open?: boolean }[] = [];
  const fills: JSX.Element[] = [];
  const lines: JSX.Element[] = [];
  for (const { kind, points, first } of runs) {
    const [start, end] = [points[0]!, points.at(-1)!];
    if (first > 0 && points.length > 1) dots.push({ kind, at: start });
    dots.push({
      kind,
      at: end,
      open: first + points.length === columns.length,
    });
    const curve = curveOf(points);
    if (!curve.length) continue;
    const key = `${kind}-${first}`;
    const begin = (p: Point) => `M${round(p[0])} ${round(p[1])}`;
    fills.push(
      <path
        key={key}
        d={`M${round(start[0])} 100L${round(start[0])} ${round(start[1])}${curve.map(path).join('')}L${round(end[0])} 100Z`}
        style={{ fill: colorOf(kind) }}
      />
    );
    // Dashed is what is not complete: to the day that is not over, and days of
    // which not everything is read.
    const dashed = (i: number) =>
      first + i + 1 === columns.length - 1 || first + i < readFrom;
    for (let i = 0; i < curve.length; ) {
      const is = dashed(i);
      let d = begin(points[i]!);
      const from = i;
      while (i < curve.length && dashed(i) === is) d += path(curve[i++]!);
      lines.push(
        <path
          key={`${key}-${from}`}
          d={d}
          data-dashed={is || undefined}
          style={{ stroke: colorOf(kind) }}
        />
      );
    }
  }
  const marked = hover === null ? null : columns[hover]!;
  return (
    <>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        <g className="fills">{fills}</g>
        <g className="lines">{lines}</g>
      </svg>
      {dots.map(({ kind, at, open }) => (
        <i
          key={`${kind}-${at[0]}`}
          className="use-dot"
          data-open={open || undefined}
          style={{ left: `${at[0]}%`, top: `${at[1]}%`, color: colorOf(kind) }}
        />
      ))}
      {marked && <i className="use-cross" style={{ left: `${x(hover!)}%` }} />}
      {marked &&
        kinds.map((kind) => {
          const value = marked.values.get(kind);
          return (
            typeof value === 'number' && (
              <i
                key={kind}
                className="use-dot"
                style={{
                  left: `${x(hover!)}%`,
                  top: `${100 - (value / top) * 100}%`,
                  color: colorOf(kind),
                }}
              />
            )
          );
        })}
    </>
  );
}

export function UsageChart({
  unit,
  columns,
  kinds,
  hourly,
  shape,
  onShape,
  readFrom,
  since,
}: Props) {
  const [hover, setHover] = useState<number | null>(null);
  const curves = shape === 'curves';
  const n = columns.length;
  const x = (i: number) => ((i + 0.5) / n) * 100;
  const heights = columns.map((column) =>
    curves
      ? Math.max(0, ...[...column.values.values()].map((v) => v ?? 0))
      : totalOf(column)
  );
  const most = Math.max(...heights);
  const step = stepOf(most);
  const lines = Math.max(1, Math.ceil((most * 1.04) / step));
  const top = lines * step;
  const highest = heights.indexOf(most);
  const title = `${unit === 'tokens' ? 'Tokens' : 'Cost'} per ${hourly ? 'hour' : 'day'}`;
  const nameOf = (i: number) => {
    const { at } = columns[i]!;
    return hourly ? `${longDay(at)}, ${clock(at)}` : longDay(at);
  };
  const move = (by: number) =>
    setHover((i) =>
      Math.min(n - 1, Math.max(0, (i ?? (by > 0 ? -1 : n)) + by))
    );
  const tip = hover !== null && columns[hover];
  return (
    <div className="relative min-w-0">
      <div className="mb-[26px] flex items-center gap-2">
        <h3 className="flex-1 font-medium">{title}</h3>
        {kinds.length > 1 &&
          kinds.map((kind) => (
            <span key={kind} className="ml-2 flex items-center gap-1.5 text-xs">
              <Square kind={kind} />
              {agentName(kind)}
            </span>
          ))}
        <Segments
          label="Chart"
          className="segments use-shapes"
          options={SHAPES}
          value={curves ? 'curves' : 'bars'}
          onChange={onShape}
        />
      </div>
      <div
        className="use-chart"
        role="group"
        aria-label={title}
        tabIndex={0}
        onKeyDown={(e) => {
          const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
          if (!by) return;
          e.preventDefault();
          move(by);
        }}
        onBlur={() => setHover(null)}
        onPointerLeave={() => setHover(null)}
      >
        {Array.from({ length: lines + 1 }, (_, i) => (
          <div
            key={i}
            className="use-line"
            data-base={i === 0 || undefined}
            style={{ bottom: `${(i / lines) * 100}%` }}
          >
            <span>{onScale(unit, Number((i * step).toPrecision(6)))}</span>
          </div>
        ))}
        {readFrom > 0 && (
          <div
            className="use-unread"
            style={{ width: `${(readFrom / n) * 100}%` }}
          >
            <span>
              Not all read yet
              {readFrom < n &&
                `, before ${hourly ? clock(columns[readFrom]!.at) : shortDay(columns[readFrom]!.at)}`}
            </span>
          </div>
        )}
        {since && (
          <div
            className="use-since"
            style={{ left: `${(since.column / n) * 100}%` }}
            data-right={since.column < n / 4 || undefined}
          >
            <span>
              {since.text.map((line) => (
                <span key={line} className="block">
                  {line}
                </span>
              ))}
            </span>
          </div>
        )}
        {curves && (
          <div className="use-curves">
            <Curves {...{ columns, kinds, top, readFrom, hover, x }} />
          </div>
        )}
        <ul
          className="use-columns"
          data-hover={(!curves && hover !== null) || undefined}
        >
          {columns.map((column, i) => (
            <li
              key={column.at}
              aria-label={`${nameOf(i)}: ${inUnit(unit, totalOf(column)).replace('<', 'under ')}`}
              data-on={(!curves && i === hover) || undefined}
              data-now={i === n - 1 || undefined}
              data-many={n > 40 || undefined}
              onPointerEnter={() => setHover(i)}
            >
              {!curves &&
                [...KINDS, 'fake' as const]
                  .filter((kind) => column.values.get(kind))
                  .reverse()
                  .map((kind) => (
                    <b
                      key={kind}
                      style={{
                        height: `${(column.values.get(kind)! / top) * 100}%`,
                        background: colorOf(kind),
                      }}
                    />
                  ))}
            </li>
          ))}
        </ul>
        {hover === null && most > 0 && (
          <span
            className="use-top"
            style={{
              left: `${Math.min(96, Math.max(4, x(highest)))}%`,
              bottom: `calc(${(most / top) * 100}% + ${curves ? 8 : 4}px)`,
            }}
          >
            {inUnit(unit, most)}
          </span>
        )}
        {tip && (
          <div
            className="use-tip"
            role="status"
            style={
              x(hover) > 60
                ? { right: `calc(${100 - x(hover)}% + 12px)` }
                : { left: `calc(${x(hover)}% + 12px)` }
            }
          >
            <p className="text-xs text-muted-foreground">{nameOf(hover)}</p>
            <p className="text-[17px] font-semibold leading-6">
              {inUnit(unit, totalOf(tip))}{' '}
              <span className="text-xs font-normal text-muted-foreground">
                in all
              </span>
            </p>
            {kinds.map((kind) => {
              const value = tip.values.get(kind);
              return (
                <div key={kind}>
                  <Square kind={kind} />
                  <b className={value === null ? 'text-muted-foreground' : ''}>
                    {typeof value === 'number'
                      ? inUnit(unit, value)
                      : 'Not known'}
                  </b>
                  <span className="text-muted-foreground">
                    {agentName(kind)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="use-days" aria-hidden>
        {labelsOf(columns, hourly, x).map(({ x, text, end }) => (
          <span key={x} data-end={end} style={{ left: `${x}%` }}>
            {text}
          </span>
        ))}
      </div>
    </div>
  );
}
