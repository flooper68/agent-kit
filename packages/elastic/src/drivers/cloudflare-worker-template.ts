import type {
  EgressAuditEntry,
  EgressRule,
  TierInfo,
} from '@agent-kit/protocol';

/** Path where Cloudflare Containers injects its ephemeral MITM CA bundle. */
export const CLOUDFLARE_CA_PATH =
  '/etc/cloudflare/certs/cloudflare-containers-ca.crt';

/** Default Cloudflare Worker name when deploying a new Agent Kit compute worker. */
export const DEFAULT_CLOUDFLARE_WORKER_NAME = 'agent-kit-cf-worker';

/** Default Cloudflare container instance tier. */
export const DEFAULT_CLOUDFLARE_INSTANCE_TYPE = 'standard-1';

/** Minimum inactivity timeout (30 min) so laptop sleep or slow MCP calls never kill a turn. */
export const MIN_CLOUDFLARE_INACTIVITY_MS = 30 * 60 * 1000;

/** Cloudflare Containers enforces a hard 6-hour maximum inactivity timeout. */
export const MAX_CLOUDFLARE_INACTIVITY_MS = 6 * 60 * 60 * 1000;

/** Clamp inactivity timeout to Cloudflare's supported [30 min, 6 h] window. */
export function clampCloudflareInactivityMs(rawMs?: number): number {
  const value =
    typeof rawMs === 'number' && Number.isFinite(rawMs)
      ? rawMs
      : MIN_CLOUDFLARE_INACTIVITY_MS;
  return Math.min(
    MAX_CLOUDFLARE_INACTIVITY_MS,
    Math.max(MIN_CLOUDFLARE_INACTIVITY_MS, Math.round(value))
  );
}

/** Supported Cloudflare Containers instance tiers (2026 platform specs). */
export const CLOUDFLARE_TIERS: TierInfo[] = [
  {
    id: 'lite',
    label: 'Lite (1/16 vCPU · 256 MB)',
    cpu: 0.0625,
    memoryMb: 256,
    diskGb: 2,
  },
  {
    id: 'basic',
    label: 'Basic (1/4 vCPU · 1 GB)',
    cpu: 0.25,
    memoryMb: 1024,
    diskGb: 4,
  },
  {
    id: 'standard-1',
    label: 'Standard-1 (1/2 vCPU · 4 GB)',
    cpu: 0.5,
    memoryMb: 4096,
    diskGb: 8,
  },
  {
    id: 'standard-2',
    label: 'Standard-2 (1 vCPU · 6 GB)',
    cpu: 1,
    memoryMb: 6144,
    diskGb: 12,
  },
  {
    id: 'standard-3',
    label: 'Standard-3 (2 vCPU · 8 GB)',
    cpu: 2,
    memoryMb: 8192,
    diskGb: 16,
  },
  {
    id: 'standard-4',
    label: 'Standard-4 (4 vCPU · 12 GB)',
    cpu: 4,
    memoryMb: 12288,
    diskGb: 20,
  },
];

const SAFE_WORKER_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SAFE_INSTANCE_TYPES = new Set(CLOUDFLARE_TIERS.map((t) => t.id));

export function assertSafeWorkerName(raw: string): string {
  const name = raw.trim().toLowerCase();
  if (!SAFE_WORKER_NAME.test(name)) {
    throw new Error(
      `Invalid Cloudflare worker name: "${raw}". Use lowercase letters, digits, and hyphens.`
    );
  }
  return name;
}

export function normalizeCloudflareInstanceType(raw?: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    return DEFAULT_CLOUDFLARE_INSTANCE_TYPE;
  }
  const normalized = raw.trim().toLowerCase();
  if (!SAFE_INSTANCE_TYPES.has(normalized)) {
    throw new Error(
      `Unsupported Cloudflare container tier "${raw}". Expected one of: ${[...SAFE_INSTANCE_TYPES].join(', ')}.`
    );
  }
  return normalized;
}

export interface CloudflareEgressInput {
  url: string;
  method: string;
  headers: Record<string, string>;
  egressMode: 'open' | 'allowlist';
  rules: EgressRule[];
  secrets: Record<string, string>;
}

export interface CloudflareEgressDecision {
  allow: boolean;
  action: EgressAuditEntry['action'];
  headers: Record<string, string>;
  ruleId?: string;
  ruleName?: string;
  reason?: string;
  host: string;
  pathname: string;
}

export function cfHostMatches(host: string, pattern: string): boolean {
  const h = host.toLowerCase();
  const p = pattern.toLowerCase();
  if (p.startsWith('*.')) {
    const suffix = p.slice(1);
    return h.length > suffix.length && h.endsWith(suffix);
  }
  return h === p;
}

export function cfSafeNormalizedPath(rawPathname: string): string | null {
  if (
    !rawPathname ||
    rawPathname.includes('\0') ||
    rawPathname.includes('\\')
  ) {
    return null;
  }
  if (!rawPathname.startsWith('/')) return null;
  if (/%2e|%2f|%5c|%00/i.test(rawPathname)) return null;
  const segments = rawPathname.split('/');
  if (segments.some((s) => s === '..' || s === '.')) return null;
  return rawPathname;
}

