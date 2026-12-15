import { useMemo, type ReactNode } from 'react';
import { cn, DropdownMenu } from '@agent-kit/ui';
import {
  ArrowUpRight,
  Bot,
  ChevronRight,
  CircleCheck,
  CircleStop,
  Ellipsis,
  OctagonX,
  PanelRight,
} from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import type { Timeline } from './client.ts';
import { useNow, useSignal } from './hooks.ts';
import { keysOf } from './keys.ts';
import { lineageOf, NEEDS, type Line } from './lineage.ts';
import { besides } from './messages.ts';
import { memberOf, useProjects } from './projects.ts';
import { useStop } from './ThreadMenu.tsx';
import { IconButton, MenuItem } from './ui.tsx';
import { brief } from './words.ts';
import { startedBy, useWorld, type Entry } from './world.ts';

/** More than this, and the last place says how many more there are. */
const ROWS = 4;

/**
 * Above the composer while the threads this one started, or its helpers,
 * work or need you, and the activity panel is closed.
 */
export function ThreadCard({
  entry,
  items,
  onPanel,
  onHelper,
}: {
  entry: Entry;
  items: Timeline;
  /** Opens the activity panel, at its threads; with `finished` those that ended too. */
  onPanel: (at?: { finished: boolean }) => void;
  onHelper: (callId: string) => void;
}) {
  const { all, open } = useWorld();
  const { projects } = useProjects();
  useSignal(items.changed);
  const started = useMemo(() => startedBy(all), [all]);
  const lineage = lineageOf(
    started.get(entry.key) ?? [],
    besides(items.items.values(), entry.thread.tasks).filter(
      (row) => row.kind === 'helper'
    ),
    entry.client.state === 'online'
  );
  const { card, finished, needs, running } = lineage;
  const now = useNow(card.length > 0);
  if (!card.length) return null;

  const shown = card.length > ROWS ? card.slice(0, ROWS - 1) : card;
  const more = card.length - shown.length;
  return (
    <section aria-label="Threads" className="thread-card">
      <header>
        <h2>
          Threads
          {needs > 0 && (
            <>
              {' · '}
              <span className="text-warning-text">{needs} needs you</span>
            </>
          )}
          {running > 0 && ` · ${running} running`}
        </h2>
        <IconButton
          icon={PanelRight}
          size={15}
          label="Show in the activity panel"
          keys={keysOf('toggle-activity')}
          onClick={() => onPanel()}
        />
      </header>
      <ul>
        {shown.map((line) => (
          <CardRow
            key={line.kind === 'thread' ? line.entry.key : line.row.id}
            line={line}
            here={entry}
            now={now}
            name={
              line.kind === 'thread'
                ? memberOf(projects, line.entry.thread.member)?.member.name
                : undefined
            }
            onOpen={
              line.kind === 'thread'
                ? () => open(line.entry.key)
                : line.row.callId
                  ? () => onHelper(line.row.callId!)
                  : undefined
            }
          />
        ))}
        {more > 0 && (
          <li>
            <button
              type="button"
              data-row
              onClick={() => onPanel({ finished: false })}
            >
              <span className="w-[15px]" />
              <span className="flex-1 text-muted-foreground">{more} more</span>
            </button>
          </li>
        )}
        {finished.length > 0 && (
          <li>
            <button
              type="button"
              data-row
              onClick={() => onPanel({ finished: true })}
            >
              <CircleCheck size={15} strokeWidth={1.75} />
              <span className="flex-1">Finished</span>
              <span className="when tabular-nums">{finished.length}</span>
              <ChevronRight size={14} strokeWidth={1.75} />
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}

function CardRow({
  line,
  here,
  name,
  now,
  onOpen,
}: {
  line: Line;
  here: Entry;
  /** The project agent's name, for its thread. */
  name?: string;
  now: number;
  /** Missing for a helper that cannot be shown. */
  onOpen?: () => void;
}) {
  const asks = line.rank === NEEDS;
  const state = asks ? 'Needs you' : 'Working';
  const thread = line.kind === 'thread' ? line.entry.thread : null;
  const elsewhere = line.kind === 'thread' && line.entry.client !== here.client;
  return (
    <li className="group relative">
      <Opens onOpen={onOpen}>
        <span
          className="mark"
          role="img"
          aria-label={state}
          data-tip={state}
          data-asks={asks || undefined}
        >
          {thread ? (
            <AgentIcon kind={thread.agent} size={15} />
          ) : (
            <Bot size={15} strokeWidth={1.75} />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate">
          {name ??
            (line.kind === 'thread' ? line.entry.thread.title : line.row.title)}
          {elsewhere && (
            <span className="text-muted-foreground">
              {' · '}
              {line.entry.client.name}
            </span>
          )}
        </span>
        <span
          data-asks={asks || undefined}
          className={cn(
            'when max-w-[45%] truncate tabular-nums',
            line.kind === 'thread' &&
              !asks &&
              'group-focus-within:invisible group-hover:invisible'
          )}
        >
          {asks
            ? (thread?.statusReason ?? 'Needs you')
            : brief(now - (thread?.startedAt ?? line.at))}
        </span>
      </Opens>
      {line.kind === 'thread' && !asks && <RowMenu entry={line.entry} />}
    </li>
  );
}

/** A row that leads somewhere is a button, the others are text. */
const Opens = ({
  onOpen,
  children,
}: {
  onOpen?: () => void;
  children: ReactNode;
}) =>
  onOpen ? (
    <button type="button" data-row onClick={onOpen}>
      {children}
    </button>
  ) : (
    <div data-row>{children}</div>
  );

/** Open, and Stop; helpers have no Stop. */
function RowMenu({ entry }: { entry: Entry }) {
  const { open } = useWorld();
  const { busy, stop, stopAll } = useStop(entry);
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <IconButton
          icon={Ellipsis}
          size={15}
          label={`More for ${entry.thread.title}`}
          tip="More"
          className="more"
        />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end" className="w-[220px]">
        <MenuItem icon={ArrowUpRight} onSelect={() => open(entry.key)}>
          Open
        </MenuItem>
        <DropdownMenu.Separator />
        {busy > 0 ? (
          <MenuItem icon={OctagonX} note={busy} onSelect={() => void stopAll()}>
            Stop with all its children
          </MenuItem>
        ) : (
          <MenuItem icon={CircleStop} onSelect={() => void stop()}>
            Stop
          </MenuItem>
        )}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}
