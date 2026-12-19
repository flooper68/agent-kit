import {
  createServer,
  type AddressInfo,
  type Server,
  type Socket,
} from 'node:net';
import { WS_PROTOCOL } from '@agent-kit/protocol';
import type { Connection } from '../shared.ts';

const MAX_FORWARDS_PER_MACHINE = 24;
const HIGH_WATER = 256 * 1024;
const LOW_WATER = 64 * 1024;
const MAX_TCP_QUEUE = 4 * 1024 * 1024;
const CONNECT_TIMEOUT_MS = 10_000;
const MAX_SOCKETS_PER_LISTENER = 64;

export interface ForwardSpec {
  id: string;
  port: number;
}

interface ActiveListener {
  connectionId: string;
  forwardId: string;
  remotePort: number;
  localPort: number;
  url: string;
  token: string;
  server: Server;
  cleanups: Set<() => void>;
}

const bindOnce = (port: number): Promise<Server> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    const onError = (error: NodeJS.ErrnoException) => {
      server.removeListener('listening', onListening);
      try {
        server.close();
      } catch {
        // Ignore close errors on an unbound server.
      }
      reject(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      // Keep a persistent error handler so runtime errors (e.g. EMFILE) never crash main.
      server.on('error', () => {});
      resolve(server);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });

const listenOnLoopback = async (preferredPort: number): Promise<Server> => {
  if (
    Number.isInteger(preferredPort) &&
    preferredPort >= 1 &&
    preferredPort <= 65535
  ) {
    try {
      return await bindOnce(preferredPort);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EADDRINUSE' && code !== 'EACCES' && code !== 'EPERM')
        throw error;
    }
  }
  return bindOnce(0);
};

const closeEntry = (entry: ActiveListener) => {
  for (const cleanup of [...entry.cleanups]) cleanup();
  entry.cleanups.clear();
  try {
    entry.server.close();
  } catch {
    // Already closed.
  }
};

export class PortForwardManager {
  private readonly listeners = new Map<string, ActiveListener>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly epochs = new Map<string, number>();
  private stopped = false;

  constructor(
    private readonly getConnection: (
      id: string
    ) => Promise<Connection | null | undefined> | Connection | null | undefined
  ) {}

  private key(connectionId: string, forwardId: string) {
    return `${connectionId}\0${forwardId}`;
  }

  private epochOf(connectionId: string) {
    return this.epochs.get(connectionId) ?? 0;
  }

  private bumpEpoch(connectionId: string) {
    this.epochs.set(connectionId, this.epochOf(connectionId) + 1);
  }

  private attachSocket(entry: ActiveListener, tcp: Socket) {
    if (entry.cleanups.size >= MAX_SOCKETS_PER_LISTENER || !entry.url) {
      tcp.destroy();
      return;
    }
    tcp.pause();
    tcp.setNoDelay(true);

    let ws: WebSocket;
    try {
      const wsUrl = `${entry.url.replace(/^http/, 'ws')}/api/v1/forwards/${encodeURIComponent(entry.forwardId)}`;
      ws = new WebSocket(wsUrl, [WS_PROTOCOL, `token.${entry.token}`]);
      ws.binaryType = 'arraybuffer';
    } catch {
      tcp.destroy();
      return;
    }

    let done = false;
    let drainTimer: ReturnType<typeof setInterval> | null = null;
    const connectTimer = setTimeout(() => {
      if (ws.readyState === WebSocket.CONNECTING) teardown(true);
    }, CONNECT_TIMEOUT_MS);
    connectTimer.unref();

    const clearTimers = () => {
      clearTimeout(connectTimer);
      if (drainTimer) {
        clearInterval(drainTimer);
        drainTimer = null;
      }
    };

    const teardown = (destroyTcp: boolean) => {
      if (done) return;
      done = true;
      clearTimers();
      entry.cleanups.delete(forceClose);
      if (destroyTcp) {
        if (!tcp.destroyed) tcp.destroy();
      } else if (!tcp.destroyed) {
        tcp.end();
      }
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        try {
          ws.close(1000);
        } catch {
          // Ignore close errors during teardown.
        }
      }
    };

    const forceClose = () => teardown(true);
    entry.cleanups.add(forceClose);

    ws.addEventListener('open', () => {
      if (done) return;
      clearTimeout(connectTimer);
      tcp.resume();
    });

