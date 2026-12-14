import { useCallback, useEffect, useState } from 'react';
import { Dialog } from '@agent-kit/ui';
import { RefreshCw, X } from 'lucide-react';
import type { Client } from './client.ts';
import { useNow, useStored } from './hooks.ts';
import { Limits } from './Limits.tsx';
import { IconButton, Segments, Spin } from './ui.tsx';
import { dayAndTime } from './words.ts';

// The page over the window that says what the programs used.

const VIEWS = [
  { key: 'cost', text: 'Cost' },
  { key: 'tokens', text: 'Tokens' },
  { key: 'limits', text: 'Limits' },
];
const AGAIN_MS = 5 * 60_000;

/** Asks every machine for its limits now, and again while this is open. */
function useLimits(clients: Client[], on: boolean) {
  const online = clients.filter((c) => c.state === 'online');
  const [asking, setAsking] = useState(0);
  const ask = useCallback((clients: Client[]) => {
    for (const client of clients) {
      setAsking((n) => n + 1);
      client
        .call('GET', 'machine?refresh')
        .catch(() => {})
        .finally(() => setAsking((n) => n - 1));
    }
  }, []);
  const names = online.map((c) => c.connection.id).join();
  useEffect(() => {
    if (!on) return;
    ask(online);
    const timer = setInterval(() => ask(online), AGAIN_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- again for one that comes back
  }, [on, names, ask]);
  const times = online.flatMap((c) => c.checkedAt ?? []);
  return {
    busy: asking > 0,
    checkedAt: times.length ? Math.min(...times) : null,
    ask: () => ask(online),
  };
}

export function Usage({
  clients,
  start,
  onSettings,
  onClose,
}: {
  clients: Client[];
  /** Opens with this view, not with the last one. */
  start?: 'limits';
  onSettings: (section: 'providers' | 'alone') => void;
  onClose: () => void;
}) {
  const [stored, setView] = useStored('usage-view', 'limits');
  const [forced, setForced] = useState(start);
  const view = forced ?? stored;
  const now = useNow(true, 30_000);
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  const { busy, checkedAt, ask } = useLimits(clients, view === 'limits');
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content
        className="flex h-[min(720px,100vh-64px)] w-[min(1040px,100vw-64px)] max-w-none flex-col gap-0 overflow-hidden bg-background p-0 max-[799px]:w-[calc(100vw-32px)]"
        aria-describedby={undefined}
        // Back to where the focus was, unless another panel took its place.
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (!document.querySelector('[role="dialog"]')) before?.focus();
        }}
      >
        <header className="usage-head">
          <Dialog.Title className="mr-3 text-[15px] font-semibold leading-5">
            Usage
          </Dialog.Title>
          <Segments
            label="View"
            options={VIEWS}
            value={view}
            onChange={(key) => {
              setForced(undefined);
              setView(key);
            }}
          />
          <span className="flex-1" />
          {view === 'limits' && checkedAt && (
            <span className="mr-1 text-xs text-muted-foreground max-[799px]:hidden">
              Checked {dayAndTime(checkedAt, now).replace(/^today /, '')}
            </span>
          )}
          {view === 'limits' && (
            <button
              type="button"
              className="icon-button"
              aria-label={busy ? 'Checking' : 'Check again'}
              title={busy ? 'Checking' : 'Check again'}
              onClick={() => !busy && ask()}
            >
              {busy ? (
                <Spin size={15} />
              ) : (
                <RefreshCw size={15} strokeWidth={1.75} />
              )}
            </button>
          )}
          <IconButton icon={X} label="Close" onClick={onClose} />
        </header>
        <div className="usage-body">
          {view === 'limits' ? (
            <Limits
              clients={clients}
              now={now}
              onAlone={() => onSettings('alone')}
              onProviders={() => onSettings('providers')}
            />
          ) : (
            <p className="text-muted-foreground">
              This version of Agent Kit shows the limits only. The history comes
              with one of the next versions.
            </p>
          )}
        </div>
      </Dialog.Content>
    </Dialog>
  );
}
