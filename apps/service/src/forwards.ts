import { createConnection, type Socket } from 'node:net';
import { WebSocket } from 'ws';
import type { CreatePortForward, PortForward } from '@agent-kit/protocol';
import { newId, UserError } from './common.ts';

const MAX_FORWARDS = 24;
const MAX_SOCKETS_PER_FORWARD = 64;
const MAX_LABEL = 60;
const HIGH_WATER = 256 * 1024;
const LOW_WATER = 64 * 1024;
const MAX_PENDING_BYTES = 256 * 1024;
const CONNECT_TIMEOUT_MS = 10_000;
const HEARTBEAT_MS = 30_000;
const DRAIN_GRACE_MS = 2_000;

interface Bridge {
  deviceId: string;
  close: () => void;
  terminate: () => void;
}

interface LiveForward {
  info: PortForward;
  bridges: Map<WebSocket, Bridge>;
}

export type Forwards = ReturnType<typeof createForwards>;

const parsePort = (value: unknown, servicePort: number) => {
  let n: number;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && /^\d+$/.test(value.trim()))
    n = Number(value.trim());
  else throw new UserError('Port must be a whole number from 1 to 65535.');
  if (!Number.isInteger(n) || n < 1 || n > 65535)
    throw new UserError('Port must be a whole number from 1 to 65535.');
  if (servicePort > 0 && n === servicePort)
    throw new UserError('The Agent Kit service port cannot be forwarded.');
  return n;
};

const cleanLabel = (value: unknown): string | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new UserError('The label must be text.');
  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed ? trimmed.slice(0, MAX_LABEL) : undefined;
};

const toBuffer = (data: Buffer | ArrayBuffer | Buffer[]): Buffer => {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
};

