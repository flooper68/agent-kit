import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { EgressRule, ElasticLimits } from '@agent-kit/protocol';
import {
  cloudflareManagedExternalId,
  createCloudflareDriver,
  managedCloudflareInactivityMs,
  parseCloudflareConfig,
  prepareIsolatedDockerConfig,
} from './cloudflare.ts';
import {
  clampCloudflareInactivityMs,
  CLOUDFLARE_CA_PATH,
  evaluateCloudflareEgress,
  MAX_CLOUDFLARE_INACTIVITY_MS,
  MIN_CLOUDFLARE_INACTIVITY_MS,
  renderCloudflareWorkerSource,
  renderCloudflareWranglerConfig,
} from './cloudflare-worker-template.ts';

const baseLimits: ElasticLimits = {
  maxInstances: 4,
  maxThreadsPerInstance: 1,
  whenFull: 'reject',
  idleSleepSec: 300,
  idleDestroySec: 600,
  destroyOnSettle: true,
  maxLifetimeSec: 1800,
  maxPermission: 'full',
};

describe('cloudflare worker template & egress rules', () => {
  it('renders valid wrangler.jsonc with ElasticGuest and ElasticRegistry DOs (no static instance_type under durable_object scheduling)', () => {
    const raw = renderCloudflareWranglerConfig({
      workerName: 'My-CF-Worker',
    });
    const parsed = JSON.parse(raw);
    expect(parsed.name).toBe('my-cf-worker');
    expect(parsed.containers[0].class_name).toBe('ElasticGuest');
    expect(parsed.containers[0].scheduling_policy).toBe('durable_object');
    expect(parsed.containers[0].max_instances).toBeUndefined();
    expect(parsed.containers[0].instance_type).toBeUndefined();
    expect(
      parsed.durable_objects.bindings.map((b: { name: string }) => b.name)
    ).toEqual(['GUEST', 'REGISTRY']);
    expect(parsed.migrations[0].new_sqlite_classes).toEqual([
      'ElasticGuest',
      'ElasticRegistry',
    ]);
  });

  it('renders worker source with streaming getTcpPort, constructor timeout restore, interceptOutboundHttps, redirect manual, and admin header stripping', () => {
    const src = renderCloudflareWorkerSource();
    expect(src).toContain('getTcpPort(WORKER_PORT).fetch(forwarded)');
    expect(src).toContain('new Request(targetUrl.toString(), request)');
    expect(src).toContain('interceptOutboundHttps');
    expect(src).toContain('snapshotContainer');
    expect(src).toContain('containerSnapshot');
    expect(src).toContain('sleepContainer');
    expect(src).toContain('wakeContainer');
    expect(src).toContain('purgeDisk');
    expect(src).toContain('previousSnapshot');
    expect(src).toContain('snapshotChain');
    expect(src).toContain('SNAPSHOT_UNRESTORABLE');
    expect(src).toContain("version: '2'");
    expect(src).toContain("redirect: 'manual'");
    expect(src).toContain("forwarded.headers.delete('authorization')");
    expect(src).toContain('forwarded.headers.delete(PROXY_ADMIN_TOKEN_HEADER)');
    expect(src).toContain('x-agent-kit-worker-token');
    expect(src).toContain('timingSafeEqualString');
    expect(src).toContain('blockConcurrencyWhile');
    expect(src).toContain('healthRes.body?.cancel()');
    expect(src).toContain(CLOUDFLARE_CA_PATH);
  });

  it('enforces allowlist, path normalization, wildcard hosts, and all injection targets', () => {
    const rules: EgressRule[] = [
      {
        id: 'claude',
        name: 'Anthropic',
        hosts: ['api.anthropic.com'],
        methods: ['POST'],
        pathPrefixes: ['/v1/messages'],
        inject: {
          envVar: 'CLAUDE_CODE_OAUTH_TOKEN',
          placeholder: 'sk-ant-oat01-akproxy-claude',
          secretKey: 'claude-oauth',
          target: 'bearer',
          headerName: 'authorization',
        },
      },
      {
        id: 'git',
        name: 'GitHub',
        hosts: ['github.com'],
        methods: ['GET', 'POST'],
        pathPrefixes: ['/org/repo.git'],
        inject: {
          envVar: 'GH_TOKEN',
          placeholder: 'ak_proxy_gh',
          secretKey: 'gh-tok',
          target: 'basic',
          headerName: 'authorization',
        },
      },
      {
        id: 'wildcard',
        name: 'Subdomains',
        hosts: ['*.example.com'],
        inject: {
          envVar: 'API_KEY',
          placeholder: 'ak_proxy_key',
          secretKey: 'api-key',
          target: 'header',
          headerName: 'x-api-key',
        },
      },
    ];
    const secrets = {
      'claude-oauth': 'REAL_CLAUDE_SECRET',
      'gh-tok': 'REAL_GH_TOKEN',
      'api-key': 'REAL_API_KEY',
    };

    // Allowed + Bearer injected
    const ok = evaluateCloudflareEgress({
      url: 'https://api.anthropic.com/v1/messages',
      method: 'POST',
      headers: { authorization: 'Bearer sk-ant-oat01-akproxy-claude' },
      egressMode: 'allowlist',
      rules,
      secrets,
    });
    expect(ok.allow).toBe(true);
    expect(ok.action).toBe('injected');
    expect(ok.headers.authorization).toBe('Bearer REAL_CLAUDE_SECRET');

    // Placeholder mismatch does NOT inject real secret
    const wrongPh = evaluateCloudflareEgress({
      url: 'https://api.anthropic.com/v1/messages',
      method: 'POST',
      headers: { authorization: 'Bearer other-token' },
      egressMode: 'allowlist',
      rules,
      secrets,
    });
    expect(wrongPh.allow).toBe(true);
    expect(wrongPh.action).toBe('allowed');
    expect(wrongPh.headers.authorization).toBe('Bearer other-token');

    // Path traversal rejected
    const traversal = evaluateCloudflareEgress({
      url: 'https://api.anthropic.com/v1/messages/%2e%2e/admin',
      method: 'POST',
      headers: { authorization: 'Bearer sk-ant-oat01-akproxy-claude' },
      egressMode: 'allowlist',
      rules,
      secrets,
    });
    expect(traversal.allow).toBe(false);
    expect(traversal.action).toBe('blocked');

    // Prefix boundary enforced (/v1/messages2 must NOT match /v1/messages)
    const boundary = evaluateCloudflareEgress({
      url: 'https://api.anthropic.com/v1/messages2',
      method: 'POST',
      headers: {},
      egressMode: 'allowlist',
      rules,
      secrets,
    });
    expect(boundary.allow).toBe(false);

    // HTTP Basic auth swap for git
    const basicIn = `Basic ${Buffer.from('x-access-token:ak_proxy_gh', 'utf8').toString('base64')}`;
    const gitRes = evaluateCloudflareEgress({
      url: 'https://github.com/org/repo.git/info/refs?service=git-upload-pack',
      method: 'GET',
      headers: { authorization: basicIn },
      egressMode: 'allowlist',
      rules,
      secrets,
    });
    expect(gitRes.allow).toBe(true);
    expect(gitRes.action).toBe('injected');
    const decodedOut = Buffer.from(
      gitRes.headers.authorization!.replace(/^Basic /, ''),
      'base64'
    ).toString('utf8');
    expect(decodedOut).toBe('x-access-token:REAL_GH_TOKEN');

    // Wildcard subdomain matches api.example.com, NOT bare example.com
    const wildOk = evaluateCloudflareEgress({
      url: 'https://api.example.com/data',
      method: 'GET',
      headers: { 'x-api-key': 'ak_proxy_key' },
      egressMode: 'allowlist',
      rules,
      secrets,
    });
    expect(wildOk.allow).toBe(true);
    expect(wildOk.headers['x-api-key']).toBe('REAL_API_KEY');

    const wildBare = evaluateCloudflareEgress({
      url: 'https://example.com/data',
      method: 'GET',
      headers: {},
      egressMode: 'allowlist',
      rules,
      secrets,
    });
    expect(wildBare.allow).toBe(false);

    // Open mode permits unlisted hosts without injecting
    const openOther = evaluateCloudflareEgress({
      url: 'https://npmjs.org/package',
      method: 'GET',
      headers: {},
      egressMode: 'open',
      rules,
      secrets,
    });
    expect(openOther.allow).toBe(true);
    expect(openOther.action).toBe('allowed');
  });
});

