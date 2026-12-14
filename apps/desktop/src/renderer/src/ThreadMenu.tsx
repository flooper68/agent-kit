import { useRef, useState } from 'react';
import type { ThreadChange } from '@agent-kit/protocol';
import { DropdownMenu } from '@agent-kit/ui';
import {
  Archive,
  ArchiveRestore,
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
} from 'lucide-react';
import { EditAgent } from './AgentDialog.tsx';
import { useAttempt } from './hooks.ts';
import { Schedules } from './Schedules.tsx';
import { Button, Dialog, IconButton, MenuItem } from './ui.tsx';
import { count } from './words.ts';
import { findEntry, useWorld, type Entry } from './world.ts';

/** What can be done with a thread. */
export function ThreadMenu({
  entry,
  selected = false,
  className,
  align = 'end',
  open,
  onOpenChange,
  onRename,
}: {
  entry: Entry;
  /** The thread is open, so it cannot be unread. */
  selected?: boolean;
  className?: string;
  align?: 'start' | 'end';
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The title is changed where it is shown. */
  onRename: () => void;
}) {
  const { client, thread } = entry;
  const { all } = useWorld();
  const attempt = useAttempt();
  const [dialog, setDialog] = useState<'edit' | 'schedule' | 'delete' | null>(
    null
  );
  const rename = useRef(false);
  const path = `threads/${thread.id}`;
  const call = (method: string, to: string, body?: object) =>
    void attempt(client.call(method, to, body));
  const change = (body: ThreadChange) => call('PATCH', path, body);
  const working = thread.startedAt !== null;

  const below = (id: string): Entry[] =>
    all
      .filter(
        (e) =>
          e.thread.parent &&
          findEntry(all, e.thread.parent, e.client)?.key === id
      )
      .flatMap((e) => [e, ...below(e.key)]);
  const children = below(entry.key);
  const busy = children.filter((e) => e.thread.startedAt !== null).length;
  const direct = children.filter(
    (e) => findEntry(all, e.thread.parent!, e.client)?.key === entry.key
  ).length;

  return (
    <>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenu.Trigger asChild>
          <IconButton
            icon={Ellipsis}
            label={`Actions for ${thread.title}`}
            className={className}
          />
        </DropdownMenu.Trigger>
        <DropdownMenu.Content
          align={align}
          className="min-w-[208px]"
          // The title or a dialog takes the focus next, once the menu let go of it.
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (rename.current) onRename();
            rename.current = false;
          }}
        >
          {thread.name ? (
            <MenuItem icon={Pencil} onSelect={() => setDialog('edit')}>
              Edit name and instructions…
            </MenuItem>
          ) : (
            <MenuItem icon={Pencil} onSelect={() => (rename.current = true)}>
              Rename…
            </MenuItem>
          )}
          {!thread.archived && (
            <MenuItem
              icon={thread.pinned ? PinOff : Pin}
              onSelect={() => change({ pinned: !thread.pinned })}
            >
              {thread.pinned ? 'Unpin' : 'Pin'}
            </MenuItem>
          )}
          {!selected && !thread.unread && !thread.archived && (
            <MenuItem
              icon={CircleDot}
              onSelect={() => change({ unread: true })}
            >
              Mark as unread
            </MenuItem>
          )}
          {!thread.archived && (
            <MenuItem
              icon={Clock}
              note={thread.schedules.length || undefined}
              onSelect={() => setDialog('schedule')}
            >
              Schedule a message…
            </MenuItem>
          )}
          <MenuItem
            icon={thread.archived ? ArchiveRestore : Archive}
            onSelect={() => change({ archived: !thread.archived })}
          >
            {thread.archived ? 'Unarchive' : 'Archive'}
          </MenuItem>
          <DropdownMenu.Separator />
          {(working || busy > 0) && (
            <>
              <MenuItem
                icon={CircleStop}
                note="⌘."
                disabled={!working}
                onSelect={() => call('POST', `${path}/stop`)}
              >
                Stop
              </MenuItem>
              {busy > 0 && (
                <MenuItem
                  icon={OctagonX}
                  note={busy}
                  onSelect={() => {
                    call('POST', `${path}/stop`, { children: true });
                    // Each service reaches only its own threads.
                    for (const child of children)
                      if (child.client !== client && child.thread.startedAt)
                        void attempt(
                          child.client.call(
                            'POST',
                            `threads/${child.thread.id}/stop`,
                            { children: true, withParent: true }
                          )
                        );
                  }}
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
              disabled={working || thread.archived}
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
      {dialog === 'edit' && (
        <EditAgent entry={entry} onClose={() => setDialog(null)} />
      )}
      {dialog === 'schedule' && (
        <Schedules entry={entry} onClose={() => setDialog(null)} />
      )}
      {dialog === 'delete' && (
        <Dialog
          title={`Delete this ${thread.name ? 'agent' : 'thread'}?`}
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
      className={`field h-5 rounded-[5px] px-1.5 ${className ?? ''}`}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setTitle(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') save();
        if (e.key === 'Escape') onDone();
      }}
    />
  );
}
