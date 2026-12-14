import { useState, type MouseEvent } from 'react';
import type { Task, ThreadChange } from '@agent-kit/protocol';
import { cn, DropdownMenu, useToast } from '@agent-kit/ui';
import {
  CircleCheck,
  CircleDot,
  CircleStop,
  Clock,
  Ellipsis,
  Eraser,
  FoldVertical,
  OctagonX,
  Pencil,
  Pin,
  PinOff,
  Trash2,
  Undo2,
} from 'lucide-react';
import { useAttempt } from './hooks.ts';
import { Schedules } from './Schedules.tsx';
import { Button, Dialog, IconButton, MenuItem } from './ui.tsx';
import { count, dayAndTime } from './words.ts';
import { findEntry, useWorld, type Entry } from './world.ts';

/** Stopping a thread, and the threads that it started. */
export function useStop(entry: Entry) {
  const { client, thread } = entry;
  const { all } = useWorld();
  const attempt = useAttempt();
  const path = `threads/${thread.id}/stop`;
  const below = (id: string): Entry[] =>
    all
      .filter(
        (e) =>
          e.thread.parent &&
          findEntry(all, e.thread.parent, e.client)?.key === id
      )
      .flatMap((e) => [e, ...below(e.key)]);
  const children = below(entry.key);
  return {
    children,
    busy: children.filter((e) => e.thread.startedAt !== null).length,
    stop: () => attempt(client.call('POST', path)),
    /** Not the turn, but what runs in the background. */
    stopBehind: () => attempt(client.call('POST', path, { background: true })),
    stopAll: () => {
      // Each service reaches only its own threads.
      for (const child of children)
        if (child.client !== client && child.thread.startedAt)
          void attempt(
            child.client.call('POST', `threads/${child.thread.id}/stop`, {
              children: true,
              withParent: true,
            })
          );
      return attempt(client.call('POST', path, { children: true }));
    },
  };
}

const MANY = 3;

/** What ends together with something else. */
export function Ends({ tasks }: { tasks: Task[] | undefined }) {
  // An older service does not say what it is.
  if (!tasks?.length) return <p>This ends what runs in the background.</p>;
  const more = tasks.length - MANY;
  return (
    <>
      <p>This ends what runs in the background:</p>
      {tasks.slice(0, MANY).map(({ id, title }) => (
        <pre key={id} className="command">
          {title}
        </pre>
      ))}
      {more > 0 && <p className="text-muted-foreground">and {more} more</p>}
    </>
  );
}

/** What is in the way of every change. */
const awayWhy = ({ name, state }: Entry['client']) =>
  state === 'online'
    ? undefined
    : `${name} is ${state === 'offline' ? 'offline' : 'not connected'}.`;

/**
 * Pin and Settle, in the row of a thread and in its menu. `why` says what is
 * in the way.
 */
export function usePlace(entry: Entry) {
  const { client, thread } = entry;
  const attempt = useAttempt();
  const { addToast } = useToast();
  const [asking, setAsking] = useState(false);
  const working = thread.startedAt !== null;
  const needs = thread.status === 'needs_you';
  const why = awayWhy(client);
  const change = (body: ThreadChange) =>
    attempt(client.call('PATCH', `threads/${thread.id}`, body));
  const settle = async () => {
    const { pinned, schedules } = thread;
    if (!(await change({ archived: true })) || !schedules[0]) return;
    addToast({
      message: `Settled. Its next scheduled message brings it back ${dayAndTime(schedules[0].next)}.`,
      duration: 8000,
      action: {
        label: 'Undo',
        onClick: () => void change({ archived: false, pinned }),
      },
    });
  };
  const stay =
    why ??
    (!working
      ? undefined
      : needs
        ? 'Waits for your answer. Stop it first.'
        : 'Works now. Stop it first.');
  // It began to work again, so there is nothing to ask any more.
  if (asking && stay) setAsking(false);
  return {
    pin: {
      icon: thread.pinned ? PinOff : Pin,
      label: thread.pinned ? 'Unpin' : 'Pin',
      why,
      run: () => void change({ pinned: !thread.pinned }),
    },
    settle: thread.archived
      ? {
          icon: Undo2,
          label: 'Back to the list',
          why,
          run: () => void change({ archived: false }),
        }
      : {
          icon: CircleCheck,
          label: `Settle${thread.background ? '…' : ''}`,
          why: stay,
          run: () => (thread.background ? setAsking(true) : void settle()),
        },
    question: asking && (
      <Dialog
        title={`Settle “${thread.title}”?`}
        onClose={() => setAsking(false)}
        buttons={
          <>
            <Button kind="second" autoFocus onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                setAsking(false);
                void settle();
              }}
            >
              Settle
            </Button>
          </>
        }
      >
        <Ends tasks={thread.tasks} />
      </Dialog>
    ),
  };
}

