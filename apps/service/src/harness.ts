import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach } from 'vitest';
import { WebSocket } from 'ws';
import type {
  Item,
  ItemList,
  ServerEvent,
  StartThread,
  Thread,
} from '@agent-kit/protocol';
import { createFakeAdapter } from './adapters/fake.ts';
import type { Invented } from './resources/index.ts';
import { fakeSources } from './adapters/fake-programs.ts';
import { startService, type Service } from './service.ts';

// A service with the scripted agent and its own data folder, new for every test.

export let home: string;
export let service: Service;
export let fake: ReturnType<typeof createFakeAdapter>;
/** Stands in for Codex, whose threads share one process. */
export let codex: ReturnType<typeof createFakeAdapter>;

/** The numbers of the machine, as a test wants them, and how often they were read. */
export const meter = { numbers: {} as Invented, reads: 0 };
/** The updates that the service started, instead of running them. */
export const launched: { command: string[]; folder: string; log: string }[] =
  [];
export const log: string[] = [];
export const boot = async (
  idleMs?: number,
  withCodex = false,
  signInMs?: number,
  stepMs?: number
) => {
  const programs = join(home, 'programs');
  fake = createFakeAdapter({ programs, stepMs });
  codex = createFakeAdapter({ kind: 'codex', name: 'Codex', programs });
  service = await startService({
    home,
    port: 0,
    machineName: 'test',
    adapters: withCodex ? [fake, codex] : [fake],
    idleMs,
    cacheMs: 0,
    titleMs: 500,
    log: (line) => log.push(line),
    tickMs: 20,
    quietMs: 30,
    watchMs: 10,
    signInMs,
    goneMs: 20,
    sources: fakeSources(programs, ['fake', 'codex']),
    keepMs: 0,
    updates: {
      allowed: true,
      launch: (command, folder, log) => {
        launched.push({ command, folder, log });
        return { pid: process.pid };
      },
      everyMs: 20,
    },
    meter: {
      measure: async () => {
        meter.reads++;
        return meter.numbers;
      },
      check: async () => meter.numbers,
    },
  });
  await service.ready;
};
beforeEach(async () => {
  launched.length = 0;
  home = mkdtempSync(join(tmpdir(), 'agent-kit-'));
  await boot();
});
afterEach(async () => {
  await service.close();
  rmSync(home, { recursive: true, force: true });
});

export const token = () => service.auth.localToken;
export const raw = (path: string, init: RequestInit = {}, bearer = token()) =>
  fetch(`http://127.0.0.1:${service.port}/api/v1/${path}`, {
    ...init,
    headers: { authorization: `Bearer ${bearer}`, ...init.headers },
  });
export const call = async <T>(
  method: string,
  path: string,
  body?: unknown
): Promise<T> => {
  const res = await raw(path, {
    method,
    body: body ? JSON.stringify(body) : undefined,
  });
  const value = await res.json();
  if (!res.ok) throw new Error((value as { error: string }).error);
  return value as T;
};
export const start = (text: string, extra: Partial<StartThread> = {}) =>
  call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    folder: home,
    message: { text },
    ...extra,
  });
export const say = (id: string, text: string, how = 'queue') =>
  call<{ delivery: string }>('POST', `threads/${id}/messages`, { text, how });
export const thread = (id: string) => call<Thread>('GET', `threads/${id}`);
export const items = async (id: string) =>
  (await call<ItemList>('GET', `threads/${id}/items`)).items;
export const until = async (id: string, ...status: Thread['status'][]) => {
  for (let i = 0; i < 400; i++) {
    const t = await thread(id);
    if (status.includes(t.status)) return t;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`${id} never became ${status.join(' or ')}`);
};
/** The items as short words, without the line that begins each turn. */
export const lines = (list: Item[]) =>
  list.flatMap(({ content: c }) =>
    c.kind === 'turn'
      ? []
      : c.kind === 'tool'
        ? `tool:${c.name}`
        : `${c.kind}:${'text' in c ? c.text : ''}`
  );

/** A connected client that keeps what it receives. */
export const connect = async (after?: number) => {
  const events: ServerEvent[] = [];
  const socket = new WebSocket(
    `ws://127.0.0.1:${service.port}/api/v1/events${after === undefined ? '' : `?after=${after}`}`,
    ['agent-kit', `token.${token()}`]
  );
  socket.on('message', (data) => events.push(JSON.parse(String(data))));
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  return { events, socket };
};
export const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));
