import { execFile } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  createReadStream,
  createWriteStream,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import net from 'node:net';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseArgs, promisify } from 'node:util';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  DEFAULT_WORKER_PORT,
  PROTOCOL_VERSION,
  WORKER_TOKEN_HEADER,
  type AgentInfo,
  type AgentKind,
  type CreateTerminal,
  type Machine,
  type WorkerCommand,
  type WorkerCommandResponse,
  type WorkerEvent,
  type WorkerEventEnvelope,
  type WorkerHealth,
  type WorkerPollResponse,
} from '@agent-kit/protocol';
import packageJson from '../../package.json' with { type: 'json' };
import { claudeAdapter } from '../adapters/claude.ts';
import { createFakeAdapter } from '../adapters/fake.ts';
import type {
  AgentAdapter,
  AgentEvent,
  AgentSession,
  Setup,
} from '../adapters/types.ts';
import { readWorkspace } from '../check.ts';
import { newId, UserError } from '../common.ts';
import { cleanName } from '../files.ts';
import { listFolders, makeFolder, searchWorkspace } from '../folders.ts';
import { MAX_MCP_APP_HTML } from '../mcp-apps.ts';
import { serviceHome, socketFile } from '../system.ts';
import { createTerminals } from '../terminals.ts';
import {
  claudeProjectDir,
  packClaudeSession,
  unpackClaudeSession,
} from './session-bundle.ts';

// Stateless Elastic Worker (`agent-kit worker`).
// Runs inside Docker, Kubernetes, Cloudflare Containers, or Managed VMs.
// The main machine initiates all control/poll traffic (`X-Agent-Kit-Worker-Token`).
// Agents inside the container never see the control token; they reach Agent Kit
// through a loopback `/mcp` endpoint (per-session bearer token) and a separate
// unprivileged CLI Unix socket (`service.sock`) whitelisting only `/api/v1/outside`.

const execFileAsync = promisify(execFile);

const MAX_WORKER_JSON = 4 * 1024 * 1024; // 4 MB — fits 1.5 MB MCP App HTML safely.
const MAX_UPLOAD_BYTES = 100_000_000;
const MAX_READ_BYTES = 100_000_000;
const MAX_BUFFER_BYTES = 32 * 1024 * 1024; // 32 MB cap on unacked event buffer.
const MAX_POLL_WAIT_MS = 25_000;
const MAX_IDEMPOTENCY_ENTRIES = 1_000;
const RELAY_TIMEOUT_MS = 120_000;
const MCP_APP_EAGER_TIMEOUT_MS = 5_000;
const PROBE_CACHE_TTL_MS = 30_000;
const FORWARD_CONNECT_TIMEOUT_MS = 5_000;
const FORWARD_HIGH_WATER_BYTES = 1024 * 1024;
const FORWARD_HEARTBEAT_MS = 30_000;
const SAFE_ID = /^[a-zA-Z0-9_-]{1,80}$/;

const LOOPBACK_NO_PROXY = '127.0.0.1,localhost,::1';

const safeEqual = (a: string, b: string): boolean => {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
};

const mergeNoProxy = (existing?: string): string => {
  const items = (existing ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const host of LOOPBACK_NO_PROXY.split(',')) {
    if (!items.includes(host)) items.push(host);
  }
  return items.join(',');
};

const sendJson = (res: ServerResponse, status: number, body: unknown) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
};

const readBodyBuffer = async (
  req: IncomingMessage,
  maxBytes: number
): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes)
      throw new UserError('Request body exceeds limit.', 413);
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
};

const readJson = async <T>(
  req: IncomingMessage,
  maxBytes = MAX_WORKER_JSON
): Promise<T> => {
  const buf = await readBodyBuffer(req, maxBytes);
  try {
    return JSON.parse(buf.toString('utf8')) as T;
  } catch {
    throw new UserError('Invalid JSON body.', 400);
  }
};

/**
 * Resolves a guest file strictly inside `allowedRoots` using `realpathSync.native()`
 * and `O_NOFOLLOW` so symlinks (e.g. `/proc/self/environ`) cannot escape.
 */
export function resolveSafeGuestFile(
  rawPath: string,
  allowedRoots: string[],
  baseCwd?: string
): { fd: number; size: number; realPath: string } {
  if (!rawPath || rawPath.includes('\0'))
    throw new UserError('Invalid file path.', 400);

  const realRoots = allowedRoots
    .filter((r) => existsSync(r))
    .map((r) => realpathSync.native(r));
  if (!realRoots.length)
    throw new UserError('No accessible workspace root.', 404);

  const candidate = isAbsolute(rawPath)
    ? resolve(rawPath)
    : resolve(baseCwd ?? realRoots[0]!, rawPath);

  let realPath: string;
  try {
    realPath = realpathSync.native(candidate);
  } catch {
    throw new UserError('File not found.', 404);
  }

  const contained = realRoots.some(
    (root) => realPath === root || realPath.startsWith(`${root}${sep}`)
  );
  if (!contained)
    throw new UserError('File path is outside allowed workspace.', 403);

  // Verify the target itself is not a symlink and open without following.
  const lst = lstatSync(candidate);
  if (lst.isSymbolicLink())
    throw new UserError('Symlinks are not allowed.', 403);

  const flags =
    constants.O_RDONLY |
    (constants.O_NOFOLLOW ?? 0) |
    (constants.O_NONBLOCK ?? 0);
  const fd = openSync(realPath, flags);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new UserError('Path is not a regular file.', 400);
    if (st.size > MAX_READ_BYTES)
      throw new UserError('File exceeds maximum read size.', 413);
    return { fd, size: st.size, realPath };
  } catch (err) {
    try {
      closeSync(fd);
    } catch {
      // Ignore close error.
    }
    throw err;
  }
}

interface BufferedEvent {
  envelope: WorkerEventEnvelope;
  bytes: number;
}

/**
 * Seq-ordered event buffer with delta compaction and a hard 32 MB memory cap
 * so a sleeping laptop cannot OOM-kill a remote container mid-turn.
 */
export class WorkerEventBuffer {
  private seq = 0;
  private items: BufferedEvent[] = [];
  private totalBytes = 0;
  private waiters = new Set<() => void>();
  private closed = false;
  private readonly maxBytes: number;

  constructor(maxBytes = MAX_BUFFER_BYTES) {
    this.maxBytes = maxBytes;
  }

  close(): void {
    this.closed = true;
    for (const wake of this.waiters) wake();
    this.waiters.clear();
  }

  currentSeq(): number {
    return this.seq;
  }

  byteSize(): number {
    return this.totalBytes;
  }

