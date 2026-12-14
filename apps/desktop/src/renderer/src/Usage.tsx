import { useCallback, useEffect, useState } from 'react';
import { Dialog } from '@agent-kit/ui';
import { RefreshCw, X } from 'lucide-react';
import type { Client } from './client.ts';
import { History, UsageFilters, chosenOf, type Filter } from './History.tsx';
import { useNow, useStored } from './hooks.ts';
import { Limits } from './Limits.tsx';
import { IconButton, Segments, Spin } from './ui.tsx';
import { useUsage } from './useUsage.ts';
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

const ALL: Filter = { machines: null, kind: null, range: 30 };

export function Usage({
  clients,
  start,
  onSettings,
  onClose,
}: {
  clients: Client[];
  /** Opens with this view, not with the last one. */
  start?: 'limits';
  onSettings: (section: 'machines' | 'providers' | 'alone') => void;
  onClose: () => void;
}) {
  const [stored, setView] = useStored('usage-view', 'cost');
  const [forced, setForced] = useState(start);
  const view = forced ?? stored;
  const now = useNow(true, 30_000);
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  const limits = useLimits(clients, view === 'limits');
  const [kept, setFilter] = useStored('usage-filter', ALL);
  // Without the machines that are not there any more.
  const ids = kept.machines?.filter((id) =>
    clients.some((c) => c.connection.id === id)
  );
  const filter = { ...kept, machines: ids?.length ? ids : null };
  const usage = useUsage(clients, filter.range, view !== 'limits');
  const unit = view === 'cost' ? 'cost' : 'tokens';
  const choose = (view: string) => {
    setForced(undefined);
    setView(view);
  };
  const times =
    view === 'limits'
      ? [limits.checkedAt]
      : chosenOf(usage.machines, filter).map(({ report }) => report?.readAt);
  const known = times.filter((t) => typeof t === 'number');
  const at = known.length
    ? dayAndTime(Math.min(...known), now).replace(/^today /, '')
    : null;
  const { busy, refresh } =
    view === 'limits' ? { busy: limits.busy, refresh: limits.ask } : usage;
  const word =
    view === 'limits'
      ? busy
        ? 'Checking'
        : 'Check again'
      : busy
        ? 'Reading'
        : 'Read again';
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
        <header
          className="usage-head"
          data-filters={view !== 'limits' || undefined}
        >
          <Dialog.Title className="mr-3 text-[15px] font-semibold leading-5">
            Usage
          </Dialog.Title>
          <Segments
            label="View"
            options={VIEWS}
            value={view}
            onChange={choose}
          />
          <span className="flex-1 max-[799px]:hidden" />
          {view !== 'limits' && (
            <div className="use-filters">
              <UsageFilters
                unit={unit}
                machines={usage.machines}
                filter={filter}
                now={now}
                onChange={setFilter}
              />
            </div>
          )}
          {view === 'limits' && at && (
            <span className="mr-1 text-xs text-muted-foreground max-[799px]:hidden">
              Checked {at}
            </span>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label={word}
            data-tip={
              view !== 'limits' && !busy && at
                ? `${word}. Last read ${at}`
                : word
            }
            onClick={() => !busy && refresh()}
          >
            {busy ? (
              <Spin size={15} />
            ) : (
              <RefreshCw size={15} strokeWidth={1.75} />
            )}
          </button>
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
            <History
              unit={unit}
              machines={usage.machines}
              filter={filter}
              now={now}
              busy={busy}
              problem={usage.problem}
              onChange={setFilter}
              onView={choose}
              onRefresh={refresh}
              onSettings={onSettings}
            />
          )}
        </div>
      </Dialog.Content>
    </Dialog>
  );
}
