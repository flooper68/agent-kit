import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { cn, DropdownMenu } from '@agent-kit/ui';
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  CircleStop,
  Clock,
  OctagonX,
  Square,
  SquarePen,
  SquareTerminal,
  TriangleAlert,
} from 'lucide-react';
import type { Machine, Resources, Use } from '@agent-kit/protocol';
import { AgentIcon } from './AgentIcon.tsx';
import type { Client } from './client.ts';
import { Meters } from './Meters.tsx';
import { MachineIcon } from './places.tsx';
import {
  amountText,
  diskText,
  memoryText,
  totalText,
  partsOf,
  percentText,
  sumOf,
  type Known,
} from './resources.ts';
import { STATES } from './Sidebar.tsx';
import { useStop } from './ThreadMenu.tsx';
import { Button, IconButton, MenuItem, Spin } from './ui.tsx';
import { agentName, brief, count, dayAndTime } from './words.ts';
import { doing, type Entry } from './world.ts';
import { computer } from './computer.ts';

// One machine on the page Overview.

/** So many threads are shown, and the others after a click. */
const FEW = 7;
const CODEX = 'Codex';

/** In a turn, or with something in the background. */
const works = ({ thread }: Entry) =>
  thread.startedAt !== null || Boolean(thread.background);

const Agent = ({ entry, size }: { entry: Entry; size: number }) => (
  <span
    role="img"
    aria-label={agentName(entry.thread.agent)}
    data-tip={agentName(entry.thread.agent)}
    className="text-foreground/75"
  >
    <AgentIcon kind={entry.thread.agent} size={size} />
  </span>
);

/** The two columns of numbers. Empty where nothing is known. */
const Numbers = ({ use, hot }: { use: Use | undefined; hot?: boolean }) => (
  <>
    <span className="ov-number">
      {use?.processor !== undefined && percentText(use.processor)}
    </span>
    <span className={cn('ov-number', hot && 'font-medium text-warning-text')}>
      {use?.memory !== undefined && memoryText(use.memory)}
    </span>
  </>
);

/** What is short here, and for memory who uses the most. */
function Scarce({
  short,
  report,
  most,
}: {
  short: Machine['short'];
  report: Resources | undefined;
  most: { title: string; memory: number } | null | undefined;
}) {
  const { memory, disk } = report ?? {};
  return (
    <>
      {short?.map((what) => (
        <p key={what} className="ov-scarce">
          <TriangleAlert
            size={14}
            strokeWidth={2}
            className="mt-px shrink-0 text-warning-text"
          />
          {what === 'memory' ? (
            <span>
              Memory is short
              {memory &&
                `: ${amountText(memory.total - memory.used)} of ${totalText(memory.total)} left`}
              .
              {most && (
                <>
                  {' '}
                  {most.title ? (
                    <>
                      <b className="font-medium">{most.title}</b> uses
                    </>
                  ) : (
                    'Other programs use'
                  )}{' '}
                  the most,{' '}
                  <span className="whitespace-nowrap">
                    {memoryText(most.memory)}.
                  </span>
                </>
              )}
            </span>
          ) : (
            <span>
              Disk is short{disk && `: ${diskText(disk.free)} free`}. When it is
              full, threads fail and work can be lost.
            </span>
          )}
        </p>
      ))}
    </>
  );
}

/**
 * A thread in a turn, or one that waits for a person. Stop asks first: the
 * thread is not in sight here.
 */