/** What can be done with a thread. */
export function ThreadMenu({
  entry,
  selected = false,
  className,
  tip = 'Actions for this thread',
  size,
  tabIndex,
  align = 'end',
  open,
  at,
  onOpenChange,
  onClosed,
  onRename,
}: {
  entry: Entry;
  /** The thread is open, so it cannot be unread. */
  selected?: boolean;
  className?: string;
  tip?: string;
  size?: number;
  /** In a list, whose keys lead here. */
  tabIndex?: number;
  align?: 'start' | 'end';
  open?: boolean;
  /** Where the mouse asked for it, in the window. Otherwise it is at the button. */
  at?: { x: number; y: number } | null;
  onOpenChange?: (open: boolean) => void;
  /** It is gone, and something else may have the focus already. */
  onClosed?: () => void;
  /** The title is changed where it is shown. */
  onRename: () => void;
}) {
  const { client, thread } = entry;
  const { all } = useWorld();
  const attempt = useAttempt();
  const [dialog, setDialog] = useState<'schedule' | 'delete' | null>(null);
  const { pin, settle, question } = usePlace(entry);
  const path = `threads/${thread.id}`;
  const call = (method: string, to: string, body?: object) =>
    void attempt(client.call(method, to, body));
  const working = thread.startedAt !== null;

  const { children, busy, stop, stopAll } = useStop(entry);
  const direct = children.filter(
    (e) => findEntry(all, e.thread.parent!, e.client)?.key === entry.key
  ).length;

  const button = {
    icon: Ellipsis,
    label: `Actions for ${thread.title}`,
    tip,
    size,
    tabIndex,
    className,
  };
  return (
    <>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        {at && <IconButton {...button} onClick={() => onOpenChange?.(true)} />}
        <DropdownMenu.Trigger asChild>
          {at ? (
            <span
              aria-label={button.label}
              className="pointer-events-none fixed"
              style={{ left: at.x, top: at.y }}
            />
          ) : (
            <IconButton {...button} />
          )}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content
          align={at ? 'start' : align}
          sideOffset={at ? 0 : undefined}
          className="min-w-[208px]"
          // The title or a dialog has the focus already.
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            onClosed?.();
          }}
        >
          <MenuItem icon={Pencil} why={pin.why} onSelect={onRename}>
            Rename…
          </MenuItem>
          {!thread.archived && (
            <MenuItem icon={pin.icon} why={pin.why} onSelect={pin.run}>
              {pin.label}
            </MenuItem>
          )}
          {!selected && !thread.unread && !thread.archived && (
            <MenuItem
              icon={CircleDot}
              onSelect={() => call('PATCH', path, { unread: true })}
            >
              Mark as unread
            </MenuItem>
          )}
          <MenuItem
            icon={Clock}
            note={thread.schedules.length || undefined}
            onSelect={() => setDialog('schedule')}
          >
            Schedule a message…
          </MenuItem>
          <MenuItem icon={settle.icon} why={settle.why} onSelect={settle.run}>
            {settle.label}
          </MenuItem>
          <DropdownMenu.Separator />
          {(working || busy > 0) && (
            <>
              <MenuItem
                icon={CircleStop}
                note="⌘."
                disabled={!working}
                onSelect={() => void stop()}
              >
                Stop
              </MenuItem>
              {busy > 0 && (
                <MenuItem
                  icon={OctagonX}
                  note={busy}
                  onSelect={() => void stopAll()}
                >
                  Stop with all its children
                </MenuItem>
              )}
              <DropdownMenu.Separator />
            </>
          )}
          {(
            [
              ['Compact', FoldVertical, '/compact'],
              ['Clear', Eraser, '/clear'],
            ] as const
          ).map(([label, icon, text]) => (
            <MenuItem
              key={text}
              icon={icon}
              disabled={working}
              onSelect={() => call('POST', `${path}/messages`, { text })}
            >
              {label}
            </MenuItem>
          ))}
          <DropdownMenu.Separator />
          <MenuItem icon={Trash2} danger onSelect={() => setDialog('delete')}>
            Delete…
          </MenuItem>
        </DropdownMenu.Content>
      </DropdownMenu>
      {dialog === 'schedule' && (
        <Schedules entry={entry} onClose={() => setDialog(null)} />
      )}
      {question}
      {dialog === 'delete' && (
        <Dialog
          title="Delete this thread?"
          onClose={() => setDialog(null)}
          buttons={
            <>
              <Button kind="second" autoFocus onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button
                kind="danger"
                onClick={() => {
                  setDialog(null);
                  call('DELETE', path);
                }}
              >
                Delete
              </Button>
            </>
          }
        >
          <p>
            “{thread.title}” and its messages are deleted. Files in its folder
            stay.
            {direct > 0 &&
              ` Its ${count(direct, 'child thread')} ${direct === 1 ? 'stays and moves' : 'stay and move'} to the top level.`}
          </p>
        </Dialog>
      )}
    </>
  );
}

/** Whether the mouse is on the letters of the name, and not only in its row. */
export const onName = (e: MouseEvent<HTMLElement>) => {
  const box = e.currentTarget.getBoundingClientRect();
  const name = document.createRange();
  name.selectNodeContents(e.currentTarget);
  const { left, right, top, bottom } = name.getBoundingClientRect();
  return (
    e.clientX >= left &&
    e.clientX <= Math.min(right, box.right) &&
    e.clientY >= top &&
    e.clientY <= bottom
  );
};

/** The title as a field, until ↩ saves it or Esc leaves it. */
export function TitleField({
  entry: { client, thread },
  className,
  onDone,
}: {
  entry: Entry;
  className?: string;
  onDone: () => void;
}) {
  const attempt = useAttempt();
  const [title, setTitle] = useState(thread.title);
  const save = () => {
    onDone();
    if (title.trim() && title !== thread.title)
      void attempt(client.call('PATCH', `threads/${thread.id}`, { title }));
  };
  return (
    <input
      autoFocus
      aria-label="Title"
      value={title}
      className={cn('field h-5 rounded-[5px] px-1.5', className)}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setTitle(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') save();
        if (e.key === 'Escape') {
          e.preventDefault();
          onDone();
        }
      }}
    />
  );
}