  push(threadId: string, event: WorkerEvent): WorkerEventEnvelope {
    // Compact earlier text/reasoning deltas ONLY when text_ended carries the complete text.
    if (event.type === 'text_ended' && typeof event.text === 'string') {
      const deltaType =
        event.kind === 'reasoning' ? 'reasoning_delta' : 'text_delta';
      const kept: BufferedEvent[] = [];
      let reclaimed = 0;
      for (const item of this.items) {
        const e = item.envelope.event;
        if (
          item.envelope.threadId === threadId &&
          e.type === deltaType &&
          e.id === event.id
        ) {
          reclaimed += item.bytes;
          continue;
        }
        kept.push(item);
      }
      if (reclaimed > 0) {
        this.items = kept;
        this.totalBytes -= reclaimed;
      }
    }

    const envelope: WorkerEventEnvelope = {
      seq: ++this.seq,
      threadId,
      event,
    };
    const bytes = Buffer.byteLength(JSON.stringify(envelope), 'utf8');
    this.items.push({ envelope, bytes });
    this.totalBytes += bytes;

    // Enforce hard memory cap: drop deltas first, then non-critical events,
    // preserving critical lifecycle & relay events whenever possible.
    const isCritical = (t: WorkerEvent['type']) =>
      t === 'session' ||
      t === 'turn_ended' ||
      t === 'closed' ||
      t === 'request' ||
      t === 'mcp_request' ||
      t === 'outside_request' ||
      t === 'resume_missed';
    while (this.totalBytes > this.maxBytes && this.items.length > 1) {
      let dropIdx = this.items.findIndex(
        (x) =>
          x.envelope.event.type === 'text_delta' ||
          x.envelope.event.type === 'reasoning_delta'
      );
      if (dropIdx === -1) {
        dropIdx = this.items.findIndex(
          (x) => !isCritical(x.envelope.event.type)
        );
      }
      if (dropIdx === -1) dropIdx = 0;
      const [removed] = this.items.splice(dropIdx, 1);
      if (removed) this.totalBytes -= removed.bytes;
    }

    for (const wake of this.waiters) wake();
    this.waiters.clear();
    return envelope;
  }

  ack(upToSeq: number): void {
    if (upToSeq <= 0) return;
    let cut = 0;
    while (
      cut < this.items.length &&
      this.items[cut]!.envelope.seq <= upToSeq
    ) {
      this.totalBytes -= this.items[cut]!.bytes;
      cut++;
    }
    if (cut > 0) this.items.splice(0, cut);
  }

  since(afterSeq: number): WorkerEventEnvelope[] {
    return this.items
      .filter((x) => x.envelope.seq > afterSeq)
      .map((x) => x.envelope);
  }

  async poll(afterSeq: number, waitMs: number): Promise<WorkerPollResponse> {
    const immediate = this.since(afterSeq);
    if (immediate.length > 0 || waitMs <= 0 || this.closed) {
      return { seq: this.seq, events: immediate };
    }
    const clamped = Math.min(MAX_POLL_WAIT_MS, Math.max(0, waitMs));
    await new Promise<void>((resolveWait) => {
      const onEvent = () => {
        clearTimeout(timer);
        resolveWait();
      };
      const timer = setTimeout(() => {
        this.waiters.delete(onEvent);
        resolveWait();
      }, clamped);
      timer.unref();
      this.waiters.add(onEvent);
    });
    return { seq: this.seq, events: this.since(afterSeq) };
  }
}

interface PendingRelay {
  resolve: (res: { status: number; body: unknown }) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface LiveWorkerThread {
  threadId: string;
  agent: AgentKind;
  folder: string;
  session: AgentSession;
  mcpToken: string;
  requestedSessionId: string | null;
  currentSessionId: string | null;
  sawSession: boolean;
}

export interface ElasticWorkerOptions {
  host?: string;
  port?: number;
  token: string;
  workspaceRoot?: string;
  dataDir?: string;
  claudeConfigDir?: string;
  cliSocketPath?: string | null;
  adapters?: AgentAdapter[];
  machineName?: string;
  initialEnv?: Record<string, string>;
  initialApiKey?: string | null;
  log?: (line: string) => void;
}

export interface ElasticWorkerHandle {
  start(): Promise<void>;
  close(): Promise<void>;
  address(): { host: string; port: number };
  mcpAddress(): { host: string; port: number };
  cliSocketPath(): string | null;
}

/**
 * Extracts `CLAUDE_*` and other configured env vars from `process.env` or
 * explicit options so `setup.env` passes them past `agentEnv()`'s filter.
 */
const defaultWorkerEnv = (
  extra?: Record<string, string>
): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (
      v !== undefined &&
      (k.startsWith('CLAUDE_') ||
        k === 'ANTHROPIC_API_KEY' ||
        k === 'ANTHROPIC_BASE_URL' ||
        k === 'ANTHROPIC_AUTH_TOKEN' ||
        k === 'OPENAI_API_KEY' ||
        k === 'OPENAI_BASE_URL' ||
        k === 'HTTP_PROXY' ||
        k === 'HTTPS_PROXY' ||
        k === 'http_proxy' ||
        k === 'https_proxy' ||
        k === 'NODE_EXTRA_CA_CERTS' ||
        k === 'SSL_CERT_FILE' ||
        k === 'GIT_SSL_CAINFO' ||
        k === 'CURL_CA_BUNDLE')
    ) {
      out[k] = v;
    }
  }
  if (extra) Object.assign(out, extra);
  const noProxy = mergeNoProxy(
    out.NO_PROXY || out.no_proxy || process.env.NO_PROXY
  );
  out.NO_PROXY = noProxy;
  out.no_proxy = noProxy;
  return out;
};

