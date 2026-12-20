import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { ElasticDriverInfo } from '@agent-kit/protocol';
import type {
  DriverBuildRequest,
  DriverCreateRequest,
  DriverInspectResult,
  DriverInstanceHandle,
  DriverListedInstance,
  DriverPoolProxyHandle,
  DriverPoolProxyRequest,
  DriverWakeOptions,
  ElasticDriver,
} from './driver.ts';
import {
  createDriverRegistry,
  dispatchSidecarRequest,
  type SidecarMessage,
  type SidecarMethod,
  type SidecarRequest,
} from './sidecar.ts';

export interface ElasticSidecarClientOptions {
  /** Run drivers in-process instead of forking a child process (useful for unit tests). */
  inProcess?: boolean;
  /** Custom driver registry for in-process mode or tests. */
  drivers?: ElasticDriver[];
  /** Explicit path to the sidecar script to fork (defaults to `./sidecar.ts`). */
  sidecarPath?: string;
  /** Optional argv passed to the forked sidecar script (e.g. `['elastic-sidecar']`). */
  sidecarArgs?: string[];
  stateDir?: string;
  defaultDockerfilePath?: string;
  defaultServiceBundlePath?: string;
  /** Default RPC timeout in ms (default 120s; `buildImage` uses 10 min). */
  timeoutMs?: number;
  log?: (line: string) => void;
}

export interface ElasticSidecarClient {
  probeAll(): Promise<ElasticDriverInfo[]>;
  probe(
    driver: string,
    driverConfig?: Record<string, unknown>
  ): Promise<ElasticDriverInfo>;
  buildImage(
    driver: string,
    req: DriverBuildRequest,
    onLog: (line: string) => void
  ): Promise<{ imageTag: string; workerUrl?: string }>;
  ensurePoolProxy(
    driver: string,
    req: DriverPoolProxyRequest
  ): Promise<DriverPoolProxyHandle>;
  removePoolProxy(
    driver: string,
    poolId: string,
    driverConfig?: Record<string, unknown>
  ): Promise<void>;
  create(
    driver: string,
    req: DriverCreateRequest
  ): Promise<DriverInstanceHandle>;
  destroy(
    driver: string,
    externalId: string,
    driverConfig?: Record<string, unknown>
  ): Promise<void>;
  inspect(
    driver: string,
    externalId: string,
    driverConfig?: Record<string, unknown>
  ): Promise<DriverInspectResult>;
  list(
    driver: string,
    poolId?: string,
    driverConfig?: Record<string, unknown>
  ): Promise<DriverListedInstance[]>;
  logs(
    driver: string,
    externalId: string,
    tail?: number,
    driverConfig?: Record<string, unknown>
  ): Promise<string>;
  sleep(
    driver: string,
    externalId: string,
    driverConfig?: Record<string, unknown>
  ): Promise<void>;
  wake(
    driver: string,
    externalId: string,
    opts?: DriverWakeOptions
  ): Promise<DriverInstanceHandle>;
  deleteDisk(
    driver: string,
    diskId: string,
    driverConfig?: Record<string, unknown>
  ): Promise<void>;
  close(): Promise<void>;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  onLog?: (line: string) => void;
  timer: NodeJS.Timeout;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const BUILD_TIMEOUT_MS = 600_000;

const attachLineDrain = (
  stream: NodeJS.ReadableStream | null,
  onLine: (line: string) => void
) => {
  if (!stream) return;
  let partial = '';
  stream.on('data', (chunk: Buffer) => {
    partial += chunk.toString('utf8');
    const lines = partial.split(/\r?\n/);
    partial = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim()) onLine(line);
    }
  });
  stream.on('end', () => {
    if (partial.trim()) onLine(partial);
    partial = '';
  });
};

