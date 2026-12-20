import { execFile, spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type {
  DriverCapabilities,
  ElasticDriverInfo,
  ProxyPoolConfig,
} from '@agent-kit/protocol';
import {
  sanitizeName,
  type DriverBuildRequest,
  type DriverCreateRequest,
  type DriverInspectResult,
  type DriverInstanceHandle,
  type DriverListedInstance,
  type DriverPoolProxyHandle,
  type DriverPoolProxyRequest,
  type DriverWakeOptions,
  type ElasticDriver,
} from '../driver.ts';
import {
  assertSafeWorkerName,
  clampCloudflareInactivityMs,
  CLOUDFLARE_TIERS,
  DEFAULT_CLOUDFLARE_INSTANCE_TYPE,
  DEFAULT_CLOUDFLARE_WORKER_NAME,
  MAX_CLOUDFLARE_INACTIVITY_MS,
  normalizeCloudflareInstanceType,
  renderCloudflareWorkerSource,
  renderCloudflareWranglerConfig,
} from './cloudflare-worker-template.ts';

const execFileAsync = promisify(execFile);

const SAFE_ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface WranglerRunOptions {
  cwd: string;
  env: Record<string, string | undefined>;
  stdin?: string;
  onLog?: (line: string) => void;
  timeoutMs?: number;
}

export type WranglerRunner = (
  args: string[],
  opts: WranglerRunOptions
) => Promise<{ stdout: string; stderr: string; exitCode: number }>;

export interface CloudflareDriverOptions {
  /** Path to bundled `Dockerfile.worker` when no custom Dockerfile is provided. */
  defaultDockerfilePath?: string;
  /** Path to built `apps/service/dist/agent-kit.js` (or repo root). */
  defaultServiceBundlePath?: string;
  /** Injectable fetch for unit tests. */
  fetchFn?: typeof fetch;
  /** Injectable Wrangler CLI runner for unit tests. */
  runWrangler?: WranglerRunner;
}

export interface ParsedCloudflareConfig {
  workerUrl?: string;
  workerName: string;
  accountId?: string;
  instanceType: string;
  maxInstances?: number;
  adminToken?: string;
  apiToken?: string;
}

const CLOUDFLARE_CAPABILITIES: DriverCapabilities = {
  kinds: ['scalable', 'managed'],
  environmentKind: 'dockerfile',
  buildLocalImage: true,
  sleep: true,
  hibernate: false,
  persistentDisk: true,
  browseFolders: true,
  adoptExisting: false,
  networkPolicy: true,
  proxyInjection: true,
  gpu: false,
  websocket: true,
  wakeTimeoutSec: 120,
};

/**
 * Computes Cloudflare's container inactivity timeout for a Managed Machine:
 * uses the full 6-hour platform max whenever Keep awake is enabled, auto-pause
 * is disabled (`idleSleepSec <= 0`), or idleSleepSec approaches the 6h cap
 * (controller keepalive pings keep it alive until explicit snapshot sleep).
 */
export function managedCloudflareInactivityMs(limits?: {
  keepAwake?: boolean;
  idleSleepSec?: number;
}): number {
  const idleSec = limits?.idleSleepSec ?? 900;
  if (limits?.keepAwake || idleSec <= 0 || idleSec >= 345 * 60) {
    return MAX_CLOUDFLARE_INACTIVITY_MS;
  }
  return clampCloudflareInactivityMs(idleSec * 1000 + 15 * 60 * 1000);
}

/** Deterministic pinned Durable Object externalId for a Cloudflare Managed Machine. */
export function cloudflareManagedExternalId(diskId: string): string {
  return `cf-managed-${sanitizeName(diskId, 32)}`;
}

function normalizeWorkerUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Cloudflare workerUrl: "${trimmed}"`);
  }
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new Error(
      `Cloudflare workerUrl must use https:// (got "${parsed.protocol}").`
    );
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