export function createElasticWorker(
  options: ElasticWorkerOptions
): ElasticWorkerHandle {
  const startedAt = Date.now();
  const host = options.host ?? '0.0.0.0';
  const port = options.port ?? DEFAULT_WORKER_PORT;
  const workspaceRoot = resolve(options.workspaceRoot ?? '/workspace');
  const resolveWorkdir = (p?: string | null): string => {
    if (!p || p === '/workspace') return workspaceRoot;
    if (workspaceRoot !== '/workspace' && p.startsWith('/workspace/')) {
      return resolve(workspaceRoot, p.slice('/workspace/'.length));
    }
    return resolve(p);
  };
  const dataDir = resolve(options.dataDir ?? serviceHome());
  const attachmentsDir = join(dataDir, 'attachments');
  const claudeConfigDir = resolve(
    options.claudeConfigDir ?? join(dataDir, 'claude')
  );
  const cliSocket =
    options.cliSocketPath === undefined
      ? socketFile(serviceHome())
      : options.cliSocketPath;
  const log = options.log ?? (() => {});
  const workerName = options.machineName ?? 'elastic-worker';

  mkdirSync(workspaceRoot, { recursive: true });
  mkdirSync(attachmentsDir, { recursive: true });
  mkdirSync(claudeConfigDir, { recursive: true });

  // On Cloudflare Containers with selective HTTPS interception (open egress +
  // credential rules), merge the Cloudflare ephemeral CA with system root CAs
  // so curl/git/gh/python3 trust BOTH intercepted hosts and direct public hosts.
  const cfCaPath = process.env.CLOUDFLARE_CA;
  if (cfCaPath && existsSync(cfCaPath)) {
    try {
      const cfCa = readFileSync(cfCaPath, 'utf8');
      const sysCaPath = '/etc/ssl/certs/ca-certificates.crt';
      const sysCa = existsSync(sysCaPath)
        ? readFileSync(sysCaPath, 'utf8')
        : '';
      const combinedPath = join(dataDir, 'ca-bundle.crt');
      writeFileSync(
        combinedPath,
        sysCa ? `${sysCa.trimEnd()}\n${cfCa.trimStart()}` : cfCa,
        { mode: 0o644 }
      );
      process.env.SSL_CERT_FILE = combinedPath;
      process.env.GIT_SSL_CAINFO = combinedPath;
      process.env.CURL_CA_BUNDLE = combinedPath;
    } catch (err) {
      log(
        `worker: failed to build combined CA bundle: ${(err as Error).message}`
      );
    }
  }

  const fakeEnv = process.env.AGENT_KIT_FAKE;
  const adaptersList: AgentAdapter[] =
    options.adapters ??
    (fakeEnv === 'all'
      ? (
          [
            ['claude', 'Claude'],
            ['codex', 'Codex'],
            ['antigravity', 'Antigravity'],
          ] as const
        ).map(([kind, name]) => createFakeAdapter({ stepMs: 40, kind, name }))
      : fakeEnv
        ? [claudeAdapter, createFakeAdapter({ stepMs: 40 })]
        : [claudeAdapter]);
  const adapterMap = new Map<AgentKind, AgentAdapter>(
    adaptersList.map((a) => [a.kind, a])
  );

  let workerEnv = defaultWorkerEnv(options.initialEnv);
  let workerApiKey: string | null = options.initialApiKey ?? null;
  let workspaceReady = true;
  let setupError: string | undefined;

  const buffer = new WorkerEventBuffer();
  const threads = new Map<string, LiveWorkerThread>();
  const mcpTokens = new Map<string, string>(); // token -> threadId
  const pendingRelays = new Map<string, PendingRelay>();
  const idempotencyCache = new Map<string, WorkerCommandResponse>();
  const inFlightIdempotency = new Map<string, Promise<WorkerCommandResponse>>();
  let cachedAgents: { agents: AgentInfo[]; at: number } | null = null;
  let probeInFlight: Promise<AgentInfo[]> | null = null;

  const terminals = createTerminals({
    machine: () => workerName,
    folderOf: (threadId) => threads.get(threadId)?.folder ?? workspaceRoot,
    log,
  });

  const rememberIdempotency = (key: string, res: WorkerCommandResponse) => {
    idempotencyCache.set(key, res);
    if (idempotencyCache.size > MAX_IDEMPOTENCY_ENTRIES) {
      const oldest = idempotencyCache.keys().next().value;
      if (oldest) idempotencyCache.delete(oldest);
    }
  };

  const buildSetup = (
    overrideEnv?: Record<string, string>,
    overrideKey?: string | null,
    overrideSignIn?: 'google' | 'key' | 'platform'
  ): Setup => {
    const mergedEnv = { ...workerEnv, ...(overrideEnv ?? {}) };
    const noProxy = mergeNoProxy(mergedEnv.NO_PROXY || mergedEnv.no_proxy);
    mergedEnv.NO_PROXY = noProxy;
    mergedEnv.no_proxy = noProxy;
    return {
      path: null,
      home: claudeConfigDir,
      usage: true,
      compactAfter: null,
      signIn: overrideSignIn ?? 'google',
      project: null,
      location: null,
      args: [],
      env: mergedEnv,
      key: overrideKey !== undefined ? overrideKey : workerApiKey,
    };
  };

  const waitForRelay = (
    threadId: string,
    eventType: 'mcp_request' | 'outside_request',
    body: unknown
  ): Promise<{ status: number; body: unknown }> => {
    const callId = newId('rel');
    return new Promise((resolveRelay, rejectRelay) => {
      const timer = setTimeout(() => {
        pendingRelays.delete(callId);
        rejectRelay(new Error('Main machine relay timed out.'));
      }, RELAY_TIMEOUT_MS);
      timer.unref();
      pendingRelays.set(callId, {
        resolve: resolveRelay,
        reject: rejectRelay,
        timer,
      });
      buffer.push(threadId, { type: eventType, callId, body });
    });
  };

  const resolveRelay = (callId: string, status: number, body: unknown) => {
    const pending = pendingRelays.get(callId);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingRelays.delete(callId);
    pending.resolve({ status, body });
  };

  // --- Loopback `/mcp` server (per-session bearer token ONLY) ---
  const mcpServer = http.createServer((req, res) => {
    void (async () => {
      if (req.method !== 'POST' || req.url !== '/mcp') {
        return sendJson(res, 404, { error: 'Not found' });
      }
      const auth = req.headers.authorization;
      const token =
        typeof auth === 'string' && auth.startsWith('Bearer ')
          ? auth.slice(7)
          : '';
      const threadId = token ? mcpTokens.get(token) : undefined;
      if (!threadId) {
        return sendJson(res, 401, { error: 'Unauthorized' });
      }
      try {
        const body = await readJson<unknown>(req);
        const reply = await waitForRelay(threadId, 'mcp_request', body);
        sendJson(res, reply.status, reply.body);
      } catch (err) {
        const status = err instanceof UserError ? err.status : 504;
        sendJson(res, status, { error: (err as Error).message });
      }
    })().catch((err) => {
      log(`worker: mcpServer error: ${(err as Error).message}`);
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal error' });
    });
  });

  // --- Unprivileged CLI Unix socket (`service.sock`) ---
  // Strictly whitelists ONLY `POST /api/v1/outside` and sanitized `GET /api/v1/machine`.
  const cliServer = http.createServer((req, res) => {
    void (async () => {
      const urlPath = (req.url ?? '/').split('?')[0];
      if (req.method === 'GET' && urlPath === '/api/v1/machine') {
        const agents = await probeAgents();
        const sanitized: Partial<Machine> = {
          name: workerName,
          address: null,
          peers: [],
          protocol: PROTOCOL_VERSION,
          version: packageJson.version,
          agents,
          folders: [workspaceRoot],
        };
        return sendJson(res, 200, sanitized);
      }
      if (req.method === 'POST' && urlPath === '/api/v1/outside') {
        try {
          const body = await readJson<unknown>(req);
          // Tag with sole active thread id when single-thread, else '' (main enforces sandbox Caller).
          const soleThread =
            threads.size === 1 ? (threads.keys().next().value ?? '') : '';
          const reply = await waitForRelay(soleThread, 'outside_request', body);
          return sendJson(res, reply.status, reply.body);
        } catch (err) {
          const status = err instanceof UserError ? err.status : 504;
          return sendJson(res, status, { error: (err as Error).message });
        }
      }
      sendJson(res, 403, {
        error: 'This route is not permitted from inside a container.',
      });
    })().catch((err) => {
      log(`worker: cliServer error: ${(err as Error).message}`);
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal error' });
    });
  });

  const probeAgents = async (forceRefresh = false): Promise<AgentInfo[]> => {
    if (
      !forceRefresh &&
      cachedAgents &&
      Date.now() - cachedAgents.at < PROBE_CACHE_TTL_MS
    ) {
      return cachedAgents.agents;
    }
    if (!forceRefresh && probeInFlight) return probeInFlight;
    const setup = buildSetup();
    const run = Promise.all([...adapterMap.values()].map((a) => a.probe(setup)))
      .then((agents) => {
        cachedAgents = { agents, at: Date.now() };
        return agents;
      })
      .finally(() => {
        if (probeInFlight === run) probeInFlight = null;
      });
    probeInFlight = run;
    return run;
  };

  const mcpUrl = (): string => {
    const addr = mcpServer.address();
    if (!addr || typeof addr === 'string') return 'http://127.0.0.1:0/mcp';
    return `http://127.0.0.1:${addr.port}/mcp`;
  };

  const openThreadSession = async (
    cmd: Extract<WorkerCommand, { type: 'turn_start' }>
  ): Promise<LiveWorkerThread> => {
    const existing = threads.get(cmd.threadId);
    if (existing) return existing;

    const adapter = adapterMap.get(cmd.agent);
    if (!adapter)
      throw new UserError(
        `Agent "${cmd.agent}" is not available in this worker.`,
        400
      );

    const mcpToken = randomBytes(24).toString('hex');
    mcpTokens.set(mcpToken, cmd.threadId);
    const folder = resolveWorkdir(cmd.folder);
    mkdirSync(folder, { recursive: true });

    let liveRef: LiveWorkerThread | null = null;
    const requestedSessionId = cmd.sessionId;
    let currentSessionId: string | null = cmd.sessionId;
    let sawSession = false;
    let closedEarly = false;
    // Per-thread promise chain so eager MCP App HTML capture never reorders
    // `tool_ended` behind `text_ended` / `turn_ended`.
    let pendingEmitCount = 0;
    let emitChain: Promise<void> = Promise.resolve();

    const pushOrdered = (ev: WorkerEvent) => {
      if (pendingEmitCount === 0) {
        buffer.push(cmd.threadId, ev);
      } else {
        pendingEmitCount++;
        emitChain = emitChain
          .then(() => {
            buffer.push(cmd.threadId, ev);
          })
          .finally(() => {
            pendingEmitCount--;
          });
      }
    };

    const emit = (ev: AgentEvent) => {
      if (ev.type === 'session') {
        currentSessionId = ev.sessionId;
        if (liveRef) liveRef.currentSessionId = ev.sessionId;
        if (
          !sawSession &&
          requestedSessionId &&
          ev.sessionId &&
          ev.sessionId !== requestedSessionId
        ) {
          pushOrdered({
            type: 'resume_missed',
            sessionId: requestedSessionId,
            reason: 'Provider started a fresh session instead of resuming.',
          });
        }
        sawSession = true;
        if (liveRef) liveRef.sawSession = true;
        pushOrdered(ev);
        return;
      }

      // Eagerly fetch inline MCP App HTML on `tool_ended` in strict per-thread
      // order so sleeping/destroyed containers keep working without reordering
      // `turn_ended` before `tool_ended`.
      if (
        ev.type === 'tool_ended' &&
        ev.mcpApp?.resourceUri &&
        !ev.mcpApp.html &&
        liveRef?.session.mcpAppReadResource
      ) {
        const reader = liveRef.session.mcpAppReadResource;
        const app = ev.mcpApp;
        pendingEmitCount++;
        emitChain = emitChain
          .then(async () => {
            try {
              const res = await Promise.race([
                reader(app.server, app.resourceUri),
                new Promise<null>((r) =>
                  setTimeout(() => r(null), MCP_APP_EAGER_TIMEOUT_MS).unref()
                ),
              ]);
              if (
                res &&
                Buffer.byteLength(res.html, 'utf8') <= MAX_MCP_APP_HTML
              ) {
                buffer.push(cmd.threadId, {
                  ...ev,
                  mcpApp: {
                    ...app,
                    html: res.html,
                    ...(res.csp && { csp: res.csp }),
                  },
                });
                return;
              }
            } catch {
              // Fall through to emitting without inline HTML.
            }
            buffer.push(cmd.threadId, ev);
          })
          .finally(() => {
            pendingEmitCount--;
          });
        return;
      }

      if (ev.type === 'closed') {
        closedEarly = true;
        const cur = threads.get(cmd.threadId);
        if (cur && cur === liveRef) {
          threads.delete(cmd.threadId);
        }
        mcpTokens.delete(mcpToken);
      }
      pushOrdered(ev);
    };

    try {
      const setup = buildSetup(cmd.env, cmd.apiKey, cmd.signIn);
      const session = await adapter.open(
        {
          threadId: cmd.threadId,
          folder,
          model: cmd.model,
          effort: cmd.effort,
          fast: cmd.fast,
          compactAt: cmd.compactAt,
          permission: cmd.permission,
          instructions: cmd.instructions,
          sessionId: cmd.sessionId,
          attachments: attachmentsDir,
          tools: { url: mcpUrl(), token: mcpToken },
          log,
        },
        setup,
        emit
      );
      const entry: LiveWorkerThread = {
        threadId: cmd.threadId,
        agent: cmd.agent,
        folder,
        session,
        mcpToken,
        requestedSessionId,
        currentSessionId,
        sawSession,
      };
      liveRef = entry;
      if (!closedEarly) {
        threads.set(cmd.threadId, entry);
      } else {
        mcpTokens.delete(mcpToken);
      }
      return entry;
    } catch (err) {
      mcpTokens.delete(mcpToken);
      throw err;
    }
  };

  const executeCommand = async (
    cmd: WorkerCommand
  ): Promise<WorkerCommandResponse> => {
    if (!cmd || typeof cmd !== 'object' || typeof cmd.type !== 'string') {
      throw new UserError('Command must be an object with a type.', 400);
    }

    switch (cmd.type) {
      case 'turn_start': {
        const live = await openThreadSession(cmd);
        await live.session.send(cmd.input, 'turn');
        return { ok: true };
      }
      case 'steer': {
        const live = threads.get(cmd.threadId);
        if (!live) throw new UserError('No open session for this thread.', 409);
        await live.session.send(cmd.input, 'steer');
        return { ok: true };
      }
      case 'stop': {
        const live = threads.get(cmd.threadId);
        if (live) await live.session.interrupt();
        return { ok: true };
      }
      case 'end_task': {
        const live = threads.get(cmd.threadId);
        if (live?.session.endTask) await live.session.endTask(cmd.taskId);
        return { ok: true };
      }
      case 'answer_request': {
        const live = threads.get(cmd.threadId);
        if (!live) throw new UserError('No open session for this thread.', 409);
        await live.session.answer(cmd.requestId, cmd.answer);
        return { ok: true };
      }
      case 'session_update': {
        const live = threads.get(cmd.threadId);
        if (!live) return { ok: true, taken: false };
        const taken = await live.session.update(cmd.change);
        return { ok: true, taken };
      }
      case 'session_close': {
        const live = threads.get(cmd.threadId);
        if (live) {
          threads.delete(cmd.threadId);
          mcpTokens.delete(live.mcpToken);
          await live.session.close();
        }
        return { ok: true };
      }
      case 'session_restart': {
        const live = threads.get(cmd.threadId);
        if (live) {
          threads.delete(cmd.threadId);
          mcpTokens.delete(live.mcpToken);
          await (live.session.restart
            ? live.session.restart()
            : live.session.close());
        }
        return { ok: true };
      }
      case 'mcp_response': {
        resolveRelay(cmd.callId, cmd.status, cmd.body);
        return { ok: true };
      }
      case 'outside_response': {
        resolveRelay(cmd.callId, cmd.status, cmd.body);
        return { ok: true };
      }
      case 'mcp_app_read_resource': {
        const live = threads.get(cmd.threadId);
        if (!live) throw new UserError('This session is not running.', 409);
        if (!live.session.mcpAppReadResource)
          throw new UserError(
            'This agent does not support reading MCP App resources.',
            501
          );
        const resource = await live.session.mcpAppReadResource(
          cmd.server,
          cmd.uri
        );
        return { ok: true, resource };
      }
      case 'mcp_app_get_tool_info': {
        const live = threads.get(cmd.threadId);
        if (!live) throw new UserError('This session is not running.', 409);
        const toolInfo = live.session.mcpAppGetToolInfo
          ? await live.session.mcpAppGetToolInfo(cmd.server, cmd.tool)
          : null;
        return { ok: true, toolInfo };
      }
      case 'mcp_app_call_tool': {
        const live = threads.get(cmd.threadId);
        if (!live) throw new UserError('This session is not running.', 409);
        if (!live.session.mcpAppCallTool)
          throw new UserError(
            'This agent does not support interactive MCP App tool calls.',
            501
          );
        const toolResult = await live.session.mcpAppCallTool(
          cmd.server,
          cmd.tool,
          cmd.arguments
        );
        return { ok: true, toolResult };
      }
      case 'workspace_prepare': {
        const validatedWs = cmd.workspace
          ? readWorkspace(cmd.workspace)
          : undefined;
        workspaceReady = false;
        setupError = undefined;
        const cwd = resolveWorkdir(cmd.cwd);
        mkdirSync(cwd, { recursive: true });
        let sha: string | undefined;
        try {
          if (validatedWs?.kind === 'git') {
            const repo = validatedWs.repo;
            const repoUrl = repo.startsWith('https://')
              ? repo
              : `https://github.com/${repo}.git`;
            const gitEnv = {
              ...process.env,
              ...workerEnv,
              GIT_TERMINAL_PROMPT: '0',
            };
            await execFileAsync('git', ['init', '--quiet'], {
              cwd,
              env: gitEnv,
            });
            await execFileAsync('git', ['remote', 'add', 'origin', repoUrl], {
              cwd,
              env: gitEnv,
            }).catch(() =>
              execFileAsync('git', ['remote', 'set-url', 'origin', repoUrl], {
                cwd,
                env: gitEnv,
              })
            );
            const ref = validatedWs.ref || 'HEAD';
            await execFileAsync(
              'git',
              ['fetch', '--depth=1', 'origin', '--', ref],
              {
                cwd,
                env: gitEnv,
                timeout: 120_000,
              }
            );
            await execFileAsync(
              'git',
              ['checkout', '--quiet', '--detach', 'FETCH_HEAD'],
              { cwd, env: gitEnv }
            );
            const rev = await execFileAsync('git', ['rev-parse', 'HEAD'], {
              cwd,
              env: gitEnv,
            });
            sha = rev.stdout.trim();
          }
          if (cmd.setupScript?.trim()) {
            await execFileAsync(
              '/bin/bash',
              [
                '--noprofile',
                '--norc',
                '-e',
                '-o',
                'pipefail',
                '-c',
                cmd.setupScript,
              ],
              { cwd, env: { ...process.env, ...workerEnv }, timeout: 180_000 }
            );
          }
          workspaceReady = true;
          return { ok: true, workspace: { cwd, ...(sha && { sha }) } };
        } catch (err) {
          setupError = (err as Error).message;
          throw new UserError(`Workspace setup failed: ${setupError}`, 500);
        }
      }
      case 'provider_update': {
        if (cmd.env) workerEnv = defaultWorkerEnv({ ...workerEnv, ...cmd.env });
        if (cmd.apiKey !== undefined) workerApiKey = cmd.apiKey;
        cachedAgents = null;
        return { ok: true };
      }
      default:
        throw new UserError(
          `Unknown command type: ${String((cmd as { type?: unknown }).type)}`,
          400
        );
    }
  };

  const handleCommand = async (
    cmd: WorkerCommand
  ): Promise<WorkerCommandResponse> => {
    const key =
      cmd && typeof cmd === 'object' && typeof cmd.idempotencyKey === 'string'
        ? cmd.idempotencyKey
        : undefined;
    if (key) {
      const cached = idempotencyCache.get(key);
      if (cached) return cached;
      const inFlight = inFlightIdempotency.get(key);
      if (inFlight) return inFlight;
    }
    const run = executeCommand(cmd).then((res) => {
      if (key) rememberIdempotency(key, res);
      return res;
    });
    if (key) {
      inFlightIdempotency.set(key, run);
      run.finally(() => inFlightIdempotency.delete(key)).catch(() => {});
    }
    return run;
  };

  // --- Worker Control Server (`:4780`, authenticated via `X-Agent-Kit-Worker-Token`) ---
  const checkWorkerAuth = (req: IncomingMessage): boolean => {
    const raw = req.headers[WORKER_TOKEN_HEADER];
    return typeof raw === 'string' && safeEqual(raw, options.token);
  };

  const controlServer = http.createServer((req, res) => {
    void (async () => {
      if (!checkWorkerAuth(req)) {
        return sendJson(res, 401, { error: 'Unauthorized' });
      }
      let parsed: URL;
      try {
        parsed = new URL(req.url ?? '/', 'http://localhost');
      } catch {
        return sendJson(res, 400, { error: 'Invalid URL' });
      }
      const path = parsed.pathname;

      try {
        if (req.method === 'GET' && path === '/health') {
          const forceRefresh = parsed.searchParams.get('refresh') === '1';
          const agents = await probeAgents(forceRefresh);
          const health: WorkerHealth = {
            ok: true,
            version: packageJson.version,
            agents,
            uptimeMs: Date.now() - startedAt,
            workspaceReady,
            ...(setupError && { setupError }),
          };
          return sendJson(res, 200, health);
        }

        if (req.method === 'POST' && path === '/cmd') {
          const cmd = await readJson<WorkerCommand>(req);
          const result = await handleCommand(cmd);
          return sendJson(res, 200, result);
        }

        if (req.method === 'GET' && path === '/poll') {
          const afterRaw = Number(parsed.searchParams.get('after') ?? 0);
          const waitRaw = Number(parsed.searchParams.get('wait') ?? 0);
          const after =
            Number.isFinite(afterRaw) && afterRaw > 0
              ? Math.floor(afterRaw)
              : 0;
          const wait = Number.isFinite(waitRaw) && waitRaw > 0 ? waitRaw : 0;
          const result = await buffer.poll(after, wait);
          return sendJson(res, 200, result);
        }

        if (req.method === 'POST' && path === '/ack') {
          const body = await readJson<{ seq?: unknown }>(req);
          if (typeof body.seq !== 'number' || !Number.isSafeInteger(body.seq))
            throw new UserError('seq must be an integer.', 400);
          buffer.ack(body.seq);
          return sendJson(res, 200, { ok: true });
        }

        // PUT /files/:id?name=<filename> — stage user attachment inside container.
        const fileUploadMatch = /^\/files\/([^/]+)$/.exec(path);
        if (req.method === 'PUT' && fileUploadMatch) {
          const id = fileUploadMatch[1]!;
          if (!SAFE_ID.test(id)) throw new UserError('Invalid file id.', 400);
          const name = cleanName(parsed.searchParams.get('name') ?? 'file');
          const dir = join(attachmentsDir, id);
          mkdirSync(dir, { recursive: true });
          const dest = join(dir, name);
          let bytes = 0;
          const limiter = new Transform({
            transform(chunk: Buffer, _enc, cb) {
              bytes += chunk.byteLength;
              if (bytes > MAX_UPLOAD_BYTES)
                cb(new UserError('Attachment exceeds 100 MB limit.', 413));
              else cb(null, chunk);
            },
          });
          try {
            await pipeline(
              req,
              limiter,
              createWriteStream(dest, { mode: 0o600 })
            );
          } catch (err) {
            rmSync(dir, { recursive: true, force: true });
            throw err;
          }
          return sendJson(res, 200, { path: dest, size: bytes });
        }

        // GET /file?path=...&cwd=... — hardened guest file streaming.
        if (req.method === 'GET' && path === '/file') {
          const rawPath = parsed.searchParams.get('path') ?? '';
          const filePath =
            workspaceRoot !== '/workspace' && rawPath.startsWith('/workspace/')
              ? resolve(workspaceRoot, rawPath.slice('/workspace/'.length))
              : rawPath;
          const cwdParam = parsed.searchParams.get('cwd');
          const resolvedCwd = resolveWorkdir(cwdParam);
          const allowedRoots = [resolvedCwd, workspaceRoot, attachmentsDir];
          const opened = resolveSafeGuestFile(
            filePath,
            allowedRoots,
            resolvedCwd
          );
          res.writeHead(200, {
            'content-type': 'application/octet-stream',
            'content-length': opened.size,
          });
          const stream = createReadStream('', {
            fd: opened.fd,
            autoClose: true,
          });
          res.on('close', () => {
            if (!res.writableEnded) stream.destroy();
          });
          stream.on('error', () => {
            if (!res.headersSent) res.writeHead(500);
            res.destroy();
          });
          stream.pipe(res);
          return;
        }

        // GET /workspace?q=...&cwd=... — workspace file search for `@file`.
        if (req.method === 'GET' && path === '/workspace') {
          const cwd = resolveWorkdir(parsed.searchParams.get('cwd'));
          const q = parsed.searchParams.get('q') ?? '';
          if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory())
            throw new UserError('Workspace directory does not exist.', 404);
          const result = await searchWorkspace(cwd, q, workerName, dataDir);
          return sendJson(res, 200, result);
        }

        // GET /context/:threadId — live session context breakdown.
        const contextMatch = /^\/context\/([^/]+)$/.exec(path);
        if (req.method === 'GET' && contextMatch) {
          const live = threads.get(contextMatch[1]!);
          if (!live?.session.context)
            throw new UserError('Context breakdown is not available.', 404);
          const detail = await live.session.context();
          return sendJson(res, 200, detail);
        }

        // GET & PUT /session/:threadId?cwd=...&sessionId=... — hardened Claude session sync.
        const sessionMatch = /^\/session\/([^/]+)$/.exec(path);
        if (sessionMatch) {
          const cwd = resolveWorkdir(parsed.searchParams.get('cwd'));
          const sessionId =
            parsed.searchParams.get('sessionId') ||
            threads.get(sessionMatch[1]!)?.currentSessionId ||
            '';
          if (!sessionId) throw new UserError('sessionId is required.', 400);
          const projectDir = claudeProjectDir(claudeConfigDir, cwd);

          if (req.method === 'GET') {
            const packed = packClaudeSession(projectDir, sessionId);
            if (!packed)
              return sendJson(res, 404, { error: 'No session found.' });
            res.writeHead(200, {
              'content-type': 'application/gzip',
              'content-length': packed.byteLength,
            });
            res.end(packed);
            return;
          }
          if (req.method === 'PUT') {
            const buf = await readBodyBuffer(req, MAX_UPLOAD_BYTES);
            const restored = unpackClaudeSession(buf, projectDir, sessionId);
            return sendJson(res, 200, { ok: true, ...restored });
          }
        }

        // GET & POST /folders — persistent/managed folder picker (strictly confined to workspaceRoot).
        const resolveSafeFolderPath = (raw: string): string => {
          if (raw.includes('\0'))
            throw new UserError('Invalid folder path.', 400);
          const rootReal = realpathSync.native(workspaceRoot);
          const mapped =
            raw === '/workspace'
              ? workspaceRoot
              : workspaceRoot !== '/workspace' && raw.startsWith('/workspace/')
                ? resolve(workspaceRoot, raw.slice('/workspace/'.length))
                : isAbsolute(raw)
                  ? resolve(raw)
                  : resolve(workspaceRoot, raw);
          if (
            mapped !== workspaceRoot &&
            !mapped.startsWith(`${workspaceRoot}${sep}`)
          ) {
            throw new UserError(
              'Folder path must stay inside the workspace.',
              403
            );
          }
          // Walk up to the nearest existing ancestor and verify its realpath stays inside rootReal.
          let check = mapped;
          while (!existsSync(check)) {
            const parent = dirname(check);
            if (parent === check) break;
            check = parent;
          }
          if (existsSync(check)) {
            const real = realpathSync.native(check);
            if (real !== rootReal && !real.startsWith(`${rootReal}${sep}`)) {
              throw new UserError(
                'Folder path escapes the workspace via symlink.',
                403
              );
            }
          }
          return mapped;
        };

        if (req.method === 'GET' && path === '/folders') {
          const rawPath = parsed.searchParams.get('path');
          const wanted = rawPath
            ? resolveSafeFolderPath(rawPath)
            : workspaceRoot;
          const result = await listFolders(wanted, workerName, dataDir);
          return sendJson(res, 200, { ...result, home: workspaceRoot });
        }
        if (req.method === 'POST' && path === '/folders') {
          const body = await readJson<{
            path?: unknown;
            parent?: unknown;
            name?: unknown;
          }>(req);
          if (body.path !== undefined && typeof body.path !== 'string') {
            throw new UserError('path must be a string.', 400);
          }
          if (body.parent !== undefined && typeof body.parent !== 'string') {
            throw new UserError('parent must be a string.', 400);
          }
          if (body.name !== undefined && typeof body.name !== 'string') {
            throw new UserError('name must be a string.', 400);
          }
          let wanted = '';
          if (typeof body.path === 'string' && body.path.trim()) {
            wanted = resolveSafeFolderPath(body.path.trim());
          } else if (typeof body.name === 'string') {
            const name = body.name.trim();
            if (
              !name ||
              name === '.' ||
              name === '..' ||
              name.includes('/') ||
              name.includes('\\') ||
              name.includes('\0')
            ) {
              throw new UserError('Invalid folder name.', 400);
            }
            const base =
              typeof body.parent === 'string' && body.parent.trim()
                ? resolveSafeFolderPath(body.parent.trim())
                : workspaceRoot;
            wanted = resolveSafeFolderPath(join(base, name));
          } else {
            throw new UserError('The folder needs a name.', 400);
          }
          const folders = await makeFolder(wanted, workerName, dataDir);
          return sendJson(res, 200, { ...folders, home: workspaceRoot });
        }

        // Terminal REST management (pairs with WS /ws?kind=terminal).
        if (req.method === 'GET' && path === '/terminals') {
          const thread = parsed.searchParams.get('thread') ?? undefined;
          const folder = parsed.searchParams.get('folder') ?? undefined;
          return sendJson(res, 200, {
            terminals: terminals.list(thread, folder),
          });
        }
        if (req.method === 'POST' && path === '/terminals') {
          const body = await readJson<CreateTerminal>(req);
          const info = terminals.create({
            ...body,
            folder: resolveWorkdir(body.folder),
          });
          return sendJson(res, 201, info);
        }
        const termDelMatch = /^\/terminals\/([^/]+)$/.exec(path);
        if (req.method === 'DELETE' && termDelMatch) {
          terminals.close(termDelMatch[1]!);
          return sendJson(res, 200, { ok: true });
        }

        sendJson(res, 404, { error: 'Not found' });
      } catch (err) {
        if (err instanceof UserError) {
          return sendJson(res, err.status, { error: err.message });
        }
        sendJson(res, 500, { error: (err as Error).message });
      }
    })().catch((err) => {
      log(`worker: controlServer error: ${(err as Error).message}`);
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal error' });
    });
  });

  // --- WebSocket `/ws` for PTY terminals and loopback TCP port-forwarding ---
  const wss = new WebSocketServer({ noServer: true });

  const dialLoopbackPort = (targetPort: number): Promise<net.Socket> =>
    new Promise((resolveDial, rejectDial) => {
      const attempt = (hostAddr: string, fallback?: () => void) => {
        const sock = net.connect({ host: hostAddr, port: targetPort });
        const timer = setTimeout(() => {
          sock.destroy();
          if (fallback) fallback();
          else rejectDial(new Error('Port connect timed out'));
        }, FORWARD_CONNECT_TIMEOUT_MS);
        timer.unref();
        sock.once('connect', () => {
          clearTimeout(timer);
          resolveDial(sock);
        });
        sock.once('error', (err: NodeJS.ErrnoException) => {
          clearTimeout(timer);
          sock.destroy();
          if (
            fallback &&
            (err.code === 'ECONNREFUSED' || err.code === 'EADDRNOTAVAIL')
          ) {
            fallback();
          } else {
            rejectDial(err);
          }
        });
      };
      attempt('127.0.0.1', () => attempt('::1'));
    });

  controlServer.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (!checkWorkerAuth(req)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    let kind: string | null = null;
    let termIdParam = '';
    let portParam = '';
    const termPathMatch = /^\/ws\/terminal\/([^/]+)$/.exec(parsed.pathname);
    const fwdPathMatch = /^\/ws\/forward\/(\d+)$/.exec(parsed.pathname);
    if (termPathMatch) {
      kind = 'terminal';
      try {
        termIdParam = decodeURIComponent(termPathMatch[1]!);
      } catch {
        socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
      }
    } else if (fwdPathMatch) {
      kind = 'forward';
      portParam = fwdPathMatch[1]!;
    } else if (parsed.pathname === '/ws') {
      kind = parsed.searchParams.get('kind');
      termIdParam = parsed.searchParams.get('id') ?? '';
      portParam = parsed.searchParams.get('port') ?? '';
    } else {
      socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
      return;
    }
    if (kind === 'terminal') {
      const id = termIdParam;
      if (!terminals.has(id)) {
        socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
        terminals.attach(id, ws, 'controller');
      });
      return;
    }
    if (kind === 'forward') {
      const targetPort = Number(portParam);
      const ownControlPort = addrOf(controlServer, host).port;
      const ownMcpPort = addrOf(mcpServer, '127.0.0.1').port;
      if (
        !Number.isInteger(targetPort) ||
        targetPort < 1 ||
        targetPort > 65535
      ) {
        socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
      }
      if (targetPort === ownControlPort || targetPort === ownMcpPort) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
        let tcp: net.Socket | null = null;
        let alive = true;
        let closed = false;
        const pendingWrites: Buffer[] = [];

        const cleanup = () => {
          closed = true;
          clearInterval(heartbeat);
          if (tcp && !tcp.destroyed) tcp.destroy();
          tcp = null;
          pendingWrites.length = 0;
        };

        const heartbeat = setInterval(() => {
          if (!alive) {
            cleanup();
            ws.terminate();
            return;
          }
          alive = false;
          if (ws.readyState === ws.OPEN) ws.ping();
        }, FORWARD_HEARTBEAT_MS);
        heartbeat.unref();

        ws.on('pong', () => {
          alive = true;
        });
        ws.on('message', (data) => {
          const buf = Buffer.isBuffer(data)
            ? data
            : Array.isArray(data)
              ? Buffer.concat(data)
              : Buffer.from(data);
          if (tcp && !tcp.destroyed && tcp.writable) {
            tcp.write(buf);
          } else if (!closed) {
            pendingWrites.push(buf);
          }
        });
        ws.on('close', cleanup);
        ws.on('error', cleanup);

        void dialLoopbackPort(targetPort)
          .then((sock) => {
            if (closed || ws.readyState !== ws.OPEN) {
              sock.destroy();
              return;
            }
            tcp = sock;
            for (const buf of pendingWrites.splice(0)) {
              if (!sock.destroyed && sock.writable) sock.write(buf);
            }
            sock.on('data', (chunk) => {
              if (ws.readyState !== ws.OPEN) return;
              if (ws.bufferedAmount > FORWARD_HIGH_WATER_BYTES) {
                sock.pause();
                ws.send(chunk, () => {
                  if (!sock.destroyed) sock.resume();
                });
              } else {
                ws.send(chunk);
              }
            });
            sock.on('close', () => {
              cleanup();
              if (ws.readyState === ws.OPEN) ws.close();
            });
            sock.on('error', () => {
              cleanup();
              if (ws.readyState === ws.OPEN) ws.close(1011, 'Port unreachable');
            });
          })
          .catch(() => {
            cleanup();
            if (ws.readyState === ws.OPEN) ws.close(1011, 'Port unreachable');
          });
      });
      return;
    }
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  const listen = (server: http.Server, h: string, p: number) =>
    new Promise<void>((res, rej) => {
      server.once('error', rej);
      server.listen(p, h, () => {
        server.off('error', rej);
        res();
      });
    });

  const listenSocket = (server: http.Server, sockPath: string) =>
    new Promise<void>((res, rej) => {
      mkdirSync(dirname(sockPath), { recursive: true });
      if (existsSync(sockPath)) {
        try {
          unlinkSync(sockPath);
        } catch {
          // Ignore stale unlink failure.
        }
      }
      server.once('error', rej);
      server.listen(sockPath, () => {
        server.off('error', rej);
        try {
          chmodSync(sockPath, 0o600);
        } catch {
          // Ignore on platforms without chmod support.
        }
        res();
      });
    });

  const addrOf = (server: http.Server, fallbackHost: string) => {
    const a = server.address();
    if (!a || typeof a === 'string') return { host: fallbackHost, port: 0 };
    return { host: a.address, port: a.port };
  };

  return {
    async start() {
      await listen(mcpServer, '127.0.0.1', 0);
      await listen(controlServer, host, port);
      if (cliSocket) await listenSocket(cliServer, cliSocket);
    },
    async close() {
      buffer.close();
      for (const pending of pendingRelays.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('Worker shutting down.'));
      }
      pendingRelays.clear();
      terminals.closeAll();
      for (const live of threads.values()) {
        await live.session.close().catch(() => {});
      }
      threads.clear();
      mcpTokens.clear();
      for (const client of wss.clients) client.terminate();
      wss.close();
      controlServer.closeAllConnections?.();
      mcpServer.closeAllConnections?.();
      cliServer.closeAllConnections?.();
      await Promise.all([
        new Promise<void>((r) => controlServer.close(() => r())),
        new Promise<void>((r) => mcpServer.close(() => r())),
        cliSocket
          ? new Promise<void>((r) =>
              cliServer.close(() => {
                try {
                  if (existsSync(cliSocket)) unlinkSync(cliSocket);
                } catch {
                  // Ignore.
                }
                r();
              })
            )
          : Promise.resolve(),
      ]);
    },
    address: () => addrOf(controlServer, host),
    mcpAddress: () => addrOf(mcpServer, '127.0.0.1'),
    cliSocketPath: () => cliSocket,
  };
}

