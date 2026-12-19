import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PROXY_ADMIN_TOKEN_HEADER,
  type ElasticLimits,
  type ProxyPoolConfig,
} from '@agent-kit/protocol';
import { createK8sDriver } from './k8s.ts';

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const LIMITS: ElasticLimits = {
  maxInstances: 2,
  maxThreadsPerInstance: 1,
  whenFull: 'queue',
  idleSleepSec: 0,
  idleDestroySec: 300,
  destroyOnSettle: false,
  maxLifetimeSec: 1800,
  maxPermission: 'full',
  cpu: 2,
  memoryMb: 2048,
};

describe('createK8sDriver', () => {
  it('provisions Namespace, ConfigMap, Secret, Proxy Deployment/Service, NetworkPolicy, idempotent updates with resourceVersion, and isolated Worker Pods with raw underscore IDs', async () => {
    const store = new Map<string, Record<string, unknown>>();
    const proxyConfigs: unknown[] = [];
    let rvCounter = 1;
    let failNextPod = false;

    const server = http.createServer(async (req, res) => {
      expect(req.headers.authorization).toBe('Bearer k8s-test-token');
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;

      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const body = rawBody
        ? (JSON.parse(rawBody) as Record<string, unknown>)
        : null;

      const json = (status: number, data: unknown) => {
        const s = JSON.stringify(data);
        res.writeHead(status, {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(s),
        });
        res.end(s);
      };

      if (req.method === 'GET' && path === '/version') {
        return json(200, { gitVersion: 'v1.31.2+k3s1' });
      }

      if (path.includes('/proxy/admin/health')) {
        expect(req.headers[PROXY_ADMIN_TOKEN_HEADER]).toBe('adm-k8s');
        return json(200, { ok: true });
      }
      if (req.method === 'PUT' && path.includes('/proxy/admin/config')) {
        expect(req.headers[PROXY_ADMIN_TOKEN_HEADER]).toBe('adm-k8s');
        proxyConfigs.push(body);
        return json(200, { ok: true });
      }

      if (req.method === 'GET' && path.endsWith('/log')) {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('pod-log-line-1\n');
        return;
      }

      if (req.method === 'POST') {
        const meta = (body?.metadata ?? {}) as { name?: string };
        const key = `${path}/${meta.name ?? ''}`;
        const saved: Record<string, unknown> = structuredClone(body ?? {});
        saved.metadata = {
          ...((saved.metadata as Record<string, unknown>) ?? {}),
          resourceVersion: String(rvCounter++),
        };
        if (path.endsWith('/services')) {
          saved.spec = {
            ...((saved.spec as Record<string, unknown>) ?? {}),
            clusterIP: '10.43.12.34',
          };
        }
        if (path.endsWith('/pods')) {
          saved.status = failNextPod
            ? {
                phase: 'Pending',
                containerStatuses: [
                  {
                    ready: false,
                    state: { waiting: { reason: 'ImagePullBackOff' } },
                  },
                ],
              }
            : {
                phase: 'Running',
                containerStatuses: [{ ready: true, state: { running: {} } }],
              };
          failNextPod = false;
        }
        store.set(key, saved);
        return json(201, saved);
      }

      if (req.method === 'PUT') {
        // Enforce real Kubernetes PUT requirement: metadata.resourceVersion must match.
        const existing = store.get(path) as
          | { metadata?: { resourceVersion?: string } }
          | undefined;
        const sentRv = (
          body?.metadata as { resourceVersion?: string } | undefined
        )?.resourceVersion;
        if (existing && sentRv !== existing.metadata?.resourceVersion) {
          return json(422, {
            message:
              'metadata.resourceVersion: must be specified for an update',
          });
        }
        const saved = structuredClone(body ?? {});
        saved.metadata = {
          ...((saved.metadata as Record<string, unknown>) ?? {}),
          resourceVersion: String(rvCounter++),
        };
        store.set(path, saved);
        return json(200, saved);
      }

      if (req.method === 'DELETE') {
        store.delete(path);
        return json(200, { status: 'Success' });
      }

      if (req.method === 'GET') {
        if (path.endsWith('/pods')) {
          const items = [...store.entries()]
            .filter(([k]) => k.startsWith(`${path}/`))
            .map(([, v]) => v);
          return json(200, { items });
        }
        const found = store.get(path);
        if (!found) return json(404, { reason: 'NotFound' });
        return json(200, found);
      }

      json(404, { reason: 'NotFound' });
    });

    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const port = (server.address() as { port: number }).port;

    const driver = createK8sDriver({
      connection: {
        server: `http://127.0.0.1:${port}`,
        context: 'k3d-agent-kit-dev',
        namespace: 'agent-kit-elastic',
        bearerToken: 'k8s-test-token',
        ca: '-----BEGIN CERTIFICATE-----\nCLUSTERCA\n-----END CERTIFICATE-----\n',
      },
      podReadyTimeoutMs: 5_000,
    });

    const probed = await driver.probe();
    expect(probed.ok).toBe(true);
    expect(probed.capabilities.gpu).toBe(false);

    const poolId = 'el_pool_1';
    const proxyCfg: ProxyPoolConfig = {
      poolId,
      proxyUser: poolId,
      proxyPassword: 'secret',
      egressMode: 'allowlist',
      rules: [],
      secrets: { claude: 'real-claude' },
      caCertPem:
        '-----BEGIN CERTIFICATE-----\nK8SCA\n-----END CERTIFICATE-----\n',
      caKeyPem:
        '-----BEGIN PRIVATE KEY-----\nK8SKEY\n-----END PRIVATE KEY-----\n',
    };

    // First ensurePoolProxy creates all resources; second tests idempotent PUT with resourceVersion!
    const proxy = await driver.ensurePoolProxy({
      poolId,
      image: 'agent-kit-worker:base',
      adminToken: 'adm-k8s',
      config: proxyCfg,
    });
    await driver.ensurePoolProxy({
      poolId,
      image: 'agent-kit-worker:base',
      adminToken: 'adm-k8s',
      config: proxyCfg,
    });
    expect(proxyConfigs).toHaveLength(2);
    expect(proxy.tls?.ca).toContain('CLUSTERCA');
    expect(proxy.workerProxyUrl).toBe(
      `http://${poolId}:secret@10.43.12.34:3128`
    );

    // Create worker pod with underscore Agent Kit IDs and verify list() returns raw IDs!
    const inst = await driver.create({
      poolId,
      instanceId: 'ins_w1',
      image: 'agent-kit-worker:base',
      workerToken: 'wt-k8s',
      limits: LIMITS,
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'dummy' },
      poolProxy: proxy,
    });

    const listed = await driver.list(poolId);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.poolId).toBe('el_pool_1');
    expect(listed[0]!.instanceId).toBe('ins_w1');

    // Failing pod (ImagePullBackOff) fails fast and cleans up the leaked pod!
    failNextPod = true;
    await expect(
      driver.create({
        poolId,
        instanceId: 'ins_bad',
        image: 'agent-kit-worker:missing',
        workerToken: 'wt-bad',
        limits: LIMITS,
        env: {},
        poolProxy: proxy,
      })
    ).rejects.toThrow(/ImagePullBackOff/);
    expect(await driver.list(poolId)).toHaveLength(1);

    // Invalid empty/slash externalId is rejected before hitting K8s DELETE.
    await expect(driver.destroy('agent-kit-elastic/')).rejects.toThrow(
      /Invalid Kubernetes pod name/
    );

    expect(await driver.logs(inst.externalId, 20)).toContain('pod-log-line-1');
    await driver.destroy(inst.externalId);
    expect((await driver.inspect(inst.externalId)).state).toBe('missing');

    await driver.removePoolProxy(poolId);
  });
});