export function parseCloudflareConfig(
  raw?: Record<string, unknown>
): ParsedCloudflareConfig {
  const cfg = raw ?? {};
  const workerUrl = normalizeWorkerUrl(cfg.workerUrl);
  const rawName =
    typeof cfg.workerName === 'string' && cfg.workerName.trim()
      ? cfg.workerName.trim()
      : DEFAULT_CLOUDFLARE_WORKER_NAME;
  const workerName = assertSafeWorkerName(rawName);
  const accountId =
    typeof cfg.accountId === 'string' && cfg.accountId.trim()
      ? cfg.accountId.trim()
      : undefined;
  const instanceType = normalizeCloudflareInstanceType(
    cfg.instanceType ?? DEFAULT_CLOUDFLARE_INSTANCE_TYPE
  );
  const maxInstances =
    typeof cfg.maxInstances === 'number' && cfg.maxInstances > 0
      ? Math.floor(cfg.maxInstances)
      : undefined;
  const adminToken =
    typeof cfg._adminToken === 'string' && cfg._adminToken.trim()
      ? cfg._adminToken.trim()
      : undefined;
  const apiToken =
    typeof cfg._apiToken === 'string' && cfg._apiToken.trim()
      ? cfg._apiToken.trim()
      : undefined;

  return {
    workerUrl,
    workerName,
    accountId,
    instanceType,
    maxInstances,
    adminToken,
    apiToken,
  };
}

function toWsBase(httpBase: string): string {
  if (httpBase.startsWith('https://')) {
    return `wss://${httpBase.slice('https://'.length)}`;
  }
  if (httpBase.startsWith('http://')) {
    return `ws://${httpBase.slice('http://'.length)}`;
  }
  return httpBase;
}

function redactSecrets(text: string, secrets: (string | undefined)[]): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 4) {
      out = out.split(s).join('•••');
    }
  }
  return out;
}

function resolveBundleFile(rawPath?: string): string | null {
  if (!rawPath || !existsSync(rawPath)) return null;
  const st = statSync(rawPath);
  if (st.isFile()) return rawPath;
  if (st.isDirectory()) {
    const candidate = join(rawPath, 'apps', 'service', 'dist', 'agent-kit.js');
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

async function findWranglerCommand(): Promise<{
  cmd: string;
  prefix: string[];
}> {
  for (const candidate of [
    { cmd: 'wrangler', prefix: [] as string[], check: ['--version'] },
    { cmd: 'bunx', prefix: ['wrangler'], check: ['--version'] },
    { cmd: 'npx', prefix: ['--yes', 'wrangler'], check: ['--version'] },
  ]) {
    try {
      await execFileAsync(candidate.cmd, candidate.check, { timeout: 5_000 });
      return { cmd: candidate.cmd, prefix: candidate.prefix };
    } catch {
      // try next CLI runner
    }
  }
  return { cmd: 'npx', prefix: ['--yes', 'wrangler'] };
}

const defaultRunWrangler: WranglerRunner = async (args, opts) => {
  const { cmd, prefix } = await findWranglerCommand();
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, [...prefix, ...args], {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let outBuf = '';
    let errBuf = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      rejectPromise(
        new Error(
          `wrangler ${args[0] ?? ''} timed out after ${Math.round((opts.timeoutMs ?? 300_000) / 1000)}s.`
        )
      );
    }, opts.timeoutMs ?? 300_000);

    const emitBuffered = (chunk: Buffer, target: 'out' | 'err') => {
      const str = chunk.toString('utf8');
      if (target === 'out') {
        stdout += str;
        outBuf += str;
        const lines = outBuf.split(/\r?\n/);
        outBuf = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed && opts.onLog) opts.onLog(trimmed);
        }
      } else {
        stderr += str;
        errBuf += str;
        const lines = errBuf.split(/\r?\n/);
        errBuf = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed && opts.onLog) opts.onLog(trimmed);
        }
      }
    };

    const flushBuffers = () => {
      if (outBuf.trim() && opts.onLog) opts.onLog(outBuf.trim());
      if (errBuf.trim() && opts.onLog) opts.onLog(errBuf.trim());
      outBuf = '';
      errBuf = '';
    };

    child.stdout.on('data', (c: Buffer) => emitBuffered(c, 'out'));
    child.stderr.on('data', (c: Buffer) => emitBuffered(c, 'err'));
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      flushBuffers();
      resolvePromise({ stdout, stderr, exitCode: code ?? 1 });
    });

    if (opts.stdin !== undefined) {
      child.stdin.write(opts.stdin);
    }
    child.stdin.end();
  });
};