function cfPathPrefixMatches(pathname: string, prefix: string): boolean {
  if (prefix === '/') return pathname.startsWith('/');
  if (prefix.endsWith('/')) return pathname.startsWith(prefix);
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function cfMatchRule(
  rules: EgressRule[],
  host: string,
  method: string,
  pathname: string
): EgressRule | null {
  for (const rule of rules) {
    if (!rule.hosts.some((p) => cfHostMatches(host, p))) continue;
    if (
      rule.methods?.length &&
      !rule.methods.some((m) => m.toUpperCase() === method.toUpperCase())
    ) {
      continue;
    }
    if (
      rule.pathPrefixes?.length &&
      !rule.pathPrefixes.some((prefix) => cfPathPrefixMatches(pathname, prefix))
    ) {
      continue;
    }
    return rule;
  }
  return null;
}

function cfApplyInjection(
  headers: Record<string, string>,
  rule: EgressRule,
  secrets: Record<string, string>
): { headers: Record<string, string>; injected: boolean } {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = v;
  }
  const inj = rule.inject;
  if (!inj) return { headers: out, injected: false };
  const secret = secrets[inj.secretKey];
  if (!secret) return { headers: out, injected: false };

  const headerKey = (inj.headerName || 'authorization').toLowerCase();
  const current = out[headerKey] ?? '';

  switch (inj.target) {
    case 'header': {
      if (!inj.placeholder || current === inj.placeholder) {
        out[headerKey] = secret;
        return { headers: out, injected: true };
      }
      return { headers: out, injected: false };
    }
    case 'bearer': {
      const m = /^(Bearer|token)\s+(.+)$/i.exec(current.trim());
      if (!inj.placeholder || (m && m[2] === inj.placeholder)) {
        const scheme =
          m && m[1]!.toLowerCase() === 'token' ? 'token' : 'Bearer';
        out[headerKey] = `${scheme} ${secret}`;
        return { headers: out, injected: true };
      }
      return { headers: out, injected: false };
    }
    case 'replace-in-header': {
      if (inj.placeholder && current.includes(inj.placeholder)) {
        out[headerKey] = current.split(inj.placeholder).join(secret);
        return { headers: out, injected: true };
      }
      return { headers: out, injected: false };
    }
    case 'basic': {
      const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(current.trim());
      if (!m) return { headers: out, injected: false };
      let decoded: string;
      try {
        decoded = Buffer.from(m[1]!, 'base64').toString('utf8');
      } catch {
        return { headers: out, injected: false };
      }
      if (!inj.placeholder || !decoded.includes(inj.placeholder)) {
        return { headers: out, injected: false };
      }
      const swapped = decoded.split(inj.placeholder).join(secret);
      out[headerKey] =
        `Basic ${Buffer.from(swapped, 'utf8').toString('base64')}`;
      return { headers: out, injected: true };
    }
    default:
      return { headers: out, injected: false };
  }
}

/**
 * Pure reference evaluator matching the exact egress enforcement inside the
 * deployed Cloudflare `EgressGateway` WorkerEntrypoint (used by unit tests).
 */
export function evaluateCloudflareEgress(
  input: CloudflareEgressInput
): CloudflareEgressDecision {
  let parsed: URL;
  try {
    parsed = new URL(input.url);
  } catch {
    return {
      allow: false,
      action: 'blocked',
      headers: {},
      reason: 'Invalid request URL',
      host: '',
      pathname: '',
    };
  }
  const host = parsed.hostname.toLowerCase();
  const safePath = cfSafeNormalizedPath(parsed.pathname);
  if (!safePath) {
    return {
      allow: false,
      action: 'blocked',
      headers: {},
      reason: 'Rejected unsafe request path',
      host,
      pathname: parsed.pathname,
    };
  }

  const rule = cfMatchRule(input.rules, host, input.method, safePath);
  if (!rule) {
    if (input.egressMode === 'open') {
      return {
        allow: true,
        action: 'allowed',
        headers: { ...input.headers },
        host,
        pathname: safePath,
      };
    }
    return {
      allow: false,
      action: 'blocked',
      headers: {},
      reason: 'Host, method, or path not allowed by egress rules',
      host,
      pathname: safePath,
    };
  }

  const { headers, injected } = cfApplyInjection(
    input.headers,
    rule,
    input.secrets
  );
  return {
    allow: true,
    action: injected ? 'injected' : 'allowed',
    headers,
    ruleId: rule.id,
    ruleName: rule.name,
    host,
    pathname: safePath,
  };
}

export interface CloudflareWranglerTemplateOptions {
  workerName: string;
  compatibilityDate?: string;
}

/**
 * Generates `wrangler.jsonc` for the thin Cloudflare Containers compute Worker.
 * Under `scheduling_policy: "durable_object"`, instance sizing is passed
 * dynamically to `ctx.container.start({ instance })` (Wrangler rejects static
 * `instance_type` / `max_instances` alongside `durable_object` scheduling).
 */
export function renderCloudflareWranglerConfig(
  opts: CloudflareWranglerTemplateOptions
): string {
  const name = assertSafeWorkerName(opts.workerName);
  const compatibilityDate = opts.compatibilityDate ?? '2026-12-01';

  const config = {
    name,
    main: 'src/index.ts',
    compatibility_date: compatibilityDate,
    compatibility_flags: ['nodejs_compat'],
    workers_dev: true,
    preview_urls: false,
    observability: { enabled: true },
    containers: [
      {
        class_name: 'ElasticGuest',
        scheduling_policy: 'durable_object',
        images: {
          worker: { dockerfile: './Dockerfile' },
        },
      },
    ],
    durable_objects: {
      bindings: [
        { name: 'GUEST', class_name: 'ElasticGuest' },
        { name: 'REGISTRY', class_name: 'ElasticRegistry' },
      ],
    },
    migrations: [
      {
        tag: 'v1',
        new_sqlite_classes: ['ElasticGuest', 'ElasticRegistry'],
      },
    ],
  };

  return `${JSON.stringify(config, null, 2)}\n`;
}

