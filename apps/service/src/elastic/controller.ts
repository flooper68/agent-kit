import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { basename, join } from 'node:path';
import { WebSocket } from 'ws';
import {
  createSidecarClient,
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
  type ElasticLimits,
  type ElasticMachine,
  type ElasticMachineSummary,
  type ElasticProviderConfig,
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

const DEFAULT_NETWORK: NetworkConfig = {
  ingressMode: 'none',
  egressMode: 'allowlist',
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
  /** Called when an elastic instance is destroyed so host-side forwards for its thread are closed. */
  onInstanceDestroyed?: (threadId: string) => void;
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
  liveMetrics?: { cpuPercent?: number; memoryMb?: number },
  phase?: WakePhase
): ElasticInstance => ({
  id: inst.id,
  machineId: inst.machineId,
  providerId: inst.externalId ?? '',
  threadIds: inst.threadId ? [inst.threadId] : [],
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
  patch?: Partial<ElasticLimits>
): ElasticLimits => {
  const next: ElasticLimits = { ...base, ...(patch ?? {}) };
  if (
    !Number.isInteger(next.maxInstances) ||
    next.maxInstances < 1 ||
    next.maxInstances > 100
  ) {
    throw new UserError('maxInstances must be an integer between 1 and 100.');
  }
  if (
    !Number.isInteger(next.maxThreadsPerInstance) ||
    next.maxThreadsPerInstance < 0 ||
    next.maxThreadsPerInstance > 100
  ) {
    throw new UserError(
      'maxThreadsPerInstance must be an integer from 0 to 100.'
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
    { machineId: string; abort: AbortController }
  >();
  const inFlightWakes = new Map<string, Promise<StoredElasticInstance>>();
  const destroyingInstances = new Set<string>();
  const removingMachines = new Set<string>();
  const livePolls = new Map<
    string,
    {
      stop: () => void;
      kick: () => void;
      isActive: () => boolean;
      onDestroy: (reason?: string) => void;
      instId: string;
    }
  >();
  let closed = false;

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

  const hydrateMachine = (m: ElasticMachine): ElasticMachine => ({
    ...m,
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
  });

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
          m.kind === 'managed' && (drv?.capabilities.browseFolders ?? false),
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
      instance: toPublicInstance(inst, liveMetrics, phase),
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
        threadIds: [threadId],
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
      driverConfig: machine.driverConfig,
    });
    poolProxies.set(machine.id, handle);
    return handle;
  };

  const workerHeadersFor = (
    inst: StoredElasticInstance
  ): Record<string, string> => ({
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
    sessionId: string
  ) => {
    if (!inst.workerUrl || !sessionId) return;
    const cwd = inst.cwd || '/workspace';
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
    if (!threadId || deps.db.elasticInstanceForThread(threadId)) return;
    try {
      deps.onInstanceDestroyed?.(threadId);
    } catch (err) {
      log(
        `elastic: onInstanceDestroyed failed for ${threadId}: ${(err as Error).message}`
      );
    }
  };

  const destroyInstance = async (instanceId: string, reason?: string) => {
    if (destroyingInstances.has(instanceId)) return;
    const inst = deps.db.elasticInstance(instanceId);
    if (!inst || inst.state === 'destroyed' || inst.state === 'failed') return;
    destroyingInstances.add(instanceId);
    try {
      const poll = livePolls.get(instanceId);
      if (poll) {
        poll.stop();
        livePolls.delete(instanceId);
        poll.onDestroy(reason);
      }
      const machine = deps.db.elasticMachine(inst.machineId);
      if (inst.externalId && machine) {
        await sidecar
          .destroy(machine.driver, inst.externalId, machine.driverConfig)
          .catch(() => {});
      }
      inst.state = reason ? 'failed' : 'destroyed';
      inst.stoppedAt = Date.now();
      if (reason) inst.error = reason;
      scrubInstanceSecrets(inst);
      deps.db.saveElasticInstance(inst);
      emitInstance(inst);
      notifyInstanceDestroyed(inst.threadId);
      deps.onChange();
      wakeNextInQueue(inst.machineId);
    } finally {
      destroyingInstances.delete(instanceId);
    }
  };

  const abortWake = (threadId: string) => {
    activeWakeAborts.get(threadId)?.abort.abort();
  };

  const wakeForThreadImpl = async (
    machineId: string,
    threadId: string,
    opts: { workspace?: WorkspaceSource; cwd?: string } = {}
  ): Promise<StoredElasticInstance> => {
    const machine = requireMachine(machineId);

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
          existing.lastActiveAt = Date.now();
          deps.db.saveElasticInstance(existing);
          return existing;
        }
      } catch {
        // Stale instance — destroy and provision fresh.
      }
      await destroyInstance(existing.id);
    }

    const abort = new AbortController();
    activeWakeAborts.set(threadId, { machineId, abort });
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
            poolId: machine.id,
            instanceId,
            image,
            workerToken,
            limits: machine.limits,
            env: containerEnv,
            poolProxy: proxyHandle,
            machineName: machine.name,
            driverConfig: machine.driverConfig,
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
      if (activeWakeAborts.get(threadId)?.abort === abort) {
        activeWakeAborts.delete(threadId);
      }
    }
  };

  const wakeForThread = (
    machineId: string,
    threadId: string,
    opts: { workspace?: WorkspaceSource; cwd?: string } = {}
  ): Promise<StoredElasticInstance> => {
    const existing = inFlightWakes.get(threadId);
    if (existing) return existing;
    const p = wakeForThreadImpl(machineId, threadId, opts).finally(() => {
      if (inFlightWakes.get(threadId) === p) inFlightWakes.delete(threadId);
    });
    inFlightWakes.set(threadId, p);
    return p;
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
    const inst = await wakeForThread(machineId, thread.id, {
      workspace: thread.elastic?.workspace,
      cwd: thread.folder || '/workspace',
    });

    let active = true;
    let polling = false;
    let sessionClosed = false;
    let currentSessionId = config.sessionId;
    let lastAcked = inst.lastAckedSeq;
    let pollWanted = false;
    let backgroundTasks = 0;
    let lastTurnUsage: ContextUse | null = null;
    const pollAbort = new AbortController();

    const handleWorkerEvent = async (
      ev: WorkerPollResponse['events'][number]
    ) => {
      if (ev.threadId && ev.threadId !== thread.id) return;
      const e = ev.event;

      if (e.type === 'mcp_request') {
        void deps
          .handleMcp(thread.id, e.body)
          .catch((err: Error) => ({
            status: 500,
            body: { error: err.message },
          }))
          .then((reply) =>
            workerCommand(inst, {
              idempotencyKey: `mcp-${e.callId}`,
              threadId: thread.id,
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
        void deps
          .handleOutside(ev.threadId, e.body)
          .catch((err: Error) => ({
            status: 500,
            body: { error: err.message },
          }))
          .then((reply) =>
            workerCommand(inst, {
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

      if (e.type === 'resume_missed') {
        hooks?.onResumeMissed?.(e.sessionId);
        return;
      }

      if (e.type === 'session') {
        currentSessionId = e.sessionId;
      }

      if (e.type === 'usage') {
        lastTurnUsage = e.usage;
      }

      if (e.type === 'background') {
        backgroundTasks = e.tasks.length;
        if (backgroundTasks > 0) pollWanted = true;
      }

      if (e.type === 'turn_ended') {
        // Record elastic usage into SQLite for per-machine History & Usage.
        deps.db.recordElasticUsage({
          id: newId('eu'),
          machineId,
          threadId: thread.id,
          instanceId: inst.id,
          agent: thread.agent,
          model: thread.model,
          inputTokens: lastTurnUsage?.used ?? 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0,
          recordedAt: Date.now(),
        });
        lastTurnUsage = null;
        // Sync native Claude session bundle back before emitting turn_ended.
        if (currentSessionId) {
          await syncSessionFromWorker(inst, thread.id, currentSessionId);
        }
        if (backgroundTasks === 0) pollWanted = false;
      }

      if (e.type === 'closed') {
        sessionClosed = true;
        pollWanted = false;
      }

      emit(e);
    };

    const runPollLoop = async () => {
      if (polling) return;
      polling = true;
      let consecutiveErrors = 0;
      try {
        while (active && !sessionClosed && pollWanted && !closed) {
          try {
            const res = await rawHttpRequest(
              `${inst.workerUrl}/poll?after=${lastAcked}&wait=25000`,
              {
                method: 'GET',
                headers: workerHeadersFor(inst),
                tls: inst.tls,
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
              inst.lastAckedSeq = lastAcked;
              inst.lastActiveAt = Date.now();
              deps.db.saveElasticInstance(inst);
              await rawHttpRequest(`${inst.workerUrl}/ack`, {
                method: 'POST',
                headers: {
                  ...workerHeadersFor(inst),
                  'content-type': 'application/json',
                },
                body: JSON.stringify({ seq: lastAcked }),
                tls: inst.tls,
                timeoutMs: 5_000,
                signal: pollAbort.signal,
              }).catch(() => {});
            }
          } catch (err) {
            if (!active || sessionClosed || closed || pollAbort.signal.aborted)
              break;
            consecutiveErrors++;
            if (consecutiveErrors >= 5) {
              // Check container/pod state for OOMKilled vs crashed.
              const machine = deps.db.elasticMachine(machineId);
              let reason = `Lost connection to elastic worker: ${(err as Error).message}`;
              if (machine && inst.externalId) {
                const inspected = await sidecar
                  .inspect(
                    machine.driver,
                    inst.externalId,
                    machine.driverConfig
                  )
                  .catch(() => null);
                if (inspected?.state === 'oom') {
                  reason =
                    inspected.message ??
                    'Elastic container ran out of memory (OOMKilled).';
                }
              }
              sessionClosed = true;
              pollWanted = false;
              emit({ type: 'closed', error: reason });
              break;
            }
            await new Promise((r) => setTimeout(r, 500 * consecutiveErrors));
          }
        }
      } finally {
        polling = false;
      }
    };

    const kickPoll = () => {
      if (!active || sessionClosed) return;
      pollWanted = true;
      void runPollLoop();
    };

    livePolls.set(inst.id, {
      stop: () => {
        active = false;
        pollWanted = false;
        pollAbort.abort();
      },
      kick: kickPoll,
      isActive: () => polling || pollWanted || backgroundTasks > 0,
      onDestroy: (reason) => {
        if (!sessionClosed) {
          sessionClosed = true;
          emit({
            type: 'closed',
            error: reason ?? 'Elastic container stopped.',
          });
        }
      },
      instId: inst.id,
    });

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
        inst.lastActiveAt = Date.now();
        deps.db.saveElasticInstance(inst);
        kickPoll();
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
          folder: inst.cwd || '/workspace',
          model: config.model,
          effort: config.effort,
          fast: config.fast,
          compactAt: config.compactAt,
          permission: config.permission,
          instructions: config.instructions,
          sessionId: currentSessionId,
          input: stagedInput,
        });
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
        kickPoll();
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
        active = false;
        pollWanted = false;
        pollAbort.abort();
        livePolls.delete(inst.id);
        await workerCommand(inst, {
          idempotencyKey: newId('cmd'),
          threadId: thread.id,
          type: 'session_close',
        }).catch(() => {});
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
        const pollActive = livePolls.get(inst.id)?.isActive() ?? false;
        const hitIdle =
          machine.limits.idleDestroySec > 0 &&
          idleMs > machine.limits.idleDestroySec * 1000 &&
          !pollActive;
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
      deps.db.elasticInstances(machineId).map((i) => toPublicInstance(i)),
    instanceForThread: (threadId: string) =>
      deps.db.elasticInstanceForThread(threadId),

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
      const id = newId('el');
      const now = Date.now();
      const machine: ElasticMachine = {
        id,
        name,
        kind,
        driver,
        driverConfig: input.driverConfig ?? {},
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
        network: validateNetwork(DEFAULT_NETWORK, input.network),
        limits: validateLimits(DEFAULT_LIMITS, input.limits),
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
      const next: ElasticMachine = {
        ...existing,
        ...(patch.name !== undefined && { name: patch.name.trim() }),
        ...(patch.driverConfig !== undefined && {
          driverConfig: patch.driverConfig,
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
        limits: validateLimits(existing.limits, patch.limits),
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
        if (!needsProxy && activeInstancesForMachine(id).length === 0) {
          poolProxies.delete(id);
          await sidecar
            .removePoolProxy(next.driver, id, next.driverConfig)
            .catch(() => {});
        } else {
          await ensureProxy(next, true).catch((err) =>
            log(
              `elastic: failed to refresh pool proxy for ${id}: ${(err as Error).message}`
            )
          );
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
        for (const [, info] of activeWakeAborts) {
          if (info.machineId === id) info.abort.abort();
        }
        for (const inst of activeInstancesForMachine(id)) {
          await destroyInstance(inst.id);
        }
        poolProxies.delete(id);
        await sidecar
          .removePoolProxy(existing.driver, id, existing.driverConfig)
          .catch(() => {});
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

    async buildImage(id: string): Promise<{ imageTag: string }> {
      const machine = requireMachine(id);
      try {
        const res = await sidecar.buildImage(
          machine.driver,
          {
            dockerfile: machine.dockerfile,
            serviceBundlePath: deps.defaultServiceBundlePath,
            driverConfig: machine.driverConfig,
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
        const updated: ElasticMachine = {
          ...current,
          image: res.imageTag,
          updatedAt: Date.now(),
        };
        deps.db.saveElasticMachine(updated);
        deps.publish({
          type: 'elastic_build_log',
          machineId: id,
          line: `Built image ${res.imageTag}`,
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

    async audit(
      machineId: string,
      since = 0,
      limit = 200
    ): Promise<EgressAuditEntry[]> {
      requireMachine(machineId);
      const proxy = poolProxies.get(machineId);
      if (!proxy) return [];
      const res = await rawHttpRequest(
        `${proxy.adminUrl}/admin/audit?since=${since}&limit=${limit}`,
        {
          method: 'GET',
          headers: {
            ...(proxy.adminHeaders ?? {}),
            [PROXY_ADMIN_TOKEN_HEADER]: proxy.adminToken,
          },
          tls: proxy.tls,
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
      if (machine?.limits.destroyOnSettle) {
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
        machine.driverConfig
      );
    },

    openSession,
    abortWake,

    async fetchGuestFile(
      threadId: string,
      guestPath: string,
      cwd?: string
    ): Promise<{ data: Buffer; status: number }> {
      const inst = deps.db.elasticInstanceForThread(threadId);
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
      const inst = deps.db.elasticInstanceForThread(threadId);
      if (!inst?.workerUrl) {
        return { entries: [], truncated: false };
      }
      const qs = new URLSearchParams({ q, cwd: inst.cwd || '/workspace' });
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
      const inst = deps.db.elasticInstanceForThread(threadId);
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
      const inst = deps.db.elasticInstanceForThread(threadId);
      if (!inst?.workerUrl) {
        throw new UserError('Elastic instance is not running.', 409);
      }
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
      const inst = deps.db.elasticInstanceForThread(threadId);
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
      const inst = deps.db.elasticInstanceForThread(threadId);
      if (!inst) return false;
      return bridgeWorkerWs(
        inst,
        `/terminal/${encodeURIComponent(termId)}`,
        `kind=terminal&id=${encodeURIComponent(termId)}`,
        clientWs
      );
    },

    attachForwardWs(
      threadId: string,
      port: number,
      clientWs: WebSocket
    ): boolean {
      const inst = deps.db.elasticInstanceForThread(threadId);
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
      const machines = deps.db.elasticMachines();
      if (!machines.length) return;
      const liveExternalIds = new Set<string>();
      const driversUsed = new Map<string, Record<string, unknown>>();
      for (const machine of machines) {
        driversUsed.set(machine.driver, machine.driverConfig);
        const stored = activeInstancesForMachine(machine.id);
        let surviving = 0;
        for (const inst of stored) {
          if (!inst.externalId) {
            inst.state = 'destroyed';
            inst.stoppedAt = Date.now();
            scrubInstanceSecrets(inst);
            deps.db.saveElasticInstance(inst);
            notifyInstanceDestroyed(inst.threadId);
            continue;
          }
          const status = await sidecar
            .inspect(machine.driver, inst.externalId, machine.driverConfig)
            .catch(() => ({ state: 'missing' as const }));
          if (status.state !== 'running') {
            inst.state = status.state === 'oom' ? 'failed' : 'destroyed';
            inst.stoppedAt = Date.now();
            if (status.state === 'oom')
              inst.error = status.message ?? 'OOMKilled';
            scrubInstanceSecrets(inst);
            deps.db.saveElasticInstance(inst);
            notifyInstanceDestroyed(inst.threadId);
          } else {
            registerInstanceSecrets(inst);
            liveExternalIds.add(inst.externalId);
            surviving++;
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
      for (const [driverId, driverConfig] of driversUsed) {
        const listed = await sidecar
          .list(driverId, undefined, driverConfig)
          .catch(() => []);
        for (const item of listed) {
          if (!liveExternalIds.has(item.externalId)) {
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
      for (const [, info] of activeWakeAborts) info.abort.abort();
      activeWakeAborts.clear();
      for (const poll of livePolls.values()) poll.stop();
      livePolls.clear();
      await sidecar.close();
    },
  };
}