    ws.addEventListener('message', (event) => {
      if (done || tcp.destroyed || !tcp.writable) return;
      const { data } = event;
      let chunk: Buffer | null = null;
      if (data instanceof ArrayBuffer) {
        if (data.byteLength > 0) chunk = Buffer.from(data);
      } else if (ArrayBuffer.isView(data)) {
        if (data.byteLength > 0) {
          chunk = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
        }
      }
      if (!chunk) return;
      if (tcp.writableLength + chunk.length > MAX_TCP_QUEUE) {
        teardown(true);
        return;
      }
      tcp.write(chunk);
    });

    ws.addEventListener('close', () => teardown(false));
    ws.addEventListener('error', () => teardown(true));

    tcp.on('data', (chunk: Buffer) => {
      if (done || ws.readyState !== WebSocket.OPEN) return;
      ws.send(chunk);
      if (ws.bufferedAmount > HIGH_WATER && !drainTimer) {
        tcp.pause();
        drainTimer = setInterval(() => {
          if (done) {
            clearTimers();
            return;
          }
          if (ws.bufferedAmount < LOW_WATER) {
            clearInterval(drainTimer!);
            drainTimer = null;
            if (!tcp.destroyed) tcp.resume();
          }
        }, 10);
        drainTimer.unref();
      }
    });

    tcp.on('error', () => teardown(true));
    tcp.on('close', () => teardown(true));
  }

  /**
   * Reconciles the local loopback TCP listeners for one remote machine with
   * the service's active forwards list, returning `forwardId -> localPort`.
   */
  sync(
    connectionId: string,
    wanted: ForwardSpec[]
  ): Promise<Record<string, number>> {
    const epoch = this.epochOf(connectionId);
    const prev = this.locks.get(connectionId) ?? Promise.resolve();
    const run = prev
      .catch(() => {})
      .then(() => this.syncNow(connectionId, wanted, epoch));
    this.locks.set(connectionId, run);
    const clear = () => {
      if (this.locks.get(connectionId) === run) {
        this.locks.delete(connectionId);
      }
    };
    void run.then(clear, clear);
    return run;
  }

  private async syncNow(
    connectionId: string,
    rawWanted: ForwardSpec[],
    epoch: number
  ): Promise<Record<string, number>> {
    if (this.stopped || this.epochOf(connectionId) !== epoch) return {};
    const wanted = rawWanted.slice(0, MAX_FORWARDS_PER_MACHINE);
    const wantedIds = new Set(wanted.map((w) => w.id));

    for (const [k, entry] of [...this.listeners]) {
      if (entry.connectionId !== connectionId) continue;
      if (!wantedIds.has(entry.forwardId)) {
        this.listeners.delete(k);
        closeEntry(entry);
      }
    }

    if (wanted.length === 0) return {};

    const conn = await this.getConnection(connectionId);
    if (this.stopped || this.epochOf(connectionId) !== epoch) return {};
    if (!conn) {
      this.clearListeners(connectionId);
      return {};
    }

    const ports: Record<string, number> = {};
    for (const spec of wanted) {
      if (this.stopped || this.epochOf(connectionId) !== epoch) return {};
      const k = this.key(connectionId, spec.id);
      const existing = this.listeners.get(k);
      if (existing && existing.remotePort === spec.port) {
        existing.url = conn.url;
        existing.token = conn.token;
        ports[spec.id] = existing.localPort;
        continue;
      }
      if (existing) {
        this.listeners.delete(k);
        closeEntry(existing);
      }

      const server = await listenOnLoopback(spec.port);
      if (this.stopped || this.epochOf(connectionId) !== epoch) {
        try {
          server.close();
        } catch {
          // Ignore close error.
        }
        return {};
      }
      const localPort = (server.address() as AddressInfo).port;
      const entry: ActiveListener = {
        connectionId,
        forwardId: spec.id,
        remotePort: spec.port,
        localPort,
        url: conn.url,
        token: conn.token,
        server,
        cleanups: new Set(),
      };
      server.on('connection', (tcp) => this.attachSocket(entry, tcp));
      this.listeners.set(k, entry);
      ports[spec.id] = localPort;
    }

    return ports;
  }

  private clearListeners(connectionId: string) {
    for (const [k, entry] of [...this.listeners]) {
      if (entry.connectionId !== connectionId) continue;
      this.listeners.delete(k);
      closeEntry(entry);
    }
  }

  stopForConnection(connectionId: string) {
    this.bumpEpoch(connectionId);
    this.clearListeners(connectionId);
  }

  stopAll() {
    this.stopped = true;
    for (const entry of [...this.listeners.values()]) closeEntry(entry);
    this.listeners.clear();
  }
}