function Working({
  entry,
  use,
  hot,
  failed,
  child,
  now,
  onOpen,
}: {
  entry: Entry;
  use: Use | undefined;
  /** It uses the most of a memory that is short. */
  hot: boolean;
  /** It goes on only when a person does something. */
  failed: boolean;
  /** Below the line of Codex, which has the mark and the numbers. */
  child: boolean;
  now: number;
  onOpen: (key: string) => void;
}) {
  const { title, status, startedAt, updatedAt, tasks } = entry.thread;
  const { busy, stop, stopAll, stopBehind } = useStop(entry);
  const ended = startedAt === null;
  const [state, setState] = useState<'asks' | 'stopping' | null>(null);
  const kept = useRef(false);
  // What was stopped is over, and another thing may go on.
  useEffect(() => setState(null), [ended]);
  const end = async (by: () => Promise<boolean>) => {
    setState('stopping');
    if (!(await by())) setState(null);
  };
  const question = ended
    ? 'Stop what runs in the background?'
    : 'Stop this turn?';
  if (state === 'asks')
    return (
      <li className="ov-ask" role="group" aria-label={question}>
        <Agent entry={entry} size={15} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{title}</span>
          <span className="text-xs text-muted-foreground">
            {question}{' '}
            {ended
              ? tasks?.map((task) => task.title).join(', ')
              : 'Programs that it started can go on.'}
          </span>
        </span>
        <Button
          small
          kind="quiet"
          autoFocus
          onClick={() => {
            kept.current = true;
            setState(null);
          }}
        >
          Keep
        </Button>
        <Button
          small
          kind="danger"
          onClick={() => void end(ended ? stopBehind : stop)}
        >
          Stop
        </Button>
      </li>
    );
  const button = (
    <IconButton
      icon={Square}
      size={11}
      label={
        ended
          ? `Stop what ${title} runs in the background`
          : `Stop the turn of ${title}`
      }
      data-tip={ended ? 'Stop what runs in the background' : 'Stop this turn'}
      className="[&_svg]:fill-current [&_svg]:opacity-70"
      autoFocus={kept.current}
      onClick={busy ? undefined : () => setState('asks')}
    />
  );
  const needs = status === 'needs_you';
  const time = brief(now - (needs || ended ? updatedAt : startedAt));
  return (
    <li className="ov-row" data-open data-child={child || undefined}>
      {!child && <Agent entry={entry} size={15} />}
      <button
        type="button"
        data-tip={title}
        data-tip-cut
        className="min-w-0 truncate text-left"
        onClick={() => onOpen(entry.key)}
      >
        {title}
      </button>
      {state === 'stopping' ? (
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <Spin size={12} />
          Stopping
        </span>
      ) : needs ? (
        <span className="flex items-center gap-1 whitespace-nowrap text-xs font-medium text-warning-text">
          <CircleHelp size={13} strokeWidth={2} />
          Needs you {time}
        </span>
      ) : failed ? (
        <span className="flex items-center gap-1 whitespace-nowrap text-xs font-medium text-destructive-text">
          <CircleAlert size={13} strokeWidth={2} />
          Failed {time}
        </span>
      ) : ended ? (
        <span
          data-tip="Its turn ended, but it still runs something in the background"
          className="flex items-center gap-1 whitespace-nowrap text-xs tabular-nums text-muted-foreground"
        >
          <SquareTerminal size={13} strokeWidth={2} />
          <span className="sr-only">Runs something in the background</span>
          {time}
        </span>
      ) : (
        <span
          data-tip={`This turn works for ${time}`}
          className="text-xs tabular-nums text-muted-foreground"
        >
          {time}
        </span>
      )}
      <Numbers use={use} hot={hot} />
      {state === 'stopping' || (ended && !tasks?.length) ? (
        <span />
      ) : busy && !ended ? (
        <DropdownMenu>
          <DropdownMenu.Trigger asChild>{button}</DropdownMenu.Trigger>
          <DropdownMenu.Content align="end" className="w-[250px]">
            <MenuItem icon={CircleStop} onSelect={() => void end(stop)}>
              Stop
            </MenuItem>
            <MenuItem
              icon={OctagonX}
              note={busy}
              onSelect={() => void end(stopAll)}
            >
              Stop with all its children
            </MenuItem>
          </DropdownMenu.Content>
        </DropdownMenu>
      ) : (
        button
      )}
    </li>
  );
}

/** Threads without a turn of which the program is still open. */
function Idle({
  entries,
  sum,
  numbersOf,
  onOpen,
}: {
  entries: Entry[];
  sum: Use | undefined;
  numbersOf: (entry: Entry) => Use | undefined;
  onOpen: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!entries.length) return null;
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        data-tip="Open, but not working"
        className="ov-row"
        data-quiet
        data-open
        onClick={() => setOpen(!open)}
      >
        <Icon size={13} strokeWidth={1.75} />
        <span className="truncate">
          {count(entries.length, 'idle thread')}{' '}
          {entries.length === 1 ? 'holds' : 'hold'} memory
        </span>
        <span />
        <Numbers use={sum} />
      </button>
      {open &&
        entries.map((entry) => (
          <button
            key={entry.key}
            type="button"
            className="ov-row"
            data-quiet
            data-open
            onClick={() => onOpen(entry.key)}
          >
            <Agent entry={entry} size={13} />
            <span className="truncate text-foreground">
              {entry.thread.title}
            </span>
            <span />
            <Numbers use={{ memory: numbersOf(entry)?.memory }} />
          </button>
        ))}
    </>
  );
}

