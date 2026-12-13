import { useState } from 'react';
import type { Thread } from '@agent-kit/protocol';
import { Button, cn, IconButton, Spinner } from '@agent-kit/ui';
import {
  CircleAlert,
  CircleHelp,
  PanelLeft,
  Pin,
  SquarePen,
} from 'lucide-react';
import type { Client } from './client.ts';
import { folderName } from './NewThread.tsx';
import { ThreadMenu } from './ThreadMenu.tsx';

export const keyOf = (client: Client, thread: Thread) =>
  `${client.connection.id}/${thread.id}`;

/** Pinned first, then the latest activity. The shortcuts follow the same order. */
export const listed = (client: Client) =>
  [...client.threads.values()]
    .filter((t) => !t.archived)
    .sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt
    );

function Status({ thread }: { thread: Thread }) {
  if (thread.status === 'working') return <Spinner size="sm" />;
  if (thread.status === 'needs_you')
    return (
      <CircleHelp className="h-4 w-4 text-warning" aria-label="Needs you" />
    );
  if (thread.status === 'failed')
    return (
      <CircleAlert className="h-4 w-4 text-destructive" aria-label="Failed" />
    );
  if (thread.unread)
    return (
      <span
        role="img"
        aria-label="Unread"
        className="h-2 w-2 rounded-full bg-info"
      />
    );
  return null;
}

function Row({
  client,
  thread,
  selected,
  onSelect,
}: {
  client: Client;
  thread: Thread;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <li
      className={cn(
        'group flex items-center rounded-md pr-1 hover:bg-accent',
        selected && 'bg-accent'
      )}
    >
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left"
      >
        <span className="flex w-4 shrink-0 justify-center">
          <Status thread={thread} />
        </span>
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              'block truncate text-sm',
              (thread.unread || thread.status === 'needs_you') && 'font-medium'
            )}
          >
            {thread.title}
          </span>
          {!thread.ownFolder && (
            <span className="block truncate text-xs text-muted-foreground">
              {folderName(thread.folder)}
            </span>
          )}
        </span>
        {thread.pinned && (
          <Pin
            className="h-3 w-3 shrink-0 text-muted-foreground"
            aria-label="Pinned"
          />
        )}
      </button>
      <ThreadMenu
        client={client}
        thread={thread}
        className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
      />
    </li>
  );
}

const CONNECTION = {
  connecting: 'Connecting…',
  offline: 'The service is not running.',
  refused: 'The service does not accept this app.',
  mismatch: 'Update needed.',
  online: null,
};

export function Sidebar({
  clients,
  selected,
  width,
  onResize,
  onHide,
  onSelect,
  onNew,
}: {
  clients: Client[];
  selected: string | null;
  width: number;
  onResize: (width: number) => void;
  onHide: () => void;
  onSelect: (key: string) => void;
  onNew: () => void;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const row = (client: Client, thread: Thread) => {
    const key = keyOf(client, thread);
    return (
      <Row
        key={key}
        client={client}
        thread={thread}
        selected={key === selected}
        onSelect={() => onSelect(key)}
      />
    );
  };
  const archived = clients.flatMap((client) =>
    [...client.threads.values()]
      .filter((t) => t.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((thread) => ({ client, thread }))
  );

  return (
    <nav
      aria-label="Threads"
      style={{ width }}
      className="relative flex shrink-0 flex-col border-r bg-muted/30"
    >
      <div className="drag flex h-12 shrink-0 items-center justify-end gap-1 px-2">
        <IconButton
          icon={<PanelLeft className="h-4 w-4" />}
          label="Hide the sidebar"
          size="sm"
          onClick={onHide}
        />
      </div>
      <div className="px-2 pb-2">
        <Button
          variant="outline"
          size="sm"
          className="w-full justify-start"
          onClick={onNew}
        >
          <SquarePen className="h-4 w-4" />
          New thread
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {clients.map((client) => (
          <div key={client.connection.id}>
            {CONNECTION[client.state] && (
              <p
                role="status"
                className="px-2 py-1 text-xs text-muted-foreground"
              >
                {client.state === 'mismatch'
                  ? client.problem
                  : CONNECTION[client.state]}
              </p>
            )}
            <ul>{listed(client).map((thread) => row(client, thread))}</ul>
          </div>
        ))}
        {archived.length > 0 && (
          <>
            <button
              type="button"
              aria-expanded={showArchived}
              className="mt-3 px-2 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setShowArchived(!showArchived)}
            >
              {showArchived ? 'Hide' : 'Show'} archived ({archived.length})
            </button>
            {showArchived && (
              <ul>
                {archived.map(({ client, thread }) => row(client, thread))}
              </ul>
            )}
          </>
        )}
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the sidebar"
        className="absolute inset-y-0 -right-1 w-2 cursor-col-resize hover:bg-primary/20"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            onResize(Math.min(480, Math.max(180, e.clientX)));
        }}
      />
    </nav>
  );
}
