import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { basename, join } from 'node:path';
import { WebSocket } from 'ws';
import {
  createSidecarClient,
  parseCloudflareConfig,
  type DriverInstanceHandle,
  type DriverPoolProxyHandle,
  type DriverTlsOptions,
  type ElasticDriver,
  type ElasticSidecarClient,
} from '@agent-kit/elastic';
import {
  WORKER_TOKEN_HEADER,
  PROXY_ADMIN_TOKEN_HEADER,
  type AgentKind,
  type ContextDetail,
  type ContextUse,
  type CreateTerminal,
  type EgressAuditEntry,
  type EgressRule,
  type ElasticDriverInfo,
  type ElasticInstance,
  type ElasticKind,
  type ElasticLimits,
  type ElasticMachine,
  type ElasticMachineSummary,
  type ElasticProviderConfig,
  type Folders,
  type McpAppResource,
  type McpAppToolInfo,
  type McpAppToolResult,
  type NetworkConfig,
  type PermissionLevel,
  type ProxyPoolConfig,
  type ServerEvent,
  type Terminal,
  type Thread,
  type WakePhase,
  type WorkerCommand,
  type WorkerCommandResponse,
  type WorkerHealth,
  type WorkerPollResponse,
  type WorkspaceSearch,
  type WorkspaceSource,
} from '@agent-kit/protocol';
import type {
  AgentEvent,
  AgentSession,
  SessionConfig,
} from '../adapters/types.ts';
import { LEVELS, newId, UserError } from '../common.ts';
import type { Db, StoredElasticInstance } from '../db.ts';
import type { Files } from '../files.ts';
import { createElasticSecrets } from './secrets.ts';
import { MAX_SESSION_TOTAL_BYTES } from './session-bundle.ts';

// Main-machine Elastic Controller (`apps/service/src/elastic/controller.ts`).
// Owns ElasticMachine CRUD, secretless DAM proxy config, container/pod lifecycle
// via the bundled sidecar, active-only long-poll, verbatim MCP & CLI relays,
// Claude session bundle sync, usage rollups, and WS terminal/forward bridging.

const DEFAULT_WORKER_IMAGE = 'agent-kit-worker:latest';
const HEALTH_POLL_INTERVAL_MS = 250;
const HEALTH_TIMEOUT_MS = 60_000;
const SWEEP_INTERVAL_MS = 15_000;

const DEFAULT_LIMITS: ElasticLimits = {
  maxInstances: 3,
  maxThreadsPerInstance: 1,
  whenFull: 'queue',
  cpu: 2,
  memoryMb: 2048,
  idleSleepSec: 0,
  idleDestroySec: 900,
  destroyOnSettle: true,
  maxLifetimeSec: 14_400,
  maxPermission: 'full',
};

const DEFAULT_MANAGED_LIMITS: ElasticLimits = {
  maxInstances: 1,
  maxThreadsPerInstance: 0,
  whenFull: 'queue',
  cpu: 2,
  memoryMb: 2048,
  diskGb: 10,
  idleSleepSec: 900,
  idleDestroySec: 0,
  destroyOnSettle: false,
  maxLifetimeSec: 0,
  keepAwake: false,
  maxPermission: 'full',
};

const DEFAULT_NETWORK: NetworkConfig = {
  ingressMode: 'none',
  egressMode: 'allowlist',
  egressRules: [],
};

const DEFAULT_MANAGED_NETWORK: NetworkConfig = {
  ingressMode: 'port-forward',
  egressMode: 'open',
  egressRules: [],
};

export interface ElasticMachineInput {
  name: string;
  kind?: ElasticMachine['kind'];
  driver: string;
  driverConfig?: Record<string, unknown>;
  dockerfile?: string;
  image?: string;
  setupScript?: string;
  defaultCwd?: string;
  env?: Record<string, string>;
  network?: Partial<NetworkConfig>;
  limits?: Partial<ElasticLimits>;
  providers?: ElasticProviderConfig[];
  /** Write-only secrets saved to `elastic-secrets.json` (never stored in SQLite). */
  secrets?: Record<string, string | null>;
}

export interface ElasticControllerDeps {
  db: Db;
  home: string;
  files: Files;
  registerHidden: (secret: string) => void;
  publish: (event: ServerEvent) => void;
  onChange: () => void;
  /** Runs a relayed `/mcp` JSON-RPC request on the main service for `threadId`. */
  handleMcp: (
    threadId: string,
    body: unknown
  ) => Promise<{ status: number; body: unknown }>;
  /** Runs a relayed `/api/v1/outside` request with strictly sandboxed `Caller`. */
  handleOutside: (
    threadId: string,
    body: unknown
  ) => Promise<{ status: number; body: unknown }>;
  /** Optional custom drivers (e.g. unit/E2E tests) instead of forking the real sidecar. */
  drivers?: ElasticDriver[];
  /** Optional explicit sidecar script + args (defaults to `process.argv[1] elastic-sidecar`). */
  sidecarPath?: string;
  sidecarArgs?: string[];
  defaultDockerfilePath?: string;
  defaultServiceBundlePath?: string;
  /** Optional sweep interval override for tests. */
  sweepMs?: number;
  /** Called when an elastic instance is destroyed or paused so host-side forwards for its thread are closed. */
  onInstanceDestroyed?: (threadId: string) => void;
  /** Returns true if any active port forward exists for this instance (`threadId` for scalable, `null` for managed machine). */
  hasActiveForwards?: (machineId: string, threadId: string | null) => boolean;
  log?: (line: string) => void;
}

export type ElasticController = ReturnType<typeof createElasticController>;

interface HttpResp {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

const rawHttpRequest = (
  urlStr: string,
  opts: {
    method?: string;
    headers?: Record<string, string>;
    body?: Buffer | string;
    tls?: DriverTlsOptions | null;
    timeoutMs?: number;
    maxBytes?: number;
    signal?: AbortSignal;
  } = {}
): Promise<HttpResp> =>
  new Promise((resolveReq, rejectReq) => {
    if (opts.signal?.aborted) {
      return rejectReq(new Error('Request aborted.'));
    }
    const url = new URL(urlStr);
    const isHttps = url.protocol === 'https:';
    const maxBytes = opts.maxBytes ?? 16 * 1024 * 1024;
    const payload =
      opts.body === undefined
        ? undefined
        : Buffer.isBuffer(opts.body)
          ? opts.body
          : Buffer.from(opts.body, 'utf8');
    const headers: Record<string, string> = {
      ...opts.headers,
      ...(payload !== undefined && {
        'content-length': String(payload.byteLength),
      }),
    };
    const transport = isHttps ? https : http;
    let settled = false;
    const done = (err: Error | null, value?: HttpResp) => {
      if (settled) return;
      settled = true;
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
      if (err) rejectReq(err);
      else resolveReq(value!);
    };
    const onAbort = () => {
      req.destroy(new Error('Request aborted.'));
      done(new Error('Request aborted.'));
    };
    const req = transport.request(
      {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: opts.method ?? 'GET',
        headers,
        timeout: opts.timeoutMs ?? 35_000,
        ...(isHttps && opts.tls
          ? {
              ca: opts.tls.ca,
              cert: opts.tls.cert,
              key: opts.tls.key,
              rejectUnauthorized: opts.tls.rejectUnauthorized ?? true,
            }
          : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (c) => {
          const buf = Buffer.from(c);
          total += buf.byteLength;
          if (total > maxBytes) {
            const err = new Error(
              `Worker response exceeded ${maxBytes} byte limit.`
            );
            res.destroy(err);
            req.destroy(err);
            done(err);
            return;
          }
          chunks.push(buf);
        });
        res.on('error', (err) => done(err));
        res.on('end', () =>
          done(null, {
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          })
        );
      }
    );
    if (opts.signal)
      opts.signal.addEventListener('abort', onAbort, { once: true });
    req.on('timeout', () => {
      const err = new Error(
        `Worker request timed out: ${opts.method ?? 'GET'} ${url.pathname}`
      );
      req.destroy(err);
      done(err);
    });
    req.on('error', (err) => done(err));
    if (payload !== undefined) req.write(payload);
    req.end();
  });

const streamFileUpload = (
  urlStr: string,
  filePath: string,
  headers: Record<string, string>,
  tls?: DriverTlsOptions | null
): Promise<HttpResp> =>
  new Promise((resolveReq, rejectReq) => {
    const url = new URL(urlStr);
    const isHttps = url.protocol === 'https:';
    const size = statSync(filePath).size;
    const transport = isHttps ? https : http;
    const req = transport.request(
      {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'PUT',
        headers: {
          ...headers,
          'content-type': 'application/octet-stream',
          'content-length': String(size),
        },
        timeout: 120_000,
        ...(isHttps && tls
          ? {
              ca: tls.ca,
              cert: tls.cert,
              key: tls.key,
              rejectUnauthorized: tls.rejectUnauthorized ?? true,
            }
          : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.from(c)));
        res.on('error', rejectReq);
        res.on('end', () =>
          resolveReq({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          })
        );
      }
    );
    req.on('error', rejectReq);
    const rs = createReadStream(filePath);
    rs.on('error', (err) => {
      req.destroy(err);
      rejectReq(err);
    });
    rs.pipe(req);
  });

const toPublicInstance = (
  inst: StoredElasticInstance,
  threadIds?: string[],
  liveMetrics?: { cpuPercent?: number; memoryMb?: number },
  phase?: WakePhase
): ElasticInstance => ({
  id: inst.id,
  machineId: inst.machineId,
  providerId: inst.externalId ?? '',
  threadIds: threadIds ?? (inst.threadId ? [inst.threadId] : []),
  state: inst.state,
  ...(phase && { phase }),
  createdAt: inst.startedAt,
  startedAt: inst.startedAt,
  lastActiveAt: inst.lastActiveAt,
  ...(inst.stoppedAt !== null && { endedAt: inst.stoppedAt }),
  ...(inst.error && { error: inst.error }),
  tokensIn: 0,
  tokensOut: 0,
  costUsd: 0,
  ...(liveMetrics?.cpuPercent !== undefined && {
    cpuPercent: liveMetrics.cpuPercent,
  }),
  ...(liveMetrics?.memoryMb !== undefined && {
    memoryMb: liveMetrics.memoryMb,
  }),
});

const validateLimits = (
  base: ElasticLimits,
  patch?: Partial<ElasticLimits>,
  kind: ElasticKind = 'scalable'
): ElasticLimits => {
  const next: ElasticLimits = { ...base, ...(patch ?? {}) };
  if (kind === 'managed') {
    if (patch?.maxInstances !== undefined && patch.maxInstances !== 1) {
      throw new UserError('Managed machines always run a single instance.');
    }
    next.maxInstances = 1;
    next.maxThreadsPerInstance = 0;
    next.destroyOnSettle = false;
  }
  if (
    !Number.isInteger(next.maxInstances) ||
    next.maxInstances < 1 ||
    next.maxInstances > 100
  ) {
    throw new UserError('maxInstances must be an integer between 1 and 100.');
  }
  if (
    !Number.isInteger(next.maxThreadsPerInstance) ||
    next.maxThreadsPerInstance < (kind === 'managed' ? 0 : 1) ||
    next.maxThreadsPerInstance > 100
  ) {
    throw new UserError(
      kind === 'managed'
        ? 'maxThreadsPerInstance must be an integer from 0 to 100.'
        : 'maxThreadsPerInstance must be an integer between 1 and 100.'
    );
  }
  if (next.whenFull !== 'reject' && next.whenFull !== 'queue') {
    throw new UserError('whenFull must be "reject" or "queue".');
  }
  if (!LEVELS.includes(next.maxPermission)) {
    throw new UserError('Invalid maxPermission.');
  }
  if (
    next.cpu !== undefined &&
    (typeof next.cpu !== 'number' || next.cpu <= 0 || next.cpu > 64)
  ) {
    throw new UserError('cpu must be a positive number up to 64.');
  }
  if (
    next.memoryMb !== undefined &&
    (!Number.isInteger(next.memoryMb) ||
      next.memoryMb < 128 ||
      next.memoryMb > 262_144)
  ) {
    throw new UserError('memoryMb must be an integer between 128 and 262144.');
  }
  if (
    next.diskGb !== undefined &&
    (typeof next.diskGb !== 'number' ||
      !Number.isFinite(next.diskGb) ||
      next.diskGb < 1 ||
      next.diskGb > 10_000)
  ) {
    throw new UserError('diskGb must be a number between 1 and 10000.');
  }
  if (next.keepAwake !== undefined && typeof next.keepAwake !== 'boolean') {
    throw new UserError('keepAwake must be a boolean.');
  }
  for (const field of [
    'idleSleepSec',
    'idleDestroySec',
    'maxLifetimeSec',
  ] as const) {
    const val = next[field];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
      throw new UserError(`${field} must be a non-negative number.`);
    }
  }
  if (next.allowedAgents !== undefined) {
    const valid: readonly AgentKind[] = ['claude', 'codex', 'antigravity'];
    if (
      !Array.isArray(next.allowedAgents) ||
      next.allowedAgents.some((a) => !valid.includes(a))
    ) {
      throw new UserError('allowedAgents must be a list of valid agents.');
    }
  }
  return next;
};

const validateNetwork = (
  base: NetworkConfig,
  patch?: Partial<NetworkConfig>
): NetworkConfig => {
  const next: NetworkConfig = {
    ...base,
    ...(patch ?? {}),
    egressRules: patch?.egressRules ?? base.egressRules,
  };
  if (next.ingressMode !== 'none' && next.ingressMode !== 'port-forward') {
    throw new UserError(
      'network.ingressMode must be "none" or "port-forward".'
    );
  }
  if (next.egressMode !== 'open' && next.egressMode !== 'allowlist') {
    throw new UserError('network.egressMode must be "open" or "allowlist".');
  }
  if (!Array.isArray(next.egressRules)) {
    throw new UserError('network.egressRules must be a list.');
  }
  for (const r of next.egressRules) {
    if (
      !r ||
      typeof r !== 'object' ||
      typeof r.id !== 'string' ||
      !r.id.trim() ||
      typeof r.name !== 'string' ||
      !Array.isArray(r.hosts) ||
      r.hosts.some((h) => typeof h !== 'string' || !h.trim())
    ) {
      throw new UserError('Each egress rule needs id, name, and hosts.');
    }
    if (
      r.inject !== undefined &&
      (!r.inject ||
        typeof r.inject !== 'object' ||
        typeof r.inject.envVar !== 'string' ||
        typeof r.inject.placeholder !== 'string' ||
        typeof r.inject.secretKey !== 'string')
    ) {
      throw new UserError('Invalid egress rule injection config.');
    }
  }
  return next;
};