export function createForwards(deps: {
  hasThread: (threadId: string) => boolean;
  isRemote?: (threadId: string) => boolean;
  attachRemote?: (
    forward: PortForward,
    ws: WebSocket,
    deviceId: string
  ) => boolean;
  servicePort: () => number;
  onChange: (forwards: PortForward[]) => void;
  log?: (line: string) => void;
}) {
  const live = new Map<string, LiveForward>();

  const list = (threadId?: string): PortForward[] =>
    [...live.values()]
      .filter((f) => (threadId ? f.info.threadId === threadId : true))
      .map((f) => ({ ...f.info }))
      .sort((a, b) => a.createdAt - b.createdAt || a.port - b.port);

  const notify = () => deps.onChange(list());

  const has = (id: string) => live.has(id);

  const get = (id: string): PortForward | undefined => {
    const found = live.get(id);
    return found ? { ...found.info } : undefined;
  };

  const create = (input: CreatePortForward): PortForward => {
    const threadId =
      typeof input.threadId === 'string' ? input.threadId.trim() : '';
    if (!threadId || !deps.hasThread(threadId))
      throw new UserError('That thread does not exist on this machine.', 404);
    const port = parsePort(input.port, deps.servicePort());
    const label = cleanLabel(input.label);

    // Idempotent per (threadId, port): reuse the existing forward if already open.
    for (const existing of live.values()) {
      if (existing.info.threadId === threadId && existing.info.port === port) {
        if (label !== undefined && existing.info.label !== label) {
          existing.info.label = label;
          notify();
        }
        return { ...existing.info };
      }
    }

    if (live.size >= MAX_FORWARDS)
      throw new UserError(
        `At most ${MAX_FORWARDS} ports can be forwarded on one machine at once.`,
        409
      );

    const remote = deps.isRemote?.(threadId) === true;
    const info: PortForward = {
      id: newId('fwd'),
      threadId,
      port,
      ...(label && { label }),
      ...(remote && { remote: true }),
      createdAt: Date.now(),
    };
    live.set(info.id, { info, bridges: new Map() });
    notify();
    return { ...info };
  };

  const dropEntry = (entry: LiveForward) => {
    live.delete(entry.info.id);
    for (const bridge of [...entry.bridges.values()]) bridge.close();
    entry.bridges.clear();
  };

  const close = (id: string) => {
    const entry = live.get(id);
    if (!entry) throw new UserError('That port forward does not exist.', 404);
    dropEntry(entry);
    notify();
  };

  const closeForThread = (threadId: string) => {
    let removed = 0;
    for (const entry of [...live.values()]) {
      if (entry.info.threadId !== threadId) continue;
      dropEntry(entry);
      removed++;
    }
    if (removed > 0) notify();
    return removed;
  };

  const closeOwned = (
    threadId: string,
    which: { id?: string; port?: number }
  ): PortForward => {
    let match: LiveForward | undefined;
    if (which.id) {
      const byId = live.get(which.id);
      if (byId && byId.info.threadId === threadId) match = byId;
    } else if (which.port !== undefined) {
      const port = parsePort(which.port, deps.servicePort());
      match = [...live.values()].find(
        (f) => f.info.threadId === threadId && f.info.port === port
      );
    }
    if (!match)
      throw new UserError(
        'No matching active port forward for this thread.',
        404
      );
    const info = { ...match.info };
    dropEntry(match);
    notify();
    return info;
  };

  /**
   * Bridges one authenticated app WebSocket to loopback (`127.0.0.1`, falling
   * back to `::1` on pre-connect `ECONNREFUSED` for IPv6-only dev servers).
   */
  const attach = (id: string, ws: WebSocket, deviceId: string) => {
    const entry = live.get(id);
    if (!entry) {
      ws.close(1008, 'Unknown port forward');
      return;
    }
    if (entry.bridges.size >= MAX_SOCKETS_PER_FORWARD) {
      ws.close(1013, 'Too many connections');
      return;
    }

    if (entry.info.remote && deps.attachRemote) {
      const ok = deps.attachRemote(entry.info, ws, deviceId);
      if (!ok) {
        ws.close(1011, 'Elastic instance is not running');
        return;
      }
      entry.bridges.set(ws, {
        deviceId,
        close: () => {
          entry.bridges.delete(ws);
          if (ws.readyState === WebSocket.OPEN) ws.close(1000);
        },
        terminate: () => {
          entry.bridges.delete(ws);
          ws.terminate();
        },
      });
      ws.once('close', () => entry.bridges.delete(ws));
      return;
    }

    let tcp: Socket | null = null;
    let connected = false;
    let done = false;
    let closingGraceTimer: ReturnType<typeof setTimeout> | null = null;
    const pending: Buffer[] = [];
    let pendingBytes = 0;

    const connectTimer = setTimeout(() => {
      if (!connected) cleanup(1011, 'Timed out connecting to local port');
    }, CONNECT_TIMEOUT_MS);
    connectTimer.unref();

    let alive = true;
    ws.on('pong', () => (alive = true));
    const pingTimer = setInterval(() => {
      if (done) return;
      if (!alive) {
        cleanup();
        return;
      }
      alive = false;
      if (ws.readyState === WebSocket.OPEN) ws.ping();
    }, HEARTBEAT_MS);
    pingTimer.unref();

    const clearTimers = () => {
      clearTimeout(connectTimer);
      clearInterval(pingTimer);
      if (closingGraceTimer) {
        clearTimeout(closingGraceTimer);
        closingGraceTimer = null;
      }
    };

    const cleanup = (code?: number, reason?: string) => {
      if (done) return;
      done = true;
      clearTimers();
      pending.length = 0;
      entry.bridges.delete(ws);
      if (tcp && !tcp.destroyed) tcp.destroy();
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        if (code !== undefined) ws.close(code, reason);
        else ws.terminate();
      }
    };

    const bridge: Bridge = {
      deviceId,
      close: () => cleanup(1001, 'Port forward stopped'),
      terminate: () => cleanup(),
    };
    entry.bridges.set(ws, bridge);

    const dial = (host: '127.0.0.1' | '::1', allowFallback: boolean) => {
      const sock = createConnection({ host, port: entry.info.port });
      sock.setNoDelay(true);
      tcp = sock;

      sock.on('connect', () => {
        if (done || tcp !== sock) {
          sock.destroy();
          return;
        }
        connected = true;
        clearTimeout(connectTimer);
        let paused = false;
        while (pending.length > 0 && !done) {
          const chunk = pending.shift()!;
          pendingBytes -= chunk.length;
          if (!sock.write(chunk)) paused = true;
        }
        if (!paused) ws.resume();
      });

      sock.on('data', (chunk: Buffer) => {
        if (done || tcp !== sock || ws.readyState !== WebSocket.OPEN) return;
        ws.send(chunk, { binary: true }, () => {
          if (!done && ws.bufferedAmount < LOW_WATER && sock.isPaused()) {
            sock.resume();
          }
        });
        if (ws.bufferedAmount > HIGH_WATER) sock.pause();
      });

      sock.on('drain', () => {
        if (!done && tcp === sock) ws.resume();
      });

      sock.on('end', () => {
        if (done || tcp !== sock) return;
        if (ws.readyState === WebSocket.OPEN) ws.close(1000);
        // Keep the bridge registered until ws finishes closing so revocation/shutdown
        // can terminate it immediately, with a short safety timeout.
        closingGraceTimer ??= setTimeout(() => cleanup(), DRAIN_GRACE_MS);
        closingGraceTimer.unref();
      });

      sock.on('error', (error: NodeJS.ErrnoException) => {
        if (done || tcp !== sock) return;
        if (!connected && allowFallback && error.code === 'ECONNREFUSED') {
          sock.destroy();
          dial('::1', false);
          return;
        }
        deps.log?.(`forward ${id} tcp error: ${error.message}`);
        cleanup(
          1011,
          error.code === 'ECONNREFUSED'
            ? 'Port is not listening'
            : 'Connection failed'
        );
      });

      sock.on('close', () => {
        if (done || tcp !== sock) return;
        if (ws.readyState === WebSocket.OPEN) ws.close(1000);
        closingGraceTimer ??= setTimeout(() => cleanup(), DRAIN_GRACE_MS);
        closingGraceTimer.unref();
      });
    };

    ws.on('message', (data, isBinary) => {
      if (done || !isBinary) return;
      const buf = toBuffer(data as Buffer | ArrayBuffer | Buffer[]);
      if (!buf.length) return;
      if (!connected) {
        pending.push(buf);
        pendingBytes += buf.length;
        if (pendingBytes >= MAX_PENDING_BYTES) ws.pause();
        return;
      }
      if (!tcp || tcp.destroyed || !tcp.writable) return;
      if (!tcp.write(buf)) ws.pause();
    });

    ws.on('close', () => {
      if (done) return;
      if (!tcp || !connected || tcp.destroyed || tcp.writableLength === 0) {
        cleanup();
        return;
      }
      // Flush remaining outbound bytes to upstream, then destroy if peer stalls.
      const sock = tcp;
      sock.once('finish', () => cleanup());
      sock.end();
      closingGraceTimer ??= setTimeout(() => cleanup(), DRAIN_GRACE_MS);
      closingGraceTimer.unref();
    });

    ws.on('error', () => {
      cleanup();
    });

    dial('127.0.0.1', true);
  };

  /** Revoked app token: immediately terminate all active tunnel sockets for that device. */
  const disconnect = (deviceId: string) => {
    for (const entry of live.values()) {
      for (const bridge of [...entry.bridges.values()]) {
        if (bridge.deviceId === deviceId) bridge.terminate();
      }
    }
  };

  const closeAll = () => {
    for (const entry of [...live.values()]) dropEntry(entry);
  };

  return {
    list,
    has,
    get,
    create,
    close,
    closeForThread,
    closeOwned,
    attach,
    disconnect,
    closeAll,
  };
}
