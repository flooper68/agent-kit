import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Resources } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import { withAnswer, type Known } from './resources.ts';
import { tooOld } from './standing.ts';

// Asks every machine what runs there, as long as somebody can see the answer.

const EVERY_MS = 5000;
/** The processor needs two measurements, so the second one comes sooner. */
const FIRST_MS = 2000;

const useVisible = () =>
  useSyncExternalStore(
    (listener) => {
      document.addEventListener('visibilitychange', listener);
      return () => document.removeEventListener('visibilitychange', listener);
    },
    () => !document.hidden
  );

/** What each machine said last. Asks at once when `work` changes. */
export function useResources(clients: Client[], work: string) {
  const [all, setAll] = useState<Record<string, Known>>({});
  const visible = useVisible();
  const online = clients.filter((c) => c.state === 'online' && !tooOld(c));
  const names = online.map((c) => c.connection.id).join();
  useEffect(() => {
    if (!visible) return;
    let open = true;
    const timers = new Map<Client, ReturnType<typeof setTimeout>>();
    const ask = async (client: Client) => {
      const { id } = client.connection;
      const began = Date.now();
      const keep = (change: (known: Known | undefined) => Known) =>
        open && setAll((all) => ({ ...all, [id]: change(all[id]) }));
      let every = EVERY_MS;
      try {
        const report = await client.call<Resources>(
          'GET',
          'resources',
          undefined,
          10_000
        );
        keep((known) => withAnswer(known, report, Date.now()));
        if (report.processor === undefined) every = FIRST_MS;
      } catch (error) {
        // A newer service connects again, and is then asked again.
        if ((error as { status?: number }).status === 404)
          return keep(() => ({ old: true, since: began, points: [] }));
      }
      const wait = Math.max(0, began + every - Date.now());
      if (open)
        timers.set(
          client,
          setTimeout(() => void ask(client), wait)
        );
    };
    for (const client of online) void ask(client);
    return () => {
      open = false;
      for (const timer of timers.values()) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- again for one that comes back
  }, [visible, names, work]);
  return all;
}
