import type { ReactNode } from 'react';
import type { AgentKind } from '@agent-kit/protocol';
import { DropdownMenu } from '@agent-kit/ui';
import {
  Blocks,
  ChartNoAxesColumn,
  Check,
  CircleAlert,
  Info,
  Monitor,
  WifiOff,
  X,
} from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import { useStored } from './hooks.ts';
import { Button, IconButton, MenuItem, Pick, Segments, Spin } from './ui.tsx';
import {
  columnsOf,
  edgesOf,
  historyOf,
  inUnit,
  KINDS,
  longDate,
  modelTitle,
  readSince,
  rowsOf,
  shortDay,
  sumOf,
  type Range,
  type Report,
  type Unit,
} from './usage.ts';
import { UsageChart } from './UsageChart.tsx';
import { UsageBlocks, UsageTable, UsageTotal } from './UsageNumbers.tsx';
import type { MachineUsage } from './useUsage.ts';
import { agentName, count, dayAndTime, listOf } from './words.ts';

// Cost and tokens of a chosen time: what was used, of all that is known.

export const RANGE_NAMES: Record<Range, string> = {
  1: 'Past 24 hours',
  7: 'Past 7 days',
  30: 'Past 30 days',
  90: 'Past 90 days',
};
const TIMES = ([1, 7, 30, 90] as const).map((range) => ({
  key: String(range),
  text: range === 1 ? '24 h' : `${range} d`,
  name: RANGE_NAMES[range],
}));

export interface Filter {
  /** Null is all of them, also one that comes later. */
  machines: string[] | null;
  kind: AgentKind | null;
  range: Range;
}

const idOf = ({ client }: MachineUsage) => client.connection.id;
const reportsOf = (machines: MachineUsage[]) =>
  machines.flatMap(({ report, old }) => (report && !old ? [report] : []));
export const chosenOf = (machines: MachineUsage[], { machines: ids }: Filter) =>
  machines.filter((m) => !ids || ids.includes(idOf(m)));
const kindsOf = (reports: Report[]) =>
  [...KINDS, 'fake' as const].filter((kind) => historyOf(kind, reports).known);

/** `today at 14:20`, for "numbers from". */
const fromWhen = (at: number, now: number) =>
  dayAndTime(at, now).replace(/^on /, '');