/** Why there is nothing to say about what runs there now. */
function awayText({ state, lastSeen }: Client, now: number) {
  const word =
    state === 'connecting' ? 'Connecting…' : (STATES[state] ?? 'Offline');
  return lastSeen ? `${word}, last seen ${dayAndTime(lastSeen, now)}` : word;
}

export function MachineCard({
  client,
  entries,
  waiting,
  known,
  old,
  room,
  now,
  onOpen,
  onNew,
  onMachines,
}: {
  client: Client;
  entries: Entry[];
  /** The threads, of all machines, that go on only with the person. */
  waiting: Set<string>;
  known: Known | undefined;
  /** Its service does not know what runs there. */
  old: boolean;
  /** It has more memory left than the others. */
  room: boolean;
  now: number;
  onOpen: (key: string) => void;
  onNew: () => void;
  onMachines: () => void;
}) {
  const [whole, setWhole] = useState(false);
  const { name, state } = client;
  const online = state === 'online';
  const failed = (e: Entry) =>
    e.thread.status === 'failed' && waiting.has(e.key);
  /** Who needs a person, then who failed, the longest turn, and the rest. */
  const place = (e: Entry) =>
    e.thread.status === 'needs_you'
      ? 0
      : failed(e)
        ? 1
        : e.thread.startedAt !== null
          ? 2
          : 3;
  const since = ({ thread }: Entry) => thread.startedAt ?? thread.updatedAt;
  const work = entries
    .filter((e) => works(e) || waiting.has(e.key))
    .sort((a, b) => place(a) - place(b) || since(a) - since(b));
  const header = (about: ReactNode) => (
    <header>
      <span className="text-muted-foreground">
        <MachineIcon client={client} size={16} />
      </span>
      <h3 className="max-w-[50%] shrink-0 truncate font-semibold">{name}</h3>
      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
        {about}
      </span>
      {room && (
        <span
          data-tip="Most free memory, and nothing is short"
          className="ov-pill"
        >
          Most room
        </span>
      )}
      {online && (
        <IconButton
          icon={SquarePen}
          size={15}
          label={`New thread on ${name}`}
          onClick={onNew}
        />
      )}
    </header>
  );
  if (!online && state !== 'mismatch')
    return (
      <section aria-label={name} className="card ov-card">
        {header(awayText(client, now))}
        {work.length > 0 && (
          <p className="px-2 pb-1.5 pt-2 text-muted-foreground">
            {count(work.length, 'thread')} worked when it was last seen.{' '}
            {work.length === 1 ? 'It goes' : 'They go'} on there by{' '}
            {work.length === 1 ? 'itself' : 'themselves'} if the machine is on.
          </p>
        )}
      </section>
    );

  const report = known?.report;
  const { battery, inWindows } = report ?? {};
  const resting = (report?.idle ?? [])
    .flatMap((id) => entries.find((e) => e.thread.id === id) ?? [])
    .filter((e) => !work.includes(e));
  /** One that failed may have no program any more, and so no numbers. */
  const holds = (e: Entry) =>
    works(e) || Boolean(report?.idle.includes(e.thread.id));
  const parts =
    report &&
    partsOf(
      report,
      [...work.filter(holds), ...resting].map((e) => ({
        id: e.thread.id,
        agent: e.thread.agent,
        works: work.includes(e),
      }))
    );
  const codex = parts?.codex;
  const numbersOf = (e: Entry) =>
    holds(e) ? parts?.numbersOf(e.thread) : undefined;
  const memory = (entry: Entry) => numbersOf(entry)?.memory ?? 0;
  const idle = resting
    .filter((e) => !parts || parts.idle.includes(e.thread.id))
    .sort((a, b) => memory(b) - memory(a));
  const short = online ? client.machine?.short : undefined;
  /** Without a title: all the programs that are no threads. */
  const most =
    short?.includes('memory') && parts
      ? [
          ...[...work, ...resting].map((e) => ({
            key: e.key,
            title: e.thread.title,
            memory: memory(e),
          })),
          { key: CODEX, title: CODEX, memory: codex?.use?.memory ?? 0 },
          { key: '', title: '', memory: parts.others.memory ?? 0 },
        ].sort((a, b) => b.memory - a.memory)[0]
      : null;
  const next = entries
    .filter((e) => online && e.thread.schedules.length)
    .sort((a, b) => a.thread.schedules[0]!.next - b.thread.schedules[0]!.next)
    .at(0);
  /** A thread by itself, or all that share one Codex. */
  const blocks: Entry[][] = [];
  let together: Entry[] | null = null;
  for (const entry of work)
    if (!codex || entry.thread.agent !== 'codex' || !holds(entry))
      blocks.push([entry]);
    else if (together) together.push(entry);
    else blocks.push((together = [entry]));
  const shown: Entry[][] = [];
  for (const block of blocks)
    if (whole || shown.flat().length < FEW) shown.push(block);
  const hidden = blocks.slice(shown.length);
  return (
    <section
      aria-label={name}
      className="card ov-card"
      data-numbers={parts ? true : undefined}
    >
      {header(
        old ? (
          <span className="text-warning-text">Update needed</span>
        ) : (
          [
            client.local && `This ${computer()}`,
            inWindows && 'Linux in Windows',
            battery &&
              `Battery ${battery.charging ? 'charging, ' : ''}${Math.round(battery.percent)}%`,
          ]
            .filter(Boolean)
            .join(' · ')
        )
      )}
      {old && (
        <p className="px-2 pb-2.5 pt-1.5 text-muted-foreground">
          Update its service to see resources.{' '}
          <button type="button" className="text-link" onClick={onMachines}>
            Open Machines
          </button>
        </p>
      )}
      {!old && !online && (
        <p className="px-2 pb-2.5 pt-1.5 text-muted-foreground">
          It needs a newer version of this app.
        </p>
      )}
      {!old && online && (
        <>
          <Scarce short={short} report={report} most={most} />
          <Meters known={known} parts={parts ?? null} short={short} now={now} />
        </>
      )}
      {work.length > 0 ? (
        <>
          <div className="ov-row" data-head>
            <span />
            <p>
              {doing(work, work.filter((e) => place(e) < 2).length).join(', ')}
            </p>
            {parts && (
              <>
                <span />
                <span className="ov-number">Proc.</span>
                <span className="ov-number">Memory</span>
              </>
            )}
          </div>
          <ul>
            {shown.map((block) => {
              const rows = block.map((entry) => (
                <Working
                  key={entry.key}
                  entry={entry}
                  use={numbersOf(entry)}
                  hot={entry.key === most?.key}
                  failed={failed(entry)}
                  child={block === together}
                  now={now}
                  onOpen={onOpen}
                />
              ));
              if (block !== together) return rows;
              return (
                <Fragment key="codex">
                  <li className="ov-row">
                    <Agent entry={block[0]!} size={15} />
                    <span
                      data-tip="One Codex program works for all its threads, so its use cannot be divided"
                      className="truncate"
                    >
                      Codex, shared by {codex!.count} threads
                    </span>
                    <span />
                    <Numbers use={codex!.use} hot={most?.key === CODEX} />
                  </li>
                  {rows}
                </Fragment>
              );
            })}
          </ul>
          {(hidden.length > 0 || whole) && (
            <button
              type="button"
              aria-expanded={whole}
              className="ov-row text-xs"
              data-open
              onClick={() => setWhole(!whole)}
            >
              <span />
              {whole ? (
                'Show fewer'
              ) : (
                <>
                  Show {hidden.flat().length} more
                  <span />
                  <Numbers
                    use={sumOf(
                      hidden.map((block) =>
                        block === together ? codex!.use : numbersOf(block[0]!)
                      )
                    )}
                  />
                </>
              )}
            </button>
          )}
        </>
      ) : (
        online && (
          <p className="px-2 pb-2 pt-1 text-muted-foreground">
            Nothing works here
          </p>
        )
      )}
      <div className="ov-quiet">
        {codex && !codex.works && (
          <div className="ov-row" data-quiet>
            <AgentIcon kind="codex" size={13} />
            <span className="truncate">
              Codex, open for {codex.count} idle threads
            </span>
            <span />
            <Numbers use={codex.use} />
          </div>
        )}
        <Idle
          entries={idle}
          sum={parts?.idleUse}
          numbersOf={numbersOf}
          onOpen={onOpen}
        />
        {parts && (
          <div className="ov-row" data-quiet>
            <span />
            <span>Other programs</span>
            <span />
            <Numbers use={parts.others} />
          </div>
        )}
        {next && (
          <button
            type="button"
            className="ov-row"
            data-quiet
            data-open
            onClick={() => onOpen(next.key)}
          >
            <Clock size={13} strokeWidth={1.75} />
            <span className="truncate">
              Next message {dayAndTime(next.thread.schedules[0]!.next, now)}:{' '}
              {next.thread.title}
            </span>
          </button>
        )}
        {inWindows && (
          <p className="px-2 pt-1 text-xs text-muted-foreground">
            Numbers of the Linux part, not of the whole PC
          </p>
        )}
      </div>
    </section>
  );
}
