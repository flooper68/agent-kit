import { createHash } from 'node:crypto';
import type {
  DriverCapabilities,
  ElasticDriverInfo,
  ElasticKind,
  ElasticLimits,
  ProxyPoolConfig,
  TierInfo,
} from '@agent-kit/protocol';

// Generic backend-agnostic driver interface shared across Scalable (Docker, K8s,
// Cloudflare) and Managed (persistent Docker/K8s, Cloudflare Sandbox, VMs) machines.

export interface DriverTlsOptions {
  ca?: string;
  cert?: string;
  key?: string;
  rejectUnauthorized?: boolean;
}

export interface DriverBuildRequest {
  /** Custom Dockerfile contents; when omitted, builds the bundled Dockerfile.worker. */
  dockerfile?: string;
  /** Absolute path to the repo root or pre-built service bundle (`agent-kit.js`). */
  serviceBundlePath?: string;
  /** Optional explicit tag; defaults to a content-addressed `agent-kit-worker:<hash>`. */
  imageTag?: string;
  /** Driver-specific config (e.g. K8s context for `k3d image import`). */
  driverConfig?: Record<string, unknown>;
}

export interface DriverPoolProxyRequest {
  poolId: string;
  image: string;
  adminToken: string;
  config: ProxyPoolConfig;
  driverConfig?: Record<string, unknown>;
}

export interface DriverPoolProxyHandle {
  poolId: string;
  proxyExternalId: string;
  /** Controller-reachable admin URL (`http://127.0.0.1:<port>` or K8s Pod Proxy). */
  adminUrl: string;
  adminToken: string;
  /** Extra HTTP headers required to reach `adminUrl` (e.g. K8s bearer token). */
  adminHeaders?: Record<string, string>;
  /** Optional TLS options for talking to self-signed / mTLS K8s API servers. */
  tls?: DriverTlsOptions;
  /** Proxy URL that worker containers use for `HTTP_PROXY` / `HTTPS_PROXY`. */
  workerProxyUrl: string;
  /** Internal network / namespace identifier for attaching worker instances. */
  networkId?: string;
  /** PEM-encoded root CA certificate mounted into worker containers. */
  caCertPem: string;
}

export interface DriverCreateRequest {
  poolId: string;
  instanceId: string;
  image: string;
  workerToken: string;
  limits: ElasticLimits;
  /** Plain + dummy placeholder env vars exposed inside the container. NEVER real secrets. */
  env: Record<string, string>;
  /** Pool proxy handle when DAM credential injection or network isolation is active. */
  poolProxy?: DriverPoolProxyHandle;
  /** Human-readable name exposed inside the worker. */
  machineName?: string;
  /** Elastic machine kind (`scalable` ephemeral vs `managed` persistent pause/resume). */
  kind?: ElasticKind;
  /** Optional persistent disk/volume name (used by Managed Machines). */
  persistentDiskId?: string;
  driverConfig?: Record<string, unknown>;
}

export interface DriverWakeOptions {
  /** Current pool proxy handle (needed when Docker proxy was recreated across restarts). */
  poolProxy?: DriverPoolProxyHandle;
  driverConfig?: Record<string, unknown>;
  /** Fresh startup context for snapshot-backed managed drivers (e.g. Cloudflare). */
  poolId?: string;
  instanceId?: string;
  workerToken?: string;
  /** Plain + dummy placeholder env vars exposed inside the woken container. NEVER real secrets. */
  env?: Record<string, string>;
  limits?: ElasticLimits;
  machineName?: string;
}

export interface DriverInstanceHandle {
  externalId: string;
  /** Controller-reachable base URL for worker HTTP control/poll routes. */
  workerUrl: string;
  /** Extra headers required on every HTTP call to `workerUrl` (excluding worker token). */
  workerHeaders?: Record<string, string>;
  /** Controller-reachable WebSocket base URL for `/ws` (terminals & port forwards). */
  wsUrl: string;
  /** Extra headers required on WebSocket upgrade to `wsUrl`. */
  wsHeaders?: Record<string, string>;
  /** Optional TLS options when talking to self-signed K8s API servers. */
  tls?: DriverTlsOptions;
}

export interface DriverInspectResult {
  state: 'creating' | 'running' | 'sleeping' | 'exited' | 'oom' | 'missing';
  exitCode?: number;
  oomKilled?: boolean;
  cpuPercent?: number;
  memoryMb?: number;
  message?: string;
}

export interface DriverListedInstance {
  externalId: string;
  poolId: string;
  instanceId: string;
  role: 'worker' | 'proxy';
  running: boolean;
}

export interface ElasticDriver {
  readonly id: string;
  readonly name: string;
  readonly capabilities: DriverCapabilities;
  readonly tiers?: TierInfo[];