const validateProviders = (input: unknown): ElasticProviderConfig[] => {
  if (!Array.isArray(input)) {
    throw new UserError('providers must be a list.');
  }
  const validKinds: readonly AgentKind[] = ['claude', 'codex', 'antigravity'];
  const validModes = ['setup-token', 'api-key', 'persistent'] as const;
  return input.map((p) => {
    if (
      !p ||
      typeof p !== 'object' ||
      !validKinds.includes((p as ElasticProviderConfig).kind) ||
      !validModes.includes((p as ElasticProviderConfig).mode)
    ) {
      throw new UserError('Invalid provider configuration.');
    }
    const prov = p as ElasticProviderConfig;
    if (prov.secretKey !== undefined && typeof prov.secretKey !== 'string') {
      throw new UserError('provider.secretKey must be a string.');
    }
    return {
      kind: prov.kind,
      mode: prov.mode,
      ...(prov.secretKey && { secretKey: prov.secretKey }),
    };
  });
};

const validateEnvMap = (input: unknown): Record<string, string> => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new UserError('env must be a key-value map of strings.');
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (typeof v !== 'string') {
      throw new UserError(`env.${k} must be a string.`);
    }
    out[k] = v;
  }
  return out;
};

const validateSecretsMap = (input: unknown): Record<string, string | null> => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new UserError('secrets must be a key-value map.');
  }
  const out: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (v !== null && typeof v !== 'string') {
      throw new UserError(`secrets.${k} must be a string or null.`);
    }
    out[k] = v;
  }
  return out;
};

const safeWsCloseCode = (code: number): number =>
  code === 1000 ||
  (code >= 1001 && code <= 1003) ||
  (code >= 1007 && code <= 1014) ||
  (code >= 3000 && code <= 4999)
    ? code
    : 1011;

const safeWsCloseReason = (reason: Buffer | string): string => {
  const str = Buffer.isBuffer(reason) ? reason.toString('utf8') : reason;
  if (Buffer.byteLength(str, 'utf8') <= 120) return str;
  return Buffer.from(str, 'utf8').subarray(0, 120).toString('utf8');
};

const MAX_WS_PENDING_BYTES = 1024 * 1024;
const MAX_GUEST_FILE_BYTES = 50 * 1024 * 1024;

/**
 * Synthesizes automatic DAM egress rules & container dummy placeholders for
 * configured providers (e.g. Claude `setup-token` or `api-key`) when not
 * explicitly overridden by a user rule.
 */
const resolveEffectiveRulesAndEnv = (
  machine: ElasticMachine,
  hasSecret: (key: string) => boolean
): {
  rules: EgressRule[];
  containerEnv: Record<string, string>;
  secretKeys: string[];
  needsProxy: boolean;
} => {
  const rules: EgressRule[] = machine.network.egressRules.map((r) => ({
    ...r,
  }));
  const containerEnv: Record<string, string> = { ...machine.env };
  const secretKeys = new Set<string>();

  for (const r of rules) {
    if (r.inject) {
      secretKeys.add(r.inject.secretKey);
      containerEnv[r.inject.envVar] = r.inject.placeholder;
    }
  }

  for (const prov of machine.providers) {
    if (prov.kind === 'claude' && prov.secretKey && hasSecret(prov.secretKey)) {
      const hasAnthropicInjectRule = rules.some(
        (r) =>
          Boolean(r.inject) &&
          r.hosts.some((h) => h.toLowerCase() === 'api.anthropic.com')
      );
      if (prov.mode === 'setup-token') {
        const placeholder = 'sk-ant-oat01-akproxy-claude-placeholder';
        containerEnv.CLAUDE_CODE_OAUTH_TOKEN = placeholder;
        containerEnv.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
        secretKeys.add(prov.secretKey);
        if (!hasAnthropicInjectRule) {
          rules.push({
            id: 'auto-claude-oauth',
            name: 'Anthropic API (Claude setup-token)',
            hosts: ['api.anthropic.com'],
            methods: ['GET', 'POST'],
            pathPrefixes: ['/v1/'],
            inject: {
              envVar: 'CLAUDE_CODE_OAUTH_TOKEN',
              placeholder,
              secretKey: prov.secretKey,
              target: 'bearer',
            },
          });
        }
      } else if (prov.mode === 'api-key') {
        const placeholder = 'sk-ant-api03-akproxy-claude-placeholder';
        containerEnv.ANTHROPIC_API_KEY = placeholder;
        containerEnv.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
        secretKeys.add(prov.secretKey);
        if (!hasAnthropicInjectRule) {
          rules.push({
            id: 'auto-claude-apikey',
            name: 'Anthropic API (API key)',
            hosts: ['api.anthropic.com'],
            methods: ['GET', 'POST'],
            pathPrefixes: ['/v1/'],
            inject: {
              envVar: 'ANTHROPIC_API_KEY',
              placeholder,
              secretKey: prov.secretKey,
              target: 'header',
              headerName: 'x-api-key',
            },
          });
        }
      }
    }
  }

  const needsProxy =
    machine.network.egressMode === 'allowlist' ||
    rules.some((r) => Boolean(r.inject));

  return { rules, containerEnv, secretKeys: [...secretKeys], needsProxy };
};

interface WaitQueueEntry {
  threadId: string;
  resolve: () => void;
  reject: (err: Error) => void;
}

interface ThreadSubscriber {
  threadId: string;
  agent: AgentKind;
  model: string | null;
  folder: string;
  syncSessionOnTurnEnd: boolean;
  getSessionId: () => string | null;
  setSessionId: (sid: string | null) => void;
  isTurnActive: () => boolean;
  setTurnActive: (active: boolean) => void;
  getBackgroundTasks: () => number;
  setBackgroundTasks: (count: number) => void;
  getLastTurnUsage: () => ContextUse | null;
  setLastTurnUsage: (usage: ContextUse | null) => void;
  onResumeMissed?: (sessionId: string) => void;
  emit: (ev: AgentEvent) => void;
  onClosed: (reason?: string) => void;
}

interface InstanceHub {
  inst: StoredElasticInstance;
  subscribers: Map<string, ThreadSubscriber>;
  stop: () => void;
  kick: () => void;
  isActive: () => boolean;
  notifyAllClosed: (reason?: string) => void;
}

interface ManagedWakeEntry {
  promise: Promise<StoredElasticInstance>;
  abort: AbortController;
  waiters: Set<AbortController>;
}