const parsePort = (
  raw: string | undefined,
  fallback: number,
  name: string
): number => {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    throw new Error(`Invalid ${name}: ${raw}`);
  }
  return n;
};

/** CLI entrypoint for `agent-kit worker`. */
export async function runWorkerCli(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      help: { type: 'boolean', short: 'h' },
      host: { type: 'string' },
      port: { type: 'string' },
      token: { type: 'string' },
      'token-file': { type: 'string' },
      workspace: { type: 'string' },
      'data-dir': { type: 'string' },
      'claude-dir': { type: 'string' },
      name: { type: 'string' },
      'no-cli-socket': { type: 'boolean' },
    },
  });

  if (values.help) {
    console.log(
      'Usage: agent-kit worker [--host <ip>] [--port <port>] [--token <token> | --token-file <path>] [--workspace <dir>] [--data-dir <dir>] [--claude-dir <dir>] [--name <name>] [--no-cli-socket]'
    );
    return;
  }

  let token = '';
  const tokenFile =
    values['token-file'] || process.env.AGENT_KIT_WORKER_TOKEN_FILE;
  if (tokenFile) {
    token = readFileSync(tokenFile, 'utf8').trim();
    // Unlink one-shot token file immediately when writable so guest processes cannot read it.
    try {
      unlinkSync(tokenFile);
    } catch {
      // Read-only mounted secret (e.g. K8s secret volume) cannot be unlinked.
    }
  } else {
    token = values.token || process.env.AGENT_KIT_WORKER_TOKEN || '';
  }
  if (!token) {
    throw new Error(
      'AGENT_KIT_WORKER_TOKEN, --token, or --token-file is required.'
    );
  }
  // Remove control token from process.env immediately so child processes never inherit it.
  delete process.env.AGENT_KIT_WORKER_TOKEN;
  delete process.env.AGENT_KIT_WORKER_TOKEN_FILE;

  const worker = createElasticWorker({
    host: values.host || process.env.AGENT_KIT_WORKER_HOST || '0.0.0.0',
    port: parsePort(
      values.port ?? process.env.AGENT_KIT_WORKER_PORT,
      DEFAULT_WORKER_PORT,
      '--port'
    ),
    token,
    workspaceRoot:
      values.workspace || process.env.AGENT_KIT_WORKSPACE || '/workspace',
    dataDir: values['data-dir'] || process.env.AGENT_KIT_DATA_DIR || undefined,
    claudeConfigDir:
      values['claude-dir'] || process.env.CLAUDE_CONFIG_DIR || undefined,
    machineName:
      values.name || process.env.AGENT_KIT_MACHINE || 'elastic-worker',
    cliSocketPath: values['no-cli-socket'] ? null : undefined,
    log: (line) => console.error(line),
  });

  await worker.start();
  const a = worker.address();
  console.log(`agent-kit worker listening on ${a.host}:${a.port}`);

  const shutdown = () => {
    void worker.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
