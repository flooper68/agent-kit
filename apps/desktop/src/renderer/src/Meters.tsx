import type { ReactNode } from 'react';
import { cn } from '@agent-kit/ui';
import {
  diskText,
  lineOf,
  memoryText,
  percentText,
  SILENT_MS,
  type Known,
} from './resources.ts';
import { count } from './words.ts';

// Processor, memory and disk of one machine.

/** The processor needs two measurements. After that it is not known. */
const SOON_MS = 10_000;
export const waits = (known: Known | undefined, now: number) =>
  !known?.report ||
  (known.report.processor === undefined && now - known.since < SOON_MS);

/** `share` is the filled part of the bar, in percent. */
function Meter({
  name,
  line,
  share,
  warn,
  children,
}: {
  name: string;
  line?: string;
  share?: number;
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
        {share !== undefined && <i style={{ width: `${share}%` }} />}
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
  now,
}: {
  known: Known | undefined;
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
          share={processor}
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
          share={memory && (memory.used / memory.total) * 100}
        >
          {memory ? (
            <>
              {memoryText(memory.used).replace(/ GB$/, '')}{' '}
              <Quiet>of {Math.round(memory.total / 1024 ** 3)} GB</Quiet>
            </>
          ) : (
            <NotKnown />
          )}
        </Meter>
        <Meter
          name="Disk"
          share={disk && ((disk.total - disk.free) / disk.total) * 100}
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
