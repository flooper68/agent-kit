import { spawn, type ChildProcess } from 'node:child_process';
import { createConnection, createServer } from 'node:net';
import { parseSshTarget } from './sshConfig.ts';

export const DEFAULT_SSH_REMOTE_PORT = 4780;
const TUNNEL_START_MS = 15_000;
const POLL_MS = 80;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;

/** All live `ssh` child processes spawned by this process, including in-flight ones. */
const liveProcs = new Set<ChildProcess>();

const isAlive = (proc: ChildProcess) =>
  proc.exitCode === null && proc.signalCode === null;

/** Finds an ephemeral free loopback port on 127.0.0.1. */
export const findFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((err) => {
        if (err) reject(err);
        else if (!port) reject(new Error('Could not allocate a local port.'));
        else resolve(port);
      });
    });
  });

/** Returns true if a TCP listener accepts connections on 127.0.0.1:<port>. */
const probePort = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(400);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });

const sshBinary = () =>
  (process.env.AGENT_KIT_APP_DATA && process.env.AGENT_KIT_SSH_BIN) || 'ssh';

/** Turns raw OpenSSH stderr into a concise, actionable error for the user. */
export const formatSshError = (stderr: string, target: string): string => {
  const clean = stderr.trim();
  if (/permission denied/i.test(clean)) {
    return `SSH authentication failed for ${target}. Check your SSH key or ~/.ssh/config.`;
  }
  if (/could not resolve hostname|name or service not known/i.test(clean)) {
    return `Could not resolve SSH host ${target}.`;
  }
  if (/host key verification failed/i.test(clean)) {
    return `Host key verification failed for ${target}. Connect once in a terminal (\`ssh ${target}\`) to trust the host.`;
  }
  if (/connection refused/i.test(clean)) {
    return `SSH connection to ${target} was refused.`;
  }
  if (
    /could not request local forwarding|address already in use/i.test(clean)
  ) {
    return `Could not open the local SSH tunnel for ${target}.`;
  }
  if (/operation timed out|connection timed out/i.test(clean)) {
    return `SSH connection to ${target} timed out.`;
  }
  const firstLine = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  return firstLine
    ? `SSH failed for ${target}: ${firstLine}`
    : `Could not open an SSH tunnel to ${target}.`;
};

export interface ActiveTunnel {
  localPort: number;
  url: string;
  proc: ChildProcess;
  stop: () => void;
}

const killProcess = (proc: ChildProcess) => {
  if (!isAlive(proc)) return;
  try {
    proc.kill('SIGTERM');
  } catch {
    return;
  }
  const timer = setTimeout(() => {
    if (isAlive(proc)) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // Already gone.
      }
    }
  }, 2_000);
  timer.unref();
  proc.once('exit', () => clearTimeout(timer));
};

/**
 * Spawns a single local loopback SSH forward:
 * `127.0.0.1:<localPort> -> 127.0.0.1:<remotePort>` over `target`.
 */
export async function openSshTunnel(
  target: string,
  remotePort = DEFAULT_SSH_REMOTE_PORT,
  timeoutMs = TUNNEL_START_MS,
  signal?: AbortSignal
): Promise<ActiveTunnel> {
  if (signal?.aborted) {
    throw new Error('SSH tunnel cancelled.');
  }
  const parsed = parseSshTarget(target);
  if (!parsed) {
    throw new Error('Enter an SSH host alias or user@host.');
  }
  if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
    throw new Error('The remote service port must be between 1 and 65535.');
  }
  const localPort = await findFreePort();
  if (signal?.aborted) {
    throw new Error('SSH tunnel cancelled.');
  }
  const args = [
    '-N',
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ClearAllForwardings=no',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ForwardX11=no',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
    '-L',
    `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
    ...(parsed.port !== undefined ? ['-p', String(parsed.port)] : []),
    '--',
    parsed.destination,
  ];
  const proc = spawn(sshBinary(), args, {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  liveProcs.add(proc);
  let stderr = '';
  proc.stderr?.on('data', (chunk: Buffer) => {
    if (stderr.length < 4_000) stderr += chunk.toString('utf8');
  });

  // Listen to 'close' (not 'exit') so stderr finishes draining before reporting errors.
  const closed: {
    done: {
      code: number | null;
      signal: NodeJS.Signals | null;
      err?: Error;
    } | null;
  } = { done: null };
  proc.once('error', (err) => {
    liveProcs.delete(proc);
    closed.done = { code: null, signal: null, err };
  });
  proc.once('close', (code, sig) => {
    liveProcs.delete(proc);
    closed.done ??= { code, signal: sig };
  });

  const onAbort = () => killProcess(proc);
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (signal?.aborted) {
        killProcess(proc);
        throw new Error('SSH tunnel cancelled.');
      }
      if (closed.done) {
        if (
          closed.done.err &&
          (closed.done.err as NodeJS.ErrnoException).code === 'ENOENT'
        ) {
          throw new Error('OpenSSH (`ssh`) is not installed on this computer.');
        }
        throw new Error(formatSshError(stderr, parsed.canonical));
      }
      if (await probePort(localPort)) {
        if (signal?.aborted || closed.done || !isAlive(proc)) {
          killProcess(proc);
          throw new Error(
            signal?.aborted
              ? 'SSH tunnel cancelled.'
              : formatSshError(stderr, parsed.canonical)
          );
        }
        return {
          localPort,
          url: `http://127.0.0.1:${localPort}`,
          proc,
          stop: () => killProcess(proc),
        };
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }

    killProcess(proc);
    throw new Error(
      stderr.trim()
        ? formatSshError(stderr, parsed.canonical)
        : `Timed out waiting for SSH tunnel to ${parsed.canonical}.`
    );
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