/**
 * Generates the self-contained Cloudflare Worker (`src/index.ts`) hosting:
 * - `EgressGateway` (`WorkerEntrypoint` for `interceptOutboundHttps`, DO-memory secrets)
 * - `ElasticRegistry` (singleton DO tracking active instances + per-pool audit log)
 * - `ElasticGuest` (per-instance Container DO proxying port 4780 via streaming `getTcpPort(4780).fetch`)
 */
export function renderCloudflareWorkerSource(): string {
  return `// Auto-generated by Agent Kit (@agent-kit/elastic Cloudflare Containers driver).
// Runs in your Cloudflare account as a thin streaming proxy + per-instance
// outbound HTTPS credential injector (secrets live strictly in DO memory, never
// inside the Linux container or DO SQLite storage).

import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';

export interface EgressInjection {
  envVar: string;
  placeholder: string;
  secretKey: string;
  target: 'header' | 'bearer' | 'basic' | 'replace-in-header';
  headerName?: string;
}

export interface EgressRule {
  id: string;
  name: string;
  hosts: string[];
  methods?: string[];
  pathPrefixes?: string[];
  inject?: EgressInjection;
}

export interface EgressAuditEntry {
  id: string;
  at: number;
  machineId: string;
  instanceId?: string;
  host: string;
  method: string;
  path: string;
  action: 'allowed' | 'injected' | 'blocked';
  status?: number;
  ruleId?: string;
  ruleName?: string;
  reason?: string;
}

interface PoolConfig {
  poolId: string;
  egressMode: 'open' | 'allowlist';
  rules: EgressRule[];
  secrets: Record<string, string>;
}

interface InstanceRecord {
  externalId: string;
  poolId: string;
  instanceId: string;
  role: 'worker';
  running: boolean;
  sleeping?: boolean;
  createdAt: number;
  updatedAt: number;
}

interface StoredSnapshot {
  id: string;
  size: number;
  name?: string;
  savedAt: number;
}

interface EgressGatewayProps {
  poolId: string;
  instanceId: string;
  egressMode: 'open' | 'allowlist';
  rules: EgressRule[];
  secrets: Record<string, string>;
}

interface StartGuestPayload {
  poolId: string;
  instanceId: string;
  workerToken: string;
  env: Record<string, string>;
  kind?: 'scalable' | 'managed';
  useSnapshot?: boolean;
  instanceType?: string;
  inactivityTimeoutMs?: number;
  egressMode?: 'open' | 'allowlist';
  rules?: EgressRule[];
  secrets?: Record<string, string>;
}

interface Env {
  ADMIN_TOKEN: string;
  GUEST: DurableObjectNamespace<ElasticGuest>;
  REGISTRY: DurableObjectNamespace<ElasticRegistry>;
}

const WORKER_PORT = 4780;
const WORKER_TOKEN_HEADER = 'x-agent-kit-worker-token';
const PROXY_ADMIN_TOKEN_HEADER = 'x-agent-kit-proxy-admin-token';
const CLOUDFLARE_CA_PATH = '${CLOUDFLARE_CA_PATH}';
const DEFAULT_INACTIVITY_MS = ${MIN_CLOUDFLARE_INACTIVITY_MS};
const MAX_INACTIVITY_MS = ${MAX_CLOUDFLARE_INACTIVITY_MS};
const MAX_AUDIT_ENTRIES = 200;
const MAX_LOG_LINES = 400;

function timingSafeEqualString(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.byteLength !== bb.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < ab.byteLength; i++) {
    diff |= ab[i]! ^ bb[i]!;
  }
  return diff === 0;
}

function checkAdminAuth(
  request: Request,
  env: Env,
  allowProxyHeader: boolean
): boolean {
  const expected = env.ADMIN_TOKEN;
  if (!expected || typeof expected !== 'string') return false;
  const auth = request.headers.get('authorization') ?? '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    if (token && timingSafeEqualString(token, expected)) return true;
  }
  if (allowProxyHeader) {
    const alt = request.headers.get(PROXY_ADMIN_TOKEN_HEADER) ?? '';
    if (alt && timingSafeEqualString(alt, expected)) return true;
  }
  return false;
}

function hostMatches(host: string, pattern: string): boolean {
  const h = host.toLowerCase();
  const p = pattern.toLowerCase();
  if (p.startsWith('*.')) {
    const suffix = p.slice(1);
    return h.length > suffix.length && h.endsWith(suffix);
  }
  return h === p;
}

function safeNormalizedPath(rawPathname: string): string | null {
  if (!rawPathname || rawPathname.includes('\\0') || rawPathname.includes('\\\\')) {
    return null;
  }
  if (!rawPathname.startsWith('/')) return null;
  if (/%2e|%2f|%5c|%00/i.test(rawPathname)) return null;
  const segments = rawPathname.split('/');
  if (segments.some((s) => s === '..' || s === '.')) return null;
  return rawPathname;
}

function pathPrefixMatches(pathname: string, prefix: string): boolean {
  if (prefix === '/') return pathname.startsWith('/');
  if (prefix.endsWith('/')) return pathname.startsWith(prefix);
  return pathname === prefix || pathname.startsWith(prefix + '/');
}

function matchRule(
  rules: EgressRule[],
  host: string,
  method: string,
  pathname: string
): EgressRule | null {
  for (const rule of rules) {
    if (!rule.hosts.some((p) => hostMatches(host, p))) continue;
    if (
      rule.methods &&
      rule.methods.length > 0 &&
      !rule.methods.some((m) => m.toUpperCase() === method.toUpperCase())
    ) {
      continue;
    }
    if (
      rule.pathPrefixes &&
      rule.pathPrefixes.length > 0 &&
      !rule.pathPrefixes.some((prefix) => pathPrefixMatches(pathname, prefix))
    ) {
      continue;
    }
    return rule;
  }
  return null;
}

function applyInjection(
  headers: Headers,
  rule: EgressRule,
  secrets: Record<string, string>
): boolean {
  const inj = rule.inject;
  if (!inj) return false;
  const secret = secrets[inj.secretKey];
  if (!secret) return false;

  const headerName = inj.headerName || 'authorization';
  const current = headers.get(headerName) ?? '';

  switch (inj.target) {
    case 'header': {
      if (!inj.placeholder || current === inj.placeholder) {
        headers.set(headerName, secret);
        return true;
      }
      return false;
    }
    case 'bearer': {
      const m = /^(Bearer|token)\\s+(.+)$/i.exec(current.trim());
      if (!inj.placeholder || (m && m[2] === inj.placeholder)) {
        const scheme =
          m && m[1]!.toLowerCase() === 'token' ? 'token' : 'Bearer';
        headers.set(headerName, scheme + ' ' + secret);
        return true;
      }
      return false;
    }
    case 'replace-in-header': {
      if (inj.placeholder && current.includes(inj.placeholder)) {
        headers.set(headerName, current.split(inj.placeholder).join(secret));
        return true;
      }
      return false;
    }
    case 'basic': {
      const m = /^Basic\\s+([A-Za-z0-9+/=]+)$/i.exec(current.trim());
      if (!m) return false;
      let decoded: string;
      try {
        decoded = Buffer.from(m[1]!, 'base64').toString('utf8');
      } catch {
        return false;
      }
      if (!inj.placeholder || !decoded.includes(inj.placeholder)) return false;
      const swapped = decoded.split(inj.placeholder).join(secret);
      headers.set(
        headerName,
        'Basic ' + Buffer.from(swapped, 'utf8').toString('base64')
      );
      return true;
    }
    default:
      return false;
  }
}

function makeAuditId(): string {
  return 'aud_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
}

/**
 * Intercepts outbound HTTPS requests from a Cloudflare Container.
 * Secrets exist only in \`this.ctx.props\` (in-memory WorkerEntrypoint props)
 * and are never written into container env, container filesystem, or DO SQLite.
 */
export class EgressGateway extends WorkerEntrypoint<Env, EgressGatewayProps> {
  async fetch(request: Request): Promise<Response> {
    const props = this.ctx.props;
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return new Response('Invalid URL', { status: 400 });
    }

    const host = url.hostname.toLowerCase();
    const method = request.method.toUpperCase();
    const safePath = safeNormalizedPath(url.pathname);
    const registry = this.env.REGISTRY.get(
      this.env.REGISTRY.idFromName('singleton')
    );

    const record = (entry: Omit<EgressAuditEntry, 'id' | 'at' | 'machineId' | 'instanceId'>) => {
      this.ctx.waitUntil(
        registry
          .recordAudit({
            id: makeAuditId(),
            at: Date.now(),
            machineId: props.poolId,
            instanceId: props.instanceId,
            ...entry,
          })
          .catch(() => {})
      );
    };

    if (!safePath) {
      record({
        host,
        method,
        path: url.pathname,
        action: 'blocked',
        status: 403,
        reason: 'Unsafe request path',
      });
      return new Response('Forbidden path', { status: 403 });
    }

    const rule = matchRule(props.rules, host, method, safePath);
    if (!rule) {
      if (props.egressMode === 'open') {
        const res = await fetch(request, { redirect: 'manual' });
        record({
          host,
          method,
          path: safePath,
          action: 'allowed',
          status: res.status,
        });
        return res;
      }
      record({
        host,
        method,
        path: safePath,
        action: 'blocked',
        status: 403,
        reason: 'Host, method, or path not allowed by egress rules',
      });
      return new Response('Blocked by Agent Kit egress policy', { status: 403 });
    }

    const headers = new Headers(request.headers);
    const injected = applyInjection(headers, rule, props.secrets);
    const upstream = await fetch(
      new Request(request, { headers }),
      { redirect: 'manual' }
    );
    record({
      host,
      method,
      path: safePath,
      action: injected ? 'injected' : 'allowed',
      status: upstream.status,
      ruleId: rule.id,
      ruleName: rule.name,
    });
    return upstream;
  }
}

/**
 * Singleton Durable Object tracking active instances for orphan reconciliation,
 * transient in-memory pool egress config, and per-pool egress audit logs.
 */
export class ElasticRegistry extends DurableObject<Env> {
  // Non-secret audit metadata (host, method, path, action, status) is cached in
  // RAM and persisted to DO SQLite so the Activity & Audit tab survives DO eviction.
  // Secrets are NEVER sent to or stored in this singleton Durable Object.
  private audits = new Map<string, EgressAuditEntry[]>();
  private auditLoads = new Map<string, Promise<EgressAuditEntry[]>>();

  private loadAudit(poolId: string): Promise<EgressAuditEntry[]> {
    const cached = this.audits.get(poolId);
    if (cached) return Promise.resolve(cached);
    const inflight = this.auditLoads.get(poolId);
    if (inflight) return inflight;
    const p = this.ctx.storage
      .get<EgressAuditEntry[]>('audit:' + poolId)
      .then((stored) => {
        const list = Array.isArray(stored) ? stored : [];
        this.audits.set(poolId, list);
        return list;
      })
      .finally(() => {
        this.auditLoads.delete(poolId);
      });
    this.auditLoads.set(poolId, p);
    return p;
  }

  async setPool(_config: { poolId: string }): Promise<void> {
    // Pool egress secrets are delivered directly to per-instance ElasticGuest
    // DO RAM at container start — nothing sensitive is stored in ElasticRegistry.
  }

  async removePool(poolId: string): Promise<void> {
    this.audits.delete(poolId);
    this.auditLoads.delete(poolId);
    await this.ctx.storage.delete('audit:' + poolId);
  }

  async recordAudit(entry: EgressAuditEntry): Promise<void> {
    const list = await this.loadAudit(entry.machineId);
    list.push(entry);
    if (list.length > MAX_AUDIT_ENTRIES) {
      list.splice(0, list.length - MAX_AUDIT_ENTRIES);
    }
    this.audits.set(entry.machineId, list);
    await this.ctx.storage.put('audit:' + entry.machineId, list);
  }

  async getAudit(
    poolId: string,
    since = 0,
    limit = 200
  ): Promise<EgressAuditEntry[]> {
    const list = await this.loadAudit(poolId);
    const filtered = since > 0 ? list.filter((e) => e.at >= since) : list;
    return filtered.slice(-Math.max(1, Math.min(500, limit)));
  }

  async registerInstance(rec: InstanceRecord): Promise<void> {
    await this.ctx.storage.put('inst:' + rec.externalId, rec);
  }

  async markStopped(externalId: string): Promise<void> {
    const existing = await this.ctx.storage.get<InstanceRecord>(
      'inst:' + externalId
    );
    if (!existing || !existing.running) return;
    await this.ctx.storage.put('inst:' + externalId, {
      ...existing,
      running: false,
      updatedAt: Date.now(),
    });
  }

  async markSleeping(externalId: string): Promise<void> {
    const existing = await this.ctx.storage.get<InstanceRecord>(
      'inst:' + externalId
    );
    if (!existing) return;
    await this.ctx.storage.put('inst:' + externalId, {
      ...existing,
      running: false,
      sleeping: true,
      updatedAt: Date.now(),
    });
  }

  async unregisterInstance(externalId: string): Promise<void> {
    await this.ctx.storage.delete('inst:' + externalId);
  }

  async listInstances(poolId?: string): Promise<InstanceRecord[]> {
    const map = await this.ctx.storage.list<InstanceRecord>({ prefix: 'inst:' });
    const out: InstanceRecord[] = [];
    for (const rec of map.values()) {
      if (poolId && rec.poolId !== poolId) continue;
      out.push(rec);
    }
    return out;
  }
}

/**
 * Per-instance Durable Object wrapping one Cloudflare Container running
 * \`agent-kit worker\` on port 4780.
 */
export class ElasticGuest extends DurableObject<Env> {
  private logLines: string[] = [];

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const c = ctx.container;
    if (c?.running) {
      void ctx.blockConcurrencyWhile(async () => {
        const saved = await ctx.storage.get<number>('inactivityTimeoutMs');
        const clamped = Math.min(
          MAX_INACTIVITY_MS,
          Math.max(DEFAULT_INACTIVITY_MS, Math.round(saved ?? DEFAULT_INACTIVITY_MS))
        );
        await c.setInactivityTimeout(clamped).catch(() => {});
      });
    }
  }

  private appendLog(line: string) {
    this.logLines.push(new Date().toISOString() + ' ' + line);
    if (this.logLines.length > MAX_LOG_LINES) {
      this.logLines.splice(0, this.logLines.length - MAX_LOG_LINES);
    }
  }

  private async loadSnapshotChain(): Promise<StoredSnapshot[]> {
    const chain = await this.ctx.storage.get<StoredSnapshot[]>('snapshotChain');
    if (Array.isArray(chain) && chain.length > 0) {
      return chain.filter((s) => s && typeof s.id === 'string' && s.id);
    }
    // Backwards-compatible read if an older DO stored currentSnapshot/previousSnapshot.
    const out: StoredSnapshot[] = [];
    const cur = await this.ctx.storage.get<StoredSnapshot>('currentSnapshot');
    const prev = await this.ctx.storage.get<StoredSnapshot>('previousSnapshot');
    if (cur && typeof cur.id === 'string' && cur.id) out.push(cur);
    if (prev && typeof prev.id === 'string' && prev.id && prev.id !== cur?.id) {
      out.push(prev);
    }
    return out;
  }

  private async bootContainer(
    externalId: string,
    payload: StartGuestPayload,
    snapshot: StoredSnapshot | null
  ): Promise<{ externalId: string; state: 'running'; snapshot?: StoredSnapshot }> {
    const c = this.ctx.container;
    if (!c) {
      throw new Error('Container binding is not configured on ElasticGuest.');
    }

    const egressMode = payload.egressMode ?? 'open';
    const rules = payload.rules ?? [];
    const secrets = payload.secrets ?? {};
    const enableInternet = egressMode === 'open';
    const hasIntercept = egressMode === 'allowlist' || rules.length > 0;

    // If a stale container is still running on this pinned DO (e.g., from a
    // failed destroy or mismatched workerToken / rotated secrets), destroy it
    // cleanly BEFORE starting so we never hang 60s on HTTP 401 or trigger a
    // false snapshot rollback.
    if (c.running) {
      let reusable = false;
      try {
        const probeRes = await c.getTcpPort(WORKER_PORT).fetch('http://container/health', {
          headers: { [WORKER_TOKEN_HEADER]: payload.workerToken },
        });
        reusable = probeRes.ok;
        await probeRes.body?.cancel().catch(() => {});
      } catch {
        reusable = false;
      }
      if (!reusable || payload.kind === 'managed') {
        this.appendLog('Replacing stale running container on ' + externalId);
        await c.destroy().catch(() => {});
      }
    }

    if (!c.running) {
      // Register outbound HTTPS interceptors strictly BEFORE starting the container.
      const gatewayProps: EgressGatewayProps = {
        poolId: payload.poolId,
        instanceId: payload.instanceId,
        egressMode,
        rules,
        secrets,
      };

      if (egressMode === 'allowlist') {
        await c.interceptOutboundHttps(
          '*',
          this.ctx.exports.EgressGateway({ props: gatewayProps })
        );
      } else {
        const registeredHosts = new Set<string>();
        for (const rule of rules) {
          for (const hostPattern of rule.hosts) {
            const key = hostPattern.trim().toLowerCase();
            if (!key || registeredHosts.has(key)) continue;
            registeredHosts.add(key);
            await c.interceptOutboundHttps(
              key,
              this.ctx.exports.EgressGateway({ props: gatewayProps })
            );
          }
        }
      }

      // Only pass CLOUDFLARE_CA & NODE_EXTRA_CA_CERTS when interception is active.
      // agent-kit worker merges CLOUDFLARE_CA with system CAs into a combined bundle
      // so both intercepted hosts and direct public hosts pass TLS verification.
      const env: Record<string, string> = {
        ...payload.env,
        NO_PROXY: '127.0.0.1,localhost,::1',
        no_proxy: '127.0.0.1,localhost,::1',
        AGENT_KIT_WORKER_TOKEN: payload.workerToken,
        ...(hasIntercept
          ? {
              CLOUDFLARE_CA: CLOUDFLARE_CA_PATH,
              NODE_EXTRA_CA_CERTS: CLOUDFLARE_CA_PATH,
            }
          : {}),
      };

      this.appendLog(
        (snapshot
          ? 'Restoring Cloudflare container ' + externalId + ' from snapshot ' + snapshot.id
          : 'Starting Cloudflare container ' + externalId) +
          ' (egress=' +
          egressMode +
          ', rules=' +
          rules.length +
          ')'
      );
      if (snapshot) {
        c.start({
          containerSnapshot: { id: snapshot.id },
          enableInternet,
          ...(payload.instanceType ? { instance: payload.instanceType } : {}),
          env,
        });
      } else {
        c.start({
          image: c.images.worker,
          enableInternet,
          ...(payload.instanceType ? { instance: payload.instanceType } : {}),
          env,
        });
      }

      const registry = this.env.REGISTRY.get(
        this.env.REGISTRY.idFromName('singleton')
      );
      if (typeof c.monitor === 'function') {
        this.ctx.waitUntil(
          c
            .monitor()
            .then(() => registry.markStopped(externalId))
            .catch(() => registry.markStopped(externalId))
        );
      }
    }

    const inactivityMs = Math.min(
      MAX_INACTIVITY_MS,
      Math.max(
        DEFAULT_INACTIVITY_MS,
        Math.round(payload.inactivityTimeoutMs ?? DEFAULT_INACTIVITY_MS)
      )
    );
    try {
      await this.ctx.storage.put('inactivityTimeoutMs', inactivityMs);
      await c.setInactivityTimeout(inactivityMs);

      // Wait for \`agent-kit worker\` on :4780 to pass /health.
      const port = c.getTcpPort(WORKER_PORT);
      let ready = false;
      let lastErr = 'container port not reachable';
      for (let attempt = 0; attempt < 120; attempt++) {
        try {
          const healthRes = await port.fetch('http://container/health', {
            headers: { [WORKER_TOKEN_HEADER]: payload.workerToken },
          });
          const ok = healthRes.ok;
          const status = healthRes.status;
          await healthRes.body?.cancel().catch(() => {});
          if (ok) {
            ready = true;
            break;
          }
          lastErr = 'HTTP ' + status;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
        await new Promise((r) => setTimeout(r, 500));
      }

      if (!ready) {
        this.appendLog('Container health check timed out: ' + lastErr);
        throw new Error(
          'Cloudflare container failed to become healthy: ' + lastErr
        );
      }

      await this.ctx.storage.delete('snapshotUnrestorable');
      this.appendLog('Container ' + externalId + ' ready on :' + WORKER_PORT);
      const registry = this.env.REGISTRY.get(
        this.env.REGISTRY.idFromName('singleton')
      );
      await registry.registerInstance({
        externalId,
        poolId: payload.poolId,
        instanceId: payload.instanceId,
        role: 'worker',
        running: true,
        sleeping: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      return {
        externalId,
        state: 'running',
        ...(snapshot ? { snapshot } : {}),
      };
    } catch (err) {
      await c.destroy().catch(() => {});
      throw err;
    }
  }

  async startContainer(
    externalId: string,
    payload: StartGuestPayload
  ): Promise<{ externalId: string; state: 'running'; snapshot?: StoredSnapshot }> {
    if (payload.useSnapshot) {
      const unrestorable = await this.ctx.storage.get<boolean>(
        'snapshotUnrestorable'
      );
      if (unrestorable) {
        // Previous snapshots expired or became incompatible with a new image;
        // user explicitly triggered a fresh start, so clear stale refs and boot clean.
        await this.ctx.storage.delete('snapshotChain');
        await this.ctx.storage.delete('currentSnapshot');
        await this.ctx.storage.delete('previousSnapshot');
        await this.ctx.storage.delete('snapshotUnrestorable');
        return this.bootContainer(externalId, payload, null);
      }
      return this.wakeContainer(externalId, payload);
    }
    return this.bootContainer(externalId, payload, null);
  }

  async wakeContainer(
    externalId: string,
    payload: StartGuestPayload
  ): Promise<{ externalId: string; state: 'running'; snapshot?: StoredSnapshot }> {
    const chain = await this.loadSnapshotChain();
    const current = chain[0] ?? null;
    const previous = chain[1] ?? null;
    if (!current) {
      return this.bootContainer(externalId, payload, null);
    }
    try {
      return await this.bootContainer(externalId, payload, current);
    } catch (err) {
      if (previous && previous.id !== current.id) {
        this.appendLog(
          'Primary snapshot ' +
            current.id +
            ' failed to restore (' +
            (err instanceof Error ? err.message : String(err)) +
            '); falling back to previous snapshot ' +
            previous.id
        );
        try {
          const res = await this.bootContainer(externalId, payload, previous);
          await this.ctx.storage.put('snapshotChain', chain.slice(1));
          return res;
        } catch (fallbackErr) {
          await this.ctx.storage.put('snapshotUnrestorable', true);
          throw new Error(
            'SNAPSHOT_UNRESTORABLE: Saved Cloudflare snapshots could not be restored (expired after 30 days or incompatible with a newly deployed Worker image). Click Start again to boot a fresh container. Last error: ' +
              (fallbackErr instanceof Error
                ? fallbackErr.message
                : String(fallbackErr))
          );
        }
      }
      await this.ctx.storage.put('snapshotUnrestorable', true);
      throw new Error(
        'SNAPSHOT_UNRESTORABLE: Saved Cloudflare snapshot ' +
          current.id +
          ' could not be restored (expired after 30 days or incompatible with a newly deployed Worker image). Click Start again to boot a fresh container. Last error: ' +
          (err instanceof Error ? err.message : String(err))
      );
    }
  }

  async sleepContainer(externalId: string): Promise<{
    externalId: string;
    state: 'sleeping';
    snapshot: StoredSnapshot;
  }> {
    const c = this.ctx.container;
    if (!c) {
      throw new Error('Container binding is not configured on ElasticGuest.');
    }
    const chain = await this.loadSnapshotChain();
    const existingCurrent = chain[0] ?? null;

    if (!c.running) {
      if (existingCurrent) {
        const registry = this.env.REGISTRY.get(
          this.env.REGISTRY.idFromName('singleton')
        );
        await registry.markSleeping(externalId);
        return {
          externalId,
          state: 'sleeping',
          snapshot: existingCurrent,
        };
      }
      throw new Error(
        'Cloudflare container is not running and has no saved snapshot.'
      );
    }

    this.appendLog('Snapshotting container ' + externalId + ' before pause…');
    const snapName = ('ak-' + externalId.slice(0, 24) + '-' + Date.now()).slice(
      0,
      60
    );
    const snap = await c.snapshotContainer({ name: snapName });
    const nextSnap: StoredSnapshot = {
      id: snap.id,
      size: typeof snap.size === 'number' ? snap.size : 0,
      ...(snap.name ? { name: snap.name } : {}),
      savedAt: Date.now(),
    };

    // Prepend newest snapshot to the ancestor chain (newest/child first, capped
    // at 64 entries) BEFORE destroying the container so a failed snapshot never
    // corrupts prior state and purgeDisk() can delete the entire parent/child chain.
    const nextChain = [
      nextSnap,
      ...chain.filter((s) => s.id !== nextSnap.id),
    ].slice(0, 64);
    await this.ctx.storage.put('snapshotChain', nextChain);
    await this.ctx.storage.delete('snapshotUnrestorable');

    this.appendLog(
      'Snapshot ' +
        nextSnap.id +
        ' saved (' +
        nextSnap.size +
        ' bytes); stopping container to $0 compute.'
    );
    await c.destroy().catch(() => {});

    const registry = this.env.REGISTRY.get(
      this.env.REGISTRY.idFromName('singleton')
    );
    await registry.markSleeping(externalId);
    return {
      externalId,
      state: 'sleeping',
      snapshot: nextSnap,
    };
  }

  async inspectContainer(): Promise<{
    state: 'running' | 'sleeping' | 'exited';
    snapshot?: StoredSnapshot;
    message?: string;
  }> {
    const c = this.ctx.container;
    const chain = await this.loadSnapshotChain();
    const snap = chain[0] ?? null;
    if (c?.running) {
      return { state: 'running', ...(snap ? { snapshot: snap } : {}) };
    }
    const unrestorable = await this.ctx.storage.get<boolean>(
      'snapshotUnrestorable'
    );
    if (unrestorable) {
      return {
        state: 'exited',
        message: 'Saved Cloudflare snapshot is no longer restorable.',
      };
    }
    if (snap) {
      return { state: 'sleeping', snapshot: snap };
    }
    return { state: 'exited' };
  }

  async destroyContainer(
    externalId: string,
    preserveSnapshot = false
  ): Promise<void> {
    this.appendLog(
      'Destroying container ' +
        externalId +
        (preserveSnapshot ? ' (preserving managed snapshot)' : '')
    );
    const c = this.ctx.container;
    if (c?.running) {
      await c.destroy().catch(() => {});
    }
    const registry = this.env.REGISTRY.get(
      this.env.REGISTRY.idFromName('singleton')
    );
    if (preserveSnapshot) {
      const chain = await this.loadSnapshotChain();
      const unrestorable = await this.ctx.storage.get<boolean>(
        'snapshotUnrestorable'
      );
      if (chain.length > 0 && !unrestorable) {
        await registry.markSleeping(externalId);
      } else {
        await registry.markStopped(externalId);
      }
      return;
    }
    await this.ctx.storage.delete('snapshotChain');
    await this.ctx.storage.delete('currentSnapshot');
    await this.ctx.storage.delete('previousSnapshot');
    await this.ctx.storage.delete('snapshotUnrestorable');
    await this.ctx.storage.delete('inactivityTimeoutMs');
    await registry.unregisterInstance(externalId);
  }

  async purgeDisk(
    externalId: string
  ): Promise<{ ok: true; deletedSnapshotIds: string[] }> {
    this.appendLog('Purging managed disk & snapshots for ' + externalId);
    const c = this.ctx.container;
    if (c?.running) {
      await c.destroy().catch(() => {});
    }
    const chain = await this.loadSnapshotChain();
    // Chain is already ordered newest (child) -> oldest (parent) so Cloudflare
    // snapshot deletion succeeds cleanly without SNAPSHOT_HAS_CHILDREN 409s.
    const deletedSnapshotIds = chain.map((s) => s.id);
    await this.ctx.storage.delete('snapshotChain');
    await this.ctx.storage.delete('currentSnapshot');
    await this.ctx.storage.delete('previousSnapshot');
    await this.ctx.storage.delete('snapshotUnrestorable');
    await this.ctx.storage.delete('inactivityTimeoutMs');
    const registry = this.env.REGISTRY.get(
      this.env.REGISTRY.idFromName('singleton')
    );
    await registry.unregisterInstance(externalId);
    return { ok: true, deletedSnapshotIds };
  }

  async getLogs(tail = 200): Promise<string> {
    const lines = this.logLines.slice(-Math.max(1, Math.min(MAX_LOG_LINES, tail)));
    lines.push('(Container stdout/stderr streams to Cloudflare Workers Observability.)');
    return lines.join('\\n');
  }

  /** Streaming HTTP & WebSocket passthrough to \`agent-kit worker\` (:4780). */
  async fetch(request: Request): Promise<Response> {
    const c = this.ctx.container;
    if (!c || !c.running) {
      return new Response(
        JSON.stringify({ error: 'Cloudflare container is not running' }),
        { status: 503, headers: { 'content-type': 'application/json' } }
      );
    }

    const incoming = new URL(request.url);
    const strippedPath =
      incoming.pathname.replace(/^\\/instances\\/[^/]+\\/proxy/, '') || '/';
    const targetUrl = new URL(strippedPath + incoming.search, 'http://container');
    const forwarded = new Request(targetUrl.toString(), request);
    // Strip all Worker admin headers before forwarding; keep X-Agent-Kit-Worker-Token intact.
    forwarded.headers.delete('authorization');
    forwarded.headers.delete(PROXY_ADMIN_TOKEN_HEADER);
    forwarded.headers.delete('host');

    return c.getTcpPort(WORKER_PORT).fetch(forwarded);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const isAdminPath = path.startsWith('/admin/');
    if (!checkAdminAuth(request, env, isAdminPath)) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    }

    const registry = env.REGISTRY.get(env.REGISTRY.idFromName('singleton'));

    if (request.method === 'GET' && path === '/admin/health') {
      return Response.json({
        ok: true,
        driver: 'cloudflare',
        version: '2',
        managed: true,
      });
    }

    // Pool egress config & audit endpoints (matches controller.ts /admin/audit contract)
    const poolMatch = /^\\/admin\\/pools\\/([^/]+)(?:\\/(?:admin\\/)?(audit|health))?$/.exec(path);
    if (poolMatch) {
      const poolId = decodeURIComponent(poolMatch[1]!);
      const sub = poolMatch[2];
      if (sub === 'health' && request.method === 'GET') {
        return Response.json({ ok: true, poolId });
      }
      if (sub === 'audit' && request.method === 'GET') {
        const since = Number(url.searchParams.get('since') ?? 0) || 0;
        const limit = Number(url.searchParams.get('limit') ?? 200) || 200;
        const entries = await registry.getAudit(poolId, since, limit);
        return Response.json({ entries });
      }
      if (!sub && request.method === 'PUT') {
        await registry.setPool({ poolId });
        return Response.json({ ok: true, poolId });
      }
      if (!sub && request.method === 'DELETE') {
        await registry.removePool(poolId);
        return Response.json({ ok: true });
      }
    }

    if (request.method === 'GET' && path === '/admin/instances') {
      const poolId = url.searchParams.get('pool') ?? undefined;
      const instances = await registry.listInstances(poolId);
      return Response.json({ instances });
    }

    // Per-instance lifecycle + streaming HTTP/WS proxy
    const instMatch = /^\\/instances\\/([^/]+)\\/(start|sleep|wake|disk|inspect|destroy|logs|proxy(?:\\/.*)?)$/.exec(
      path
    );
    if (instMatch) {
      const externalId = decodeURIComponent(instMatch[1]!);
      const action = instMatch[2]!;
      const guest = env.GUEST.get(env.GUEST.idFromName(externalId));

      try {
        if (action === 'start' && request.method === 'POST') {
          const payload = (await request.json()) as StartGuestPayload;
          const res = await guest.startContainer(externalId, payload);
          return Response.json(res);
        }
        if (action === 'sleep' && request.method === 'POST') {
          const res = await guest.sleepContainer(externalId);
          return Response.json(res);
        }
        if (action === 'wake' && request.method === 'POST') {
          const payload = (await request.json()) as StartGuestPayload;
          const res = await guest.wakeContainer(externalId, payload);
          return Response.json(res);
        }
        if (action === 'disk' && request.method === 'DELETE') {
          const res = await guest.purgeDisk(externalId);
          return Response.json(res);
        }
        if (action === 'inspect' && request.method === 'GET') {
          const res = await guest.inspectContainer();
          return Response.json(res);
        }
        if (action === 'destroy' && request.method === 'DELETE') {
          const preserve = url.searchParams.get('preserveSnapshot') === '1';
          await guest.destroyContainer(externalId, preserve);
          return Response.json({ ok: true });
        }
        if (action === 'logs' && request.method === 'GET') {
          const tail = Number(url.searchParams.get('tail') ?? 200) || 200;
          const logs = await guest.getLogs(tail);
          return Response.json({ logs });
        }
        if (action === 'proxy' || action.startsWith('proxy/')) {
          return guest.fetch(request);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const status = message.startsWith('SNAPSHOT_UNRESTORABLE:') ? 410 : 502;
        return Response.json({ error: message }, { status });
      }
    }

    return Response.json({ error: 'Not found' }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
`;
}
