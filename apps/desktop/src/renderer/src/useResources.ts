import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Resources } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import { tooOld } from './standing.ts';

// Asks every machine what runs there, as long as somebody can see the answer.

const EVERY_MS = 5000;

const useVisible = () =>
  useSyncExternalStore(
    (listener) => {
      document.addEventListener('visibilitychange', listener);
      return () => document.removeEventListener('visibilitychange', listener);
    },
    () => !document.hidden
  );

/**
 * The last answers by machine. `old`: its service does not know the question.
 * Asks at once when `work` changes.
 */
export function useResources(clients: Client[], work: string) {
  const [known, setKnown] = useState<Record<string, Resources | 'old'>>({});
  const visible = useVisible();
  const online = clients.filter((c) => c.state === 'online' && !tooOld(c));
  const names = online.map((c) => c.connection.id).join();
  useEffect(() => {
    if (!visible) return;
    let open = true;
    const timers = new Map<Client, ReturnType<typeof setTimeout>>();
    const ask = async (client: Client) => {
      const began = Date.now();
      const keep = (answer: Resources | 'old') =>
        open && setKnown((k) => ({ ...k, [client.connection.id]: answer }));
      try {
        keep(
          await client.call<Resources>('GET', 'resources', undefined, 10_000)
        );
      } catch (error) {
        // A newer service connects again, and is then asked again.
        if ((error as { status?: number }).status === 404) return keep('old');
      }
      const wait = Math.max(0, began + EVERY_MS - Date.now());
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
  return known;
}