function buildCloudflareContainerEnv(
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
  const protectedVars: Record<string, string> = {
    AGENT_KIT_WORKER_TOKEN: req.workerToken,
    AGENT_KIT_MACHINE: req.machineName ?? req.poolId,
    NO_PROXY: '127.0.0.1,localhost,::1',
    no_proxy: '127.0.0.1,localhost,::1',
  };
  for (const [k, v] of Object.entries(protectedVars)) {
    delete env[k];
    env[k] = v;
  }
  return env;
}

/**
 * Creates an isolated DOCKER_CONFIG directory outside the Docker build context
 * so `wrangler deploy`'s `docker login registry.cloudflare.com` avoids macOS
 * Keychain / WSL credential-helper locks without leaking credentials into any
 * Docker build context tar, while preserving CLI plugins (`buildx`) & contexts.
 */
export function prepareIsolatedDockerConfig(sourceDockerDir?: string): string {
  const dockerConfigDir = mkdtempSync(join(tmpdir(), 'ak-cf-docker-'));
  const sourceDir =
    sourceDockerDir ??
    (process.env.DOCKER_CONFIG?.trim() || join(homedir(), '.docker'));
  const sanitized: Record<string, unknown> = {
    credHelpers: {
      'registry.cloudflare.com': '',
    },
  };
  if (existsSync(sourceDir)) {
    for (const entry of ['cli-plugins', 'contexts', 'buildx', 'run']) {
      const src = join(sourceDir, entry);
      if (existsSync(src)) {
        try {
          symlinkSync(src, join(dockerConfigDir, entry));
        } catch {
          // ignore if symlinking is unsupported
        }
      }
    }
    const srcConfigPath = join(sourceDir, 'config.json');
    if (existsSync(srcConfigPath)) {
      try {
        const parsed = JSON.parse(readFileSync(srcConfigPath, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const key of [
            'currentContext',
            'cliPluginsExtraDirs',
            'plugins',
            'features',
          ]) {
            if (key in parsed) {
              sanitized[key] = (parsed as Record<string, unknown>)[key];
            }
          }
        }
      } catch {
        // fall back to minimal config
      }
    }
  }
  writeFileSync(
    join(dockerConfigDir, 'config.json'),
    `${JSON.stringify(sanitized, null, 2)}\n`,
    { mode: 0o600 }
  );
  return dockerConfigDir;
}

function extractDeployedWorkerUrl(output: string): string | undefined {
  const m = /https:\/\/[a-z0-9][a-z0-9.-]*\.workers\.dev\b/i.exec(output);
  return m ? m[0].replace(/\/+$/, '') : undefined;
}

function extractVersionId(output: string): string | undefined {
  const m = /Current Version ID:\s*([a-f0-9-]{8,64})/i.exec(output);
  return m ? m[1] : undefined;
}

