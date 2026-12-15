import { useCallback, useEffect, useState } from 'react';
import { Client } from './client.ts';

/** One client per service this app knows. They live as long as the window. */
const clients = new Map<string, Client>();

const connection = async (id: string) =>
  (await window.desktop.connections()).find((c) => c.id === id);

export function useClients() {
  const [, draw] = useState(0);
  const [known, setKnown] = useState(false);

  const refresh = useCallback(async () => {
    const connections = await window.desktop.connections();
    for (const found of connections) {
      const client = clients.get(found.id);
      if (client) {
        client.reconnect();
        continue;
      }
      const added = new Client(found, () => connection(found.id));
      added.changed.subscribe(() => draw((n) => n + 1));
      clients.set(found.id, added);
    }
    for (const [id, client] of clients)
      if (!connections.some((c) => c.id === id)) {
        client.close();
        client.forget();
        clients.delete(id);
      }
    setKnown(true);
    draw((n) => n + 1);
  }, []);

  useEffect(() => {
    void refresh();
    // Somebody looks at it, or the network is back: no reason to wait longer.
    const now = () => clients.forEach((client) => client.reconnect());
    window.addEventListener('focus', now);
    window.addEventListener('online', now);
    const again = () => void refresh();
    window.addEventListener('agent-kit-machines', again);
    return () => {
      window.removeEventListener('agent-kit-machines', again);
      window.removeEventListener('focus', now);
      window.removeEventListener('online', now);
    };
  }, [refresh]);
  return { clients: [...clients.values()], known, refresh };
}