interface ManagedTunnel {
  target: string;
  remotePort: number;
  active: ActiveTunnel | null;
  controller: AbortController | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  retryMs: number;
  stopped: boolean;
}

/**
 * Supervises one persistent local SSH tunnel per saved SSH machine without
 * blocking IPC calls or exposing unbound loopback ports while offline.
 */
export class SshTunnelManager {
  private tunnels = new Map<string, ManagedTunnel>();
  private listeners = new Set<(id: string) => void>();

  /** Called whenever a supervised tunnel comes online after connecting/reconnecting. */
  onReady(listener: (id: string) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private notifyReady(id: string) {
    for (const listener of [...this.listeners]) listener(id);
  }

  /** Live loopback URL for `id`, or `null` if no tunnel is currently running. */
  urlOf(id: string): string | null {
    const entry = this.tunnels.get(id);
    return entry?.active && isAlive(entry.active.proc)
      ? entry.active.url
      : null;
  }

  /** Adopts an already-opened pairing tunnel under `id` and begins supervising it. */
  adopt(
    id: string,
    target: string,
    remotePort: number,
    active: ActiveTunnel
  ): string {
    this.stop(id);
    const entry: ManagedTunnel = {
      target,
      remotePort,
      active,
      controller: null,
      retryTimer: null,
      retryMs: RETRY_BASE_MS,
      stopped: false,
    };
    this.tunnels.set(id, entry);
    this.watch(id, entry, active);
    return active.url;
  }

  /**
   * Synchronously returns the live loopback URL for `id`, or `''` if the tunnel
   * is connecting/backing off (kicking off background supervision without blocking).
   */
  ensure(
    id: string,
    target: string,
    remotePort = DEFAULT_SSH_REMOTE_PORT
  ): string {
    const existing = this.tunnels.get(id);
    if (
      existing &&
      !existing.stopped &&
      existing.target === target &&
      existing.remotePort === remotePort
    ) {
      if (existing.active && isAlive(existing.active.proc)) {
        return existing.active.url;
      }
      // Respect active start or exponential backoff instead of spawning duplicates.
      if (!existing.controller && !existing.retryTimer) {
        this.start(id, existing);
      }
      return '';
    }

    if (existing) this.stop(id);
    const entry: ManagedTunnel = {
      target,
      remotePort,
      active: null,
      controller: null,
      retryTimer: null,
      retryMs: RETRY_BASE_MS,
      stopped: false,
    };
    this.tunnels.set(id, entry);
    this.start(id, entry);
    return '';
  }

  private start(id: string, entry: ManagedTunnel) {
    if (entry.stopped || entry.controller) return;
    if (entry.retryTimer) {
      clearTimeout(entry.retryTimer);
      entry.retryTimer = null;
    }
    const controller = new AbortController();
    entry.controller = controller;
    void openSshTunnel(
      entry.target,
      entry.remotePort,
      TUNNEL_START_MS,
      controller.signal
    )
      .then((active) => {
        if (entry.controller === controller) entry.controller = null;
        if (entry.stopped || this.tunnels.get(id) !== entry) {
          active.stop();
          return;
        }
        entry.active = active;
        entry.retryMs = RETRY_BASE_MS;
        this.watch(id, entry, active);
        this.notifyReady(id);
      })
      .catch(() => {
        if (entry.controller === controller) entry.controller = null;
        if (!entry.stopped && this.tunnels.get(id) === entry) {
          this.scheduleRetry(id, entry);
        }
      });
  }

  private watch(id: string, entry: ManagedTunnel, active: ActiveTunnel) {
    const onExit = () => {
      if (entry.active !== active) return;
      entry.active = null;
      if (entry.stopped || this.tunnels.get(id) !== entry) return;
      this.scheduleRetry(id, entry);
    };
    if (!isAlive(active.proc)) {
      onExit();
      return;
    }
    active.proc.once('exit', onExit);
  }

  private scheduleRetry(id: string, entry: ManagedTunnel) {
    if (entry.stopped || entry.retryTimer) return;
    const wait = entry.retryMs;
    entry.retryMs = Math.min(entry.retryMs * 2, RETRY_MAX_MS);
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = null;
      if (!entry.stopped && this.tunnels.get(id) === entry) {
        this.start(id, entry);
      }
    }, wait);
    entry.retryTimer.unref();
  }

  /**
   * Synchronously detaches `id` from supervision (stopping retries and aborting
   * in-flight connects) and returns the live `ActiveTunnel` if one is open so the
   * caller can send a brief revocation request before calling `stop()`.
   */
  detach(id: string): ActiveTunnel | null {
    const entry = this.tunnels.get(id);
    if (!entry) return null;
    entry.stopped = true;
    if (entry.retryTimer) {
      clearTimeout(entry.retryTimer);
      entry.retryTimer = null;
    }
    entry.controller?.abort();
    entry.controller = null;
    const active =
      entry.active && isAlive(entry.active.proc) ? entry.active : null;
    entry.active = null;
    this.tunnels.delete(id);
    return active;
  }

  /** Stops the tunnel for `id` and cancels any pending connects or retries. */
  stop(id: string) {
    this.detach(id)?.stop();
  }

  /** Stops all active and in-flight SSH tunnels (called before app quit). */
  stopAll() {
    for (const id of [...this.tunnels.keys()]) this.stop(id);
    for (const proc of [...liveProcs]) killProcess(proc);
  }
}

export const sshTunnels = new SshTunnelManager();
