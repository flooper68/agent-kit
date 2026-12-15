import { closeSync, openSync, readSync, statfsSync, statSync } from 'node:fs';
import { freemem, release, totalmem, type } from 'node:os';
import { join } from 'node:path';
import type { Diagnostics, Machine } from '@agent-kit/protocol';
import type { Db } from './db.ts';
import type { Events } from './events.ts';
import type { Threads } from './threads.ts';
import { databaseFile } from './system.ts';

// The facts of a report, field by field. What is not named here cannot get
// into it, also when the log says more.

export const logPath = (home: string) => join(home, 'service.log');

const size = (path: string) => {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};

export function diagnosticsOf({
  home,
  db,
  threads,
  machine,
  events,
  startedAt,
}: {
  home: string;
  db: Db;
  threads: Threads;
  machine: () => Machine;
  events: Events['list'];
  startedAt: number;
}): Diagnostics {
  const { version, protocol, agents, peers } = machine();
  const list = threads.list().filter((t) => !t.archived);
  const happened = events();
  let diskFree: number | null = null;
  try {
    const disk = statfsSync(home);
    diskFree = disk.bavail * disk.bsize;
  } catch {
    // Not known here.
  }
  return {
    version,
    protocol,
    system: `${type()} ${release().split(/[-+]/)[0]}`,
    startedAt,
    endedUnexpectedly:
      happened.findLast((e) => e.kind === 'ended unexpectedly')?.at ?? null,
    agents: agents.map((a) => ({
      kind: a.kind,
      version: a.version,
      installed: a.installed,
      signedIn: a.signedIn,
      on: !a.off,
    })),
    threads: list.length,
    working: list.filter((t) => t.status === 'working').length,
    waiting: list.filter((t) => t.status === 'needs_you').length,
    peers: peers.length,
    outbox: Number(db.one('SELECT count(*) AS n FROM outbox')?.n ?? 0),
    databaseBytes: size(databaseFile(home)),
    logBytes: size(logPath(home)),
    memory: { free: freemem(), total: totalmem() },
    diskFree,
    events: happened.map(({ at, kind, agent, code, place, times }) => ({
      at,
      kind,
      ...(agent && { agent }),
      ...(code && { code }),
      ...(place && { place }),
      ...(times && { times }),
    })),
  };
}

/** The last lines of the log, without reading all of a large one. */
export function lastLines(path: string, count: number) {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return [];
  }
  try {
    const length = statSync(path).size;
    const want = Math.min(length, 256 * 1024);
    const buffer = Buffer.alloc(want);
    readSync(fd, buffer, 0, want, length - want);
    const lines = buffer.toString('utf8').split('\n');
    // The first may be cut, and the last is empty after a newline.
    if (want < length) lines.shift();
    if (lines.at(-1) === '') lines.pop();
    return lines.slice(-count);
  } finally {
    closeSync(fd);
  }
}
