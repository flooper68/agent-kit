import { useCallback, useEffect, useRef, useState } from 'react';
import type { UsageReport } from '@agent-kit/protocol';
import { usageKey, type Client } from './client.ts';
import { readStored } from './hooks.ts';
import { tooOld } from './standing.ts';
import { edgesOf, RANGES, type Range, type Report } from './usage.ts';

// Asks every machine what was used there, and keeps the last answers for when a
// machine is away.

type Kept = Partial<Record<Range, Report>>;
const AGAIN_MS = 1000;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface MachineUsage {
  client: Client;
  report: Report | undefined;
  /** Its service does not know this question. */
  old: boolean;
  away: boolean;
}

export function useUsage(clients: Client[], range: Range, on: boolean) {
  const [all, setAll] = useState<Record<string, Kept>>(() =>
    Object.fromEntries(
      clients.map(({ connection: { id } }) => [
        id,
        readStored<Kept>(usageKey(id), {}),
      ])
    )
  );
  const [old, setOld] = useState<string[]>([]);
  const [busy, setBusy] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const latest = useRef(all);
  const shown = useRef(range);
  shown.current = range;
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => void (open.current = false);
  }, []);

  const ask = useCallback(
    async (client: Client, range: Range, read: boolean) => {
      const edges = edgesOf(range, Date.now());
      const report = await client.call<UsageReport>('POST', 'usage', {
        edges,
        read,
      });
      const { id } = client.connection;
      const kept = {
        ...latest.current[id],
        [range]: { ...report, edges, at: Date.now() },
      };
      latest.current = { ...latest.current, [id]: kept };
      if (open.current) setAll(latest.current);
      return report;
    },
    []
  );

  /** Reads what is new there, and shows how far it is. */
  const asking = useRef(new Set<string>());
  const refresh = useCallback(
    async (client: Client) => {
      const { id } = client.connection;
      if (asking.current.has(id)) return;
      asking.current.add(id);
      setBusy([...asking.current]);
      try {
        let report = await ask(client, shown.current, true);
        setOld((old) => old.filter((o) => o !== id));
        while (report.busy && open.current) {
          await wait(AGAIN_MS);
          report = await ask(client, shown.current, false);
        }
        // So that another time is there at once, and also without the machine.
        for (const each of RANGES)
          if (open.current) await ask(client, each, false);
        localStorage.setItem(
          usageKey(id),
          JSON.stringify(latest.current[id] ?? {})
        );
        setProblem(null);
      } catch (error) {
        if ((error as { status?: number }).status === 404)
          setOld((old) => [...new Set([...old, id])]);
        else if (client.state === 'online')
          setProblem((error as Error).message);
      } finally {
        asking.current.delete(id);
        if (open.current) setBusy([...asking.current]);
      }
    },
    [ask]
  );

  const online = clients.filter((c) => c.state === 'online' && !tooOld(c));
  const refreshAll = () => online.forEach((client) => void refresh(client));
  const names = online.map((c) => c.connection.id).join();
  useEffect(() => {
    if (on) refreshAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- again for one that comes back
  }, [on, names, refresh]);

  const machines = clients.map(
    (client): MachineUsage => ({
      client,
      report: all[client.connection.id]?.[range],
      old: tooOld(client) || old.includes(client.connection.id),
      away: client.state !== 'online',
    })
  );
  return { machines, busy: busy.length > 0, problem, refresh: refreshAll };
}
