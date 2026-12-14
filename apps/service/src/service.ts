import { chmodSync, mkdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import {
  PROTOCOL_VERSION,
  type AgentInfo,
  type Machine,
} from '@agent-kit/protocol';
import type { AgentAdapter } from './adapters/types.ts';
import { createApi } from './api.ts';
import { createAuth } from './auth.ts';
import { openDb } from './db.ts';
import { createThreads } from './threads.ts';
import packageJson from '../package.json' with { type: 'json' };

const PROBE_MS = 60 * 60_000;

export interface ServiceOptions {
  home: string;
  port: number;
  machineName: string;
  adapters: AgentAdapter[];
  onWorking?: (count: number) => void;
  log?: (line: string) => void;
  idleMs?: number;
}

export type Service = Awaited<ReturnType<typeof startService>>;

export async function startService(options: ServiceOptions) {
  const { home, adapters, machineName } = options;
  const log = options.log ?? (() => {});
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  for (const folder of ['attachments', 'folders'])
    mkdirSync(join(home, folder), { recursive: true });

  const db = openDb(join(home, 'agent-kit.db'));
  const auth = createAuth(db, home);
  auth.ensureLocalToken();

  let agents: AgentInfo[] = [];
  const machine = (): Machine => ({
    name: machineName,
    protocol: PROTOCOL_VERSION,
    version: packageJson.version,
    agents,
    folders: [
      ...new Set(
        threads
          .list()
          .filter((t) => !t.ownFolder)
          .sort((a, b) => b.createdAt - a.createdAt)
          .map((t) => t.folder)
      ),
    ].slice(0, 30),
  });
  const refreshMachine = async () => {
    agents = await Promise.all(adapters.map((adapter) => adapter.probe()));
    api.publish({ type: 'machine', machine: machine() });
    return machine();
  };

  const threads = createThreads({
    db,
    home,
    adapters,
    publish: (event) => api.publish(event),
    onWorking: options.onWorking,
    idleMs: options.idleMs,
  });
  const api = createApi({
    db,
    auth,
    home,
    threads,
    machine,
    refreshMachine,
    log,
  });

  threads.recover();
  await new Promise<void>((resolve, reject) => {
    api.server.once('error', reject);
    // Only this computer can connect. Tailscale publishes the port to the others.
    api.server.listen(options.port, '127.0.0.1', resolve);
  });
  const { port } = api.server.address() as AddressInfo;
  threads.reportInterrupted();

  const probe = () =>
    refreshMachine().catch((error) => log(`probe failed: ${error}`));
  const firstProbe = probe();
  const timer = setInterval(probe, PROBE_MS);

  return {
    port,
    threads,
    auth,
    db,
    ready: firstProbe,
    close: async () => {
      clearInterval(timer);
      await api.close();
      await threads.close();
      db.close();
    },
  };
}
