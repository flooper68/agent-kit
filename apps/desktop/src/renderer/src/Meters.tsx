import type { ReactNode } from 'react';
import type { Machine } from '@agent-kit/protocol';
import { cn } from '@agent-kit/ui';
import {
  amountText,
  diskText,
  lineOf,
  totalText,
  percentText,
  SILENT_MS,
  type Known,
  type Parts,
} from './resources.ts';
import { colorOf } from './UsageChart.tsx';
import { count } from './words.ts';

// Processor, memory and disk of one machine.

/** The processor needs two measurements. After that it is not known. */
const SOON_MS = 10_000;
export const waits = (known: Known | undefined, now: number) =>
  !known?.report ||
  (known.report.processor === undefined && now - known.since < SOON_MS);

const GREY = 'hsl(var(--muted-foreground) / 0.75)';
const LIGHT = 'hsl(var(--muted-foreground) / 0.4)';
/** A piece of the bar, in percent. */
type Piece = { share: number; color: string };

/** Providers that work, idle threads, and all other programs. */
const piecesOf = (
  parts: Parts | null,
  part: 'processor' | 'memory',
  value: number,
  all: number
): Piece[] =>
  (parts
    ? [
        ...parts.kinds.map(
          ([kind, use]) => [use[part], colorOf(kind)] as const
        ),
        [parts.quiet[part], LIGHT] as const,
        [parts.others[part], GREY] as const,
      ]
    : [[value, GREY] as const]
  ).flatMap(([use, color]) => (use ? { share: (use / all) * 100, color } : []));

function Meter({
  name,
  line,
  pieces = [],
  warn,
  children,
}: {
  name: string;
  line?: string;
  pieces?: Piece[];
  warn?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt>
        {name}
        {line && (
          <svg
            width={52}
            height={14}
            viewBox="0 0 52 14"
            role="img"
            aria-label={`${name}, last 5 minutes`}
            className="ov-line"
          >
            <path d={line} />
          </svg>
        )}
      </dt>
      <dd className={cn(warn && 'text-warning-text')}>{children}</dd>
      <div className="ov-bar" aria-hidden>
        {pieces.map(({ share, color }, i) => (
          <i key={i} style={{ width: `${share}%`, background: color }} />
        ))}
      </div>
    </div>
  );
}

const Quiet = ({ children }: { children: ReactNode }) => (
  <span className="font-normal text-muted-foreground">{children}</span>
);
const NotKnown = () => <Quiet>Not known</Quiet>;
const Soon = () => (
  <span className="my-1 block h-3 w-[72px] rounded bg-muted" />
);

export function Meters({
  known,
  parts,
  short,
  now,
}: {
  known: Known | undefined;
  parts: Parts | null;
  short: Machine['short'];
  now: number;
}) {
  const { report, points = [], at = now } = known ?? {};
  if (!report)
    return (
      <dl className="ov-meters" role="status" aria-label="Measuring">
        {['Processor', 'Memory', 'Disk'].map((name) => (
          <Meter key={name} name={name}>
            <Soon />
          </Meter>
        ))}
      </dl>
    );
  const { processor, memory, disk } = report;
  const silent = now - at > SILENT_MS;
  return (
    <>
      <dl className="ov-meters" data-silent={silent || undefined}>
        <Meter
          name="Processor"
          line={lineOf(points, 'processor')}
          pieces={
            processor === undefined
              ? []
              : piecesOf(parts, 'processor', processor, 100)
          }
          warn={processor !== undefined && processor >= 90}
        >
          {processor !== undefined ? (
            percentText(processor)
          ) : waits(known, now) ? (
            <Soon />
          ) : (
            <NotKnown />
          )}
        </Meter>
        <Meter
          name="Memory"
          line={lineOf(points, 'memory')}
          warn={short?.includes('memory')}
          pieces={
            memory && piecesOf(parts, 'memory', memory.used, memory.total)
          }
        >
          {memory ? (
            <>
              {amountText(memory.used)}{' '}
              <Quiet>of {totalText(memory.total)}</Quiet>
            </>
          ) : (
            <NotKnown />
          )}
        </Meter>
        <Meter
          name="Disk"
          warn={short?.includes('disk')}
          pieces={
            disk && [
              {
                share: ((disk.total - disk.free) / disk.total) * 100,
                color: short?.includes('disk') ? 'hsl(var(--warning))' : GREY,
              },
            ]
          }
        >
          {disk ? (
            <>
              {diskText(disk.free)} <Quiet>free</Quiet>
            </>
          ) : (
            <NotKnown />
          )}
        </Meter>
      </dl>
      {silent && (
        <p className="px-2 pb-2 text-xs text-muted-foreground">
          Numbers from {count(Math.round((now - at) / 1000), 'second')} ago
        </p>
      )}
    </>
  );
}