describe('createCloudflareDriver', () => {
  it('validates workerUrl protocol and instanceType', () => {
    expect(() =>
      parseCloudflareConfig({ workerUrl: 'http://example.com' })
    ).toThrow(/https:\/\//);
    expect(
      parseCloudflareConfig({
        workerUrl: 'http://127.0.0.1:8787/',
        instanceType: 'basic',
      })
    ).toMatchObject({
      workerUrl: 'http://127.0.0.1:8787',
      instanceType: 'basic',
    });
    expect(() =>
      parseCloudflareConfig({ instanceType: 'invalid-tier' })
    ).toThrow(/Unsupported Cloudflare container tier/);
  });

  it('probes, pushes DO-memory egress config, creates streaming proxy handle, inspects, lists, and destroys', async () => {
    const calls: {
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: unknown;
    }[] = [];
    const fetchFn = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const headers = (init?.headers as Record<string, string>) ?? {};
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url, method, headers, body });

        if (url.endsWith('/admin/health')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.includes('/admin/pools/')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.endsWith('/start')) {
          return new Response(
            JSON.stringify({ externalId: 'cf-ins-1', state: 'running' }),
            {
              status: 200,
            }
          );
        }
        if (url.endsWith('/inspect')) {
          return new Response(JSON.stringify({ state: 'running' }), {
            status: 200,
          });
        }
        if (url.includes('/admin/instances')) {
          return new Response(
            JSON.stringify({
              instances: [
                {
                  externalId: 'cf-ins-1',
                  poolId: 'pool_1',
                  instanceId: 'ins_1',
                  role: 'worker',
                  running: true,
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.includes('/logs')) {
          return new Response(JSON.stringify({ logs: 'line1\nline2' }), {
            status: 200,
          });
        }
        if (url.endsWith('/destroy')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response('Not found', { status: 404 });
      }
    ) as unknown as typeof fetch;

    const driver = createCloudflareDriver({ fetchFn });
    const driverConfig = {
      workerUrl: 'https://agent-kit-cf-worker.example.workers.dev',
      workerName: 'agent-kit-cf-worker',
      instanceType: 'standard-1',
      _adminToken: 'cf-adm-secret-token',
    };

    const probe = await driver.probe(driverConfig);
    expect(probe.ok).toBe(true);
    expect(probe.capabilities.kinds).toEqual(['scalable', 'managed']);
    expect(probe.capabilities.sleep).toBe(true);
    expect(probe.capabilities.persistentDisk).toBe(true);
    expect(probe.capabilities.browseFolders).toBe(true);

    const proxyHandle = await driver.ensurePoolProxy({
      poolId: 'pool_1',
      image: 'cloudflare:agent-kit-cf-worker',
      adminToken: 'unused-local-token',
      config: {
        poolId: 'pool_1',
        proxyUser: 'u',
        proxyPassword: 'p',
        egressMode: 'allowlist',
        rules: [
          {
            id: 'r1',
            name: 'Claude',
            hosts: ['api.anthropic.com'],
            inject: {
              envVar: 'CLAUDE_CODE_OAUTH_TOKEN',
              placeholder: 'sk-ant-oat01-akproxy-claude',
              secretKey: 'claude-oauth',
              target: 'bearer',
            },
          },
        ],
        secrets: { 'claude-oauth': 'REAL_CLAUDE_KEY' },
        caCertPem: '',
        caKeyPem: '',
      },
      driverConfig,
    });
    expect(proxyHandle.adminUrl).toBe(
      'https://agent-kit-cf-worker.example.workers.dev/admin/pools/pool_1'
    );
    expect(proxyHandle.adminHeaders).toEqual({
      Authorization: 'Bearer cf-adm-secret-token',
    });
    // ensurePoolProxy must NOT send secrets into the shared singleton ElasticRegistry DO.
    const poolPutCall = calls.find(
      (c) => c.method === 'PUT' && c.url.endsWith('/admin/pools/pool_1')
    )!;
    expect(JSON.stringify(poolPutCall.body)).not.toContain('REAL_CLAUDE_KEY');

    const handle = await driver.create({
      poolId: 'pool_1',
      instanceId: 'ins_1',
      image: 'cloudflare:agent-kit-cf-worker',
      workerToken: 'wk-secret-123',
      limits: baseLimits,
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-akproxy-claude' },
      poolProxy: proxyHandle,
      machineName: 'CF Pool',
      driverConfig,
    });
    expect(handle.workerUrl).toMatch(
      /^https:\/\/agent-kit-cf-worker\.example\.workers\.dev\/instances\/cf-.*\/proxy$/
    );
    expect(handle.wsUrl).toMatch(
      /^wss:\/\/agent-kit-cf-worker\.example\.workers\.dev\/instances\/cf-.*\/proxy\/ws$/
    );
    // Persistent ADMIN_TOKEN must NOT be embedded in workerHeaders/wsHeaders
    // (controller.ts injects it dynamically from elastic-secrets.json).
    expect(handle.workerHeaders).toBeUndefined();
    expect(handle.wsHeaders).toBeUndefined();

    const startCall = calls.find((c) => c.url.endsWith('/start'))!;
    const startBody = startCall.body as Record<string, unknown>;
    expect(startBody.egressMode).toBe('allowlist');
    expect(startBody.secrets).toEqual({ 'claude-oauth': 'REAL_CLAUDE_KEY' });
    expect(startBody.inactivityTimeoutMs).toBeGreaterThanOrEqual(
      MIN_CLOUDFLARE_INACTIVITY_MS
    );
    const guestEnv = startBody.env as Record<string, string>;
    expect(guestEnv.CLAUDE_CODE_OAUTH_TOKEN).toBe(
      'sk-ant-oat01-akproxy-claude'
    );
    expect(guestEnv.HTTP_PROXY).toBeUndefined();
    expect(guestEnv.SSL_CERT_FILE).toBeUndefined();

    expect(await driver.inspect(handle.externalId, driverConfig)).toEqual({
      state: 'running',
    });
    expect(await driver.list('pool_1', driverConfig)).toHaveLength(1);
    expect(await driver.logs(handle.externalId, 50, driverConfig)).toBe(
      'line1\nline2'
    );

    await driver.destroy(handle.externalId, driverConfig);
    await driver.removePoolProxy('pool_1', driverConfig);
    expect(
      calls.some((c) => c.url.endsWith('/destroy') && c.method === 'DELETE')
    ).toBe(true);
  });

  it('deploys Worker & syncs ADMIN_TOKEN via stdin while redacting secrets from logs', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'ak-cf-test-'));
    try {
      const bundlePath = join(tmp, 'agent-kit.js');
      const dfPath = join(tmp, 'Dockerfile.worker');
      writeFileSync(bundlePath, '// fake bundle\n');
      writeFileSync(
        dfPath,
        'FROM node:24-bookworm-slim\nCMD ["agent-kit","worker"]\n'
      );

      const wranglerCalls: {
        args: string[];
        stdin?: string;
        envToken?: string;
      }[] = [];
      const driver = createCloudflareDriver({
        defaultDockerfilePath: dfPath,
        defaultServiceBundlePath: bundlePath,
        runWrangler: async (args, opts) => {
          wranglerCalls.push({
            args,
            stdin: opts.stdin,
            envToken: opts.env.CLOUDFLARE_API_TOKEN,
          });
          if (args[0] === 'deploy') {
            opts.onLog?.('Deploying with token SUPER_CF_API_TOKEN_999');
            return {
              stdout:
                'Published my-cf-pool (3.1s)\n  https://my-cf-pool.demo.workers.dev\nCurrent Version ID: 12345678-aaaa-bbbb-cccc-1234567890ab\n',
              stderr: '',
              exitCode: 0,
            };
          }
          return { stdout: 'Success', stderr: '', exitCode: 0 };
        },
      });

      const logs: string[] = [];
      const res = await driver.buildImage!(
        {
          driverConfig: {
            workerName: 'my-cf-pool',
            accountId: 'acc123',
            instanceType: 'standard-1',
            _apiToken: 'SUPER_CF_API_TOKEN_999',
            _adminToken: 'SUPER_ADMIN_TOKEN_888',
          },
        },
        (line) => logs.push(line)
      );

      expect(res.imageTag).toBe('cloudflare:my-cf-pool@12345678');
      expect(res.workerUrl).toBe('https://my-cf-pool.demo.workers.dev');
      expect(wranglerCalls).toHaveLength(2);
      expect(wranglerCalls[0]!.args).toEqual(['deploy']);
      expect(wranglerCalls[1]!.args).toEqual(['secret', 'put', 'ADMIN_TOKEN']);
      expect(wranglerCalls[1]!.stdin).toBe('SUPER_ADMIN_TOKEN_888\n');
      // Secrets must never appear in emitted build logs
      expect(logs.join('\n')).not.toContain('SUPER_CF_API_TOKEN_999');
      expect(logs.join('\n')).not.toContain('SUPER_ADMIN_TOKEN_888');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('clamps inactivityTimeoutMs to [30m, 6h], fails closed on missing pool config, and isolates DOCKER_CONFIG outside build context', async () => {
    expect(clampCloudflareInactivityMs(60_000)).toBe(
      MIN_CLOUDFLARE_INACTIVITY_MS
    );
    expect(clampCloudflareInactivityMs(2_592_000_000)).toBe(
      MAX_CLOUDFLARE_INACTIVITY_MS
    );

    const srcDocker = mkdtempSync(join(tmpdir(), 'ak-cf-src-docker-'));
    let isolatedDir = '';
    try {
      mkdirSync(join(srcDocker, 'cli-plugins'), { recursive: true });
      writeFileSync(
        join(srcDocker, 'config.json'),
        JSON.stringify({
          currentContext: 'desktop-linux',
          credsStore: 'desktop',
          auths: { 'registry.cloudflare.com': { auth: 'SHOULD_NOT_COPY' } },
        })
      );
      isolatedDir = prepareIsolatedDockerConfig(srcDocker);
      expect(isolatedDir).not.toContain(srcDocker);
      const cfg = JSON.parse(
        readFileSync(join(isolatedDir, 'config.json'), 'utf8')
      );
      expect(cfg.currentContext).toBe('desktop-linux');
      expect(cfg.credsStore).toBeUndefined();
      expect(cfg.auths).toBeUndefined();
      expect(cfg.credHelpers).toEqual({ 'registry.cloudflare.com': '' });
      expect(existsSync(join(isolatedDir, 'cli-plugins'))).toBe(true);
    } finally {
      rmSync(srcDocker, { recursive: true, force: true });
      if (isolatedDir) rmSync(isolatedDir, { recursive: true, force: true });
    }

    // Fail closed if poolProxy was expected but sidecar poolConfigs cache is cold.
    const driver = createCloudflareDriver({
      fetchFn: vi.fn(
        async () => new Response('{}', { status: 200 })
      ) as unknown as typeof fetch,
    });
    await expect(
      driver.create({
        poolId: 'pool_missing',
        instanceId: 'ins_99',
        image: 'cloudflare:worker',
        workerToken: 'wk-tok',
        limits: { ...baseLimits, maxLifetimeSec: 86_400 },
        env: {},
        poolProxy: {
          poolId: 'pool_missing',
          proxyExternalId: 'cf-pool-missing',
          adminUrl:
            'https://worker.example.workers.dev/admin/pools/pool_missing',
          adminToken: 'adm',
          workerProxyUrl: '',
          caCertPem: '',
        },
        driverConfig: {
          workerUrl: 'https://worker.example.workers.dev',
          _adminToken: 'adm',
        },
      })
    ).rejects.toThrow(/missing for pool/i);
  });

  it('supports Cloudflare Managed Machines: pinned DO id, snapshot sleep, wake with DO-memory secrets, preserveSnapshot destroy, and deleteDisk cleanup', async () => {
    const calls: { url: string; method: string; body?: unknown }[] = [];
    let isRunning = false;
    let hasSnapshot = false;

    const fetchFn = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        let body: unknown;
        if (typeof init?.body === 'string' && init.body) {
          body = JSON.parse(init.body);
        }
        calls.push({ url, method, body });

        if (url.includes('/admin/pools/') && method === 'PUT') {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.endsWith('/start') && method === 'POST') {
          isRunning = true;
          return new Response(JSON.stringify({ state: 'running' }), {
            status: 200,
          });
        }
        if (url.endsWith('/sleep') && method === 'POST') {
          isRunning = false;
          hasSnapshot = true;
          return new Response(
            JSON.stringify({
              state: 'sleeping',
              snapshot: { id: 'snap_v3', size: 102400, savedAt: Date.now() },
            }),
            { status: 200 }
          );
        }
        if (url.endsWith('/wake') && method === 'POST') {
          isRunning = true;
          return new Response(
            JSON.stringify({
              state: 'running',
              snapshot: { id: 'snap_v3', size: 102400, savedAt: Date.now() },
            }),
            { status: 200 }
          );
        }
        if (url.endsWith('/inspect') && method === 'GET') {
          return new Response(
            JSON.stringify({
              state: isRunning
                ? 'running'
                : hasSnapshot
                  ? 'sleeping'
                  : 'exited',
            }),
            { status: 200 }
          );
        }
        if (url.includes('/destroy') && method === 'DELETE') {
          isRunning = false;
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.endsWith('/disk') && method === 'DELETE') {
          isRunning = false;
          hasSnapshot = false;
          return new Response(
            JSON.stringify({
              ok: true,
              deletedSnapshotIds: ['snap_v3', 'snap_v2', 'snap_v1'],
            }),
            { status: 200 }
          );
        }
        if (url.includes('/containers/snapshots/') && method === 'DELETE') {
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
          });
        }
        return new Response('Not found', { status: 404 });
      }
    ) as unknown as typeof fetch;

    const driver = createCloudflareDriver({ fetchFn });
    const driverConfig = {
      workerUrl: 'https://managed-cf.example.workers.dev',
      workerName: 'managed-cf',
      accountId: 'acc_managed',
      instanceType: 'standard-2',
      _adminToken: 'cf-managed-admin-tok',
      _apiToken: 'cf-managed-api-tok',
    };

    const proxyHandle = await driver.ensurePoolProxy({
      poolId: 'el_mgd1',
      image: 'cloudflare:managed-cf',
      adminToken: 'unused',
      config: {
        poolId: 'el_mgd1',
        proxyUser: 'u',
        proxyPassword: 'p',
        egressMode: 'allowlist',
        rules: [
          {
            id: 'claude',
            name: 'Claude',
            hosts: ['api.anthropic.com'],
            inject: {
              envVar: 'CLAUDE_CODE_OAUTH_TOKEN',
              placeholder: 'sk-ant-oat01-placeholder',
              secretKey: 'claude-oauth',
              target: 'bearer',
            },
          },
        ],
        secrets: { 'claude-oauth': 'REAL_MANAGED_CLAUDE_TOK' },
        caCertPem: '',
        caKeyPem: '',
      },
      driverConfig,
    });

    const expectedExtId = cloudflareManagedExternalId('el_mgd1');
    const created = await driver.create({
      kind: 'managed',
      poolId: 'el_mgd1',
      instanceId: 'ins_m1',
      persistentDiskId: 'el_mgd1',
      image: 'cloudflare:managed-cf',
      workerToken: 'wk-managed-tok-1',
      limits: { ...baseLimits, idleSleepSec: 900, destroyOnSettle: false },
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-placeholder' },
      poolProxy: proxyHandle,
      machineName: 'CF Dev Box',
      driverConfig,
    });
    expect(created.externalId).toBe(expectedExtId);
    const startPayload = calls.find((c) => c.url.endsWith('/start'))!
      .body as Record<string, unknown>;
    expect(startPayload.kind).toBe('managed');
    expect(startPayload.useSnapshot).toBe(true);
    expect(startPayload.inactivityTimeoutMs).toBe(30 * 60 * 1000);

    // Pause -> snapshotContainer() (does not prune mid-chain ancestors while children exist)
    await driver.sleep!(created.externalId, driverConfig);
    expect(await driver.inspect(created.externalId, driverConfig)).toEqual({
      state: 'sleeping',
    });
    expect(
      calls.some(
        (c) => c.method === 'DELETE' && c.url.includes('/containers/snapshots/')
      )
    ).toBe(false);

    // Wake -> restores snapshot with fresh DO-memory secrets & workerToken
    const woken = await driver.wake!(created.externalId, {
      poolProxy: proxyHandle,
      driverConfig,
      poolId: 'el_mgd1',
      instanceId: 'ins_m1',
      workerToken: 'wk-managed-tok-1',
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-placeholder' },
      limits: { ...baseLimits, idleSleepSec: 900, destroyOnSettle: false },
      machineName: 'CF Dev Box',
    });
    expect(woken.externalId).toBe(expectedExtId);
    expect(woken.workerHeaders).toBeUndefined();
    expect(woken.wsHeaders).toBeUndefined();
    const wakePayload = calls.find((c) => c.url.endsWith('/wake'))!
      .body as Record<string, unknown>;
    expect(wakePayload.secrets).toEqual({
      'claude-oauth': 'REAL_MANAGED_CLAUDE_TOK',
    });
    expect(wakePayload.workerToken).toBe('wk-managed-tok-1');

    // destroy() on a managed instance preserves its snapshot (?preserveSnapshot=1)
    await driver.destroy(created.externalId, driverConfig);
    expect(
      calls.some(
        (c) =>
          c.method === 'DELETE' && c.url.includes('/destroy?preserveSnapshot=1')
      )
    ).toBe(true);
    expect(await driver.inspect(created.externalId, driverConfig)).toEqual({
      state: 'sleeping',
    });

    // deleteDisk() purges DO storage & deletes full snapshot chain child-first via CF API
    await driver.deleteDisk!('el_mgd1', driverConfig);
    const snapDeletes = calls
      .filter(
        (c) => c.method === 'DELETE' && c.url.includes('/containers/snapshots/')
      )
      .map((c) => c.url.split('/').pop());
    expect(snapDeletes).toEqual(['snap_v3', 'snap_v2', 'snap_v1']);
    expect(await driver.inspect(created.externalId, driverConfig)).toEqual({
      state: 'exited',
    });
  });

  it('uses 6h inactivity timeout for keepAwake/idleSleepSec=0, surfaces actionable 404 upgrade error, and redacts secrets on destroy/deleteDisk failures', async () => {
    expect(
      managedCloudflareInactivityMs({ keepAwake: true, idleSleepSec: 900 })
    ).toBe(MAX_CLOUDFLARE_INACTIVITY_MS);
    expect(
      managedCloudflareInactivityMs({ keepAwake: false, idleSleepSec: 0 })
    ).toBe(MAX_CLOUDFLARE_INACTIVITY_MS);
    expect(
      managedCloudflareInactivityMs({
        keepAwake: false,
        idleSleepSec: 360 * 60,
      })
    ).toBe(MAX_CLOUDFLARE_INACTIVITY_MS);
    expect(
      managedCloudflareInactivityMs({ keepAwake: false, idleSleepSec: 900 })
    ).toBe(30 * 60 * 1000);

    const fetch404 = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/admin/pools/')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith('/sleep') || url.endsWith('/wake')) {
        return new Response('Not found', { status: 404 });
      }
      return new Response('boom SECRET_ADMIN_TOK SECRET_API_TOK', {
        status: 500,
      });
    }) as unknown as typeof fetch;

    const driver = createCloudflareDriver({ fetchFn: fetch404 });
    const cfg = {
      workerUrl: 'https://old-worker.example.workers.dev',
      _adminToken: 'SECRET_ADMIN_TOK',
      _apiToken: 'SECRET_API_TOK',
    };
    const proxyHandle = await driver.ensurePoolProxy({
      poolId: 'el_old',
      image: 'cloudflare:old',
      adminToken: 'unused',
      config: {
        poolId: 'el_old',
        proxyUser: 'u',
        proxyPassword: 'p',
        egressMode: 'allowlist',
        rules: [],
        secrets: {},
        caCertPem: '',
        caKeyPem: '',
      },
      driverConfig: cfg,
    });

    await expect(driver.sleep!('cf-managed-el_old', cfg)).rejects.toThrow(
      /Deploy worker & container/i
    );
    await expect(
      driver.wake!('cf-managed-el_old', {
        poolProxy: proxyHandle,
        driverConfig: cfg,
        poolId: 'el_old',
        instanceId: 'ins_old',
        workerToken: 'wk_old',
        env: {},
        limits: baseLimits,
      })
    ).rejects.toThrow(/Deploy worker & container/i);

    const destroyErr = await driver
      .destroy('cf-managed-el_old', cfg)
      .catch((e: Error) => e.message);
    expect(destroyErr).not.toContain('SECRET_ADMIN_TOK');
    expect(destroyErr).not.toContain('SECRET_API_TOK');
    expect(destroyErr).toContain('•••');

    const purgeErr = await driver.deleteDisk!('el_old', cfg).catch(
      (e: Error) => e.message
    );
    expect(purgeErr).not.toContain('SECRET_ADMIN_TOK');
    expect(purgeErr).not.toContain('SECRET_API_TOK');
    expect(purgeErr).toContain('•••');
  });
});