  probe(driverConfig?: Record<string, unknown>): Promise<ElasticDriverInfo>;

  buildImage?(
    req: DriverBuildRequest,
    onLog: (line: string) => void
  ): Promise<{ imageTag: string; workerUrl?: string }>;

  ensurePoolProxy(req: DriverPoolProxyRequest): Promise<DriverPoolProxyHandle>;

  removePoolProxy(
    poolId: string,
    driverConfig?: Record<string, unknown>
  ): Promise<void>;

  create(req: DriverCreateRequest): Promise<DriverInstanceHandle>;

  destroy(
    externalId: string,
    driverConfig?: Record<string, unknown>
  ): Promise<void>;

  inspect(
    externalId: string,
    driverConfig?: Record<string, unknown>
  ): Promise<DriverInspectResult>;

  list(
    poolId?: string,
    driverConfig?: Record<string, unknown>
  ): Promise<DriverListedInstance[]>;

  logs(
    externalId: string,
    tail?: number,
    driverConfig?: Record<string, unknown>
  ): Promise<string>;

  // Optional Managed Machine lifecycle hooks (v3/v4).
  sleep?(
    externalId: string,
    driverConfig?: Record<string, unknown>
  ): Promise<void>;
  wake?(
    externalId: string,
    opts?: DriverWakeOptions
  ): Promise<DriverInstanceHandle>;
  deleteDisk?(
    diskId: string,
    driverConfig?: Record<string, unknown>
  ): Promise<void>;
}

const SAFE_ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE_K8S_NAME = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
// eslint-disable-next-line no-control-regex
const CONTROL_OR_SPACE = /[\s\x00-\x1f\x7f]/;

/** Rejects CLI flag injection (`-` prefix) and whitespace/control characters. */
export function assertSafeTokenArg(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('-') || CONTROL_OR_SPACE.test(trimmed)) {
    throw new Error(`Invalid ${label}: "${value}"`);
  }
  return trimmed;
}

/** Validates a DNS-1123 Kubernetes resource or namespace name. */
export function assertSafeK8sName(value: string, label: string): string {
  if (!SAFE_K8S_NAME.test(value)) {
    throw new Error(`Invalid Kubernetes ${label}: "${value}"`);
  }
  return value;
}

/**
 * Sanitizes an id into a DNS/Docker/K8s-safe lowercase label (`[a-z0-9-]`),
 * appending a deterministic hash suffix whenever rewritten or truncated so
 * distinct IDs never collide.
 */
export function sanitizeName(raw: string, maxLen = 40): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (clean && clean === raw && clean.length <= maxLen) return clean;
  const suffix = createHash('sha256').update(raw).digest('hex').slice(0, 6);
  const headMax = Math.max(1, maxLen - suffix.length - 1);
  const head = (clean || 'x').slice(0, headMax).replace(/-+$/g, '') || 'x';
  return `${head}-${suffix}`;
}

export const WORKER_CA_PATH = '/etc/agent-kit/ca.crt';

/**
 * Validates guest env keys and merges mandatory worker runtime vars, proxy vars,
 * CA bundle paths, and `NO_PROXY` without allowing user env keys to shadow them.
 */
export function buildWorkerContainerEnv(
  req: DriverCreateRequest
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.env)) {
    if (!SAFE_ENV_KEY.test(k)) {
      throw new Error(`Invalid environment variable name: "${k}"`);
    }
    if (typeof v !== 'string') continue;
    env[k] = v;
  }

  // Protected runtime variables always override any user-supplied values.
  const protectedVars: Record<string, string> = {
    AGENT_KIT_WORKER_TOKEN: req.workerToken,
    AGENT_KIT_MACHINE: req.machineName ?? req.poolId,
    NO_PROXY: '127.0.0.1,localhost,::1',
    no_proxy: '127.0.0.1,localhost,::1',
  };
  if (req.poolProxy) {
    protectedVars.HTTP_PROXY = req.poolProxy.workerProxyUrl;
    protectedVars.HTTPS_PROXY = req.poolProxy.workerProxyUrl;
    protectedVars.http_proxy = req.poolProxy.workerProxyUrl;
    protectedVars.https_proxy = req.poolProxy.workerProxyUrl;
    protectedVars.NODE_EXTRA_CA_CERTS = WORKER_CA_PATH;
    protectedVars.SSL_CERT_FILE = WORKER_CA_PATH;
    protectedVars.GIT_SSL_CAINFO = WORKER_CA_PATH;
    protectedVars.CURL_CA_BUNDLE = WORKER_CA_PATH;
  }
  for (const [k, v] of Object.entries(protectedVars)) {
    delete env[k];
    env[k] = v;
  }
  return env;
}
