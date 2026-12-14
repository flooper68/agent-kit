import { useState, type ReactNode } from 'react';
import type { AgentKind, UsageRow } from '@agent-kit/protocol';
import { cn } from '@agent-kit/ui';
import { AgentIcon } from './AgentIcon.tsx';
import { Button, Segments } from './ui.tsx';
import { colorOf, Square } from './UsageChart.tsx';
import {
  dollars,
  inUnit,
  longDay,
  modelsOf,
  share,
  short,
  sumOf,
  typesOf,
  type Column,
  type History,
  type Unit,
} from './usage.ts';
import { agentName, clock, count, listOf } from './words.ts';

// The numbers of the Usage page in words and tables.

const TYPES = [
  { key: 'input', name: 'Input' },
  { key: 'cached', name: 'Cache read' },
  { key: 'written', name: 'Cache write' },
  { key: 'output', name: 'Output' },
] as const;
const DAYS = 14;

const grey = (i: number) => `hsl(var(--part-${i + 1}))`;
const exact = (n: number) => `${n.toLocaleString('en-US')} tokens`;

/** The total, and each provider. Pressing one shows only that. */
export function UsageTotal({
  unit,
  title,
  rows,
  kinds,
  histories,
  chosen,
  priced,
  missing,
  noteOf,
  onChoose,
  onProviders,
}: {
  unit: Unit;
  title: string;
  rows: UsageRow[];
  /** All that some machine knows. */
  kinds: AgentKind[];
  histories: Map<AgentKind, History>;
  chosen: AgentKind | null;
  /** There is a list of prices. */
  priced: boolean;
  /** What the total does not have. */
  missing: string | null;
  noteOf: (kind: AgentKind) => string | null;
  onChoose: (kind: AgentKind | null) => void;
  onProviders: () => void;
}) {
  const all = sumOf(rows);
  const sessions = kinds.reduce(
    (sum, kind) => sum + histories.get(kind)!.sessions,
    0
  );
  return (
    <div>
      <p className="text-muted-foreground">{title}</p>
      <p
        className="text-[40px] font-semibold leading-[46px] tracking-[-0.025em]"
        data-tip={unit === 'tokens' ? exact(all.tokens) : undefined}
      >
        {inUnit(unit, all[unit])}
      </p>
      <div className="mt-0.5 text-xs text-muted-foreground">
        {unit === 'tokens' ? (
          <p>tokens in {count(sessions, 'session')}</p>
        ) : (
          <>
            <p>{count(sessions, 'session')}</p>
            <p>Estimate at API prices, not your bill</p>
          </>
        )}
        {missing && <p className="mt-1 text-foreground">{missing}</p>}
      </div>
      <div className="use-providers">
        {kinds.map((kind) => {
          const history = histories.get(kind)!;
          const name = agentName(kind);
          if (history.off || history.never)
            return (
              <div key={kind} className="use-provider">
                <span className="flex items-center gap-2">
                  <Square />
                  <AgentIcon kind={kind} size={15} />
                  <span className="flex-1 font-medium">{name}</span>
                  <span
                    className={
                      history.off
                        ? 'text-muted-foreground'
                        : 'text-warning-text'
                    }
                  >
                    {history.off ? 'Not counted' : 'Not read'}
                  </span>
                </span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {history.off ? (
                    <>
                      Its usage is off.{' '}
                      <button
                        type="button"
                        className="text-link"
                        onClick={onProviders}
                      >
                        Open Providers
                      </button>
                    </>
                  ) : (
                    'Its history could not be read'
                  )}
                </span>
              </div>
            );
          const sum = sumOf(rows.filter((r) => r.kind === kind));
          const note = noteOf(kind);
          return (
            <button
              key={kind}
              type="button"
              className="use-provider"
              aria-pressed={chosen === kind}
              data-tip={
                chosen === kind ? 'Show all providers' : `Show only ${name}`
              }
              onClick={() => onChoose(chosen === kind ? null : kind)}
            >
              <span className="flex items-center gap-2">
                <Square kind={kind} />
                <AgentIcon kind={kind} size={15} />
                <span className="flex-1 font-medium">{name}</span>
                <span className="font-medium tabular-nums">
                  {inUnit(unit, sum[unit])}
                </span>
              </span>
              <Share part={sum[unit]} all={all[unit]} kind={kind} />
              <span className="flex gap-1.5 text-xs tabular-nums text-muted-foreground">
                <span className="flex-1">
                  {share(sum[unit], all[unit])} ·{' '}
                  {count(history.sessions, 'session')}
                </span>
                <span>
                  {unit === 'cost'
                    ? `${short(sum.tokens)} tokens`
                    : priced && dollars(sum.cost)}
                </span>
              </span>
              {note && (
                <span className="mt-[3px] block text-xs text-muted-foreground">
                  {note}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const Share = ({
  part,
  all,
  kind,
}: {
  part: number;
  all: number;
  kind: AgentKind;
}) => (
  <span className="use-share">
    <i
      style={{
        width: `${all ? (part / all) * 100 : 0}%`,
        background: colorOf(kind),
      }}
    />
  </span>
);

const Line = ({ name, value }: { name: string; value: ReactNode }) => (
  <div className="use-fact">
    <span className="flex-1">{name}</span>
    <span className="tabular-nums">{value}</span>
  </div>
);

interface Part {
  name: string;
  /** Null when no program says it. */
  value: number | null;
  color?: string;
}
function Parts({ unit, parts }: { unit: Unit; parts: Part[] }) {
  const all = parts.reduce((sum, p) => sum + (p.value ?? 0), 0);
  const style = ({ color }: Part) => (color ? { background: color } : {});
  return (
    <>
      <div
        className="use-parts"
        role="img"
        aria-label={parts
          .map(
            (p) =>
              `${p.name} ${p.value === null ? 'not known' : share(p.value, all)}`
          )
          .join(', ')}
      >
        {parts.map(
          (part) =>
            Boolean(part.value) && (
              <i
                key={part.name}
                data-unknown={!part.color || undefined}
                style={{
                  flex: `${(part.value! / all) * 1000} 1 0`,
                  ...style(part),
                }}
              />
            )
        )}
      </div>
      {parts.map((part) => (
        <div key={part.name} className="use-fact">
          <i
            className="use-square"
            data-unknown={!part.color || undefined}
            style={style(part)}
          />
          <span className="flex-1 truncate">{part.name}</span>
          {part.value === null ? (
            <span className="text-muted-foreground">Not known</span>
          ) : (
            <>
              <span className="tabular-nums">{inUnit(unit, part.value)}</span>
              <span className="w-10 text-right tabular-nums text-muted-foreground">
                {share(part.value, all)}
              </span>
            </>
          )}
        </div>
      ))}
    </>
  );
}

const Note = ({ children }: { children: ReactNode }) => (
  <p className="mt-1.5 text-xs text-muted-foreground">{children}</p>
);

export function UsageBlocks({
  unit,
  rows,
  priced,
}: {
  unit: Unit;
  rows: UsageRow[];
  priced: boolean;
}) {
  const tokens = typesOf(rows, 'tokens');
  const types = typesOf(rows, unit);
  const kinds = [...new Set(rows.map((r) => r.kind))];
  const writing = kinds.filter((kind) =>
    rows.some((r) => r.kind === kind && r.written !== null)
  );
  const silent = kinds.filter((kind) =>
    rows.every((r) => r.kind !== kind || r.speed === 'unknown')
  );
  const of = (speed: UsageRow['speed']) => {
    const found = rows.filter((r) => r.speed === speed);
    return sumOf(found)[unit];
  };
  const names = (kinds: AgentKind[]) => listOf(kinds.map(agentName));
  const what = unit === 'tokens' ? 'Tokens' : 'Cost';
  return (
    <div className="use-blocks">
      <section>
        <h3>Totals</h3>
        <Line name="Tokens in all" value={short(sumOf(rows).tokens)} />
        <Line name="Input from the cache" value={short(tokens.cached)} />
        <Line
          name="Input not from the cache"
          value={short(tokens.input + tokens.written)}
        />
        <Line name="Output" value={short(tokens.output)} />
        {priced && (
          <Line
            name="Saved by the cache"
            value={`about ${dollars(rows.reduce((sum, r) => sum + (r.cost?.saved ?? 0), 0))}`}
          />
        )}
      </section>
      <section>
        <h3>{what} by type</h3>
        <Parts
          unit={unit}
          parts={TYPES.map(({ key, name }, i) => ({
            name,
            value: key === 'written' && !writing.length ? null : types[key],
            color: grey(i),
          }))}
        />
        {writing.length > 0 && writing.length < kinds.length && (
          <Note>
            Only {names(writing)} {writing.length > 1 ? 'say' : 'says'} what it
            wrote to the cache.
          </Note>
        )}
      </section>
      <section>
        <h3>{what} by speed</h3>
        <Parts
          unit={unit}
          parts={[
            { name: 'Standard', value: of('standard'), color: grey(1) },
            { name: 'Fast', value: of('fast'), color: grey(0) },
            { name: 'Not known', value: of('unknown') },
          ].filter((part) => part.value)}
        />
        {silent.length > 0 && (
          <Note>
            {names(silent)}{' '}
            {silent.length > 1
              ? 'do not say their speed.'
              : 'does not say its speed.'}
          </Note>
        )}
      </section>
    </div>
  );
}

const BY = [{ key: 'model', text: 'Model' }];

/** The same numbers by model, or by day without a pointer on the chart. */
export function UsageTable({
  unit,
  rows,
  columns,
  kinds,
  hourly,
  priced,
}: {
  unit: Unit;
  rows: UsageRow[];
  columns: Column[];
  kinds: AgentKind[];
  hourly: boolean;
  priced: boolean;
}) {
  const [by, setBy] = useState('model');
  const [shown, setShown] = useState(DAYS);
  const all = sumOf(rows)[unit];
  const none = <span className="text-muted-foreground">–</span>;
  const day = by === 'day';
  const word = hourly ? 'hour' : 'day';
  const parts = columns.map((column, part) => ({ ...column, part }));
  return (
    <section className="mt-7">
      <div className="mb-3 flex items-center">
        <h3 className="flex-1 font-medium">
          {unit === 'tokens' ? 'Tokens' : 'Cost'} by {day ? word : 'model'}
        </h3>
        <Segments
          label="Table"
          options={[...BY, { key: 'day', text: hourly ? 'Hour' : 'Day' }]}
          value={by}
          onChange={setBy}
        />
      </div>
      <table className="use-table">
        {day ? (
          <>
            <thead>
              <tr>
                <th>{hourly ? 'Hour' : 'Day'}</th>
                {kinds.map((kind) => (
                  <th key={kind}>
                    <span className="inline-flex items-center gap-1.5">
                      <Square kind={kind} />
                      {agentName(kind)}
                    </span>
                  </th>
                ))}
                <th>Tokens</th>
                <th>Share</th>
                {priced && <th>Cost</th>}
              </tr>
            </thead>
            <tbody>
              {parts
                .reverse()
                .slice(0, shown)
                .map(({ at, part, values }, i) => {
                  const here = rows.filter((r) => r.part === part);
                  const sum = sumOf(here);
                  return (
                    <tr key={at}>
                      <td>
                        {hourly
                          ? `${longDay(at)}, ${clock(at)}`
                          : i
                            ? longDay(at)
                            : 'Today'}
                      </td>
                      {kinds.map((kind) => {
                        const value = values.get(kind);
                        return (
                          <td key={kind}>
                            {value ? (
                              inUnit(unit, value)
                            ) : value === null ? (
                              <span className="text-muted-foreground">
                                Not known
                              </span>
                            ) : (
                              none
                            )}
                          </td>
                        );
                      })}
                      <td data-tip={exact(sum.tokens)}>
                        {sum.tokens ? short(sum.tokens) : none}
                      </td>
                      <td>{sum.tokens ? share(sum[unit], all) : none}</td>
                      {priced && (
                        <td className="font-medium">
                          {sum.tokens ? dollars(sum.cost) : none}
                        </td>
                      )}
                    </tr>
                  );
                })}
            </tbody>
          </>
        ) : (
          <>
            <thead>
              <tr>
                <th>Model</th>
                <th>Share</th>
                <th>Tokens</th>
                {priced && <th>Cost</th>}
              </tr>
            </thead>
            <tbody>
              {modelsOf(rows, unit).map((model) => {
                const { kind, name, tokens } = model;
                return (
                  <tr key={`${kind}/${name}`}>
                    <td>
                      <span className="flex min-w-0 items-center gap-2">
                        <AgentIcon kind={kind} />
                        <span className="truncate">{name}</span>
                        <span className="text-xs text-muted-foreground">
                          {agentName(kind)}
                        </span>
                      </span>
                    </td>
                    <td>
                      {unit === 'cost' && !model.priced ? (
                        none
                      ) : (
                        <span className="use-model-share">
                          <Share part={model[unit]} all={all} kind={kind} />
                          <span className="w-10">
                            {share(model[unit], all)}
                          </span>
                        </span>
                      )}
                    </td>
                    <td data-tip={exact(tokens)}>{short(tokens)}</td>
                    {priced && (
                      <td className={cn(model.priced && 'font-medium')}>
                        {model.priced ? (
                          dollars(model.cost)
                        ) : (
                          <span className="text-muted-foreground">
                            No price
                          </span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </>
        )}
      </table>
      {day && shown < parts.length && (
        <Button
          small
          kind="quiet"
          className="-ml-2.5 mt-2"
          onClick={() => setShown(shown + DAYS)}
        >
          Show {Math.min(DAYS, parts.length - shown)} more {word}s
        </Button>
      )}
    </section>
  );
}