export function createCloudflareDriver(
  options: CloudflareDriverOptions = {}
): ElasticDriver {
  const fetchFn = options.fetchFn ?? fetch;
  const runWrangler = options.runWrangler ?? defaultRunWrangler;
  // In-memory cache of pool egress configs (including secrets) so `create()`
  // passes them straight to ElasticGuest DO memory even if ElasticRegistry evicted.
  const poolConfigs = new Map<string, ProxyPoolConfig>();

  const requireEndpoint = (raw?: Record<string, unknown>) => {
    const cfg = parseCloudflareConfig(raw);
    if (!cfg.workerUrl) {
      throw new Error(
        'Cloudflare workerUrl is not configured. Deploy the Cloudflare Worker first or enter its URL in Settings → Machines.'
      );
    }
    if (!cfg.adminToken) {
      throw new Error(
        'Cloudflare Worker admin token is missing. Save an admin token or deploy the Worker in Settings → Machines.'
      );
    }
    return cfg as ParsedCloudflareConfig & {
      workerUrl: string;
      adminToken: string;
    };
  };

  const workerFetch = async (
    cfg: { workerUrl: string; adminToken: string },
    path: string,
    init: RequestInit = {},
    timeoutMs = 30_000
  ): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchFn(`${cfg.workerUrl}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${cfg.adminToken}`,
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...(init.headers as Record<string, string> | undefined),
        },
        signal: controller.signal,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        redactSecrets(`Cloudflare Worker request failed (${path}): ${msg}`, [
          cfg.adminToken,
        ])
      );
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    id: 'cloudflare',
    name: 'Cloudflare Containers',
    capabilities: CLOUDFLARE_CAPABILITIES,
    tiers: CLOUDFLARE_TIERS,

    async probe(
      driverConfig?: Record<string, unknown>
    ): Promise<ElasticDriverInfo> {
      try {
        const cfg = parseCloudflareConfig(driverConfig);
        if (cfg.workerUrl && cfg.adminToken) {
          const res = await workerFetch(
            { workerUrl: cfg.workerUrl, adminToken: cfg.adminToken },
            '/admin/health',
            { method: 'GET' },
            10_000
          );
          if (!res.ok) {
            const txt = await res.text().catch(() => '');
            return {
              id: 'cloudflare',
              name: 'Cloudflare Containers',
              ok: false,
              error: `Cloudflare Worker health check failed (HTTP ${res.status}${txt ? `: ${txt.slice(0, 120)}` : ''}).`,
              capabilities: CLOUDFLARE_CAPABILITIES,
              tiers: CLOUDFLARE_TIERS,
            };
          }
          return {
            id: 'cloudflare',
            name: 'Cloudflare Containers',
            ok: true,
            capabilities: CLOUDFLARE_CAPABILITIES,
            tiers: CLOUDFLARE_TIERS,
          };
        }

        // Global probeAll(): Cloudflare driver is always available to configure
        // (remote SaaS backend — requires Worker URL or API token at deploy time).
        // Check if docker/wrangler is present purely as informational readiness.
        let cliAvailable = false;
        if (options.runWrangler) {
          cliAvailable = true;
        } else {
          for (const bin of ['wrangler', 'bunx', 'npx']) {
            try {
              await execFileAsync(bin, ['--version'], { timeout: 5_000 });
              cliAvailable = true;
              break;
            } catch {
              // continue checking
            }
          }
        }
        return {
          id: 'cloudflare',
          name: 'Cloudflare Containers',
          ok: true,
          ...(cliAvailable
            ? {}
            : {
                error:
                  'Enter an existing Cloudflare Worker URL & admin token (install Wrangler, Bun, or Node/npx for one-click deploy).',
              }),
          capabilities: CLOUDFLARE_CAPABILITIES,
          tiers: CLOUDFLARE_TIERS,
        };
      } catch (err) {
        return {
          id: 'cloudflare',
          name: 'Cloudflare Containers',
          ok: false,
          error: (err as Error).message,
          capabilities: CLOUDFLARE_CAPABILITIES,
          tiers: CLOUDFLARE_TIERS,
        };
      }
    },

    async buildImage(
      req: DriverBuildRequest,
      onLog: (line: string) => void
    ): Promise<{ imageTag: string; workerUrl?: string }> {
      const cfg = parseCloudflareConfig(req.driverConfig);
      if (!cfg.adminToken) {
        throw new Error(
          'Cloudflare Worker admin token is missing. Save or regenerate an admin token before deploying.'
        );
      }

      const bundleFile =
        resolveBundleFile(req.serviceBundlePath) ??
        resolveBundleFile(options.defaultServiceBundlePath);
      if (!bundleFile) {
        throw new Error(
          'Could not locate built apps/service/dist/agent-kit.js bundle. Run `bun run --cwd apps/service build` first.'
        );
      }

      let dockerfileText = req.dockerfile?.trim();
      if (!dockerfileText) {
        const defaultDf =
          options.defaultDockerfilePath ??
          resolve(dirname(bundleFile), '..', 'Dockerfile.worker');
        if (!existsSync(defaultDf)) {
          throw new Error(
            `Default worker Dockerfile not found at ${defaultDf}.`
          );
        }
        dockerfileText = readFileSync(defaultDf, 'utf8');
      }

      const stageDir = mkdtempSync(join(tmpdir(), 'ak-cf-deploy-'));
      const dockerConfigDir = prepareIsolatedDockerConfig();
      try {
        mkdirSync(join(stageDir, 'src'), { recursive: true });
        mkdirSync(join(stageDir, 'apps', 'service', 'dist'), {
          recursive: true,
        });
        copyFileSync(
          bundleFile,
          join(stageDir, 'apps', 'service', 'dist', 'agent-kit.js')
        );
        writeFileSync(join(stageDir, 'Dockerfile'), `${dockerfileText}\n`);
        writeFileSync(
          join(stageDir, '.dockerignore'),
          ['src', 'wrangler.jsonc', '.docker', '.wrangler', ''].join('\n')
        );
        writeFileSync(
          join(stageDir, 'wrangler.jsonc'),
          renderCloudflareWranglerConfig({
            workerName: cfg.workerName,
          })
        );
        writeFileSync(
          join(stageDir, 'src', 'index.ts'),
          renderCloudflareWorkerSource()
        );

        const wranglerEnv: Record<string, string | undefined> = {
          ...process.env,
          DOCKER_CONFIG: dockerConfigDir,
          ...(cfg.apiToken
            ? { CLOUDFLARE_API_TOKEN: cfg.apiToken, CI: 'true' }
            : {}),
          ...(cfg.accountId ? { CLOUDFLARE_ACCOUNT_ID: cfg.accountId } : {}),
          WRANGLER_HIDE_BANNER: 'true',
        };
        const safeLog = (line: string) =>
          onLog(redactSecrets(line, [cfg.apiToken, cfg.adminToken]));

        safeLog(
          `Deploying Cloudflare Worker "${cfg.workerName}" (tier: ${cfg.instanceType})…`
        );
        const deployRes = await runWrangler(['deploy'], {
          cwd: stageDir,
          env: wranglerEnv,
          onLog: safeLog,
          timeoutMs: 600_000,
        });
        if (deployRes.exitCode !== 0) {
          throw new Error(
            redactSecrets(
              `wrangler deploy failed (exit ${deployRes.exitCode}): ${(deployRes.stderr || deployRes.stdout).slice(-400)}`,
              [cfg.apiToken, cfg.adminToken]
            )
          );
        }

        const combined = `${deployRes.stdout}\n${deployRes.stderr}`;
        const deployedUrl = extractDeployedWorkerUrl(combined) ?? cfg.workerUrl;
        const versionId = extractVersionId(combined);

        safeLog('Syncing ADMIN_TOKEN secret on deployed Worker…');
        const secretRes = await runWrangler(['secret', 'put', 'ADMIN_TOKEN'], {
          cwd: stageDir,
          env: wranglerEnv,
          stdin: `${cfg.adminToken}\n`,
          onLog: safeLog,
          timeoutMs: 60_000,
        });
        if (secretRes.exitCode !== 0) {
          throw new Error(
            redactSecrets(
              `wrangler secret put ADMIN_TOKEN failed (exit ${secretRes.exitCode}): ${(secretRes.stderr || secretRes.stdout).slice(-300)}`,
              [cfg.apiToken, cfg.adminToken]
            )
          );
        }

        const tag = versionId
          ? `cloudflare:${cfg.workerName}@${versionId.slice(0, 8)}`
          : `cloudflare:${cfg.workerName}`;
        safeLog(
          `Cloudflare Worker deployed: ${tag}${deployedUrl ? ` (${deployedUrl})` : ''}`
        );
        return {
          imageTag: tag,
          ...(deployedUrl ? { workerUrl: deployedUrl } : {}),
        };
      } finally {
        rmSync(stageDir, { recursive: true, force: true });
        rmSync(dockerConfigDir, { recursive: true, force: true });
      }
    },

    async ensurePoolProxy(
      req: DriverPoolProxyRequest
    ): Promise<DriverPoolProxyHandle> {
      const cfg = requireEndpoint(req.driverConfig);
      poolConfigs.set(req.poolId, req.config);

      // Register pool existence on ElasticRegistry without transmitting secrets;
      // secrets are delivered directly to per-instance ElasticGuest DO RAM at create().
      const res = await workerFetch(
        cfg,
        `/admin/pools/${encodeURIComponent(req.poolId)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            poolId: req.poolId,
          }),
        }
      );
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(
          `Failed to configure Cloudflare egress pool (HTTP ${res.status}): ${txt.slice(0, 200)}`
        );
      }

      const poolAdminUrl = `${cfg.workerUrl}/admin/pools/${encodeURIComponent(req.poolId)}`;
      return {
        poolId: req.poolId,
        proxyExternalId: `cf-pool-${sanitizeName(req.poolId, 32)}`,
        adminUrl: poolAdminUrl,
        adminToken: cfg.adminToken,
        adminHeaders: { Authorization: `Bearer ${cfg.adminToken}` },
        workerProxyUrl: '',
        caCertPem: '',
      };
    },

    async removePoolProxy(
      poolId: string,
      driverConfig?: Record<string, unknown>
    ): Promise<void> {
      poolConfigs.delete(poolId);
      const cfg = parseCloudflareConfig(driverConfig);
      if (!cfg.workerUrl || !cfg.adminToken) return;
      await workerFetch(
        { workerUrl: cfg.workerUrl, adminToken: cfg.adminToken },
        `/admin/pools/${encodeURIComponent(poolId)}`,
        { method: 'DELETE' }
      ).catch(() => {});
    },

    async create(req: DriverCreateRequest): Promise<DriverInstanceHandle> {
      const cfg = requireEndpoint(req.driverConfig);
      const isManaged = req.kind === 'managed';
      const externalId = isManaged
        ? cloudflareManagedExternalId(req.persistentDiskId || req.poolId)
        : `cf-${sanitizeName(req.instanceId, 40)}`;
      const env = buildCloudflareContainerEnv(req);
      const poolCfg = poolConfigs.get(req.poolId);
      if (req.poolProxy && !poolCfg) {
        throw new Error(
          `Cloudflare egress configuration missing for pool "${req.poolId}" (refusing to start container without policy).`
        );
      }
      const inactivityTimeoutMs = isManaged
        ? managedCloudflareInactivityMs(req.limits)
        : clampCloudflareInactivityMs(
            (req.limits.maxLifetimeSec ?? 1800) * 1000
          );

      const res = await workerFetch(
        cfg,
        `/instances/${encodeURIComponent(externalId)}/start`,
        {
          method: 'POST',
          body: JSON.stringify({
            poolId: req.poolId,
            instanceId: req.instanceId,
            workerToken: req.workerToken,
            env,
            kind: isManaged ? 'managed' : 'scalable',
            useSnapshot: isManaged,
            instanceType: cfg.instanceType,
            inactivityTimeoutMs,
            egressMode: poolCfg?.egressMode ?? 'open',
            rules: poolCfg?.rules ?? [],
            secrets: poolCfg?.secrets ?? {},
          }),
        },
        isManaged ? 150_000 : 120_000
      );
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(
          redactSecrets(
            `Cloudflare container start failed (HTTP ${res.status}): ${txt.slice(0, 300)}`,
            [cfg.adminToken, req.workerToken]
          )
        );
      }

      const proxyPath = `/instances/${encodeURIComponent(externalId)}/proxy`;
      // Do NOT put Cloudflare's persistent ADMIN_TOKEN in workerHeaders/wsHeaders
      // (which controller.ts persists in SQLite); controller injects it dynamically
      // from host-only elastic-secrets.json per request.
      return {
        externalId,
        workerUrl: `${cfg.workerUrl}${proxyPath}`,
        wsUrl: `${toWsBase(cfg.workerUrl)}${proxyPath}/ws`,
      };
    },

    async sleep(
      externalId: string,
      driverConfig?: Record<string, unknown>
    ): Promise<void> {
      const cfg = requireEndpoint(driverConfig);
      const res = await workerFetch(
        cfg,
        `/instances/${encodeURIComponent(externalId)}/sleep`,
        { method: 'POST' },
        180_000
      );
      if (res.status === 404) {
        throw new Error(
          'Your deployed Cloudflare Worker does not support Managed Machines yet. Click "Deploy worker & container" (or run `agent-kit elastic cloudflare deploy`) to upgrade the Worker.'
        );
      }
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(
          redactSecrets(
            `Cloudflare managed container sleep/snapshot failed (HTTP ${res.status}): ${txt.slice(0, 300)}`,
            [cfg.adminToken, cfg.apiToken]
          )
        );
      }
    },

    async wake(
      externalId: string,
      opts?: DriverWakeOptions
    ): Promise<DriverInstanceHandle> {
      const cfg = requireEndpoint(opts?.driverConfig);
      const poolId = opts?.poolId ?? opts?.poolProxy?.poolId ?? '';
      const poolCfg = poolId ? poolConfigs.get(poolId) : undefined;
      if (opts?.poolProxy && !poolCfg) {
        throw new Error(
          `Cloudflare egress configuration missing for pool "${poolId}" (refusing to wake container without policy).`
        );
      }
      const workerToken = opts?.workerToken ?? '';
      if (!workerToken) {
        throw new Error(
          'Cloudflare managed wake requires workerToken to re-bind the restored container.'
        );
      }
      const env = buildCloudflareContainerEnv({
        poolId,
        instanceId: opts?.instanceId ?? externalId,
        image: '',
        workerToken,
        limits: opts?.limits ?? {
          maxInstances: 1,
          maxThreadsPerInstance: 16,
          whenFull: 'queue',
          idleSleepSec: 900,
          idleDestroySec: 0,
          destroyOnSettle: false,
          maxLifetimeSec: 0,
          maxPermission: 'full',
        },
        env: opts?.env ?? {},
        machineName: opts?.machineName,
        kind: 'managed',
      });
      const inactivityTimeoutMs = managedCloudflareInactivityMs(opts?.limits);

      const res = await workerFetch(
        cfg,
        `/instances/${encodeURIComponent(externalId)}/wake`,
        {
          method: 'POST',
          body: JSON.stringify({
            poolId,
            instanceId: opts?.instanceId ?? externalId,
            workerToken,
            env,
            kind: 'managed',
            useSnapshot: true,
            instanceType: cfg.instanceType,
            inactivityTimeoutMs,
            egressMode: poolCfg?.egressMode ?? 'open',
            rules: poolCfg?.rules ?? [],
            secrets: poolCfg?.secrets ?? {},
          }),
        },
        150_000
      );
      if (res.status === 404) {
        throw new Error(
          'Your deployed Cloudflare Worker does not support Managed Machines yet. Click "Deploy worker & container" (or run `agent-kit elastic cloudflare deploy`) to upgrade the Worker.'
        );
      }
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(
          redactSecrets(
            `Cloudflare managed container wake failed (HTTP ${res.status}): ${txt.slice(0, 300)}`,
            [cfg.adminToken, workerToken]
          )
        );
      }

      const proxyPath = `/instances/${encodeURIComponent(externalId)}/proxy`;
      return {
        externalId,
        workerUrl: `${cfg.workerUrl}${proxyPath}`,
        wsUrl: `${toWsBase(cfg.workerUrl)}${proxyPath}/ws`,
      };
    },

    async deleteDisk(
      diskId: string,
      driverConfig?: Record<string, unknown>
    ): Promise<void> {
      const cfg = parseCloudflareConfig(driverConfig);
      if (!cfg.workerUrl || !cfg.adminToken) return;
      const externalId = cloudflareManagedExternalId(diskId);
      const res = await workerFetch(
        { workerUrl: cfg.workerUrl, adminToken: cfg.adminToken },
        `/instances/${encodeURIComponent(externalId)}/disk`,
        { method: 'DELETE' }
      );
      if (!res.ok && res.status !== 404) {
        const txt = await res.text().catch(() => '');
        throw new Error(
          redactSecrets(
            `Cloudflare managed disk purge failed (HTTP ${res.status}): ${txt.slice(0, 200)}`,
            [cfg.adminToken, cfg.apiToken]
          )
        );
      }
      if (res.ok && cfg.accountId && cfg.apiToken) {
        const body = (await res.json().catch(() => ({}))) as {
          deletedSnapshotIds?: string[];
        };
        // Delete child snapshots first (newest -> oldest) via Cloudflare REST API.
        for (const snapId of body.deletedSnapshotIds ?? []) {
          await fetchFn(
            `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfg.accountId)}/containers/snapshots/${encodeURIComponent(snapId)}`,
            {
              method: 'DELETE',
              headers: { Authorization: `Bearer ${cfg.apiToken}` },
            }
          ).catch(() => {});
        }
      }
    },

    async destroy(
      externalId: string,
      driverConfig?: Record<string, unknown>
    ): Promise<void> {
      const cfg = parseCloudflareConfig(driverConfig);
      if (!cfg.workerUrl || !cfg.adminToken) return;
      const preserve = externalId.startsWith('cf-managed-')
        ? '?preserveSnapshot=1'
        : '';
      const res = await workerFetch(
        { workerUrl: cfg.workerUrl, adminToken: cfg.adminToken },
        `/instances/${encodeURIComponent(externalId)}/destroy${preserve}`,
        { method: 'DELETE' }
      );
      if (!res.ok && res.status !== 404) {
        const txt = await res.text().catch(() => '');
        throw new Error(
          redactSecrets(
            `Cloudflare container destroy failed (HTTP ${res.status}): ${txt.slice(0, 200)}`,
            [cfg.adminToken, cfg.apiToken]
          )
        );
      }
    },

    async inspect(
      externalId: string,
      driverConfig?: Record<string, unknown>
    ): Promise<DriverInspectResult> {
      const cfg = parseCloudflareConfig(driverConfig);
      if (!cfg.workerUrl || !cfg.adminToken) return { state: 'missing' };
      try {
        const res = await workerFetch(
          { workerUrl: cfg.workerUrl, adminToken: cfg.adminToken },
          `/instances/${encodeURIComponent(externalId)}/inspect`,
          { method: 'GET' },
          10_000
        );
        if (res.status === 404) return { state: 'missing' };
        if (!res.ok) {
          return { state: 'exited', message: `HTTP ${res.status}` };
        }
        const body = (await res.json()) as {
          state?: DriverInspectResult['state'];
          message?: string;
        };
        return {
          state: body.state ?? 'exited',
          ...(body.message ? { message: body.message } : {}),
        };
      } catch (err) {
        return { state: 'missing', message: (err as Error).message };
      }
    },

    async list(
      poolId?: string,
      driverConfig?: Record<string, unknown>
    ): Promise<DriverListedInstance[]> {
      const cfg = parseCloudflareConfig(driverConfig);
      if (!cfg.workerUrl || !cfg.adminToken) return [];
      const query = poolId ? `?pool=${encodeURIComponent(poolId)}` : '';
      try {
        const res = await workerFetch(
          { workerUrl: cfg.workerUrl, adminToken: cfg.adminToken },
          `/admin/instances${query}`,
          { method: 'GET' },
          10_000
        );
        if (!res.ok) return [];
        const body = (await res.json()) as {
          instances?: DriverListedInstance[];
        };
        return Array.isArray(body.instances) ? body.instances : [];
      } catch {
        return [];
      }
    },

    async logs(
      externalId: string,
      tail = 200,
      driverConfig?: Record<string, unknown>
    ): Promise<string> {
      const cfg = requireEndpoint(driverConfig);
      const res = await workerFetch(
        cfg,
        `/instances/${encodeURIComponent(externalId)}/logs?tail=${Math.max(1, Math.min(500, tail))}`,
        { method: 'GET' }
      );
      if (!res.ok) return '';
      const body = (await res.json()) as { logs?: string };
      return body.logs ?? '';
    },
  };
}
