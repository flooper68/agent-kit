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
        if (path.endsWith('/statefulsets')) {
          const stsName = meta.name ?? '';
          const tpl = (
            body?.spec as
              | {
                  replicas?: number;
                  template?: {
                    metadata?: Record<string, unknown>;
                    spec?: Record<string, unknown>;
                  };
                }
              | undefined
          )?.template;
          saved.status = { readyReplicas: 1 };
          store.set(key, saved);
          const podPath = `/api/v1/namespaces/agent-kit-elastic/pods/${stsName}-0`;
          store.set(podPath, {
            apiVersion: 'v1',
            kind: 'Pod',
            metadata: {
              ...(tpl?.metadata ?? {}),
              name: `${stsName}-0`,
              namespace: 'agent-kit-elastic',
              resourceVersion: String(rvCounter++),
            },
            spec: tpl?.spec ?? {},
            status: {
              phase: 'Running',
              containerStatuses: [{ ready: true, state: { running: {} } }],
            },
          });
          return json(201, saved);
        }
        store.set(key, saved);
        return json(201, saved);
      }

      if (req.method === 'PATCH' && path.endsWith('/scale')) {
        const stsPath = path.slice(0, -'/scale'.length);
        const sts = store.get(stsPath) as
          | {
              metadata?: { name?: string };
              spec?: {
                replicas?: number;
                template?: {
                  metadata?: Record<string, unknown>;
                  spec?: Record<string, unknown>;
                };
              };
              status?: { readyReplicas?: number };
            }
          | undefined;
        if (!sts) return json(404, { reason: 'NotFound' });
        const replicas = Number(
          (body?.spec as { replicas?: number } | undefined)?.replicas ?? 0
        );
        sts.spec = { ...(sts.spec ?? {}), replicas };
        sts.status = { readyReplicas: replicas };
        const stsName = sts.metadata?.name ?? '';
        const podPath = `/api/v1/namespaces/agent-kit-elastic/pods/${stsName}-0`;
        if (replicas === 0) {
          store.delete(podPath);
        } else {
          store.set(podPath, {
            apiVersion: 'v1',
            kind: 'Pod',
            metadata: {
              ...(sts.spec.template?.metadata ?? {}),
              name: `${stsName}-0`,
              namespace: 'agent-kit-elastic',
              resourceVersion: String(rvCounter++),
            },
            spec: sts.spec.template?.spec ?? {},
            status: {
              phase: 'Running',
              containerStatuses: [{ ready: true, state: { running: {} } }],
            },
          });
        }
        return json(200, sts);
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
        if (path.endsWith('/pods') || path.endsWith('/statefulsets')) {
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

    // Managed Machine: provisions PVC + 1-replica StatefulSet with fsGroup 1000, supports sleep/wake/list/deleteDisk.
    expect(probed.capabilities.kinds).toEqual(['scalable', 'managed']);
    expect(probed.capabilities.sleep).toBe(true);
    expect(probed.capabilities.persistentDisk).toBe(true);
    expect(probed.capabilities.browseFolders).toBe(true);

    const managed = await driver.create({
      poolId,
      instanceId: 'ins_mgr1',
      kind: 'managed',
      persistentDiskId: 'el_pool_1',
      image: 'agent-kit-worker:base',
      workerToken: 'wt-mgr',
      limits: { ...LIMITS, diskGb: 20 },
      env: {},
      poolProxy: proxy,
      driverConfig: { storageClass: 'ebs.csi.aws.com' },
    });
    expect(managed.externalId).toMatch(/^sts:agent-kit-elastic\/ak-managed-/);
    expect(managed.workerUrl).toContain('-0:4780/proxy');

    // Verify PVC and StatefulSet security/storage fields in the stored manifests.
    const pvcKey = [...store.keys()].find((k) =>
      k.includes('/persistentvolumeclaims/')
    )!;
    const pvcObj = store.get(pvcKey) as {
      spec: {
        accessModes: string[];
        storageClassName?: string;
        resources: { requests: { storage: string } };
      };
    };
    expect(pvcObj.spec.accessModes).toEqual(['ReadWriteOnce']);
    expect(pvcObj.spec.storageClassName).toBe('ebs.csi.aws.com');
    expect(pvcObj.spec.resources.requests.storage).toBe('20Gi');

    const stsKey = [...store.keys()].find((k) => k.includes('/statefulsets/'))!;
    const stsObj = store.get(stsKey) as {
      spec: {
        template: {
          spec: {
            automountServiceAccountToken: boolean;
            enableServiceLinks: boolean;
            securityContext: {
              runAsUser: number;
              runAsGroup: number;
              fsGroup: number;
            };
            containers: {
              volumeMounts: { mountPath: string; subPath?: string }[];
            }[];
          };
        };
      };
    };
    const podSpec = stsObj.spec.template.spec;
    expect(podSpec.automountServiceAccountToken).toBe(false);
    expect(podSpec.enableServiceLinks).toBe(false);
    expect(podSpec.securityContext.runAsUser).toBe(1000);
    expect(podSpec.securityContext.runAsGroup).toBe(1000);
    expect(podSpec.securityContext.fsGroup).toBe(1000);
    expect(podSpec.containers[0]!.volumeMounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          mountPath: '/workspace',
          subPath: 'workspace',
        }),
        expect.objectContaining({
          mountPath: '/var/lib/agent-kit',
          subPath: 'agent-kit',
        }),
      ])
    );

    // Extra `/` segments in externalId and sleep/wake on ephemeral Pods are rejected.
    await expect(
      driver.destroy('sts:agent-kit-elastic/ak-managed-1/extra')
    ).rejects.toThrow(/Invalid Kubernetes externalId/);
    await expect(driver.sleep!('agent-kit-elastic/pod-1')).rejects.toThrow(
      /only Managed StatefulSets support sleep/
    );
    await expect(driver.wake!('agent-kit-elastic/pod-1')).rejects.toThrow(
      /only Managed StatefulSets support wake/
    );

    // list() reports the StatefulSet once (does not double-report its owned managed Pod).
    const managedList = await driver.list(poolId);
    expect(managedList).toHaveLength(1);
    expect(managedList[0]!.externalId).toBe(managed.externalId);
    expect(managedList[0]!.running).toBe(true);

    // sleep() scales StatefulSet to 0, inspect() returns sleeping, PVC stays intact.
    await driver.sleep!(managed.externalId);
    expect((await driver.inspect(managed.externalId)).state).toBe('sleeping');
    const pvcEntries = [...store.keys()].filter((k) =>
      k.includes('/persistentvolumeclaims/')
    );
    expect(pvcEntries).toHaveLength(1);

    // wake() scales back to 1 and returns fresh Pod Proxy handle.
    const woken = await driver.wake!(managed.externalId);
    expect(woken.externalId).toBe(managed.externalId);
    expect((await driver.inspect(managed.externalId)).state).toBe('running');

    // destroy() removes StatefulSet (keeps PVC), deleteDisk() removes PVC.
    await driver.destroy(managed.externalId);
    expect((await driver.inspect(managed.externalId)).state).toBe('missing');
    expect(
      [...store.keys()].filter((k) => k.includes('/persistentvolumeclaims/'))
    ).toHaveLength(1);
    await driver.deleteDisk!('el_pool_1');
    expect(
      [...store.keys()].filter((k) => k.includes('/persistentvolumeclaims/'))
    ).toHaveLength(0);

    await driver.removePoolProxy(poolId);
  });
});
