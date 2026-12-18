import { useCallback, useEffect, useState } from 'react';
import { Client } from './client.ts';

/** One client per service this app knows. They live as long as the window. */
const clients = new Map<string, Client>();

const connection = async (id: string) =>
  (await window.desktop.connections()).find((c) => c.id === id);

const sameConnection = (a: Client['connection'], b: Client['connection']) =>
  a.url === b.url &&
  a.token === b.token &&
  a.ssh?.target === b.ssh?.target &&
  a.ssh?.remotePort === b.ssh?.remotePort;

export function useClients() {
  const [, draw] = useState(0);
  const [known, setKnown] = useState(false);

  const refresh = useCallback(async () => {
    const connections = await window.desktop.connections();
    for (const found of connections) {
      const client = clients.get(found.id);
      if (client) {
        if (!sameConnection(client.connection, found)) {
          // Transport, target, or token changed (e.g. Tailscale <-> SSH re-pair).
          client.close();
          const replaced = new Client(found, () => connection(found.id));
          replaced.changed.subscribe(() => draw((n) => n + 1));
          clients.set(found.id, replaced);
        } else {
          client.reconnect();
        }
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
    const offSsh = window.desktop.onSshReady((id) => {
      const client = clients.get(id);
      if (client) client.reconnect();
      else void refresh();
    });
    return () => {
      offSsh();
      window.removeEventListener('agent-kit-machines', again);
      window.removeEventListener('focus', now);
      window.removeEventListener('online', now);
    };
  }, [refresh]);
  return { clients: [...clients.values()], known, refresh };
}
