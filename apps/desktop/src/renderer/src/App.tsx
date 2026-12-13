import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, IconButton } from '@agent-kit/ui';
import { PanelLeft } from 'lucide-react';
import type { ThreadSummary } from '../../shared.ts';
import { useStored } from './hooks.ts';
import { NewThread } from './NewThread.tsx';
import { keyOf, listed, Sidebar } from './Sidebar.tsx';
import { ThreadView } from './ThreadView.tsx';
import { useClients } from './useClients.ts';

/** Shown until the background service on this computer has been set up. */
function Setup({ onDone }: { onDone: () => void }) {
  const [state, setState] = useState<'idle' | 'working' | string>('idle');
  return (
    <div className="m-auto flex max-w-md flex-col items-start gap-3 p-6">
      <h1 className="text-lg font-semibold">Set up this computer</h1>
      <p className="text-sm text-muted-foreground">
        Agents run in a background service, so they keep working when this
        window is closed. It is not running on this computer. Installing it also
        starts it at every login.
      </p>
      {state !== 'idle' && state !== 'working' && (
        <pre
          role="alert"
          className="max-w-full whitespace-pre-wrap text-xs text-destructive"
        >
          {state}
        </pre>
      )}
      <Button
        isLoading={state === 'working'}
        onClick={async () => {
          setState('working');
          const { ok, output } = await window.desktop.installService();
          setState(ok ? 'idle' : output);
          if (ok) onDone();
        }}
      >
        Install the service
      </Button>
    </div>
  );
}

export function App() {
  const { clients, known, refresh } = useClients();
  const [selected, setSelected] = useStored<string | null>('selected', null);
  const [width, setWidth] = useStored('sidebar-width', 260);
  const [hidden, setHidden] = useStored('sidebar-hidden', false);
  const [composing, setComposing] = useState(0);

  const all = clients.flatMap((client) =>
    [...client.threads.values()].map((thread) => ({
      client,
      thread,
      key: keyOf(client, thread),
    }))
  );
  const current = all.find(({ key }) => key === selected);
  const open = useCallback((key: string) => setSelected(key), [setSelected]);
  const create = useCallback(() => {
    setSelected(null);
    setComposing((n) => n + 1);
  }, [setSelected]);

  // Reading a thread means having it open in the window in front.
  const unread = current?.thread.unread ? current : null;
  useEffect(() => {
    if (!unread) return;
    const { client, thread } = unread;
    const read = () => {
      if (document.hasFocus())
        client
          .call('PATCH', `threads/${thread.id}`, { unread: false })
          .catch(() => {});
    };
    read();
    window.addEventListener('focus', read);
    return () => window.removeEventListener('focus', read);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per thread and change
  }, [unread?.key]);

  // The menu bar and the Dock.
  const summaries = JSON.stringify(
    all.flatMap(({ key, thread }): ThreadSummary[] => {
      const { title, status, archived } = thread;
      if (archived) return [];
      if (status !== 'idle' && !(status === 'failed' && !thread.unread))
        return [{ key, title, state: status }];
      return thread.unread ? [{ key, title, state: 'unread' }] : [];
    })
  );
  useEffect(
    () => window.desktop.showThreads(JSON.parse(summaries) as ThreadSummary[]),
    [summaries]
  );

  // Notifications, unless the thread is in front.
  const selectedNow = useRef(selected);
  selectedNow.current = selected;
  for (const client of clients)
    client.onStatus = (thread, before) => {
      const { status, title, statusReason, unread } = thread;
      const key = keyOf(client, thread);
      if (document.hasFocus() && selectedNow.current === key) return;
      if (before?.status === status || status === 'working') return;
      if (status === 'idle' && !(unread && before)) return;
      const body =
        status === 'needs_you'
          ? 'Needs you'
          : status === 'failed'
            ? `Failed${statusReason ? `: ${statusReason}` : ''}`
            : 'Finished';
      window.desktop.notify({ key, title, body });
    };

  const step = (by: number) => {
    const keys = clients.flatMap((c) => listed(c).map((t) => keyOf(c, t)));
    if (!keys.length) return;
    const at = selected ? keys.indexOf(selected) : by > 0 ? -1 : 0;
    open(keys[(at + by + keys.length) % keys.length]!);
  };
  const commands = {
    'new-thread': create,
    'toggle-sidebar': () => setHidden(!hidden),
    'next-thread': () => step(1),
    'previous-thread': () => step(-1),
    stop: () => {
      if (current)
        current.client
          .call('POST', `threads/${current.thread.id}/stop`)
          .catch(() => {});
    },
  };
  const latestCommands = useRef(commands);
  latestCommands.current = commands;
  useEffect(
    () => window.desktop.onCommand((name) => latestCommands.current[name]()),
    []
  );
  useEffect(() => window.desktop.onOpenThread(open), [open]);

  const showSidebar = hidden && (
    <div className={window.desktop.platform === 'darwin' ? 'pl-16' : ''}>
      <IconButton
        icon={<PanelLeft className="h-4 w-4" />}
        label="Show the sidebar"
        size="sm"
        onClick={() => setHidden(false)}
      />
    </div>
  );
  const client = clients[0];

  return (
    <div className="flex h-full bg-background text-foreground">
      {!hidden && (
        <Sidebar
          clients={clients}
          selected={selected}
          width={width}
          onResize={setWidth}
          onHide={() => setHidden(true)}
          onSelect={open}
          onNew={create}
        />
      )}
      {current ? (
        <ThreadView
          key={current.key}
          client={current.client}
          thread={current.thread}
          header={showSidebar}
        />
      ) : (
        <section className="flex min-w-0 flex-1 flex-col">
          <header className="drag flex h-12 shrink-0 items-center px-3">
            {showSidebar}
          </header>
          {client && (client.machine || client.state === 'online') ? (
            <NewThread
              key={composing}
              client={client}
              onStarted={(thread) => open(keyOf(client, thread))}
            />
          ) : (
            known &&
            client?.state !== 'connecting' && <Setup onDone={refresh} />
          )}
        </section>
      )}
    </div>
  );
}