/** Machines, providers and the time. They change every number of the page. */
export function UsageFilters({
  unit,
  machines,
  filter,
  now,
  onChange,
}: {
  unit: Unit;
  machines: MachineUsage[];
  filter: Filter;
  now: number;
  onChange: (filter: Filter) => void;
}) {
  const { kind, range } = filter;
  const edges = edgesOf(range, now);
  const usedOn = (machines: MachineUsage[]) =>
    inUnit(
      unit,
      sumOf(
        rowsOf(reportsOf(machines), edges).filter(
          (row) => !kind || row.kind === kind
        )
      )[unit]
    );
  const chosen = filter.machines && chosenOf(machines, filter);
  const which = !chosen
    ? 'All machines'
    : chosen.length === 1
      ? chosen[0]!.client.name
      : count(chosen.length, 'machine');
  const toggle = (id: string) => {
    const ids = chosen?.map(idOf) ?? [];
    const next = ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id];
    // None of them would be an empty page.
    onChange({ ...filter, machines: next.length ? next : null });
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenu.Trigger asChild>
          <Pick
            aria-label={`Machines: ${which}`}
            data-on={chosen ? '' : undefined}
          >
            <Monitor size={14} strokeWidth={1.75} />
            <span className="truncate">{which}</span>
          </Pick>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="start" className="w-[276px]">
          <MachineLine
            on={!chosen}
            amount={usedOn(machines)}
            onToggle={() => onChange({ ...filter, machines: null })}
          >
            All machines
          </MachineLine>
          <DropdownMenu.Separator />
          {machines.map((machine) => {
            const { client, report, old, away } = machine;
            return (
              <MachineLine
                key={idOf(machine)}
                on={chosen?.includes(machine) ?? false}
                disabled={old || !report}
                warn={old}
                amount={old || !report ? '' : usedOn([machine])}
                about={
                  old
                    ? 'Needs an update first'
                    : away
                      ? `Offline. ${report ? `Numbers from ${fromWhen(report.at, now)}` : 'Not known yet'}`
                      : client.local && 'This computer'
                }
                onToggle={() => toggle(idOf(machine))}
              >
                {client.name}
              </MachineLine>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenu.Trigger asChild>
          <Pick
            aria-label={`Providers: ${kind ? agentName(kind) : 'All providers'}`}
            data-on={kind ? '' : undefined}
          >
            {kind ? (
              <AgentIcon kind={kind} />
            ) : (
              <Blocks size={14} strokeWidth={1.75} />
            )}
            {kind ? agentName(kind) : 'All providers'}
          </Pick>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="start" className="w-[200px]">
          <MenuItem
            chosen={!kind}
            onSelect={() => onChange({ ...filter, kind: null })}
          >
            All providers
          </MenuItem>
          <DropdownMenu.Separator />
          {kindsOf(reportsOf(machines)).map((each) => (
            <MenuItem
              key={each}
              chosen={kind === each}
              onSelect={() => onChange({ ...filter, kind: each })}
            >
              <span className="flex items-center gap-2">
                <AgentIcon kind={each} size={15} />
                {agentName(each)}
              </span>
            </MenuItem>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu>
      <Segments
        label="Time"
        className="segments use-ranges"
        options={TIMES}
        value={String(range)}
        onChange={(key) => onChange({ ...filter, range: Number(key) as Range })}
      />
    </>
  );
}

const MachineLine = ({
  on,
  amount,
  about,
  warn,
  disabled,
  onToggle,
  children,
}: {
  on: boolean;
  amount: string;
  about?: string | false;
  warn?: boolean;
  disabled?: boolean;
  onToggle: () => void;
  children: ReactNode;
}) => (
  <DropdownMenu.CheckboxItem
    checked={on}
    disabled={disabled}
    onCheckedChange={onToggle}
  >
    <span className="mark" style={disabled ? { opacity: 0.4 } : undefined}>
      {on && <Check size={12} strokeWidth={3} />}
    </span>
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate">{children}</span>
      {about && (
        <span
          className={`text-xs ${warn ? 'text-warning-text' : 'text-muted-foreground'}`}
        >
          {about}
        </span>
      )}
    </span>
    <span className="tabular-nums text-muted-foreground">{amount}</span>
  </DropdownMenu.CheckboxItem>
);

/** A quiet line above the numbers about what they do not have. */
const Note = ({
  icon,
  warn,
  action,
  children,
}: {
  icon: ReactNode;
  warn?: boolean;
  action?: ReactNode;
  children: ReactNode;
}) => (
  <div
    role="status"
    className="mb-[18px] flex items-center gap-2.5 rounded-[10px] bg-muted/75 px-3 py-[9px]"
  >
    <span className={warn ? 'text-warning-text' : 'text-muted-foreground'}>
      {icon}
    </span>
    <div className="min-w-0 flex-1">{children}</div>
    {action}
  </div>
);
const icon = { size: 16, strokeWidth: 1.75 };

/** How far each machine is when it reads its history for the first time. */
function Reading({ machines }: { machines: MachineUsage[] }) {
  return (
    <div
      role="status"
      className="mb-[18px] flex gap-2.5 rounded-[10px] bg-muted/75 px-3.5 py-3"
    >
      <Spin size={15} />
      <div className="min-w-0 flex-1">
        <p>
          <span className="font-medium">Reading history</span>{' '}
          <span className="text-muted-foreground">
            The newest days come first. The numbers grow until all is read.
          </span>
        </p>
        <div className="use-scan">
          {machines.map(({ client, report }) => {
            const all = report!.histories.flatMap((h) => h.reading ?? []);
            const total = all.reduce((sum, r) => sum + r.total, 0);
            const done = all.reduce((sum, r) => sum + r.done, 0);
            const percent = !all.length ? 100 : total && (done / total) * 100;
            return [
              <span key="name" className="max-w-[200px] truncate">
                {client.name}
              </span>,
              <span
                key="bar"
                role="progressbar"
                aria-label={client.name}
                aria-valuenow={Math.round(percent)}
              >
                <i style={{ width: `${percent}%` }} />
              </span>,
              <span key="files" className="text-right tabular-nums">
                {!all.length
                  ? 'All read'
                  : total
                    ? `${done.toLocaleString('en-US')} of ${count(total, 'file').replace(/\d+/, (n) => Number(n).toLocaleString('en-US'))}`
                    : 'Looking for files'}
              </span>,
            ];
          })}
        </div>
      </div>
    </div>
  );
}

const away = ({ client, report, old }: MachineUsage, now: number) => {
  const { state, older, name } = client;
  const because = old
    ? 'needs an update and is not counted'
    : state === 'mismatch' && older === 'app'
      ? 'needs a newer version of this app'
      : state === 'refused'
        ? 'does not accept this app'
        : state === 'offline'
          ? 'is offline'
          : 'is not connected yet';
  return (
    <span key={client.connection.id}>
      <span className="font-medium">{name}</span> {because}
      {!old &&
        (report
          ? `, its numbers are from ${fromWhen(report.at, now)}`
          : ' and is not counted')}
      .{' '}
    </span>
  );
};

export function History({
  unit,
  machines: all,
  filter,
  now,
  busy,
  problem,
  onChange,
  onView,
  onRefresh,
  onSettings,
}: {
  unit: Unit;
  machines: MachineUsage[];
  filter: Filter;
  now: number;
  busy: boolean;
  problem: string | null;
  onChange: (filter: Filter) => void;
  onView: (view: 'tokens' | 'limits') => void;
  onRefresh: () => void;
  onSettings: (section: 'machines' | 'providers') => void;
}) {
  const [shape, setShape] = useStored('usage-shape', 'bars');
  const [told, setTold] = useStored('usage-claude-told', false);
  const { range } = filter;
  const machines = chosenOf(all, filter);
  const reports = reportsOf(machines);
  const lists = reports.flatMap((r) => r.pricesFrom ?? []);
  const priced = lists.length > 0;
  const pricesFrom = Math.min(...lists);
  const strips = (
    <>
      {problem && (
        <Note icon={<CircleAlert {...icon} />} warn>
          {problem}
        </Note>
      )}
      <Away machines={machines} now={now} onSettings={onSettings} />
    </>
  );

  if (!reports.length)
    return (
      <>
        {strips}
        {busy && (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Spin /> Asking your machines
          </p>
        )}
      </>
    );
  if (unit === 'cost' && !priced)
    return (
      <>
        {strips}
        <Empty
          title="No prices yet"
          about="The list of prices is not there yet, so the cost cannot be estimated. Tokens are counted without it."
          action="See tokens"
          onAction={() => onView('tokens')}
        />
      </>
    );

  const known = kindsOf(reports);
  const kinds = known.filter((kind) => !filter.kind || kind === filter.kind);
  const histories = new Map(
    known.map((kind) => [kind, historyOf(kind, reports)])
  );
  const counted = kinds.filter((kind) => {
    const { off, never } = histories.get(kind)!;
    return !off && !never;
  });
  const edges = edgesOf(range, now);
  const rows = rowsOf(reports, edges).filter((r) => kinds.includes(r.kind));
  const columns = columnsOf(rows, edges, counted, histories, unit);
  const read = machines.filter(
    ({ report, old, away }) => report && !old && !away
  );
  const unread = readSince(
    reports.flatMap((r) => r.histories).filter((h) => kinds.includes(h.kind))
  );
  const reading = unread !== null && read.some(({ report }) => report!.busy);

  // Claude deletes its old files, so its days begin later than the others.
  const from = histories.get('claude')?.from ?? null;
  const others = counted.filter((kind) => kind !== 'claude');
  const begins =
    unread === null && counted.includes('claude') && from !== null
      ? edges.findLastIndex((edge) => edge <= from)
      : 0;
  const since =
    begins > 0 && begins < columns.length
      ? {
          column: begins,
          text: [
            `Claude from ${shortDay(from!)}`,
            ...(others.length &&
            others.every((k) => (histories.get(k)!.from ?? 0) <= edges[0]!)
              ? [`All others from ${shortDay(edges[0]!)}`]
              : []),
          ],
        }
      : null;

  const troubled = read.flatMap(({ client, report }) =>
    report!.histories.flatMap(({ kind, problem }) =>
      problem && kinds.includes(kind) ? [{ client, kind, problem }] : []
    )
  );
  const unpriced = (kind?: AgentKind) => [
    ...new Set(
      rows
        .filter((r) => !r.cost && (!kind || r.kind === kind))
        .map((r) => modelTitle(r.model))
    ),
  ];
  const gaps = kinds.flatMap((kind) => {
    const { never, problem } = histories.get(kind)!;
    return never
      ? [`without ${agentName(kind)}`]
      : problem !== null
        ? [`${agentName(kind)} since ${shortDay(problem)}`]
        : [];
  });
  if (unit === 'cost' && unpriced().length)
    gaps.push(
      `${count(unpriced().length, 'model')} ${unpriced().length > 1 ? 'have' : 'has'} no price`
    );
  const noteOf = (kind: AgentKind) => {
    const { problem } = histories.get(kind)!;
    const off = machines.filter(
      ({ report, old }) =>
        !old && report?.histories.some((h) => h.kind === kind && h.off)
    );
    const free = unit === 'cost' ? unpriced(kind) : [];
    return (
      [
        kind === 'claude' && since && `Since ${shortDay(from!)}`,
        problem !== null && `Until ${shortDay(problem)}`,
        off.length > 0 && `Off on ${listOf(off.map((m) => m.client.name))}`,
        free.length > 0 &&
          (free.length > 1
            ? `${count(free.length, 'model')} have no price`
            : `${free[0]} has no price`),
      ]
        .filter(Boolean)
        .join(' · ') || null
    );
  };

  const nothing =
    !rows.length &&
    unread === null &&
    !troubled.length &&
    counted.length === kinds.length;
  const time = RANGE_NAMES[range];
  return (
    <div className={nothing ? 'flex min-h-full flex-col' : undefined}>
      {strips}
      {reading && <Reading machines={read} />}
      {troubled.map(({ client, kind, problem }) => (
        <Note
          key={`${client.connection.id}/${kind}`}
          icon={<CircleAlert {...icon} />}
          warn
          action={
            <Button small kind="second" disabled={busy} onClick={onRefresh}>
              Try again
            </Button>
          }
        >
          <span className="font-medium">
            {agentName(kind)} on {client.name}:
          </span>{' '}
          {problem.never
            ? 'its history could not be read. All other numbers are right.'
            : `its history could not be read since ${longDate(problem.since)}. Its format may have changed with an update.`}
        </Note>
      ))}
      {since && range === 90 && !told && (
        <Note
          icon={<Info {...icon} />}
          action={
            <IconButton
              icon={X}
              label="Do not show again"
              onClick={() => setTold(true)}
            />
          }
        >
          Claude keeps only about 30 days of history. From now on Agent Kit
          keeps the daily totals, so this fills up to 90 days.
        </Note>
      )}
      {nothing ? (
        <Empty
          title={`Nothing used in the ${time.toLowerCase()}`}
          about={`Work with ${listOf(KINDS.map(agentName)).replace(/ and ([^ ]*)$/, ' or $1')} on any of your machines shows here, also from a terminal or another app.`}
          action="See limits"
          onAction={() => onView('limits')}
        />
      ) : (
        <>
          <div className="use-top-part">
            <UsageTotal
              unit={unit}
              title={unread === null ? time : `${time}, so far`}
              rows={rows}
              kinds={kinds}
              histories={histories}
              chosen={filter.kind}
              priced={priced}
              missing={gaps.length ? `Not complete: ${gaps.join(', ')}` : null}
              noteOf={noteOf}
              onChoose={(kind) => onChange({ ...filter, kind })}
              onProviders={() => onSettings('providers')}
            />
            <UsageChart
              unit={unit}
              columns={columns}
              kinds={counted}
              hourly={range === 1}
              shape={shape}
              onShape={setShape}
              readFrom={
                unread === null
                  ? 0
                  : columns.filter(({ at }) => at < unread).length
              }
              since={since}
            />
          </div>
          <UsageBlocks unit={unit} rows={rows} priced={priced} />
          <UsageTable
            key={range}
            unit={unit}
            rows={rows}
            columns={columns}
            kinds={counted}
            hourly={range === 1}
            priced={priced}
          />
          <p className="mt-5 max-w-[720px] text-xs text-muted-foreground">
            Counts all your work with these programs on these machines, also in
            a terminal or another app. Not only threads of Agent Kit.
            {unit === 'cost' &&
              ` Prices from a public list of ${longDate(pricesFrom)}.`}
          </p>
        </>
      )}
    </div>
  );
}

function Away({
  machines,
  now,
  onSettings,
}: {
  machines: MachineUsage[];
  now: number;
  onSettings: (section: 'machines') => void;
}) {
  const missing = machines.filter((m) => m.old || m.away);
  return (
    missing.length > 0 && (
      <Note
        icon={<WifiOff {...icon} />}
        action={
          <Button small kind="second" onClick={() => onSettings('machines')}>
            Open Machines
          </Button>
        }
      >
        {missing.map((machine) => away(machine, now))}
      </Note>
    )
  );
}

const Empty = ({
  title,
  about,
  action,
  onAction,
}: {
  title: string;
  about: string;
  action: string;
  onAction: () => void;
}) => (
  <div className="flex min-h-[420px] flex-1 flex-col items-center justify-center gap-1.5 pb-12 text-center">
    <ChartNoAxesColumn
      size={28}
      strokeWidth={1.5}
      className="text-muted-foreground"
    />
    <h3 className="mt-2 text-[15px] font-semibold leading-[22px]">{title}</h3>
    <p className="max-w-[400px] text-muted-foreground [text-wrap:pretty]">
      {about}
    </p>
    <Button small kind="second" className="mt-3" onClick={onAction}>
      {action}
    </Button>
  </div>
);
