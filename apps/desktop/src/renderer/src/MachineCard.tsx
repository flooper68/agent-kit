import { useRef, useState, type ReactNode } from 'react';
import { DropdownMenu } from '@agent-kit/ui';
import {
  ChevronDown,
  ChevronRight,
  CircleHelp,
  CircleStop,
  Clock,
  OctagonX,
  Square,
  SquarePen,
} from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import type { Client } from './client.ts';
import { Meters } from './Meters.tsx';
import { MachineIcon } from './places.tsx';
import type { Known } from './resources.ts';
import { STATES } from './Sidebar.tsx';
import { useStop } from './ThreadMenu.tsx';
import { Button, IconButton, MenuItem, Spin } from './ui.tsx';
import { agentName, brief, count, dayAndTime } from './words.ts';
import type { Entry } from './world.ts';

// One machine on the page Overview.

/** So many threads are shown, and the others after a click. */
const FEW = 7;

const Agent = ({ entry, size }: { entry: Entry; size: number }) => (
  <span
    role="img"
    aria-label={agentName(entry.thread.agent)}
    title={agentName(entry.thread.agent)}
    className="text-foreground/75"
  >
    <AgentIcon kind={entry.thread.agent} size={size} />
  </span>
);

/** A thread in a turn. Stop asks first: the thread is not in sight here. */
function Working({
  entry,
  now,
  onOpen,
}: {
  entry: Entry;
  now: number;
  onOpen: (key: string) => void;
}) {
  const { title, status, startedAt, updatedAt } = entry.thread;
  const { busy, stop, stopAll } = useStop(entry);
  const [state, setState] = useState<'asks' | 'stopping' | null>(null);
  const kept = useRef(false);
  const end = async (by: () => Promise<boolean>) => {
    setState('stopping');
    if (!(await by())) setState(null);
  };
  if (state === 'asks')
    return (
      <li className="ov-ask" role="group" aria-label="Stop this turn?">
        <Agent entry={entry} size={15} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{title}</span>
          <span className="text-xs text-muted-foreground">
            Stop this turn? Programs that it started can go on.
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
        <Button small kind="danger" onClick={() => void end(stop)}>
          Stop
        </Button>
      </li>
    );
  const button = (
    <IconButton
      icon={Square}
      size={11}
      label={`Stop the turn of ${title}`}
      title="Stop this turn"
      className="[&_svg]:fill-current [&_svg]:opacity-70"
      autoFocus={kept.current}
      onClick={busy ? undefined : () => setState('asks')}
    />
  );
  const needs = status === 'needs_you';
  const time = brief(now - (needs ? updatedAt : startedAt!));
  return (
    <li className="ov-row" data-open>
      <Agent entry={entry} size={15} />
      <button
        type="button"
        title={title}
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
      ) : (
        <span
          title={`This turn works for ${time}`}
          className="text-xs tabular-nums text-muted-foreground"
        >
          {time}
        </span>
      )}
      {state === 'stopping' ? (
        <span />
      ) : busy ? (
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
  onOpen,
}: {
  entries: Entry[];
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
        title="Open, but not working"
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
  const work = entries
    .filter((e) => e.thread.startedAt !== null)
    .sort(
      (a, b) =>
        Number(b.thread.status === 'needs_you') -
          Number(a.thread.status === 'needs_you') ||
        a.thread.startedAt! - b.thread.startedAt!
    );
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
          title="Most free memory, and nothing is short"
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
  const idle = (report?.idle ?? [])
    .flatMap((id) => entries.find((e) => e.thread.id === id) ?? [])
    .filter((e) => e.thread.startedAt === null);
  const next = entries
    .filter((e) => online && e.thread.schedules.length)
    .sort((a, b) => a.thread.schedules[0]!.next - b.thread.schedules[0]!.next)
    .at(0);
  const shown = whole ? work : work.slice(0, FEW);
  const more = work.length - shown.length;
  return (
    <section aria-label={name} className="card ov-card">
      {header(
        old ? (
          <span className="text-warning-text">Update needed</span>
        ) : (
          [
            client.local && 'This Mac',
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
      {!old && online && <Meters known={known} now={now} />}
      {work.length > 0 ? (
        <>
          <div className="ov-row" data-head>
            <span />
            <p>
              {count(work.length, 'thread')}{' '}
              {work.length === 1 ? 'works' : 'work'}
            </p>
          </div>
          <ul>
            {shown.map((entry) => (
              <Working
                key={entry.key}
                entry={entry}
                now={now}
                onOpen={onOpen}
              />
            ))}
          </ul>
          {(more > 0 || whole) && work.length > FEW && (
            <button
              type="button"
              aria-expanded={whole}
              className="ov-row text-xs"
              data-open
              onClick={() => setWhole(!whole)}
            >
              <span />
              {whole ? 'Show fewer' : `Show ${more} more`}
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
        <Idle entries={idle} onOpen={onOpen} />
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