export function createElasticController(deps: ElasticControllerDeps) {
  const log = deps.log ?? (() => {});
  const secrets = createElasticSecrets({
    home: deps.home,
    registerHidden: deps.registerHidden,
    log,
  });

  const sidecar: ElasticSidecarClient = createSidecarClient({
    drivers: deps.drivers,
    sidecarPath: deps.sidecarPath,
    sidecarArgs: deps.sidecarArgs,
    stateDir: join(deps.home, 'elastic'),
    defaultDockerfilePath: deps.defaultDockerfilePath,
    defaultServiceBundlePath: deps.defaultServiceBundlePath,
    log,
  });

  let cachedDrivers: ElasticDriverInfo[] | null = null;
  const poolProxies = new Map<string, DriverPoolProxyHandle>();
  const waitQueues = new Map<string, WaitQueueEntry[]>();
  const reservedSlots = new Map<string, number>();
  const activeWakeAborts = new Map<
    string,
    Set<{ machineId: string; abort: AbortController }>
  >();
  const inFlightWakes = new Map<string, Promise<StoredElasticInstance>>();
  const inFlightManagedWakes = new Map<string, ManagedWakeEntry>();
  const destroyingInstances = new Map<string, Promise<void>>();
  const sleepingInstances = new Set<string>();
  const removingMachines = new Set<string>();
  const instanceHubs = new Map<string, InstanceHub>();
  const activeTerminalsByInstance = new Map<string, Set<WebSocket>>();
  let closed = false;

  const registerWakeAbort = (
    threadId: string,
    machineId: string,
    abort: AbortController
  ) => {
    const entry = { machineId, abort };
    let set = activeWakeAborts.get(threadId);
    if (!set) {
      set = new Set();
      activeWakeAborts.set(threadId, set);
    }
    set.add(entry);
    return () => {
      set!.delete(entry);
      if (set!.size === 0) activeWakeAborts.delete(threadId);
    };
  };

  const closeInstanceTerminals = (instanceId: string) => {
    const sockets = activeTerminalsByInstance.get(instanceId);
    if (!sockets) return;
    activeTerminalsByInstance.delete(instanceId);
    for (const ws of [...sockets]) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.close(1000, 'Elastic instance stopped');
        } else {
          ws.terminate();
        }
      } catch {
        ws.terminate();
      }
    }
  };

  const safeParseJson = <T>(body: Buffer): Partial<T> & { error?: string } => {
    if (!body.byteLength)
      return { error: 'Empty worker response' } as Partial<T> & {
        error?: string;
      };
    try {
      return JSON.parse(body.toString('utf8')) as Partial<T> & {
        error?: string;
      };
    } catch {
      return {
        error: body.toString('utf8').trim().slice(0, 200),
      } as Partial<T> & { error?: string };
    }
  };

  const registerInstanceSecrets = (inst: StoredElasticInstance) => {
    if (inst.workerToken) deps.registerHidden(inst.workerToken);
    if (inst.tls?.key) deps.registerHidden(inst.tls.key);
    for (const hdrs of [inst.workerHeaders, inst.wsHeaders]) {
      if (!hdrs) continue;
      for (const [k, v] of Object.entries(hdrs)) {
        if (k.toLowerCase() === 'authorization' && v) {
          deps.registerHidden(v);
          const bare = v.replace(/^bearer\s+/i, '').trim();
          if (bare && bare !== v) deps.registerHidden(bare);
        }
      }
    }
  };

  const scrubInstanceSecrets = (inst: StoredElasticInstance) => {
    inst.workerToken = null;
    inst.workerHeaders = null;
    inst.wsHeaders = null;
    inst.tls = null;
  };

  const instanceThreadIds = (inst: StoredElasticInstance): string[] => {
    if (inst.threadId) return [inst.threadId];
    return deps.db.threadIdsForElasticMachine(inst.machineId);
  };

  const resolveInstanceForThread = (
    threadId: string
  ): StoredElasticInstance | null => {
    const direct = deps.db.elasticInstanceForThread(threadId);
    if (direct) {
      return direct.state === 'running' &&
        !sleepingInstances.has(direct.id) &&
        !destroyingInstances.has(direct.id)
        ? direct
        : null;
    }
    const thread = deps.db.thread(threadId);
    const machineId = thread?.elastic?.machineId;
    if (!machineId) return null;
    const machine = deps.db.elasticMachine(machineId);
    if (machine?.kind !== 'managed') return null;
    const inst = deps.db.elasticInstanceForMachine(machineId);
    return inst &&
      inst.state === 'running' &&
      !sleepingInstances.has(inst.id) &&
      !destroyingInstances.has(inst.id)
      ? inst
      : null;
  };

  const sanitizeDriverConfig = (
    raw?: Record<string, unknown>
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const [k, v] of Object.entries(raw)) {
      if (
        k.startsWith('_') ||
        k === 'hasAdminToken' ||
        k === 'hasApiToken' ||
        k === 'adminToken' ||
        k === 'apiToken'
      ) {
        continue;
      }
      out[k] = v;
    }
    return out;
  };

  const resolveDriverConfig = (m: ElasticMachine): Record<string, unknown> => {
    const cfg = sanitizeDriverConfig(m.driverConfig);
    if (m.driver === 'cloudflare') {
      const adminKey =
        typeof cfg.adminTokenSecretKey === 'string' &&
        cfg.adminTokenSecretKey.trim()
          ? cfg.adminTokenSecretKey.trim()
          : `cf-admin-${m.id}`;
      const apiKey =
        typeof cfg.apiTokenSecretKey === 'string' &&
        cfg.apiTokenSecretKey.trim()
          ? cfg.apiTokenSecretKey.trim()
          : `cf-api-${m.id}`;
      const adminToken = secrets.get(adminKey);
      const apiToken = secrets.get(apiKey);
      if (adminToken) {
        deps.registerHidden(adminToken);
        cfg._adminToken = adminToken;
      }
      if (apiToken) {
        deps.registerHidden(apiToken);
        cfg._apiToken = apiToken;
      }
      cfg.maxInstances = m.limits.maxInstances;
    }
    return cfg;
  };

  const hydrateDriverConfig = (m: ElasticMachine): Record<string, unknown> => {
    const cfg = sanitizeDriverConfig(m.driverConfig);
    if (m.driver === 'cloudflare') {
      const adminKey =
        typeof cfg.adminTokenSecretKey === 'string' &&
        cfg.adminTokenSecretKey.trim()
          ? cfg.adminTokenSecretKey.trim()
          : `cf-admin-${m.id}`;
      const apiKey =
        typeof cfg.apiTokenSecretKey === 'string' &&
        cfg.apiTokenSecretKey.trim()
          ? cfg.apiTokenSecretKey.trim()
          : `cf-api-${m.id}`;
      cfg.adminTokenSecretKey = adminKey;
      cfg.apiTokenSecretKey = apiKey;
      cfg.hasAdminToken = secrets.has(adminKey);
      cfg.hasApiToken = secrets.has(apiKey);
    }
    return cfg;
  };

  const hydrateMachine = (m: ElasticMachine): ElasticMachine => {
    const insts = deps.db.elasticInstances(m.id);
    const activeInstances = insts.filter(
      (i) =>
        i.state !== 'destroyed' &&
        i.state !== 'failed' &&
        i.state !== 'sleeping'
    ).length;
    const sleepingInstancesCount = insts.filter(
      (i) => i.state === 'sleeping'
    ).length;
    const drv = cachedDrivers?.find((d) => d.id === m.driver);
    return {
      ...m,
      driverConfig: hydrateDriverConfig(m),
      activeInstances,
      sleepingInstances: sleepingInstancesCount,
      ready: drv ? drv.ok : true,
      ...(drv && !drv.ok && drv.error && { error: drv.error }),
      providers: m.providers.map((p) => ({
        ...p,
        hasSecret: p.secretKey ? secrets.has(p.secretKey) : false,
      })),
      network: {
        ...m.network,
        egressRules: m.network.egressRules.map((r) => ({
          ...r,
          ...(r.inject && {
            inject: {
              ...r.inject,
              hasSecret: secrets.has(r.inject.secretKey),
            },
          }),
        })),
      },
    };
  };

  const listMachines = (): ElasticMachine[] =>
    deps.db.elasticMachines().map(hydrateMachine);

  const getMachine = (id: string): ElasticMachine | null => {
    const found = deps.db.elasticMachine(id);
    return found ? hydrateMachine(found) : null;
  };

  const requireMachine = (id: string): ElasticMachine => {
    const m = getMachine(id);
    if (!m) throw new UserError('Elastic machine not found.', 404);
    return m;
  };

  const summaries = (): ElasticMachineSummary[] => {
    const allInst = deps.db.elasticInstances();
    return listMachines().map((m) => {
      const active = allInst.filter(
        (i) =>
          i.machineId === m.id &&
          i.state !== 'destroyed' &&
          i.state !== 'failed' &&
          i.state !== 'sleeping'
      ).length;
      const sleeping = allInst.filter(
        (i) => i.machineId === m.id && i.state === 'sleeping'
      ).length;
      const agents: AgentKind[] = m.providers.length
        ? m.providers.map((p) => p.kind)
        : ['claude'];
      const drv = cachedDrivers?.find((d) => d.id === m.driver);
      return {
        id: m.id,
        name: m.name,
        kind: m.kind,
        driver: m.driver,
        agents,
        browseFolders:
          m.kind === 'managed' && (drv ? drv.capabilities.browseFolders : true),
        defaultCwd: m.defaultCwd || '/workspace',
        activeInstances: active,
        sleepingInstances: sleeping,
        maxInstances: m.limits.maxInstances,
        ready: drv ? drv.ok : true,
        ...(drv && !drv.ok && drv.error && { error: drv.error }),
      };
    });
  };

  const emitInstance = (
    inst: StoredElasticInstance,
    liveMetrics?: { cpuPercent?: number; memoryMb?: number },
    phase?: WakePhase
  ) => {
    deps.publish({
      type: 'elastic_instance',
      instance: toPublicInstance(
        inst,
        instanceThreadIds(inst),
        liveMetrics,
        phase
      ),
    });
  };

  const setWakePhase = (
    threadId: string,
    machineId: string,
    phase: WakePhase,
    instanceId?: string
  ) => {
    const existing = instanceId ? deps.db.elasticInstance(instanceId) : null;
    if (existing) {
      emitInstance(existing, undefined, phase);
      return;
    }
    deps.publish({
      type: 'elastic_instance',
      instance: {
        id: instanceId ?? `wake_${threadId}`,
        machineId,
        providerId: '',
        state: phase,
        phase,
        threadIds: threadId ? [threadId] : [],
        createdAt: Date.now(),
        lastActiveAt: Date.now(),
        tokensIn: 0,
        tokensOut: 0,
        costUsd: 0,
      },
    });
  };

  const activeInstancesForMachine = (machineId: string) =>
    deps.db
      .elasticInstances(machineId)
      .filter(
        (i) =>
          i.state !== 'destroyed' &&
          i.state !== 'failed' &&
          i.state !== 'sleeping'
      );

  const nonTerminalInstancesForMachine = (machineId: string) =>
    deps.db
      .elasticInstances(machineId)
      .filter((i) => i.state !== 'destroyed' && i.state !== 'failed');

  const usedSlotsForMachine = (machineId: string) =>
    activeInstancesForMachine(machineId).length +
    (reservedSlots.get(machineId) ?? 0);

  const releaseReservedSlot = (machineId: string) => {
    const cur = reservedSlots.get(machineId) ?? 0;
    if (cur <= 1) reservedSlots.delete(machineId);
    else reservedSlots.set(machineId, cur - 1);
  };

  const wakeNextInQueue = (machineId: string) => {
    if (removingMachines.has(machineId)) return;
    const q = waitQueues.get(machineId);
    if (!q?.length) return;
    const machine = getMachine(machineId);
    if (!machine) return;
    while (
      q.length > 0 &&
      usedSlotsForMachine(machineId) < machine.limits.maxInstances
    ) {
      const next = q.shift()!;
      reservedSlots.set(machineId, (reservedSlots.get(machineId) ?? 0) + 1);
      next.resolve();
    }
    if (!q.length) waitQueues.delete(machineId);
  };

  const probeDrivers = async (
    forceRefresh = false
  ): Promise<ElasticDriverInfo[]> => {
    if (!forceRefresh && cachedDrivers) return cachedDrivers;
    cachedDrivers = await sidecar.probeAll();
    return cachedDrivers;
  };

  const ensureProxy = async (
    machine: ElasticMachine,
    forcePush = false
  ): Promise<DriverPoolProxyHandle | undefined> => {
    const { rules, secretKeys, needsProxy } = resolveEffectiveRulesAndEnv(
      machine,
      (k) => secrets.has(k)
    );
    if (!needsProxy && !forcePush) return undefined;

    const pool = secrets.ensurePool(machine.id);
    const proxyConfig: ProxyPoolConfig = {
      poolId: machine.id,
      proxyUser: pool.proxyUser,
      proxyPassword: pool.proxyPassword,
      egressMode: machine.network.egressMode,
      rules,
      secrets: secrets.snapshotForKeys(secretKeys),
      caCertPem: pool.caCertPem,
      caKeyPem: pool.caKeyPem,
    };

    const image = machine.image || DEFAULT_WORKER_IMAGE;
    const handle = await sidecar.ensurePoolProxy(machine.driver, {
      poolId: machine.id,
      image,
      adminToken: pool.adminToken,
      config: proxyConfig,
      driverConfig: resolveDriverConfig(machine),
    });
    poolProxies.set(machine.id, handle);
    return handle;
  };

  const cloudflareAuthHeaderFor = (
    machineId: string
  ): Record<string, string> => {
    const machine = deps.db.elasticMachine(machineId);
    if (!machine || machine.driver !== 'cloudflare') return {};
    const cfg = resolveDriverConfig(machine);
    const adminToken =
      typeof cfg._adminToken === 'string' ? cfg._adminToken : '';
    return adminToken ? { Authorization: `Bearer ${adminToken}` } : {};
  };

  const workerHeadersFor = (
    inst: StoredElasticInstance
  ): Record<string, string> => ({
    ...cloudflareAuthHeaderFor(inst.machineId),
    ...(inst.workerHeaders ?? {}),
    ...(inst.workerToken ? { [WORKER_TOKEN_HEADER]: inst.workerToken } : {}),
  });

  const workerCommand = async (
    inst: StoredElasticInstance,
    cmd: WorkerCommand
  ): Promise<WorkerCommandResponse> => {
    if (!inst.workerUrl)
      throw new UserError('Elastic instance is not connected.', 409);
    const res = await rawHttpRequest(`${inst.workerUrl}/cmd`, {
      method: 'POST',
      headers: {
        ...workerHeadersFor(inst),
        'content-type': 'application/json',
      },
      body: JSON.stringify(cmd),
      tls: inst.tls,
      timeoutMs: 120_000,
    });
    const parsed = res.body.byteLength
      ? (JSON.parse(res.body.toString('utf8')) as WorkerCommandResponse & {
          error?: string;
        })
      : { ok: false, error: 'Empty worker response' };
    if (res.status < 200 || res.status >= 300) {
      throw new UserError(
        parsed.error || `Worker command failed (HTTP ${res.status}).`,
        res.status >= 400 && res.status < 500 ? res.status : 502
      );
    }
    return parsed;
  };

  const waitForWorkerHealth = async (
    inst: StoredElasticInstance,
    signal?: AbortSignal
  ): Promise<WorkerHealth> => {
    const deadline = Date.now() + HEALTH_TIMEOUT_MS;
    let lastError = 'worker did not respond';
    while (Date.now() < deadline) {
      if (signal?.aborted)
        throw new UserError('Stopped while starting elastic machine.', 499);
      try {
        const res = await rawHttpRequest(`${inst.workerUrl}/health`, {
          method: 'GET',
          headers: workerHeadersFor(inst),
          tls: inst.tls,
          timeoutMs: 5_000,
        });
        if (res.status === 200) {
          return JSON.parse(res.body.toString('utf8')) as WorkerHealth;
        }
        lastError = `HTTP ${res.status}`;
      } catch (err) {
        lastError = (err as Error).message;
      }
      await new Promise((r) => setTimeout(r, HEALTH_POLL_INTERVAL_MS));
    }
    throw new UserError(
      `Elastic worker failed to become ready (${lastError}).`,
      504
    );
  };

  const syncSessionFromWorker = async (
    inst: StoredElasticInstance,
    threadId: string,
    sessionId: string,
    cwdOverride?: string
  ) => {
    if (!inst.workerUrl || !sessionId) return;
    const cwd = cwdOverride || inst.cwd || '/workspace';
    try {
      const res = await rawHttpRequest(
        `${inst.workerUrl}/session/${encodeURIComponent(threadId)}?cwd=${encodeURIComponent(cwd)}&sessionId=${encodeURIComponent(sessionId)}`,
        {
          method: 'GET',
          headers: workerHeadersFor(inst),
          tls: inst.tls,
          timeoutMs: 30_000,
          maxBytes: MAX_SESSION_TOTAL_BYTES,
        }
      );
      if (res.status !== 200 || !res.body.byteLength) return;
      if (res.body.byteLength > MAX_SESSION_TOTAL_BYTES) {
        log(
          `elastic: session bundle for ${threadId} exceeded size limit; skipping sync.`
        );
        return;
      }
      deps.db.saveSessionBundle({
        threadId,
        machineId: inst.machineId,
        sessionId,
        cwd,
        bundle: res.body,
      });
    } catch (err) {
      log(
        `elastic: session sync failed for ${threadId}: ${(err as Error).message}`
      );
    }
  };

  const restoreSessionToWorker = async (
    inst: StoredElasticInstance,
    threadId: string
  ): Promise<boolean> => {
    const saved = deps.db.getSessionBundle(threadId);
    if (!saved || !inst.workerUrl) return false;
    try {
      const res = await rawHttpRequest(
        `${inst.workerUrl}/session/${encodeURIComponent(threadId)}?cwd=${encodeURIComponent(saved.cwd)}&sessionId=${encodeURIComponent(saved.sessionId)}`,
        {
          method: 'PUT',
          headers: {
            ...workerHeadersFor(inst),
            'content-type': 'application/gzip',
          },
          body: saved.bundle,
          tls: inst.tls,
          timeoutMs: 30_000,
        }
      );
      return res.status === 200;
    } catch (err) {
      log(
        `elastic: session restore failed for ${threadId}: ${(err as Error).message}`
      );
      return false;
    }
  };

  const notifyInstanceDestroyed = (threadId: string | null | undefined) => {
    if (!threadId || resolveInstanceForThread(threadId)) return;
    try {
      deps.onInstanceDestroyed?.(threadId);
    } catch (err) {
      log(
        `elastic: onInstanceDestroyed failed for ${threadId}: ${(err as Error).message}`
      );
    }
  };

  const notifyMachineInstanceStopped = (inst: StoredElasticInstance) => {
    if (inst.threadId) {
      notifyInstanceDestroyed(inst.threadId);
      return;
    }
    for (const tid of deps.db.threadIdsForElasticMachine(inst.machineId)) {
      notifyInstanceDestroyed(tid);
    }
  };

  const destroyInstance = async (
    instanceId: string,
    reason?: string
  ): Promise<void> => {
    const inFlight = destroyingInstances.get(instanceId);
    if (inFlight) return inFlight;
    const inst = deps.db.elasticInstance(instanceId);
    if (!inst || inst.state === 'destroyed' || inst.state === 'failed') return;
    const run = (async () => {
      try {
        const hub = instanceHubs.get(instanceId);
        if (hub) {
          hub.stop();
          instanceHubs.delete(instanceId);
          hub.notifyAllClosed(reason ?? 'Elastic container stopped.');
        }
        closeInstanceTerminals(instanceId);
        const machine = deps.db.elasticMachine(inst.machineId);
        if (inst.externalId && machine) {
          await sidecar
            .destroy(
              machine.driver,
              inst.externalId,
              resolveDriverConfig(machine)
            )
            .catch(() => {});
        }
        inst.state = reason ? 'failed' : 'destroyed';
        inst.stoppedAt = Date.now();
        if (reason) inst.error = reason;
        scrubInstanceSecrets(inst);
        deps.db.saveElasticInstance(inst);
        emitInstance(inst);
        notifyMachineInstanceStopped(inst);
        deps.onChange();
        wakeNextInQueue(inst.machineId);
      } finally {
        destroyingInstances.delete(instanceId);
      }
    })();
    destroyingInstances.set(instanceId, run);
    return run;
  };

  const abortWake = (threadId: string) => {
    const entries = activeWakeAborts.get(threadId);
    if (!entries) return;
    for (const entry of [...entries]) entry.abort.abort();
  };

  const inFlightManagedSleeps = new Map<
    string,
    Promise<ElasticInstance | null>
  >();

  const sleepMachine = async (
    machineId: string,
    opts: { manual?: boolean } = {}
  ): Promise<ElasticInstance | null> => {
    if (removingMachines.has(machineId)) {
      if (opts.manual) {
        throw new UserError('Managed machine is being removed.', 409);
      }
      return null;
    }
    const machine = requireMachine(machineId);
    if (machine.kind !== 'managed') {
      throw new UserError('Only managed machines can be paused.', 400);
    }
    const existingSleep = inFlightManagedSleeps.get(machineId);
    if (existingSleep) return existingSleep;

    if (inFlightManagedWakes.has(machineId)) {
      if (opts.manual) {
        throw new UserError('Managed machine is currently waking up.', 409);
      }
      return null;
    }

    const inst = deps.db.elasticInstanceForMachine(machineId);
    if (!inst) return null;
    if (inst.state === 'sleeping') {
      return toPublicInstance(inst, instanceThreadIds(inst));
    }
    if (inst.state !== 'running') {
      if (opts.manual) {
        throw new UserError(
          'Managed machine is busy starting or stopping.',
          409
        );
      }
      return null;
    }
    if (destroyingInstances.has(inst.id) || sleepingInstances.has(inst.id)) {
      if (opts.manual) {
        throw new UserError('Managed machine is already stopping.', 409);
      }
      return null;
    }

    const hub = instanceHubs.get(inst.id);
    if (hub?.isActive()) {
      if (opts.manual) {
        throw new UserError(
          'Cannot pause while a thread is working on this machine.',
          409
        );
      }
      return null;
    }

    const runSleep = (async (): Promise<ElasticInstance | null> => {
      sleepingInstances.add(inst.id);
      try {
        const currentHub = instanceHubs.get(inst.id);
        if (currentHub) {
          currentHub.stop();
          instanceHubs.delete(inst.id);
          // Notify idle subscribers without an error so `threads.ts` clears `t.session`
          // cleanly and the next turn auto-wakes the machine.
          currentHub.notifyAllClosed();
        }
        closeInstanceTerminals(inst.id);
        if (inst.externalId) {
          try {
            await sidecar.sleep(
              machine.driver,
              inst.externalId,
              resolveDriverConfig(machine)
            );
          } catch (err) {
            const inspected = await sidecar
              .inspect(
                machine.driver,
                inst.externalId,
                resolveDriverConfig(machine)
              )
              .catch(() => ({ state: 'missing' as const }));
            if (inspected.state !== 'sleeping') {
              if (inspected.state === 'missing') {
                await destroyInstance(inst.id, (err as Error).message);
              }
              throw err;
            }
          }
        }
        inst.state = 'sleeping';
        inst.workerUrl = null;
        inst.wsUrl = null;
        inst.workerHeaders = null;
        inst.wsHeaders = null;
        inst.tls = null;
        inst.lastAckedSeq = 0;
        inst.stoppedAt = Date.now();
        inst.error = null;
        deps.db.saveElasticInstance(inst);
        emitInstance(inst);
        notifyMachineInstanceStopped(inst);
        deps.onChange();
        return toPublicInstance(inst, instanceThreadIds(inst));
      } finally {
        sleepingInstances.delete(inst.id);
      }
    })();

    inFlightManagedSleeps.set(machineId, runSleep);
    try {
      return await runSleep;
    } finally {
      if (inFlightManagedSleeps.get(machineId) === runSleep) {
        inFlightManagedSleeps.delete(machineId);
      }
    }
  };

  const ensureManagedRunningImpl = async (
    machineId: string,
    signal: AbortSignal
  ): Promise<StoredElasticInstance> => {
    const pendingSleep = inFlightManagedSleeps.get(machineId);
    if (pendingSleep) {
      await pendingSleep.catch(() => {});
    }

    const checkAborted = () => {
      if (signal.aborted || removingMachines.has(machineId)) {
        throw new UserError('Stopped while waking managed machine.', 499);
      }
    };
    checkAborted();

    const machine = requireMachine(machineId);
    if (machine.kind !== 'managed') {
      throw new UserError('Machine is not a managed machine.', 400);
    }

    let existing = deps.db.elasticInstanceForMachine(machineId);

    // Reuse already running instance if healthy.
    if (existing && existing.state === 'running' && existing.workerUrl) {
      try {
        const h = await rawHttpRequest(`${existing.workerUrl}/health`, {
          method: 'GET',
          headers: workerHeadersFor(existing),
          tls: existing.tls,
          timeoutMs: 3_000,
          signal,
        });
        if (h.status === 200) {
          const now = Date.now();
          existing.lastActiveAt = now;
          deps.db.touchElasticInstance(existing.id, now);
          return existing;
        }
      } catch {
        checkAborted();
      }
      // Inspect actual container/pod state before deciding whether to wake or recreate.
      const inspected = existing.externalId
        ? await sidecar
            .inspect(
              machine.driver,
              existing.externalId,
              resolveDriverConfig(machine)
            )
            .catch(() => ({ state: 'missing' as const }))
        : { state: 'missing' as const };
      if (inspected.state === 'sleeping') {
        existing.state = 'sleeping';
        existing.workerUrl = null;
        existing.wsUrl = null;
        existing.workerHeaders = null;
        existing.wsHeaders = null;
        existing.tls = null;
        existing.lastAckedSeq = 0;
        deps.db.saveElasticInstance(existing);
      } else {
        await destroyInstance(existing.id);
        existing = null;
      }
    } else if (
      existing &&
      !(existing.state === 'sleeping' && existing.externalId)
    ) {
      // Clean up any stuck non-running/non-sleeping row (e.g. crashed mid-boot)
      // so we never create a duplicate singleton row.
      const inspected = existing.externalId
        ? await sidecar
            .inspect(
              machine.driver,
              existing.externalId,
              resolveDriverConfig(machine)
            )
            .catch(() => ({ state: 'missing' as const }))
        : { state: 'missing' as const };
      if (inspected.state === 'sleeping' && existing.externalId) {
        existing.state = 'sleeping';
        existing.workerUrl = null;
        existing.wsUrl = null;
        existing.workerHeaders = null;
        existing.wsHeaders = null;
        existing.tls = null;
        existing.lastAckedSeq = 0;
        deps.db.saveElasticInstance(existing);
      } else {
        await destroyInstance(existing.id);
        existing = null;
      }
    }

    // Wake existing sleeping instance while preserving its persistent disk.
    if (existing && existing.state === 'sleeping' && existing.externalId) {
      checkAborted();
      existing.state = 'waking';
      existing.error = null;
      deps.db.saveElasticInstance(existing);
      emitInstance(existing, undefined, 'waking');
      deps.onChange();

      let shouldRecreate = false;
      try {
        // Keep proxy attached if a pool proxy is already registered for this machine
        // (e.g. when switched from allowlist -> open while sleeping on Docker `--internal`).
        const proxyHandle = await ensureProxy(
          machine,
          poolProxies.has(machine.id)
        );
        checkAborted();
        const { containerEnv } = resolveEffectiveRulesAndEnv(machine, (k) =>
          secrets.has(k)
        );
        if (!existing.workerToken) {
          existing.workerToken = randomBytes(32).toString('hex');
        }
        const handle = await sidecar.wake(machine.driver, existing.externalId, {
          poolProxy: proxyHandle,
          driverConfig: resolveDriverConfig(machine),
          poolId: machine.id,
          instanceId: existing.id,
          workerToken: existing.workerToken,
          env: containerEnv,
          limits: machine.limits,
          machineName: machine.name,
        });
        existing.externalId = handle.externalId;
        existing.workerUrl = handle.workerUrl;
        existing.wsUrl = handle.wsUrl;
        existing.workerHeaders = handle.workerHeaders ?? null;
        existing.wsHeaders = handle.wsHeaders ?? null;
        existing.tls = handle.tls ?? null;
        existing.lastAckedSeq = 0;
        registerInstanceSecrets(existing);
        existing.state = 'booting';
        deps.db.saveElasticInstance(existing);
        checkAborted();
        emitInstance(existing, undefined, 'booting');

        await waitForWorkerHealth(existing, signal);
        checkAborted();

        existing.state = 'running';
        existing.lastActiveAt = Date.now();
        existing.stoppedAt = null;
        existing.error = null;
        deps.db.saveElasticInstance(existing);
        emitInstance(existing, undefined, 'running');
        deps.onChange();
        return existing;
      } catch (err) {
        const inspected = existing.externalId
          ? await sidecar
              .inspect(
                machine.driver,
                existing.externalId,
                resolveDriverConfig(machine)
              )
              .catch(() => ({ state: 'missing' as const }))
          : { state: 'missing' as const };
        if (inspected.state === 'missing' && !signal.aborted) {
          await destroyInstance(existing.id);
          existing = null;
          shouldRecreate = true;
        } else if (
          signal.aborted &&
          existing.externalId &&
          (inspected.state === 'running' || inspected.state === 'creating')
        ) {
          // User stopped a wake after container started — put it back to sleep
          // rather than destroying the managed container and scrubbing its token.
          await sidecar
            .sleep(
              machine.driver,
              existing.externalId,
              resolveDriverConfig(machine)
            )
            .catch(() => {});
          existing.state = 'sleeping';
          existing.workerUrl = null;
          existing.wsUrl = null;
          existing.workerHeaders = null;
          existing.wsHeaders = null;
          existing.tls = null;
          existing.lastAckedSeq = 0;
          existing.error = null;
          deps.db.saveElasticInstance(existing);
          emitInstance(existing);
          deps.onChange();
          throw err;
        } else {
          if (inspected.state === 'sleeping') {
            existing.state = 'sleeping';
            existing.workerUrl = null;
            existing.wsUrl = null;
            existing.workerHeaders = null;
            existing.wsHeaders = null;
            existing.tls = null;
            existing.lastAckedSeq = 0;
            existing.error = signal.aborted ? null : (err as Error).message;
            deps.db.saveElasticInstance(existing);
            emitInstance(existing);
            deps.onChange();
          } else {
            await destroyInstance(existing.id, (err as Error).message);
          }
          throw err;
        }
      }
      if (!shouldRecreate) {
        throw new UserError('Managed machine failed to wake.', 500);
      }
    }

    // Create fresh singleton managed instance attached to persistent disk `machine.id`.
    checkAborted();
    const instanceId = newId('ins');
    const workerToken = randomBytes(32).toString('hex');
    const now = Date.now();
    const cwd = machine.defaultCwd || '/workspace';
    const inst: StoredElasticInstance = {
      id: instanceId,
      machineId,
      threadId: null,
      externalId: null,
      state: 'creating',
      workerUrl: null,
      wsUrl: null,
      workerHeaders: null,
      wsHeaders: null,
      tls: null,
      workerToken,
      lastAckedSeq: 0,
      cwd,
      startedAt: now,
      lastActiveAt: now,
      stoppedAt: null,
      error: null,
    };
    registerInstanceSecrets(inst);
    deps.db.saveElasticInstance(inst);
    emitInstance(inst, undefined, 'creating');
    deps.onChange();

    try {
      const proxyHandle = await ensureProxy(machine);
      checkAborted();
      const { containerEnv } = resolveEffectiveRulesAndEnv(machine, (k) =>
        secrets.has(k)
      );
      const image = machine.image || DEFAULT_WORKER_IMAGE;
      const handle: DriverInstanceHandle = await sidecar.create(
        machine.driver,
        {
          kind: 'managed',
          poolId: machine.id,
          instanceId,
          image,
          workerToken,
          limits: machine.limits,
          env: containerEnv,
          persistentDiskId: machine.id,
          poolProxy: proxyHandle,
          machineName: machine.name,
          driverConfig: resolveDriverConfig(machine),
        }
      );

      inst.externalId = handle.externalId;
      inst.workerUrl = handle.workerUrl;
      inst.wsUrl = handle.wsUrl;
      inst.workerHeaders = handle.workerHeaders ?? null;
      inst.wsHeaders = handle.wsHeaders ?? null;
      inst.tls = handle.tls ?? null;
      registerInstanceSecrets(inst);
      inst.state = 'booting';
      deps.db.saveElasticInstance(inst);
      checkAborted();
      emitInstance(inst, undefined, 'booting');

      await waitForWorkerHealth(inst, signal);
      checkAborted();

      if (machine.setupScript?.trim()) {
        await workerCommand(inst, {
          idempotencyKey: `ws-${instanceId}`,
          threadId: '',
          type: 'workspace_prepare',
          cwd,
          setupScript: machine.setupScript,
        });
        checkAborted();
      }

      inst.state = 'running';
      inst.lastActiveAt = Date.now();
      deps.db.saveElasticInstance(inst);
      emitInstance(inst, undefined, 'running');
      deps.onChange();
      return inst;
    } catch (err) {
      await destroyInstance(instanceId, (err as Error).message);
      throw err;
    }
  };

  const ensureManagedRunning = (
    machineId: string,
    opts: { threadId?: string } = {}
  ): Promise<StoredElasticInstance> => {
    let entry = inFlightManagedWakes.get(machineId);
    if (!entry || entry.abort.signal.aborted) {
      // Never join an already-aborted wake; chain a fresh wake after the old one settles.
      const prior = entry?.promise;
      const abort = new AbortController();
      const waiters = new Set<AbortController>();
      const promise = (async () => {
        if (prior) await prior.catch(() => {});
        return ensureManagedRunningImpl(machineId, abort.signal);
      })().finally(() => {
        if (inFlightManagedWakes.get(machineId)?.promise === promise) {
          inFlightManagedWakes.delete(machineId);
        }
      });
      entry = { promise, abort, waiters };
      inFlightManagedWakes.set(machineId, entry);
    }

    const waiterAbort = new AbortController();
    entry.waiters.add(waiterAbort);
    const unregisterAbort = opts.threadId
      ? registerWakeAbort(opts.threadId, machineId, waiterAbort)
      : null;

    const currentEntry = entry;
    return new Promise<StoredElasticInstance>((resolveWake, rejectWake) => {
      const cleanup = () => {
        currentEntry.waiters.delete(waiterAbort);
        unregisterAbort?.();
      };
      const onWaiterAbort = () => {
        cleanup();
        // Only abort the underlying wake if no other waiters remain.
        if (currentEntry.waiters.size === 0) {
          currentEntry.abort.abort();
          if (inFlightManagedWakes.get(machineId) === currentEntry) {
            inFlightManagedWakes.delete(machineId);
          }
        }
        rejectWake(new UserError('Stopped while waking managed machine.', 499));
      };
      waiterAbort.signal.addEventListener('abort', onWaiterAbort, {
        once: true,
      });
      currentEntry.promise.then(
        (inst) => {
          waiterAbort.signal.removeEventListener('abort', onWaiterAbort);
          cleanup();
          resolveWake(inst);
        },
        (err) => {
          waiterAbort.signal.removeEventListener('abort', onWaiterAbort);
          cleanup();
          rejectWake(err);
        }
      );
    });
  };

  const wakeForThreadImpl = async (
    machineId: string,
    threadId: string,
    opts: { workspace?: WorkspaceSource; cwd?: string } = {}
  ): Promise<StoredElasticInstance> => {
    const machine = requireMachine(machineId);
    if (machine.kind === 'managed') {
      return ensureManagedRunning(machineId, { threadId });
    }

    // Reuse existing live instance for this thread if still healthy.
    const existing = deps.db.elasticInstanceForThread(threadId);
    if (
      existing &&
      existing.machineId === machineId &&
      existing.state === 'running' &&
      existing.workerUrl
    ) {
      try {
        const h = await rawHttpRequest(`${existing.workerUrl}/health`, {
          method: 'GET',
          headers: workerHeadersFor(existing),
          tls: existing.tls,
          timeoutMs: 3_000,
        });
        if (h.status === 200) {
          const now = Date.now();
          existing.lastActiveAt = now;
          deps.db.touchElasticInstance(existing.id, now);
          return existing;
        }
      } catch {
        // Stale instance — destroy and provision fresh.
      }
      await destroyInstance(existing.id);
    }

    const abort = new AbortController();
    const unregisterAbort = registerWakeAbort(threadId, machineId, abort);
    let hasReservedSlot = false;
    const checkAborted = () => {
      if (abort.signal.aborted || removingMachines.has(machineId)) {
        throw new UserError('Stopped while starting elastic machine.', 499);
      }
    };

    try {
      // Enforce maxInstances limit (reject or queue with AbortSignal).
      while (usedSlotsForMachine(machineId) >= machine.limits.maxInstances) {
        checkAborted();
        if (machine.limits.whenFull === 'reject') {
          throw new UserError(
            `${machine.name} is at its limit (${machine.limits.maxInstances} running).`,
            409
          );
        }
        setWakePhase(threadId, machineId, 'queued');
        await new Promise<void>((res, rej) => {
          const entry: WaitQueueEntry = {
            threadId,
            resolve: () => {
              hasReservedSlot = true;
              res();
            },
            reject: rej,
          };
          const list = waitQueues.get(machineId) ?? [];
          list.push(entry);
          waitQueues.set(machineId, list);
          abort.signal.addEventListener(
            'abort',
            () => {
              const cur = waitQueues.get(machineId);
              if (cur) {
                const idx = cur.indexOf(entry);
                if (idx !== -1) cur.splice(idx, 1);
                if (!cur.length) waitQueues.delete(machineId);
              }
              rej(
                new UserError('Stopped while queued for elastic machine.', 499)
              );
            },
            { once: true }
          );
        });
        // Re-check after waking from queue: we already hold a reserved slot.
        break;
      }

      checkAborted();
      const instanceId = newId('ins');
      const workerToken = randomBytes(32).toString('hex');
      const now = Date.now();
      const cwd = opts.cwd || machine.defaultCwd || '/workspace';
      const inst: StoredElasticInstance = {
        id: instanceId,
        machineId,
        threadId,
        externalId: null,
        state: 'creating',
        workerUrl: null,
        wsUrl: null,
        workerHeaders: null,
        wsHeaders: null,
        tls: null,
        workerToken,
        lastAckedSeq: 0,
        cwd,
        startedAt: now,
        lastActiveAt: now,
        stoppedAt: null,
        error: null,
      };
      registerInstanceSecrets(inst);
      deps.db.saveElasticInstance(inst);
      if (hasReservedSlot) {
        releaseReservedSlot(machineId);
        hasReservedSlot = false;
      }
      emitInstance(inst);
      setWakePhase(threadId, machineId, 'creating', instanceId);
      deps.onChange();

      try {
        const proxyHandle = await ensureProxy(machine);
        checkAborted();
        const { containerEnv } = resolveEffectiveRulesAndEnv(machine, (k) =>
          secrets.has(k)
        );
        const image = machine.image || DEFAULT_WORKER_IMAGE;

        const handle: DriverInstanceHandle = await sidecar.create(
          machine.driver,
          {
            kind: 'scalable',
            poolId: machine.id,
            instanceId,
            image,
            workerToken,
            limits: machine.limits,
            env: containerEnv,
            poolProxy: proxyHandle,
            machineName: machine.name,
            driverConfig: resolveDriverConfig(machine),
          }
        );

        inst.externalId = handle.externalId;
        inst.workerUrl = handle.workerUrl;
        inst.wsUrl = handle.wsUrl;
        inst.workerHeaders = handle.workerHeaders ?? null;
        inst.wsHeaders = handle.wsHeaders ?? null;
        inst.tls = handle.tls ?? null;
        registerInstanceSecrets(inst);
        inst.state = 'booting';
        deps.db.saveElasticInstance(inst);
        checkAborted();
        emitInstance(inst);
        setWakePhase(threadId, machineId, 'booting', instanceId);

        await waitForWorkerHealth(inst, abort.signal);
        checkAborted();

        // Prepare workspace (git clone / setupScript) if configured.
        const workspace = opts.workspace;
        if (workspace?.kind === 'git' || machine.setupScript?.trim()) {
          setWakePhase(threadId, machineId, 'booting', instanceId);
          await workerCommand(inst, {
            idempotencyKey: `ws-${instanceId}`,
            threadId,
            type: 'workspace_prepare',
            cwd,
            ...(workspace && { workspace }),
            ...(machine.setupScript?.trim() && {
              setupScript: machine.setupScript,
            }),
          });
          checkAborted();
        }

        // Restore saved Claude session bundle if resuming an earlier conversation.
        const hasSaved = Boolean(deps.db.getSessionBundle(threadId));
        if (hasSaved) {
          inst.state = 'restoring';
          deps.db.saveElasticInstance(inst);
          emitInstance(inst);
          setWakePhase(threadId, machineId, 'restoring', instanceId);
          await restoreSessionToWorker(inst, threadId);
          checkAborted();
        }

        inst.state = 'running';
        inst.lastActiveAt = Date.now();
        deps.db.saveElasticInstance(inst);
        emitInstance(inst);
        setWakePhase(threadId, machineId, 'running', instanceId);
        deps.onChange();
        return inst;
      } catch (err) {
        const msg = (err as Error).message;
        await destroyInstance(instanceId, msg);
        throw err;
      }
    } finally {
      if (hasReservedSlot) {
        releaseReservedSlot(machineId);
        wakeNextInQueue(machineId);
      }
      unregisterAbort();
    }
  };

  const wakeForThread = (
    machineId: string,
    threadId: string,
    opts: { workspace?: WorkspaceSource; cwd?: string } = {}
  ): Promise<StoredElasticInstance> => {
    const machine = deps.db.elasticMachine(machineId);
    if (machine?.kind === 'managed') {
      return ensureManagedRunning(machineId, { threadId });
    }
    const existing = inFlightWakes.get(threadId);
    if (existing) return existing;
    const p = wakeForThreadImpl(machineId, threadId, opts).finally(() => {
      if (inFlightWakes.get(threadId) === p) inFlightWakes.delete(threadId);
    });
    inFlightWakes.set(threadId, p);
    return p;
  };

  /**
   * Shared per-instance poll hub so Managed Machines can multiplex many
   * concurrent threads over a single `/poll` + `/ack` loop with strict
   * `WorkerEventEnvelope.threadId` isolation.
   */
  const getOrCreateHub = (inst: StoredElasticInstance): InstanceHub => {
    const existing = instanceHubs.get(inst.id);
    if (existing) {
      existing.inst = inst;
      return existing;
    }

    const subscribers = new Map<string, ThreadSubscriber>();
    let hubAlive = true;
    let polling = false;
    let lastAcked = inst.lastAckedSeq;
    const pollAbort = new AbortController();

    const isActive = (): boolean => {
      for (const sub of subscribers.values()) {
        if (sub.isTurnActive() || sub.getBackgroundTasks() > 0) return true;
      }
      return false;
    };

    const handleWorkerEvent = async (
      ev: WorkerPollResponse['events'][number]
    ) => {
      const currentInst = hub.inst;
      const e = ev.event;

      if (e.type === 'mcp_request') {
        const allowed = Boolean(
          ev.threadId &&
            subscribers.has(ev.threadId) &&
            (!currentInst.threadId || ev.threadId === currentInst.threadId)
        );
        if (!allowed) {
          log(
            `elastic: rejected spoofed mcp_request for thread ${ev.threadId || '(empty)'} on instance ${currentInst.id}`
          );
          void workerCommand(currentInst, {
            idempotencyKey: `mcp-${e.callId}`,
            threadId: ev.threadId,
            type: 'mcp_response',
            callId: e.callId,
            status: 403,
            body: { error: 'Forbidden thread identity.' },
          }).catch(() => {});
          return;
        }
        void deps
          .handleMcp(ev.threadId, e.body)
          .catch((err: Error) => ({
            status: 500,
            body: { error: err.message },
          }))
          .then((reply) =>
            workerCommand(currentInst, {
              idempotencyKey: `mcp-${e.callId}`,
              threadId: ev.threadId,
              type: 'mcp_response',
              callId: e.callId,
              status: reply.status,
              body: reply.body,
            })
          )
          .catch((err) =>
            log(`elastic: mcp_response failed: ${(err as Error).message}`)
          );
        return;
      }

      if (e.type === 'outside_request') {
        // Empty `ev.threadId` is emitted by multi-thread workers and maps to
        // `{ kind: 'unknown' }` in `service.ts`; any non-empty `threadId` MUST
        // belong to an active subscriber on this instance.
        const allowed =
          ev.threadId === '' ||
          (subscribers.has(ev.threadId) &&
            (!currentInst.threadId || ev.threadId === currentInst.threadId));
        if (!allowed) {
          log(
            `elastic: rejected spoofed outside_request for thread ${ev.threadId} on instance ${currentInst.id}`
          );
          void workerCommand(currentInst, {
            idempotencyKey: `out-${e.callId}`,
            threadId: ev.threadId,
            type: 'outside_response',
            callId: e.callId,
            status: 403,
            body: { error: 'Forbidden thread identity.' },
          }).catch(() => {});
          return;
        }
        void deps
          .handleOutside(ev.threadId, e.body)
          .catch((err: Error) => ({
            status: 500,
            body: { error: err.message },
          }))
          .then((reply) =>
            workerCommand(currentInst, {
              idempotencyKey: `out-${e.callId}`,
              threadId: ev.threadId,
              type: 'outside_response',
              callId: e.callId,
              status: reply.status,
              body: reply.body,
            })
          )
          .catch((err) =>
            log(`elastic: outside_response failed: ${(err as Error).message}`)
          );
        return;
      }

      const sub = subscribers.get(ev.threadId);
      if (!sub) return;

      if (e.type === 'resume_missed') {
        sub.onResumeMissed?.(e.sessionId);
        return;
      }

      if (e.type === 'session') {
        sub.setSessionId(e.sessionId);
      }

      if (e.type === 'usage') {
        sub.setLastTurnUsage(e.usage);
      }

      if (e.type === 'background') {
        sub.setBackgroundTasks(e.tasks.length);
      }

      if (e.type === 'turn_ended') {
        const usage = sub.getLastTurnUsage();
        deps.db.recordElasticUsage({
          id: newId('eu'),
          machineId: currentInst.machineId,
          threadId: sub.threadId,
          instanceId: currentInst.id,
          agent: sub.agent,
          model: sub.model,
          inputTokens: usage?.used ?? 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0,
          recordedAt: Date.now(),
        });
        sub.setLastTurnUsage(null);
        const sid = sub.getSessionId();
        if (sid && sub.syncSessionOnTurnEnd) {
          await syncSessionFromWorker(
            currentInst,
            sub.threadId,
            sid,
            sub.folder
          );
        }
        sub.setTurnActive(false);
        const now = Date.now();
        currentInst.lastActiveAt = now;
        deps.db.touchElasticInstance(currentInst.id, now);
      }

      if (e.type === 'closed') {
        sub.setTurnActive(false);
        sub.setBackgroundTasks(0);
        subscribers.delete(sub.threadId);
      }

      sub.emit(e);
    };

    const runPollLoop = async () => {
      if (polling) return;
      polling = true;
      let consecutiveErrors = 0;
      try {
        while (hubAlive && !closed && isActive()) {
          const currentInst = hub.inst;
          try {
            const res = await rawHttpRequest(
              `${currentInst.workerUrl}/poll?after=${lastAcked}&wait=25000`,
              {
                method: 'GET',
                headers: workerHeadersFor(currentInst),
                tls: currentInst.tls,
                timeoutMs: 32_000,
                signal: pollAbort.signal,
              }
            );
            if (res.status !== 200) {
              throw new Error(`Worker poll returned HTTP ${res.status}`);
            }
            consecutiveErrors = 0;
            const polled = JSON.parse(
              res.body.toString('utf8')
            ) as WorkerPollResponse;
            for (const env of polled.events) {
              await handleWorkerEvent(env);
              if (env.seq > lastAcked) lastAcked = env.seq;
            }
            if (polled.seq > lastAcked) lastAcked = polled.seq;
            if (polled.events.length > 0) {
              const now = Date.now();
              currentInst.lastAckedSeq = lastAcked;
              currentInst.lastActiveAt = now;
              deps.db.touchElasticInstance(currentInst.id, now, lastAcked);
              await rawHttpRequest(`${currentInst.workerUrl}/ack`, {
                method: 'POST',
                headers: {
                  ...workerHeadersFor(currentInst),
                  'content-type': 'application/json',
                },
                body: JSON.stringify({ seq: lastAcked }),
                tls: currentInst.tls,
                timeoutMs: 5_000,
                signal: pollAbort.signal,
              }).catch(() => {});
            }
          } catch (err) {
            if (!hubAlive || closed || pollAbort.signal.aborted) break;
            consecutiveErrors++;
            if (consecutiveErrors >= 5) {
              const machine = deps.db.elasticMachine(currentInst.machineId);
              let reason = `Lost connection to elastic worker: ${(err as Error).message}`;
              if (machine && currentInst.externalId) {
                const inspected = await sidecar
                  .inspect(
                    machine.driver,
                    currentInst.externalId,
                    resolveDriverConfig(machine)
                  )
                  .catch(() => null);
                if (inspected?.state === 'oom') {
                  reason =
                    inspected.message ??
                    'Elastic container ran out of memory (OOMKilled).';
                }
              }
              hubAlive = false;
              if (instanceHubs.get(currentInst.id) === hub) {
                instanceHubs.delete(currentInst.id);
              }
              hub.notifyAllClosed(reason);
              break;
            }
            await new Promise((r) => setTimeout(r, 500 * consecutiveErrors));
          }
        }
      } finally {
        polling = false;
      }
    };

    const hub: InstanceHub = {
      inst,
      subscribers,
      stop: () => {
        hubAlive = false;
        pollAbort.abort();
      },
      kick: () => {
        if (!hubAlive || closed) return;
        if (isActive()) void runPollLoop();
      },
      isActive,
      notifyAllClosed: (reason) => {
        const list = [...subscribers.values()];
        subscribers.clear();
        for (const sub of list) {
          sub.setTurnActive(false);
          sub.setBackgroundTasks(0);
          sub.onClosed(reason);
        }
      },
    };

    instanceHubs.set(inst.id, hub);
    return hub;
  };

  /**
   * Opens a virtual `AgentSession` backed by an Elastic Worker container/pod.
   * Plugs directly into `threads.ts:openSession()` with 100% AgentEvent & MCP parity.
   */
  const openSession = async (
    thread: Thread,
    config: SessionConfig,
    emit: (event: AgentEvent) => void,
    hooks?: { onResumeMissed?: (sessionId: string) => void }
  ): Promise<AgentSession> => {
    const machineId = thread.elastic?.machineId;
    if (!machineId) {
      throw new UserError('Thread is not bound to an elastic machine.', 400);
    }
    const machine = requireMachine(machineId);
    const threadFolder = thread.folder || machine.defaultCwd || '/workspace';
    const inst = await wakeForThread(machineId, thread.id, {
      workspace: thread.elastic?.workspace,
      cwd: threadFolder,
    });

    const hub = getOrCreateHub(inst);
    let sessionClosed = false;
    let currentSessionId = config.sessionId;
    let turnActive = false;
    let backgroundTasks = 0;
    let lastTurnUsage: ContextUse | null = null;

    const subscriber: ThreadSubscriber = {
      threadId: thread.id,
      agent: thread.agent,
      model: thread.model,
      folder: threadFolder,
      syncSessionOnTurnEnd: machine.kind === 'scalable',
      getSessionId: () => currentSessionId,
      setSessionId: (sid) => {
        currentSessionId = sid;
      },
      isTurnActive: () => turnActive,
      setTurnActive: (v) => {
        turnActive = v;
      },
      getBackgroundTasks: () => backgroundTasks,
      setBackgroundTasks: (n) => {
        backgroundTasks = n;
      },
      getLastTurnUsage: () => lastTurnUsage,
      setLastTurnUsage: (u) => {
        lastTurnUsage = u;
      },
      onResumeMissed: hooks?.onResumeMissed,
      emit,
      onClosed: (reason) => {
        if (!sessionClosed) {
          sessionClosed = true;
          emit(
            reason !== undefined
              ? { type: 'closed', error: reason }
              : { type: 'closed' }
          );
        }
      },
    };
    hub.subscribers.set(thread.id, subscriber);

    const stageAttachments = async (
      input: Parameters<AgentSession['send']>[0]
    ): Promise<Parameters<AgentSession['send']>[0]> => {
      let text = input.text;
      const images = [...input.images];

      // Rewrite any local host attachment file paths referenced in `input.images` or `input.text`.
      const stagedMap = new Map<string, string>();
      const stageOne = async (hostPath: string): Promise<string | null> => {
        if (stagedMap.has(hostPath)) return stagedMap.get(hostPath)!;
        if (!existsSync(hostPath)) return null;
        const fid = newId('f');
        const name = basename(hostPath);
        const up = await streamFileUpload(
          `${inst.workerUrl}/files/${fid}?name=${encodeURIComponent(name)}`,
          hostPath,
          workerHeadersFor(inst),
          inst.tls
        );
        if (up.status !== 200) return null;
        const { path: guestPath } = JSON.parse(up.body.toString('utf8')) as {
          path: string;
        };
        stagedMap.set(hostPath, guestPath);
        return guestPath;
      };

      for (let i = 0; i < images.length; i++) {
        const img = images[i]!;
        if (img.path.startsWith(deps.files.folder)) {
          const guestPath = await stageOne(img.path);
          if (guestPath) {
            images[i] = { ...img, path: guestPath };
            text = text.replaceAll(img.path, guestPath);
          }
        }
      }

      // Also upload & rewrite non-image host attachment paths embedded in `input.text`.
      const escapedFolder = deps.files.folder.replace(
        /[.*+?^${}()|[\]\\]/g,
        '\\$&'
      );
      const pathPattern = new RegExp(
        `${escapedFolder}[/\\\\][^\\s"'\\])>,]+`,
        'g'
      );
      const matches = new Set(text.match(pathPattern) ?? []);
      for (const hostPath of matches) {
        const guestPath = await stageOne(hostPath);
        if (guestPath) {
          text = text.replaceAll(hostPath, guestPath);
        }
      }
      return { ...input, text, images };
    };

    const session: AgentSession = {
      async send(input, how = 'turn') {
        const stagedInput = await stageAttachments(input);
        const now = Date.now();
        inst.lastActiveAt = now;
        deps.db.touchElasticInstance(inst.id, now);
        const wasActive = turnActive;
        turnActive = true;
        hub.kick();
        try {
          if (how === 'steer') {
            await workerCommand(inst, {
              idempotencyKey: newId('cmd'),
              threadId: thread.id,
              type: 'steer',
              input: stagedInput,
            });
            return;
          }
          await workerCommand(inst, {
            idempotencyKey: newId('cmd'),
            threadId: thread.id,
            type: 'turn_start',
            agent: thread.agent,
            folder: threadFolder,
            model: config.model,
            effort: config.effort,
            fast: config.fast,
            compactAt: config.compactAt,
            permission: config.permission,
            instructions: config.instructions,
            sessionId: currentSessionId,
            input: stagedInput,
          });
        } catch (err) {
          turnActive = wasActive;
          throw err;
        }
      },
      async interrupt() {
        abortWake(thread.id);
        await workerCommand(inst, {
          idempotencyKey: newId('cmd'),
          threadId: thread.id,
          type: 'stop',
        }).catch(() => {});
      },
      async endTask(taskId) {
        await workerCommand(inst, {
          idempotencyKey: newId('cmd'),
          threadId: thread.id,
          type: 'end_task',
          taskId,
        });
      },
      async answer(requestId, answer) {
        hub.kick();
        await workerCommand(inst, {
          idempotencyKey: newId('cmd'),
          threadId: thread.id,
          type: 'answer_request',
          requestId,
          answer,
        });
      },
      async update(change) {
        const res = await workerCommand(inst, {
          idempotencyKey: newId('cmd'),
          threadId: thread.id,
          type: 'session_update',
          change,
        });
        return Boolean(res.taken);
      },
      async close() {
        sessionClosed = true;
        turnActive = false;
        backgroundTasks = 0;
        const owned = hub.subscribers.get(thread.id) === subscriber;
        if (owned) {
          hub.subscribers.delete(thread.id);
        }
        if (hub.subscribers.size === 0) {
          hub.stop();
          if (instanceHubs.get(inst.id) === hub) {
            instanceHubs.delete(inst.id);
          }
        }
        if (owned) {
          await workerCommand(inst, {
            idempotencyKey: newId('cmd'),
            threadId: thread.id,
            type: 'session_close',
          }).catch(() => {});
        }
      },
      async restart() {
        await workerCommand(inst, {
          idempotencyKey: newId('cmd'),
          threadId: thread.id,
          type: 'session_restart',
        }).catch(() => {});
      },
      async context(): Promise<ContextDetail> {
        const res = await rawHttpRequest(
          `${inst.workerUrl}/context/${encodeURIComponent(thread.id)}`,
          {
            method: 'GET',
            headers: workerHeadersFor(inst),
            tls: inst.tls,
            timeoutMs: 10_000,
          }
        );
        if (res.status !== 200) {
          throw new UserError('Context breakdown is not available.', 404);
        }
        return JSON.parse(res.body.toString('utf8')) as ContextDetail;
      },
      async mcpAppReadResource(
        server: string,
        uri: string
      ): Promise<McpAppResource> {
        const res = await workerCommand(inst, {
          idempotencyKey: newId('cmd'),
          threadId: thread.id,
          type: 'mcp_app_read_resource',
          server,
          uri,
        });
        if (!res.resource)
          throw new UserError('MCP App resource not available.', 404);
        return res.resource;
      },
      async mcpAppGetToolInfo(
        server: string,
        tool: string
      ): Promise<McpAppToolInfo | null> {
        const res = await workerCommand(inst, {
          idempotencyKey: newId('cmd'),
          threadId: thread.id,
          type: 'mcp_app_get_tool_info',
          server,
          tool,
        });
        return res.toolInfo ?? null;
      },
      async mcpAppCallTool(
        server: string,
        tool: string,
        args: Record<string, unknown>
      ): Promise<McpAppToolResult> {
        const res = await workerCommand(inst, {
          idempotencyKey: newId('cmd'),
          threadId: thread.id,
          type: 'mcp_app_call_tool',
          server,
          tool,
          arguments: args,
        });
        if (!res.toolResult)
          throw new UserError('MCP App tool call failed.', 500);
        return res.toolResult;
      },
    };

    return session;
  };

  /**
   * Bridges a Desktop WebSocket to an Elastic Worker `/ws/...` endpoint (terminal
   * or port-forward). Prefers path segments because Kubernetes `pods/.../proxy`
   * strips query parameters on WebSocket upgrades, and falls back once on HTTP
   * 404 to the legacy `/ws?kind=...` URL so existing 0.8.0 worker images keep
   * working until rebuilt.
   */
  const bridgeWorkerWs = (
    inst: StoredElasticInstance,
    subpath: string,
    legacyQuery: string,
    clientWs: WebSocket
  ): boolean => {
    if (!inst.wsUrl) return false;
    const base = new URL(inst.wsUrl);
    base.pathname = `${base.pathname.replace(/\/+$/, '')}${subpath}`;
    const pathUrl = base.toString();
    const legacyUrl = `${inst.wsUrl}${inst.wsUrl.includes('?') ? '&' : '?'}${legacyQuery}`;
    const headers: Record<string, string> = {
      ...cloudflareAuthHeaderFor(inst.machineId),
      ...(inst.wsHeaders ?? {}),
      ...(inst.workerToken ? { [WORKER_TOKEN_HEADER]: inst.workerToken } : {}),
    };
    const wsOpts = {
      headers,
      ...(inst.tls
        ? {
            ca: inst.tls.ca,
            cert: inst.tls.cert,
            key: inst.tls.key,
            rejectUnauthorized: inst.tls.rejectUnauthorized ?? true,
          }
        : {}),
    };

    const pendingToUpstream: { data: Buffer | string; isBinary: boolean }[] =
      [];
    let pendingBytes = 0;
    let clientClosed = false;
    let upstream: WebSocket;

    const closeClientWithError = () => {
      if (clientWs.readyState === WebSocket.OPEN) {
        try {
          clientWs.close(1011, 'Elastic worker connection failed');
        } catch {
          clientWs.terminate();
        }
      }
    };

    const connectUpstream = (targetUrl: string, allowFallback: boolean) => {
      const sock = new WebSocket(targetUrl, wsOpts);
      upstream = sock;

      sock.on('open', () => {
        if (upstream !== sock) return;
        pendingBytes = 0;
        for (const msg of pendingToUpstream.splice(0)) {
          if (sock.readyState === WebSocket.OPEN) {
            sock.send(msg.data, { binary: msg.isBinary });
          }
        }
      });
      sock.on('message', (data, isBinary) => {
        if (upstream !== sock) return;
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(data, { binary: isBinary });
        }
      });
      sock.on('unexpected-response', (_req, res) => {
        res.resume();
        if (upstream !== sock) return;
        if (allowFallback && res.statusCode === 404 && !clientClosed) {
          sock.terminate();
          connectUpstream(legacyUrl, false);
          return;
        }
        sock.terminate();
        closeClientWithError();
      });
      sock.on('close', (code, reason) => {
        if (upstream !== sock) return;
        if (clientWs.readyState === WebSocket.OPEN) {
          try {
            clientWs.close(safeWsCloseCode(code), safeWsCloseReason(reason));
          } catch {
            clientWs.terminate();
          }
        }
      });
      sock.on('error', () => {
        if (upstream !== sock) return;
        closeClientWithError();
      });
    };

    connectUpstream(pathUrl, true);

    clientWs.on('message', (data, isBinary) => {
      const payload = isBinary
        ? Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data)
        : data.toString();
      if (upstream.readyState === WebSocket.OPEN) {
        upstream.send(payload, { binary: isBinary });
      } else if (upstream.readyState === WebSocket.CONNECTING) {
        const size = Buffer.isBuffer(payload)
          ? payload.byteLength
          : Buffer.byteLength(payload, 'utf8');
        if (pendingBytes + size > MAX_WS_PENDING_BYTES) {
          upstream.terminate();
          try {
            clientWs.close(1009, 'Pending message buffer exceeded');
          } catch {
            clientWs.terminate();
          }
          return;
        }
        pendingBytes += size;
        pendingToUpstream.push({ data: payload, isBinary });
      }
    });
    clientWs.on('close', () => {
      clientClosed = true;
      if (upstream.readyState === WebSocket.OPEN) {
        upstream.close();
      } else if (upstream.readyState === WebSocket.CONNECTING) {
        upstream.terminate();
      }
    });
    clientWs.on('error', () => {
      clientClosed = true;
      upstream.terminate();
    });
    return true;
  };

  const cfKeepaliveAt = new Map<string, number>();

  // Periodic idle & maxLifetime sweeper.
  const sweep = async () => {
    if (closed) return;
    const now = Date.now();
    for (const machine of deps.db.elasticMachines()) {
      const active = activeInstancesForMachine(machine.id);
      for (const inst of active) {
        if (inst.state !== 'running') continue;
        const idleMs = now - inst.lastActiveAt;
        const lifeMs = now - inst.startedAt;
        const hubActive = instanceHubs.get(inst.id)?.isActive() ?? false;
        const termActive =
          (activeTerminalsByInstance.get(inst.id)?.size ?? 0) > 0;
        const fwdActive =
          deps.hasActiveForwards?.(machine.id, inst.threadId) ?? false;

        if (machine.kind === 'managed') {
          const hitAutoSleep =
            !machine.limits.keepAwake &&
            machine.limits.idleSleepSec > 0 &&
            idleMs > machine.limits.idleSleepSec * 1000 &&
            !hubActive &&
            !termActive &&
            !fwdActive;
          if (hitAutoSleep) {
            cfKeepaliveAt.delete(inst.id);
            log(
              `elastic: auto-sleeping managed machine ${machine.id} (${inst.id})`
            );
            await sleepMachine(machine.id, { manual: false }).catch((err) =>
              log(
                `elastic: auto-sleep failed for ${machine.id}: ${(err as Error).message}`
              )
            );
          } else if (
            machine.driver === 'cloudflare' &&
            inst.workerUrl &&
            (machine.limits.keepAwake ||
              machine.limits.idleSleepSec <= 0 ||
              machine.limits.idleSleepSec > 330 * 60)
          ) {
            // Keep Cloudflare's inactivity timer alive every ~5 minutes so
            // Keep awake / idleSleepSec=0 / >5.5h managed containers are never
            // killed unsnapshotted by Cloudflare's 6h inactivity cap.
            const lastPing = cfKeepaliveAt.get(inst.id) ?? 0;
            if (now - lastPing >= 5 * 60 * 1000) {
              cfKeepaliveAt.set(inst.id, now);
              await rawHttpRequest(`${inst.workerUrl}/health`, {
                method: 'GET',
                headers: workerHeadersFor(inst),
                tls: inst.tls,
                timeoutMs: 5_000,
              }).catch(() => {});
            }
          }
          continue;
        }

        const hitIdle =
          machine.limits.idleDestroySec > 0 &&
          idleMs > machine.limits.idleDestroySec * 1000 &&
          !hubActive &&
          !termActive &&
          !fwdActive;
        const hitLife =
          machine.limits.maxLifetimeSec > 0 &&
          lifeMs > machine.limits.maxLifetimeSec * 1000;
        if (hitIdle || hitLife) {
          log(
            `elastic: sweeping ${inst.id} (${hitLife ? 'maxLifetime' : 'idle'})`
          );
          await destroyInstance(inst.id);
        }
      }
    }
  };
  const sweepTimer = setInterval(
    () => void sweep().catch(() => {}),
    deps.sweepMs ?? SWEEP_INTERVAL_MS
  );
  sweepTimer.unref();

  return {
    drivers: probeDrivers,
    list: listMachines,
    get: getMachine,
    summaries,
    instances: (machineId?: string): ElasticInstance[] =>
      deps.db
        .elasticInstances(machineId)
        .map((i) => toPublicInstance(i, instanceThreadIds(i))),
    instanceForThread: (threadId: string) => resolveInstanceForThread(threadId),

    create(input: ElasticMachineInput): ElasticMachine {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name || name.length > 60) {
        throw new UserError('Machine name must be 1 to 60 characters.');
      }
      const driver =
        typeof input.driver === 'string' ? input.driver.trim() : '';
      if (!driver) throw new UserError('Choose a driver.');
      const kind = input.kind ?? 'scalable';
      if (kind !== 'scalable' && kind !== 'managed') {
        throw new UserError('kind must be "scalable" or "managed".');
      }
      const cachedDriver = cachedDrivers?.find((d) => d.id === driver);
      if (cachedDriver && !cachedDriver.capabilities.kinds.includes(kind)) {
        throw new UserError(
          `Driver "${driver}" does not support ${kind} machines.`,
          400
        );
      }
      const id = newId('el');
      const now = Date.now();
      const baseNetwork =
        kind === 'managed' ? DEFAULT_MANAGED_NETWORK : DEFAULT_NETWORK;
      const baseLimits =
        kind === 'managed' ? DEFAULT_MANAGED_LIMITS : DEFAULT_LIMITS;
      const cleanDriverConfig = sanitizeDriverConfig(input.driverConfig);
      if (driver === 'cloudflare') {
        try {
          parseCloudflareConfig(cleanDriverConfig);
        } catch (err) {
          throw new UserError((err as Error).message, 400);
        }
        if (
          typeof cleanDriverConfig.adminTokenSecretKey !== 'string' ||
          !cleanDriverConfig.adminTokenSecretKey.trim()
        ) {
          cleanDriverConfig.adminTokenSecretKey = `cf-admin-${id}`;
        }
        if (
          typeof cleanDriverConfig.apiTokenSecretKey !== 'string' ||
          !cleanDriverConfig.apiTokenSecretKey.trim()
        ) {
          cleanDriverConfig.apiTokenSecretKey = `cf-api-${id}`;
        }
      }
      const machine: ElasticMachine = {
        id,
        name,
        kind,
        driver,
        driverConfig: cleanDriverConfig,
        ...(input.dockerfile !== undefined && { dockerfile: input.dockerfile }),
        ...(input.image !== undefined && { image: input.image }),
        ...(input.setupScript !== undefined && {
          setupScript: input.setupScript,
        }),
        defaultCwd:
          typeof input.defaultCwd === 'string' && input.defaultCwd.trim()
            ? input.defaultCwd.trim()
            : '/workspace',
        env: input.env !== undefined ? validateEnvMap(input.env) : {},
        network: validateNetwork(baseNetwork, input.network),
        limits: validateLimits(baseLimits, input.limits, kind),
        providers:
          input.providers !== undefined
            ? validateProviders(input.providers)
            : [],
        createdAt: now,
        updatedAt: now,
      };
      if (input.secrets !== undefined) {
        secrets.setMany(validateSecretsMap(input.secrets));
      }
      if (driver === 'cloudflare') {
        const adminKey = String(cleanDriverConfig.adminTokenSecretKey);
        if (!secrets.has(adminKey)) {
          const generated = randomBytes(32).toString('hex');
          secrets.setMany({ [adminKey]: generated });
          deps.registerHidden(generated);
        }
      }
      deps.db.saveElasticMachine(machine);
      const hydrated = hydrateMachine(machine);
      deps.publish({ type: 'elastic_machine', machine: hydrated });
      deps.onChange();
      return hydrated;
    },

    async update(
      id: string,
      patch: Partial<ElasticMachineInput>
    ): Promise<ElasticMachine> {
      const existing = deps.db.elasticMachine(id);
      if (!existing) throw new UserError('Elastic machine not found.', 404);
      if (patch.name !== undefined && typeof patch.name !== 'string') {
        throw new UserError('Machine name must be a string.');
      }
      let mergedDriverConfig = existing.driverConfig;
      if (patch.driverConfig !== undefined) {
        const cleaned = sanitizeDriverConfig(patch.driverConfig);
        if (existing.driver === 'cloudflare') {
          try {
            parseCloudflareConfig(cleaned);
          } catch (err) {
            throw new UserError((err as Error).message, 400);
          }
          // Preserve secret key references if omitted in partial driverConfig patches.
          if (
            !cleaned.adminTokenSecretKey &&
            existing.driverConfig.adminTokenSecretKey
          ) {
            cleaned.adminTokenSecretKey =
              existing.driverConfig.adminTokenSecretKey;
          }
          if (
            !cleaned.apiTokenSecretKey &&
            existing.driverConfig.apiTokenSecretKey
          ) {
            cleaned.apiTokenSecretKey = existing.driverConfig.apiTokenSecretKey;
          }
        }
        mergedDriverConfig = cleaned;
      }
      const next: ElasticMachine = {
        ...existing,
        ...(patch.name !== undefined && { name: patch.name.trim() }),
        ...(patch.driverConfig !== undefined && {
          driverConfig: mergedDriverConfig,
        }),
        ...(patch.dockerfile !== undefined && { dockerfile: patch.dockerfile }),
        ...(patch.image !== undefined && { image: patch.image }),
        ...(patch.setupScript !== undefined && {
          setupScript: patch.setupScript,
        }),
        ...(patch.defaultCwd !== undefined && {
          defaultCwd:
            typeof patch.defaultCwd === 'string' && patch.defaultCwd.trim()
              ? patch.defaultCwd.trim()
              : '/workspace',
        }),
        ...(patch.env !== undefined && { env: validateEnvMap(patch.env) }),
        network: validateNetwork(existing.network, patch.network),
        limits: validateLimits(existing.limits, patch.limits, existing.kind),
        ...(patch.providers !== undefined && {
          providers: validateProviders(patch.providers),
        }),
        updatedAt: Date.now(),
      };
      if (!next.name || next.name.length > 60) {
        throw new UserError('Machine name must be 1 to 60 characters.');
      }
      if (patch.secrets !== undefined) {
        secrets.setMany(validateSecretsMap(patch.secrets));
      }
      deps.db.saveElasticMachine(next);

      // Push updated rules/secrets live to the running pool proxy if one exists,
      // even when switching to open egress so running workers aren't stuck on stale allowlists.
      if (poolProxies.has(id)) {
        const { needsProxy } = resolveEffectiveRulesAndEnv(next, (k) =>
          secrets.has(k)
        );
        if (!needsProxy && nonTerminalInstancesForMachine(id).length === 0) {
          poolProxies.delete(id);
          await sidecar
            .removePoolProxy(next.driver, id, resolveDriverConfig(next))
            .catch(() => {});
        } else {
          await ensureProxy(next, true).catch((err) => {
            poolProxies.delete(id);
            log(
              `elastic: failed to refresh pool proxy for ${id}: ${(err as Error).message}`
            );
          });
        }
      }

      if (next.limits.maxInstances > existing.limits.maxInstances) {
        wakeNextInQueue(id);
      }

      const hydrated = hydrateMachine(next);
      deps.publish({ type: 'elastic_machine', machine: hydrated });
      deps.onChange();
      return hydrated;
    },

    async remove(id: string): Promise<void> {
      const existing = deps.db.elasticMachine(id);
      if (!existing) throw new UserError('Elastic machine not found.', 404);
      removingMachines.add(id);
      try {
        // Reject queued waiters and abort in-flight wakes before destroying instances
        // so `destroyInstance` cannot wake a queued thread for a deleted machine.
        const queued = waitQueues.get(id);
        if (queued) {
          waitQueues.delete(id);
          for (const entry of queued) {
            entry.reject(new UserError('Elastic machine was removed.', 410));
          }
        }
        const managedWake = inFlightManagedWakes.get(id);
        if (managedWake) {
          managedWake.abort.abort();
          for (const w of [...managedWake.waiters]) w.abort();
          await managedWake.promise.catch(() => {});
        }
        const pendingSleep = inFlightManagedSleeps.get(id);
        if (pendingSleep) {
          await pendingSleep.catch(() => {});
        }
        for (const [, set] of activeWakeAborts) {
          for (const info of [...set]) {
            if (info.machineId === id) info.abort.abort();
          }
        }
        for (const inst of nonTerminalInstancesForMachine(id)) {
          await destroyInstance(inst.id);
        }
        poolProxies.delete(id);
        await sidecar
          .removePoolProxy(existing.driver, id, resolveDriverConfig(existing))
          .catch(() => {});
        if (existing.kind === 'managed') {
          await sidecar
            .deleteDisk(
              existing.driver,
              existing.id,
              resolveDriverConfig(existing)
            )
            .catch((err) =>
              log(
                `elastic: failed to delete persistent disk for ${id}: ${(err as Error).message}`
              )
            );
        }
        if (existing.driver === 'cloudflare') {
          const adminKey =
            typeof existing.driverConfig.adminTokenSecretKey === 'string' &&
            existing.driverConfig.adminTokenSecretKey.trim()
              ? existing.driverConfig.adminTokenSecretKey.trim()
              : `cf-admin-${id}`;
          const apiKey =
            typeof existing.driverConfig.apiTokenSecretKey === 'string' &&
            existing.driverConfig.apiTokenSecretKey.trim()
              ? existing.driverConfig.apiTokenSecretKey.trim()
              : `cf-api-${id}`;
          secrets.setMany({ [adminKey]: null, [apiKey]: null });
        }
        secrets.removePool(id);
        deps.db.deleteElasticMachine(id);
        deps.publish({
          type: 'elastic_machine',
          machine: hydrateMachine(existing),
          removed: true,
        });
        deps.onChange();
      } finally {
        removingMachines.delete(id);
      }
    },

    async probeMachine(id: string): Promise<ElasticDriverInfo> {
      const machine = requireMachine(id);
      return sidecar.probe(machine.driver, resolveDriverConfig(machine));
    },

    async buildImage(
      id: string
    ): Promise<{ imageTag: string; workerUrl?: string }> {
      const machine = requireMachine(id);
      try {
        const res = await sidecar.buildImage(
          machine.driver,
          {
            dockerfile: machine.dockerfile,
            serviceBundlePath: deps.defaultServiceBundlePath,
            driverConfig: resolveDriverConfig(machine),
          },
          (line) => {
            deps.publish({
              type: 'elastic_build_log',
              machineId: id,
              line,
            });
          }
        );
        const current = deps.db.elasticMachine(id);
        if (!current) return res;
        const nextDriverConfig =
          res.workerUrl && current.driver === 'cloudflare'
            ? {
                ...sanitizeDriverConfig(current.driverConfig),
                workerUrl: res.workerUrl,
              }
            : current.driverConfig;
        const updated: ElasticMachine = {
          ...current,
          image: res.imageTag,
          driverConfig: nextDriverConfig,
          updatedAt: Date.now(),
        };
        deps.db.saveElasticMachine(updated);
        if (current.driver === 'cloudflare') {
          // Drop any cached Worker endpoint/token so audit & next create use the fresh deploy.
          poolProxies.delete(id);
        }
        deps.publish({
          type: 'elastic_build_log',
          machineId: id,
          line:
            current.driver === 'cloudflare'
              ? `Deployed ${res.imageTag}${res.workerUrl ? ` (${res.workerUrl})` : ''}`
              : `Built image ${res.imageTag}`,
          done: true,
        });
        deps.publish({
          type: 'elastic_machine',
          machine: hydrateMachine(updated),
        });
        return res;
      } catch (err) {
        const msg = (err as Error).message;
        deps.publish({
          type: 'elastic_build_log',
          machineId: id,
          line: `Build failed: ${msg}`,
          done: true,
          error: msg,
        });
        throw new UserError(`Image build failed: ${msg}`, 500);
      }
    },

    sleepMachine,

    async wakeMachine(machineId: string): Promise<ElasticInstance> {
      const machine = requireMachine(machineId);
      if (machine.kind !== 'managed') {
        throw new UserError(
          'Only managed machines can be woken directly.',
          400
        );
      }
      const inst = await ensureManagedRunning(machineId);
      return toPublicInstance(inst, instanceThreadIds(inst));
    },

    async listFolders(
      machineId: string,
      folderPath?: string | null
    ): Promise<Folders> {
      const machine = requireMachine(machineId);
      if (machine.kind !== 'managed') {
        throw new UserError(
          'Folder browsing is only available on managed machines.',
          400
        );
      }
      const inst = await ensureManagedRunning(machineId);
      const qs = folderPath ? `?path=${encodeURIComponent(folderPath)}` : '';
      const res = await rawHttpRequest(`${inst.workerUrl}/folders${qs}`, {
        method: 'GET',
        headers: workerHeadersFor(inst),
        tls: inst.tls,
        timeoutMs: 15_000,
      });
      const now = Date.now();
      inst.lastActiveAt = now;
      deps.db.touchElasticInstance(inst.id, now);
      const parsed = safeParseJson<Folders>(res.body);
      if (res.status < 200 || res.status >= 300) {
        throw new UserError(
          parsed.error || `Could not browse folders (HTTP ${res.status}).`,
          res.status >= 400 && res.status < 500 ? res.status : 502
        );
      }
      return parsed as Folders;
    },

    async makeFolder(
      machineId: string,
      body: { path?: string; parent?: string; name?: string }
    ): Promise<Folders> {
      const machine = requireMachine(machineId);
      if (machine.kind !== 'managed') {
        throw new UserError(
          'Folder creation is only available on managed machines.',
          400
        );
      }
      const inst = await ensureManagedRunning(machineId);
      const res = await rawHttpRequest(`${inst.workerUrl}/folders`, {
        method: 'POST',
        headers: {
          ...workerHeadersFor(inst),
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        tls: inst.tls,
        timeoutMs: 15_000,
      });
      const now = Date.now();
      inst.lastActiveAt = now;
      deps.db.touchElasticInstance(inst.id, now);
      const parsed = safeParseJson<Folders>(res.body);
      if (res.status < 200 || res.status >= 300) {
        throw new UserError(
          parsed.error || `Could not create folder (HTTP ${res.status}).`,
          res.status >= 400 && res.status < 500 ? res.status : 502
        );
      }
      return parsed as Folders;
    },

    async audit(
      machineId: string,
      since = 0,
      limit = 200
    ): Promise<EgressAuditEntry[]> {
      const machine = requireMachine(machineId);
      const proxy = poolProxies.get(machineId);
      let adminUrl = proxy?.adminUrl;
      let headers: Record<string, string> = proxy
        ? {
            ...(proxy.adminHeaders ?? {}),
            [PROXY_ADMIN_TOKEN_HEADER]: proxy.adminToken,
          }
        : {};
      if (!adminUrl && machine.driver === 'cloudflare') {
        const cfg = resolveDriverConfig(machine);
        const workerUrl =
          typeof cfg.workerUrl === 'string'
            ? cfg.workerUrl.replace(/\/+$/, '')
            : '';
        const adminToken =
          typeof cfg._adminToken === 'string' ? cfg._adminToken : '';
        if (workerUrl && adminToken) {
          adminUrl = `${workerUrl}/admin/pools/${encodeURIComponent(machineId)}`;
          headers = {
            Authorization: `Bearer ${adminToken}`,
            [PROXY_ADMIN_TOKEN_HEADER]: adminToken,
          };
        }
      }
      if (!adminUrl) return [];
      const res = await rawHttpRequest(
        `${adminUrl}/admin/audit?since=${since}&limit=${limit}`,
        {
          method: 'GET',
          headers,
          tls: proxy?.tls,
          timeoutMs: 10_000,
        }
      );
      if (res.status !== 200) return [];
      const body = JSON.parse(res.body.toString('utf8')) as {
        entries?: EgressAuditEntry[];
      };
      return body.entries ?? [];
    },

    usage(machineId: string, since = 0, limit = 100) {
      requireMachine(machineId);
      return {
        summary: deps.db.elasticUsageSummary(machineId, since),
        history: deps.db.elasticUsageHistory(machineId, limit),
      };
    },

    destroyInstance,

    async destroyOnSettle(threadId: string) {
      const inst = deps.db.elasticInstanceForThread(threadId);
      if (!inst) return;
      const machine = deps.db.elasticMachine(inst.machineId);
      if (machine?.kind === 'scalable' && machine.limits.destroyOnSettle) {
        await destroyInstance(inst.id);
      }
    },

    async logs(instanceId: string, tail = 200): Promise<string> {
      const inst = deps.db.elasticInstance(instanceId);
      if (!inst || !inst.externalId) return '';
      const machine = deps.db.elasticMachine(inst.machineId);
      if (!machine) return '';
      return sidecar.logs(
        machine.driver,
        inst.externalId,
        tail,
        resolveDriverConfig(machine)
      );
    },

    openSession,
    abortWake,

    async fetchGuestFile(
      threadId: string,
      guestPath: string,
      cwd?: string
    ): Promise<{ data: Buffer; status: number }> {
      const inst = resolveInstanceForThread(threadId);
      if (!inst?.workerUrl) {
        throw new UserError('Elastic instance is not running.', 409);
      }
      const q = new URLSearchParams({ path: guestPath });
      if (cwd) q.set('cwd', cwd);
      const res = await rawHttpRequest(`${inst.workerUrl}/file?${q}`, {
        method: 'GET',
        headers: workerHeadersFor(inst),
        tls: inst.tls,
        timeoutMs: 30_000,
        maxBytes: MAX_GUEST_FILE_BYTES,
      });
      if (res.status !== 200) {
        throw new UserError(
          `Could not read file from elastic container (HTTP ${res.status}).`,
          res.status >= 400 && res.status < 500 ? res.status : 502
        );
      }
      return { data: res.body, status: 200 };
    },

    async searchWorkspace(
      threadId: string,
      q: string
    ): Promise<WorkspaceSearch> {
      const inst = resolveInstanceForThread(threadId);
      if (!inst?.workerUrl) {
        return { entries: [], truncated: false };
      }
      const threadFolder = deps.db.thread(threadId)?.folder;
      const qs = new URLSearchParams({
        q,
        cwd: threadFolder || inst.cwd || '/workspace',
      });
      const res = await rawHttpRequest(`${inst.workerUrl}/workspace?${qs}`, {
        method: 'GET',
        headers: workerHeadersFor(inst),
        tls: inst.tls,
        timeoutMs: 10_000,
      });
      if (res.status !== 200) {
        return { entries: [], truncated: false };
      }
      return JSON.parse(res.body.toString('utf8')) as WorkspaceSearch;
    },

    async listTerminals(threadId: string): Promise<Terminal[]> {
      const inst = resolveInstanceForThread(threadId);
      if (!inst?.workerUrl) return [];
      const res = await rawHttpRequest(
        `${inst.workerUrl}/terminals?thread=${encodeURIComponent(threadId)}`,
        {
          method: 'GET',
          headers: workerHeadersFor(inst),
          tls: inst.tls,
          timeoutMs: 10_000,
        }
      );
      if (res.status !== 200) return [];
      const body = JSON.parse(res.body.toString('utf8')) as {
        terminals?: Terminal[];
      };
      return body.terminals ?? [];
    },

    async createTerminal(
      threadId: string,
      body: CreateTerminal
    ): Promise<Terminal> {
      let inst = resolveInstanceForThread(threadId);
      if (!inst?.workerUrl) {
        const thread = deps.db.thread(threadId);
        const machineId = thread?.elastic?.machineId;
        const machine = machineId ? deps.db.elasticMachine(machineId) : null;
        if (machine?.kind === 'managed') {
          inst = await ensureManagedRunning(machine.id, { threadId });
        }
      }
      if (!inst?.workerUrl) {
        throw new UserError('Elastic instance is not running.', 409);
      }
      const now = Date.now();
      inst.lastActiveAt = now;
      deps.db.touchElasticInstance(inst.id, now);
      const res = await rawHttpRequest(`${inst.workerUrl}/terminals`, {
        method: 'POST',
        headers: {
          ...workerHeadersFor(inst),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ...body, thread: threadId }),
        tls: inst.tls,
        timeoutMs: 10_000,
      });
      if (res.status < 200 || res.status >= 300) {
        throw new UserError('Could not start container terminal.', 502);
      }
      return JSON.parse(res.body.toString('utf8')) as Terminal;
    },

    async closeTerminal(threadId: string, termId: string): Promise<void> {
      const inst = resolveInstanceForThread(threadId);
      if (!inst?.workerUrl) return;
      await rawHttpRequest(
        `${inst.workerUrl}/terminals/${encodeURIComponent(termId)}`,
        {
          method: 'DELETE',
          headers: workerHeadersFor(inst),
          tls: inst.tls,
          timeoutMs: 10_000,
        }
      ).catch(() => {});
    },

    attachTerminalWs(
      threadId: string,
      termId: string,
      clientWs: WebSocket
    ): boolean {
      const inst = resolveInstanceForThread(threadId);
      if (!inst) return false;
      const ok = bridgeWorkerWs(
        inst,
        `/terminal/${encodeURIComponent(termId)}`,
        `kind=terminal&id=${encodeURIComponent(termId)}`,
        clientWs
      );
      if (ok) {
        const instId = inst.id;
        let sockets = activeTerminalsByInstance.get(instId);
        if (!sockets) {
          sockets = new Set();
          activeTerminalsByInstance.set(instId, sockets);
        }
        sockets.add(clientWs);
        let released = false;
        const releaseTerm = () => {
          if (released) return;
          released = true;
          const set = activeTerminalsByInstance.get(instId);
          if (set) {
            set.delete(clientWs);
            if (set.size === 0) activeTerminalsByInstance.delete(instId);
          }
          deps.db.touchElasticInstance(instId, Date.now());
        };
        clientWs.once('close', releaseTerm);
        clientWs.once('error', releaseTerm);
      }
      return ok;
    },

    attachForwardWs(
      threadId: string,
      port: number,
      clientWs: WebSocket
    ): boolean {
      const inst = resolveInstanceForThread(threadId);
      if (!inst) return false;
      return bridgeWorkerWs(
        inst,
        `/forward/${port}`,
        `kind=forward&port=${port}`,
        clientWs
      );
    },

    /** Non-blocking startup reconciliation of persisted instances & orphaned containers/pods. */
    async reconcileOnStart(): Promise<void> {
      await probeDrivers().catch(() => {});
      const machines = deps.db.elasticMachines();
      if (!machines.length) return;
      const liveExternalIds = new Set<string>();
      const liveInstanceIds = new Set<string>();
      const driversUsed = new Map<
        string,
        { driverId: string; driverConfig: Record<string, unknown> }
      >();
      for (const machine of machines) {
        const resolvedCfg = resolveDriverConfig(machine);
        const cfgKey = `${machine.driver}:${JSON.stringify(machine.driverConfig ?? {})}`;
        driversUsed.set(cfgKey, {
          driverId: machine.driver,
          driverConfig: resolvedCfg,
        });
        const stored = nonTerminalInstancesForMachine(machine.id);
        let surviving = 0;
        for (const inst of stored) {
          if (!inst.externalId) {
            inst.state = 'destroyed';
            inst.stoppedAt = Date.now();
            scrubInstanceSecrets(inst);
            deps.db.saveElasticInstance(inst);
            notifyMachineInstanceStopped(inst);
            continue;
          }
          const status = await sidecar
            .inspect(machine.driver, inst.externalId, resolvedCfg)
            .catch(() => ({ state: 'missing' as const }));
          if (status.state === 'sleeping' && machine.kind === 'managed') {
            const wasRunning = inst.state === 'running';
            inst.state = 'sleeping';
            inst.workerUrl = null;
            inst.wsUrl = null;
            inst.workerHeaders = null;
            inst.wsHeaders = null;
            inst.tls = null;
            inst.lastAckedSeq = 0;
            registerInstanceSecrets(inst);
            deps.db.saveElasticInstance(inst);
            liveExternalIds.add(inst.externalId);
            liveInstanceIds.add(inst.id);
            if (wasRunning) notifyMachineInstanceStopped(inst);
          } else if (status.state === 'running') {
            if (inst.state !== 'running') {
              inst.state = 'running';
              deps.db.saveElasticInstance(inst);
            }
            registerInstanceSecrets(inst);
            liveExternalIds.add(inst.externalId);
            liveInstanceIds.add(inst.id);
            surviving++;
          } else {
            inst.state = status.state === 'oom' ? 'failed' : 'destroyed';
            inst.stoppedAt = Date.now();
            if (status.state === 'oom')
              inst.error = status.message ?? 'OOMKilled';
            scrubInstanceSecrets(inst);
            deps.db.saveElasticInstance(inst);
            notifyMachineInstanceStopped(inst);
          }
        }
        if (surviving > 0) {
          await ensureProxy(machine).catch((err) =>
            log(
              `elastic: failed to re-hydrate pool proxy for ${machine.id}: ${(err as Error).message}`
            )
          );
        }
      }
      // Sweep orphaned worker containers left behind by crashes before DB persist.
      // Never sweep proxies (`role !== 'worker'`), match Docker 12-char/64-char IDs
      // and instance IDs, and skip anything created concurrently after startup.
      const matchesExternalId = (a: string, b: string) =>
        a === b ||
        (a.length >= 12 && b.startsWith(a)) ||
        (b.length >= 12 && a.startsWith(b));

      for (const { driverId, driverConfig } of driversUsed.values()) {
        const listed = await sidecar
          .list(driverId, undefined, driverConfig)
          .catch(() => []);
        // Refresh current DB live rows to avoid sweeping containers spawned while reconciling.
        const currentLive = deps.db
          .elasticInstances()
          .filter((i) => i.state !== 'destroyed' && i.state !== 'failed');
        for (const item of listed) {
          if (item.role !== 'worker') continue;
          const knownByInstance =
            Boolean(item.instanceId) &&
            (liveInstanceIds.has(item.instanceId) ||
              currentLive.some((i) => i.id === item.instanceId));
          const knownByExternal =
            [...liveExternalIds].some((ext) =>
              matchesExternalId(ext, item.externalId)
            ) ||
            currentLive.some(
              (i) =>
                Boolean(i.externalId) &&
                matchesExternalId(i.externalId!, item.externalId)
            );
          const wakingPool =
            Boolean(item.poolId) &&
            (inFlightManagedWakes.has(item.poolId) ||
              [...activeWakeAborts.values()].some((set) =>
                [...set].some((a) => a.machineId === item.poolId)
              ));
          if (!knownByInstance && !knownByExternal && !wakingPool) {
            await sidecar
              .destroy(driverId, item.externalId, driverConfig)
              .catch(() => {});
          }
        }
      }
      deps.onChange();
    },

    /** Caps an elastic thread's requested permission to the machine's `limits.maxPermission`. */
    capPermission(
      machineId: string,
      requested: PermissionLevel
    ): PermissionLevel {
      const m = deps.db.elasticMachine(machineId);
      if (!m) return requested;
      const reqIdx = LEVELS.indexOf(requested);
      const maxIdx = LEVELS.indexOf(m.limits.maxPermission);
      return reqIdx > maxIdx ? m.limits.maxPermission : requested;
    },

    async close(): Promise<void> {
      closed = true;
      clearInterval(sweepTimer);
      for (const [, entry] of inFlightManagedWakes) {
        entry.abort.abort();
        for (const w of [...entry.waiters]) w.abort();
      }
      inFlightManagedWakes.clear();
      for (const [, set] of activeWakeAborts) {
        for (const info of [...set]) info.abort.abort();
      }
      activeWakeAborts.clear();
      for (const hub of instanceHubs.values()) hub.stop();
      instanceHubs.clear();
      for (const instId of [...activeTerminalsByInstance.keys()]) {
        closeInstanceTerminals(instId);
      }
      await sidecar.close();
    },
  };
}
