import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  PROTOCOL_VERSION,
  type AgentInfo,
  type Machine,
  type Settings,
} from '@agent-kit/protocol';
import type { AgentAdapter } from './adapters/types.ts';
import { createApi } from './api.ts';
import { createAuth } from './auth.ts';
import { UserError } from './common.ts';
import { openDb } from './db.ts';
import { createPeers } from './peers.ts';
import { socketFile } from './system.ts';
import { createThreads } from './threads.ts';
import { createTools } from './tools.ts';
import packageJson from '../package.json' with { type: 'json' };

const PROBE_MS = 60 * 60_000;
const MAX_TURNS_ALONE = 200;

export interface ServiceOptions {
  home: string;
  port: number;
  machineName: string;
  adapters: AgentAdapter[];
  onWorking?: (count: number) => void;
  log?: (line: string) => void;
  idleMs?: number;
  tickMs?: number;
  /** Where other computers reach this port. */
  findAddress?: (port: number) => Promise<string | null>;
  retryMs?: number[];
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
  const auth = createAuth(db, (id) => api.disconnect(id));
  // Up to protocol 2 the app read its token here.
  rmSync(join(home, 'device-token'), { force: true });

  let agents: AgentInfo[] = [];
  let { port } = options;
  let address: string | null = null;
  const machine = (): Machine => ({
    name: machineName,
    address,
    peers: peers.list(),
    protocol: PROTOCOL_VERSION,
    version: packageJson.version,
    agents,
    folders: [
      ...new Set(
        threads
          .list()
          .filter((t) => !t.folder.startsWith(join(home, 'folders')))
          .sort((a, b) => b.createdAt - a.createdAt)
          .map((t) => t.folder)
      ),
    ].slice(0, 30),
    settings: settings(),
  });
  const changed = () => api.publish({ type: 'machine', machine: machine() });
  const settings = (): Settings => ({
    maxTurnsAlone: Number(db.getMeta('maxTurnsAlone') ?? MAX_TURNS_ALONE),
    continueAfterLimit: db.getMeta('continueAfterLimit') === 'true',
  });
  const changeSettings = (change: Partial<Settings>) => {
    const { maxTurnsAlone: max, continueAfterLimit } = change;
    if (max !== undefined) {
      if (!Number.isInteger(max) || max < 0)
        throw new UserError('The number of turns must be 0 or more.');
      db.setMeta('maxTurnsAlone', String(max));
    }
    if (typeof continueAfterLimit === 'boolean')
      db.setMeta('continueAfterLimit', String(continueAfterLimit));
    changed();
    return machine();
  };
  const refreshMachine = async () => {
    [agents, address] = await Promise.all([
      Promise.all(
        adapters.map(async (adapter) => {
          const info = await adapter.probe();
          // Adapters do not know the name, and the person may sit elsewhere.
          const problem = info.problem?.replace(
            'this machine',
            () => machineName
          );
          return { ...info, problem: problem ?? null };
        })
      ),
      options.findAddress?.(port) ?? null,
    ]);
    changed();
    return machine();
  };

  const peerInfo = () => ({
    name: machineName,
    agents: agents.map(({ kind, name, problem, models }) => ({
      kind,
      name,
      problem,
      models,
    })),
  });
  const peers = createPeers({
    db,
    auth,
    info: peerInfo,
    address: () => address,
    onChange: changed,
    onLost: (lost, peer, reason) => tools.lost(lost, peer, reason),
    log,
    retryMs: options.retryMs,
  });

  const refOf = (id: string) => `${machineName}/${id}`;
  const threads = createThreads({
    db,
    home,
    machine: machineName,
    refOf,
    adapters,
    publish: (event) => api.publish(event),
    onWorking: options.onWorking,
    idleMs: options.idleMs,
    tickMs: options.tickMs,
    maxTurnsAlone: () => settings().maxTurnsAlone,
    continueAfterLimit: () => settings().continueAfterLimit,
    onStopped: (thread, outcome, to) => tools.report(thread, outcome, to),
    grantTools: (id) => ({
      url: `http://127.0.0.1:${port}/mcp`,
      token: auth.grantSession(id),
    }),
    revokeTools: (id) => auth.revokeSession(id),
  });
  const tools = createTools({ threads, peers, machine, refOf, log });
  const api = createApi({
    db,
    auth,
    home,
    threads,
    machine,
    refreshMachine,
    changeSettings,
    tools,
    peers,
    peerInfo,
    log,
  });

  threads.recover();
  port = await api.listen(options.port, socketFile(home));
  threads.reportInterrupted();

  const probe = () =>
    refreshMachine()
      .then(() => void peers.refresh())
      .catch((error) => log(`probe failed: ${error}`));
  const firstProbe = probe();
  const timer = setInterval(probe, PROBE_MS);

  return {
    port,
    threads,
    auth,
    peers,
    db,
    ready: firstProbe,
    close: async () => {
      clearInterval(timer);
      peers.close();
      await api.close();
      await threads.close();
      db.close();
    },
  };
}