export function createSidecarClient(
  options: ElasticSidecarClientOptions = {}
): ElasticSidecarClient {
  const log = options.log ?? (() => {});
  const defaultTimeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  if (options.inProcess || options.drivers) {
    const registry = createDriverRegistry({
      stateDir: options.stateDir,
      defaultDockerfilePath: options.defaultDockerfilePath,
      defaultServiceBundlePath: options.defaultServiceBundlePath,
      drivers: options.drivers,
    });

    const invoke = <T>(
      method: SidecarMethod,
      driver: string | undefined,
      params: Record<string, unknown> | undefined,
      onLog?: (line: string) => void
    ): Promise<T> =>
      dispatchSidecarRequest(
        registry,
        {
          kind: 'req',
          id: randomBytes(6).toString('hex'),
          method,
          driver,
          params,
        },
        onLog ?? (() => {})
      ) as Promise<T>;

    return {
      probeAll: () => invoke('probeAll', undefined, undefined),
      probe: (driver, driverConfig) =>
        invoke('probe', driver, { driverConfig }),
      buildImage: (driver, req, onLog) =>
        invoke('buildImage', driver, { req }, onLog),
      ensurePoolProxy: (driver, req) =>
        invoke('ensurePoolProxy', driver, { req }),
      removePoolProxy: async (driver, poolId, driverConfig) => {
        await invoke('removePoolProxy', driver, { poolId, driverConfig });
      },
      create: (driver, req) => invoke('create', driver, { req }),
      destroy: async (driver, externalId, driverConfig) => {
        await invoke('destroy', driver, { externalId, driverConfig });
      },
      inspect: (driver, externalId, driverConfig) =>
        invoke('inspect', driver, { externalId, driverConfig }),
      list: (driver, poolId, driverConfig) =>
        invoke('list', driver, { poolId, driverConfig }),
      logs: (driver, externalId, tail, driverConfig) =>
        invoke('logs', driver, { externalId, tail, driverConfig }),
      sleep: async (driver, externalId, driverConfig) => {
        await invoke('sleep', driver, { externalId, driverConfig });
      },
      wake: (driver, externalId, opts) =>
        invoke('wake', driver, { externalId, opts }),
      deleteDisk: async (driver, diskId, driverConfig) => {
        await invoke('deleteDisk', driver, { diskId, driverConfig });
      },
      close: async () => {},
    };
  }

  const sidecarPath =
    options.sidecarPath ??
    fileURLToPath(new URL('./sidecar.ts', import.meta.url));
  let child: ChildProcess | null = null;
  let spawningProc: ChildProcess | null = null;
  let backoffTimer: NodeJS.Timeout | null = null;
  let starting: Promise<ChildProcess> | null = null;
  let closed = false;
  let restartCount = 0;
  let lastCrashAt = 0;
  const pending = new Map<string, PendingCall>();

  const rejectAllPending = (reason: string) => {
    for (const [id, call] of pending) {
      clearTimeout(call.timer);
      call.reject(new Error(reason));
      pending.delete(id);
    }
  };

  const ensureChild = (): Promise<ChildProcess> => {
    if (closed) return Promise.reject(new Error('Elastic sidecar is closed.'));
    if (child && child.connected && !child.killed) {
      return Promise.resolve(child);
    }
    if (starting) return starting;

    starting = new Promise<ChildProcess>((resolveStart, rejectStart) => {
      const now = Date.now();
      if (now - lastCrashAt > 60_000) restartCount = 0;
      const delay =
        restartCount === 0 ? 0 : Math.min(5_000, 250 * 2 ** (restartCount - 1));

      const spawnNow = () => {
        backoffTimer = null;
        if (closed) {
          rejectStart(new Error('Elastic sidecar is closed.'));
          return;
        }
        const env: NodeJS.ProcessEnv = { ...process.env };
        if (options.stateDir)
          env.AGENT_KIT_ELASTIC_STATE_DIR = options.stateDir;
        if (options.defaultDockerfilePath)
          env.AGENT_KIT_WORKER_DOCKERFILE = options.defaultDockerfilePath;
        if (options.defaultServiceBundlePath)
          env.AGENT_KIT_SERVICE_BUNDLE = options.defaultServiceBundlePath;

        const proc = fork(sidecarPath, options.sidecarArgs ?? [], {
          env,
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        });
        spawningProc = proc;

        let ready = false;
        const readyTimer = setTimeout(() => {
          if (!ready) {
            if (spawningProc === proc) spawningProc = null;
            proc.kill('SIGTERM');
            rejectStart(new Error('Elastic sidecar failed to start in time.'));
          }
        }, 15_000);
        readyTimer.unref();

        // Drain BOTH stdout and stderr so a chatty driver can never deadlock on a full pipe.
        attachLineDrain(proc.stdout, (line) =>
          log(`[elastic-sidecar] ${line}`)
        );
        attachLineDrain(proc.stderr, (line) =>
          log(`[elastic-sidecar] ${line}`)
        );

        proc.on('message', (raw: unknown) => {
          const msg = raw as SidecarMessage;
          if (!msg || typeof msg !== 'object') return;
          if (msg.kind === 'ready') {
            if (!ready) {
              ready = true;
              clearTimeout(readyTimer);
              if (spawningProc === proc) spawningProc = null;
              if (closed) {
                proc.kill('SIGTERM');
                rejectStart(new Error('Elastic sidecar is closed.'));
                return;
              }
              child = proc;
              resolveStart(proc);
            }
            return;
          }
          if (msg.kind === 'log') {
            pending.get(msg.id)?.onLog?.(msg.line);
            return;
          }
          if (msg.kind === 'res') {
            const call = pending.get(msg.id);
            if (!call) return;
            clearTimeout(call.timer);
            pending.delete(msg.id);
            if (msg.ok) call.resolve(msg.result);
            else call.reject(new Error(msg.error));
          }
        });

        proc.on('error', (err) => {
          clearTimeout(readyTimer);
          if (spawningProc === proc) spawningProc = null;
          if (!ready) rejectStart(err);
          log(`[elastic-sidecar] error: ${err.message}`);
        });

        proc.on('exit', (code, signal) => {
          clearTimeout(readyTimer);
          const wasActive = child === proc;
          if (wasActive) child = null;
          if (spawningProc === proc) spawningProc = null;
          if (!closed && wasActive) {
            restartCount++;
            lastCrashAt = Date.now();
          }
          const reason = `Elastic sidecar exited (code=${code}, signal=${signal}).`;
          if (!ready) rejectStart(new Error(reason));
          // Only reject in-flight RPCs when the currently active child exited.
          if (wasActive) rejectAllPending(reason);
        });
      };

      if (delay > 0) {
        backoffTimer = setTimeout(spawnNow, delay);
        backoffTimer.unref();
      } else {
        spawnNow();
      }
    }).finally(() => {
      starting = null;
    });

    return starting;
  };

  const rpc = async <T>(
    method: SidecarMethod,
    driver: string | undefined,
    params: Record<string, unknown> | undefined,
    opts?: { timeoutMs?: number; onLog?: (line: string) => void }
  ): Promise<T> => {
    const proc = await ensureChild();
    const id = randomBytes(8).toString('hex');
    const timeoutMs = opts?.timeoutMs ?? defaultTimeout;

    return new Promise<T>((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectCall(new Error(`Elastic sidecar RPC timed out: ${method}`));
      }, timeoutMs);
      timer.unref();

      pending.set(id, {
        resolve: resolveCall as (v: unknown) => void,
        reject: rejectCall,
        onLog: opts?.onLog,
        timer,
      });

      const req: SidecarRequest = { kind: 'req', id, method, driver, params };
      proc.send(req, (err) => {
        if (err) {
          clearTimeout(timer);
          pending.delete(id);
          rejectCall(err);
        }
      });
    });
  };

  const killProc = (proc: ChildProcess | null) => {
    if (!proc || proc.killed || proc.exitCode !== null)
      return Promise.resolve();
    return new Promise<void>((resolveExit) => {
      const force = setTimeout(() => {
        proc.kill('SIGKILL');
        resolveExit();
      }, 3_000);
      force.unref();
      proc.once('exit', () => {
        clearTimeout(force);
        resolveExit();
      });
      proc.kill('SIGTERM');
    });
  };

  return {
    probeAll: () => rpc('probeAll', undefined, undefined),
    probe: (driver, driverConfig) => rpc('probe', driver, { driverConfig }),
    buildImage: (driver, req, onLog) =>
      rpc(
        'buildImage',
        driver,
        { req },
        { timeoutMs: BUILD_TIMEOUT_MS, onLog }
      ),
    ensurePoolProxy: (driver, req) => rpc('ensurePoolProxy', driver, { req }),
    removePoolProxy: async (driver, poolId, driverConfig) => {
      await rpc('removePoolProxy', driver, { poolId, driverConfig });
    },
    create: (driver, req) =>
      rpc('create', driver, { req }, { timeoutMs: 180_000 }),
    destroy: async (driver, externalId, driverConfig) => {
      await rpc('destroy', driver, { externalId, driverConfig });
    },
    inspect: (driver, externalId, driverConfig) =>
      rpc('inspect', driver, { externalId, driverConfig }),
    list: (driver, poolId, driverConfig) =>
      rpc('list', driver, { poolId, driverConfig }),
    logs: (driver, externalId, tail, driverConfig) =>
      rpc('logs', driver, { externalId, tail, driverConfig }),
    sleep: async (driver, externalId, driverConfig) => {
      await rpc(
        'sleep',
        driver,
        { externalId, driverConfig },
        { timeoutMs: 210_000 }
      );
    },
    wake: (driver, externalId, opts) =>
      rpc('wake', driver, { externalId, opts }, { timeoutMs: 180_000 }),
    deleteDisk: async (driver, diskId, driverConfig) => {
      await rpc('deleteDisk', driver, { diskId, driverConfig });
    },
    async close() {
      closed = true;
      if (backoffTimer) {
        clearTimeout(backoffTimer);
        backoffTimer = null;
      }
      rejectAllPending('Elastic sidecar shutting down.');
      const procs = new Set<ChildProcess>();
      if (child) procs.add(child);
      if (spawningProc) procs.add(spawningProc);
      child = null;
      spawningProc = null;
      await Promise.all([...procs].map((p) => killProc(p)));
    },
  };
}
