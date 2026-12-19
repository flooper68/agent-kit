import { Fragment, useEffect, useState, type MouseEvent } from 'react';
import type { Task, ThreadChange } from '@agent-kit/protocol';
import { cn, DropdownMenu, useToast } from '@agent-kit/ui';
import {
  ArrowDown,
  ArrowUp,
  CircleCheck,
  CheckCheck,
  CircleDot,
  CircleStop,
  Clock,
  Copy,
  CornerLeftUp,
  Ellipsis,
  Eraser,
  FoldVertical,
  Globe,
  OctagonX,
  Pencil,
  Pin,
  PinOff,
  Trash2,
  Undo2,
} from 'lucide-react';
import { publish, unpublish, type Action } from './actions.ts';
import { useAttempt, useSignal } from './hooks.ts';
import { keysOf } from './keys.ts';
import { ForwardPortDialog } from './PortForwards.tsx';
import { useRestart } from './restart.tsx';
import { Schedules } from './Schedules.tsx';
import { markThreadUnreadState } from './slack.tsx';
import { Button, Dialog, IconButton, MenuItem } from './ui.tsx';
import { count, dayAndTime } from './words.ts';
import { findEntry, threadsBelow, useWorld, type Entry } from './world.ts';

/** Stopping a thread, and the threads that it started. */
export function useStop(entry: Entry) {
  const { client, thread } = entry;
  const { all } = useWorld();
  const attempt = useAttempt();
  const path = `threads/${thread.id}/stop`;
  const children = threadsBelow(all, entry.key);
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
  headless = false,
  onOpenChange,
  onClosed,
  onRename,
  move,
  published = false,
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
  /** Render only the cursor-anchored trigger (no visible ••• button). */
  headless?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** It is gone, and something else may have the focus already. */
  onClosed?: () => void;
  /** The title is changed where it is shown. */
  onRename: () => void;
  /** One place up or down in the sidebar, where there is one. */
  move?: { up?: () => void; down?: () => void };
  /** The menu of the open thread, whose actions the palette offers. */
  published?: boolean;
}) {
  const { client, thread } = entry;
  useSignal(client.changed);
  const { all, open: openThread } = useWorld();
  const attempt = useAttempt();
  const [dialog, setDialog] = useState<
    'schedule' | 'forward' | 'delete' | null
  >(null);
  const forwards = client.forwardsOf(thread.id);
  const { pin, settle, question } = usePlace(entry);
  const path = `threads/${thread.id}`;
  const call = (method: string, to: string, body?: object) =>
    void attempt(client.call(method, to, body));
  const working = thread.startedAt !== null;

  const { children, busy, stop, stopAll } = useStop(entry);
  const restart = useRestart(entry);
  const direct = children.filter(
    (e) => findEntry(all, e.thread.parent!, e.client)?.key === entry.key
  ).length;

  const parent = thread.parent && findEntry(all, thread.parent, client);
  const actions: (Action | 'line')[] = [
    {
      id: 'rename',
      icon: Pencil,
      label: 'Rename…',
      why: pin.why,
      run: onRename,
    },
    ...(thread.archived ? [] : [{ id: 'pin' as const, ...pin }]),
    ...(thread.archived
      ? []
      : thread.unread
        ? [
            {
              id: 'read' as const,
              icon: CheckCheck,
              label: 'Mark as read',
              run: () =>
                markThreadUnreadState(client, thread.id, entry.key, false),
            },
          ]
        : [
            {
              id: 'unread' as const,
              icon: CircleDot,
              label: 'Mark as unread',
              run: () =>
                markThreadUnreadState(
                  client,
                  thread.id,
                  entry.key,
                  true,
                  selected
                ),
            },
          ]),
    {
      id: 'schedule',
      icon: Clock,
      label: 'Schedule a message…',
      note: thread.schedules.length || undefined,
      run: () => setDialog('schedule'),
    },
    ...(client.machine?.portForwards
      ? [
          {
            id: 'forward-port' as const,
            icon: Globe,
            label: 'Forward port…',
            why: pin.why,
            note: forwards.length || undefined,
            run: () => setDialog('forward'),
          },
        ]
      : []),
    { id: 'settle', ...settle, ends: !thread.archived },
    'line',
    ...(working || busy > 0
      ? [
          {
            id: 'stop' as const,
            icon: CircleStop,
            label: 'Stop',
            note: keysOf('stop'),
            disabled: !working,
            run: () => void stop(),
          },
          ...(busy > 0
            ? [
                {
                  id: 'stop-all' as const,
                  icon: OctagonX,
                  label: 'Stop with all its children',
                  note: busy,
                  run: () => void stopAll(),
                },
              ]
            : []),
          'line' as const,
        ]
      : []),
    {
      id: 'compact',
      icon: FoldVertical,
      label: 'Compact',
      disabled: working,
      run: () => call('POST', `${path}/messages`, { text: '/compact' }),
    },
    {
      id: 'clear',
      icon: Eraser,
      label: 'Clear',
      disabled: working,
      run: () => call('POST', `${path}/messages`, { text: '/clear' }),
    },
    restart.action,
    ...(thread.session
      ? [
          {
            id: 'copy-session' as const,
            icon: Copy,
            label: 'Copy session id',
            run: () => void navigator.clipboard.writeText(thread.session!),
          },
        ]
      : []),
    'line',
    {
      id: 'delete',
      icon: Trash2,
      label: 'Delete…',
      danger: true,
      run: () => setDialog('delete'),
    },
    ...(parent
      ? [
          {
            id: 'parent' as const,
            icon: CornerLeftUp,
            label: 'Open the parent',
            hidden: true,
            run: () => openThread(parent.key),
          },
        ]
      : []),
  ];
  useEffect(() => {
    if (!published) return;
    publish({
      key: entry.key,
      title: thread.title,
      actions: actions.filter((a): a is Action => a !== 'line'),
    });
  });
  useEffect(() => () => unpublish(entry.key), [entry.key]);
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
        {at && !headless && (
          <IconButton {...button} onClick={() => onOpenChange?.(true)} />
        )}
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
          {actions.map((action, i) =>
            action === 'line' ? (
              <DropdownMenu.Separator key={i} />
            ) : (
              !action.hidden && (
                <Fragment key={action.id}>
                  <MenuItem
                    icon={action.icon}
                    why={action.why}
                    note={action.note}
                    disabled={action.disabled}
                    danger={action.danger}
                    onSelect={action.run}
                  >
                    {action.label}
                  </MenuItem>
                  {action.id === 'pin' && <MoveItems move={move} />}
                </Fragment>
              )
            )
          )}
        </DropdownMenu.Content>
      </DropdownMenu>
      {dialog === 'schedule' && (
        <Schedules entry={entry} onClose={() => setDialog(null)} />
      )}
      {dialog === 'forward' && (
        <ForwardPortDialog entry={entry} onClose={() => setDialog(null)} />
      )}
      {question}
      {restart.question}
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

/** Only in the menu of a row of the sidebar, not in the palette. */
export function MoveItems({
  move,
}: {
  move?: { up?: () => void; down?: () => void };
}) {
  return (
    <>
      {move?.up && (
        <MenuItem icon={ArrowUp} onSelect={move.up}>
          Move up
        </MenuItem>
      )}
      {move?.down && (
        <MenuItem icon={ArrowDown} onSelect={move.down}>
          Move down
        </MenuItem>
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
