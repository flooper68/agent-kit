import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { promisify } from 'node:util';
import {
  DEFAULT_PROXY_ADMIN_PORT,
  DEFAULT_PROXY_PORT,
  DEFAULT_WORKER_PORT,
  PROXY_ADMIN_TOKEN_HEADER,
  type DriverCapabilities,
  type ElasticDriverInfo,
} from '@agent-kit/protocol';
import {
  assertSafeK8sName,
  assertSafeTokenArg,
  buildWorkerContainerEnv,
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
import { createDockerDriver } from './docker.ts';

const execFileAsync = promisify(execFile);

export interface K8sConnection {
  server: string;
  context?: string;
  namespace: string;
  ca?: string;
  cert?: string;
  key?: string;
  bearerToken?: string;
  rejectUnauthorized?: boolean;
}

export interface K8sDriverOptions {
  /** Optional explicit connection (used in unit tests against a mock K8s API server). */
  connection?: K8sConnection;
  /** Default namespace for elastic worker & proxy resources. */
  defaultNamespace?: string;
  /** Injectable command runner for `kubectl` / `k3d`. */
  exec?: (
    cmd: string,
    args: string[],
    opts?: { timeoutMs?: number }
  ) => Promise<{ stdout: string; stderr: string }>;
  /** Path to bundled Dockerfile.worker for local `k3d` builds. */
  defaultDockerfilePath?: string;
  /** Path to built service bundle for local `k3d` builds. */
  defaultServiceBundlePath?: string;
  /** How long (ms) to wait for proxy/worker pods to enter Running. */
  podReadyTimeoutMs?: number;
}

const K8S_CAPABILITIES: DriverCapabilities = {
  kinds: ['scalable', 'managed'],
  environmentKind: 'image',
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
  wakeTimeoutSec: 90,
};

const TERMINAL_WAITING_REASONS = new Set([
  'ErrImagePull',
  'ImagePullBackOff',
  'InvalidImageName',
  'CreateContainerConfigError',
  'CrashLoopBackOff',
]);

const defaultExec = async (
  cmd: string,
  args: string[],
  opts?: { timeoutMs?: number }
) => {
  const res = await execFileAsync(cmd, args, {
    timeout: opts?.timeoutMs ?? 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return { stdout: res.stdout, stderr: res.stderr };
};

const decodePem = (b64?: string, filePath?: string): string | undefined => {
  if (b64) return Buffer.from(b64, 'base64').toString('utf8');
  if (filePath) return readFileSync(filePath, 'utf8');
  return undefined;
};

interface RawKubeconfig {
  'current-context'?: string;
  contexts?: {
    name: string;
    context?: { cluster?: string; user?: string; namespace?: string };
  }[];
  clusters?: {
    name: string;
    cluster?: {
      server?: string;
      'certificate-authority-data'?: string;
      'certificate-authority'?: string;
      'insecure-skip-tls-verify'?: boolean;
    };
  }[];
  users?: {
    name: string;
    user?: {
      token?: string;
      'client-certificate-data'?: string;
      'client-certificate'?: string;
      'client-key-data'?: string;
      'client-key'?: string;
    };
  }[];
}

export async function resolveK8sConnection(
  driverConfig: Record<string, unknown> | undefined,
  defaultNamespace: string,
  execFn: (
    cmd: string,
    args: string[],
    opts?: { timeoutMs?: number }
  ) => Promise<{ stdout: string; stderr: string }>
): Promise<K8sConnection> {
  const ctx =
    typeof driverConfig?.context === 'string' && driverConfig.context.trim()
      ? assertSafeTokenArg(driverConfig.context.trim(), 'context')
      : undefined;
  const kubeconfig =
    typeof driverConfig?.kubeconfig === 'string' &&
    driverConfig.kubeconfig.trim()
      ? assertSafeTokenArg(driverConfig.kubeconfig.trim(), 'kubeconfig')
      : undefined;
  const namespace =
    typeof driverConfig?.namespace === 'string' && driverConfig.namespace.trim()
      ? sanitizeName(driverConfig.namespace.trim(), 63)
      : defaultNamespace;

  const args = ['config', 'view', '--minify', '--raw', '-o', 'json'];
  if (ctx) args.push('--context', ctx);
  if (kubeconfig) args.push('--kubeconfig', kubeconfig);

  const { stdout } = await execFn('kubectl', args);
  const cfg = JSON.parse(stdout) as RawKubeconfig;
  const activeCtxName = ctx ?? cfg['current-context'];
  const ctxObj =
    cfg.contexts?.find((c) => c.name === activeCtxName) ?? cfg.contexts?.[0];
  const clusterObj =
    cfg.clusters?.find((c) => c.name === ctxObj?.context?.cluster) ??
    cfg.clusters?.[0];
  const userObj =
    cfg.users?.find((u) => u.name === ctxObj?.context?.user) ?? cfg.users?.[0];

  const server = clusterObj?.cluster?.server?.replace(/\/+$/, '');
  if (!server) {
    throw new Error('No Kubernetes cluster server configured in kubeconfig.');
  }

  return {
    server,
    context: ctxObj?.name ?? activeCtxName,
    namespace,
    ca: decodePem(
      clusterObj?.cluster?.['certificate-authority-data'],
      clusterObj?.cluster?.['certificate-authority']
    ),
    cert: decodePem(
      userObj?.user?.['client-certificate-data'],
      userObj?.user?.['client-certificate']
    ),
    key: decodePem(
      userObj?.user?.['client-key-data'],
      userObj?.user?.['client-key']
    ),
    bearerToken: userObj?.user?.token,
    rejectUnauthorized: !clusterObj?.cluster?.['insecure-skip-tls-verify'],
  };
}

interface K8sResponse<T = unknown> {
  status: number;
  body: T;
  raw: string;
}

export function k8sRequest<T = unknown>(
  conn: K8sConnection,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
  timeoutMs = 30_000
): Promise<K8sResponse<T>> {
  return new Promise((resolveReq, rejectReq) => {
    const url = new URL(`${conn.server}${path}`);
    const isHttps = url.protocol === 'https:';
    const payload =
      body === undefined
        ? undefined
        : typeof body === 'string'
          ? body
          : JSON.stringify(body);
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...(conn.bearerToken && { authorization: `Bearer ${conn.bearerToken}` }),
      ...(payload !== undefined && {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(payload)),
      }),
      ...extraHeaders,
    };

    const transport = isHttps ? https : http;
    const req = transport.request(
      {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        timeout: timeoutMs,
        ...(isHttps && {
          ca: conn.ca,
          cert: conn.cert,
          key: conn.key,
          rejectUnauthorized: conn.rejectUnauthorized ?? true,
        }),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', rejectReq);
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let parsed: unknown = raw;
          try {
            parsed = raw ? JSON.parse(raw) : null;
          } catch {
            // Keep raw text (e.g. pod logs).
          }
          resolveReq({
            status: res.statusCode ?? 0,
            body: parsed as T,
            raw,
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(
        new Error(`Kubernetes API request timed out: ${method} ${path}`)
      );
    });
    req.on('error', rejectReq);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const k8sTls = (conn: K8sConnection) =>
  conn.ca || conn.cert || conn.key || conn.rejectUnauthorized === false
    ? {
        ...(conn.ca && { ca: conn.ca }),
        ...(conn.cert && { cert: conn.cert }),
        ...(conn.key && { key: conn.key }),
        ...(conn.rejectUnauthorized === false && {
          rejectUnauthorized: false,
        }),
      }
    : undefined;

const SAFE_K8S_SUBDOMAIN =
  /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;

const assertSafeStorageClass = (value: string): string => {
  if (!value || value.length > 253 || !SAFE_K8S_SUBDOMAIN.test(value)) {
    throw new Error(`Invalid Kubernetes storageClass: "${value}"`);
  }
  return value;
};

const parseExternalId = (
  externalId: string,
  fallbackNs: string
): { kind: 'pod' | 'sts'; ns: string; name: string } => {
  const trimmed = externalId.trim();
  const isSts = trimmed.startsWith('sts:');
  const body = isSts ? trimmed.slice(4) : trimmed;
  const parts = body.split('/');
  if (parts.length > 2) {
    throw new Error(`Invalid Kubernetes externalId: "${externalId}"`);
  }
  const [rawNs, rawName] = parts.length === 2 ? parts : [fallbackNs, body];
  return {
    kind: isSts ? 'sts' : 'pod',
    ns: assertSafeK8sName(rawNs ?? '', 'namespace'),
    name: assertSafeK8sName(
      rawName ?? '',
      isSts ? 'statefulset name' : 'pod name'
    ),
  };
};

const pvcName = (diskId: string) => `ak-pvc-${sanitizeName(diskId, 32)}`;
const managedStsName = (instanceId: string) =>
  `ak-managed-${sanitizeName(instanceId, 36)}`;

export function createK8sDriver(options: K8sDriverOptions = {}): ElasticDriver {
  const execFn = options.exec ?? defaultExec;
  const defaultNamespace = options.defaultNamespace ?? 'agent-kit-elastic';
  const podReadyTimeoutMs = options.podReadyTimeoutMs ?? 60_000;

  const getConn = async (driverConfig?: Record<string, unknown>) => {
    if (options.connection) {
      const ns =
        typeof driverConfig?.namespace === 'string' &&
        driverConfig.namespace.trim()
          ? sanitizeName(driverConfig.namespace.trim(), 63)
          : options.connection.namespace;
      return { ...options.connection, namespace: ns };
    }
    return resolveK8sConnection(driverConfig, defaultNamespace, execFn);
  };

  const caMapName = (poolId: string) => `ak-ca-${sanitizeName(poolId, 36)}`;
  const proxyName = (poolId: string) => `ak-proxy-${sanitizeName(poolId, 36)}`;
  const proxySecretName = (poolId: string) =>
    `ak-proxy-admin-${sanitizeName(poolId, 32)}`;
  const netPolName = (poolId: string) =>
    `ak-isolate-${sanitizeName(poolId, 36)}`;
  const workerPodName = (instanceId: string) =>
    `ak-worker-${sanitizeName(instanceId, 40)}`;

  const ensureNamespace = async (conn: K8sConnection) => {
    const res = await k8sRequest(
      conn,
      'GET',
      `/api/v1/namespaces/${conn.namespace}`
    );
    if (res.status === 200) return;
    if (res.status === 404) {
      const created = await k8sRequest(conn, 'POST', '/api/v1/namespaces', {
        apiVersion: 'v1',
        kind: 'Namespace',
        metadata: {
          name: conn.namespace,
          labels: { 'agent-kit.elastic': 'true' },
        },
      });
      if (
        (created.status >= 200 && created.status < 300) ||
        created.status === 409
      )
        return;
      throw new Error(
        `Failed to create namespace ${conn.namespace} (${created.status}): ${created.raw}`
      );
    }
    throw new Error(
      `Failed to check namespace ${conn.namespace} (${res.status}): ${res.raw}`
    );
  };

  const upsertResource = async (
    conn: K8sConnection,
    collectionPath: string,
    itemPath: string,
    manifest: Record<string, unknown>
  ) => {
    const putWithVersion = async (resourceVersion?: string) => {
      const copy = structuredClone(manifest);
      if (resourceVersion) {
        copy.metadata = {
          ...((copy.metadata as Record<string, unknown>) ?? {}),
          resourceVersion,
        };
      }
      const put = await k8sRequest(conn, 'PUT', itemPath, copy);
      if (put.status >= 200 && put.status < 300) return put.body;
      throw new Error(`K8s PUT ${itemPath} failed (${put.status}): ${put.raw}`);
    };

    const existing = await k8sRequest<{
      metadata?: { resourceVersion?: string };
    }>(conn, 'GET', itemPath);
    if (existing.status === 200) {
      return putWithVersion(existing.body?.metadata?.resourceVersion);
    }
    const post = await k8sRequest(conn, 'POST', collectionPath, manifest);
    if (post.status >= 200 && post.status < 300) return post.body;
    if (post.status === 409) {
      const latest = await k8sRequest<{
        metadata?: { resourceVersion?: string };
      }>(conn, 'GET', itemPath);
      return putWithVersion(latest.body?.metadata?.resourceVersion);
    }
    throw new Error(
      `K8s POST ${collectionPath} failed (${post.status}): ${post.raw}`
    );
  };

  const inspectWithConn = async (
    conn: K8sConnection,
    ns: string,
    podName: string
  ): Promise<DriverInspectResult> => {
    const res = await k8sRequest<{
      metadata?: { deletionTimestamp?: string };
      status?: {
        phase?: string;
        containerStatuses?: {
          ready?: boolean;
          state?: {
            running?: unknown;
            terminated?: { exitCode?: number; reason?: string };
            waiting?: { reason?: string; message?: string };
          };
        }[];
      };
    }>(conn, 'GET', `/api/v1/namespaces/${ns}/pods/${podName}`);
    if (res.status === 404) return { state: 'missing' };
    if (res.status !== 200)
      return { state: 'missing', message: `HTTP ${res.status}` };

    // A pod with `deletionTimestamp` is still terminating (e.g. after StatefulSet scale-down);
    // never report it as `running` or as a crashed startup while waiting for replacement.
    if (res.body?.metadata?.deletionTimestamp) {
      return { state: 'creating', message: 'Pod is terminating' };
    }

    const phase = res.body?.status?.phase;
    const cs = res.body?.status?.containerStatuses?.[0];
    const term = cs?.state?.terminated;
    if (term) {
      if (term.reason === 'OOMKilled' || term.exitCode === 137) {
        return {
          state: 'oom',
          oomKilled: true,
          exitCode: term.exitCode ?? 137,
          message: 'Pod was killed for exceeding its memory limit.',
        };
      }
      return {
        state: 'exited',
        exitCode: term.exitCode ?? 0,
        message: term.reason,
      };
    }
    if (phase === 'Running' && cs?.state?.running) {
      return { state: 'running' };
    }
    if (phase === 'Failed') {
      return { state: 'exited', exitCode: 1 };
    }
    const waitReason = cs?.state?.waiting?.reason;
    if (waitReason && TERMINAL_WAITING_REASONS.has(waitReason)) {
      return {
        state: 'exited',
        exitCode: 1,
        message: cs?.state?.waiting?.message
          ? `${waitReason}: ${cs.state.waiting.message}`
          : waitReason,
      };
    }
    return {
      state: 'creating',
      message: waitReason,
    };
  };

  return {
    id: 'k8s',
    name: 'Kubernetes',
    capabilities: K8S_CAPABILITIES,

    async probe(driverConfig): Promise<ElasticDriverInfo> {
      try {
        const conn = await getConn(driverConfig);
        const res = await k8sRequest<{ gitVersion?: string }>(
          conn,
          'GET',
          '/version',
          undefined,
          undefined,
          8_000
        );
        if (res.status !== 200) {
          throw new Error(`API server returned HTTP ${res.status}`);
        }
        const ver = res.body?.gitVersion;
        const label = conn.context
          ? `Kubernetes (${conn.context}${ver ? ` · ${ver}` : ''})`
          : ver
            ? `Kubernetes (${ver})`
            : 'Kubernetes';
        return {
          id: 'k8s',
          name: label,
          ok: true,
          capabilities: K8S_CAPABILITIES,
        };
      } catch (err) {
        return {
          id: 'k8s',
          name: 'Kubernetes',
          ok: false,
          error: (err as Error).message,
          capabilities: K8S_CAPABILITIES,
        };
      }
    },

    async buildImage(
      req: DriverBuildRequest,
      onLog: (line: string) => void
    ): Promise<{ imageTag: string }> {
      const docker = createDockerDriver({
        defaultDockerfilePath: options.defaultDockerfilePath,
        defaultServiceBundlePath: options.defaultServiceBundlePath,
      });
      const built = await docker.buildImage!(req, onLog);
      const conn = await getConn(req.driverConfig).catch(() => null);
      if (conn?.context?.startsWith('k3d-')) {
        const cluster = conn.context.slice(4);
        onLog(`Importing ${built.imageTag} into k3d cluster "${cluster}"...`);
        const { stdout, stderr } = await execFn(
          'k3d',
          ['image', 'import', built.imageTag, '-c', cluster],
          { timeoutMs: 600_000 }
        );
        for (const line of `${stdout}\n${stderr}`.split(/\r?\n/)) {
          if (line.trim()) onLog(line);
        }
      }
      return built;
    },

    async ensurePoolProxy(
      req: DriverPoolProxyRequest
    ): Promise<DriverPoolProxyHandle> {
      const image = assertSafeTokenArg(req.image, 'image');
      const conn = await getConn(req.driverConfig);
      await ensureNamespace(conn);

      const ns = conn.namespace;
      const pName = proxyName(req.poolId);
      const secName = proxySecretName(req.poolId);
      const caName = caMapName(req.poolId);
      const npName = netPolName(req.poolId);
      const poolLabel = sanitizeName(req.poolId, 63);

      // 1. CA ConfigMap (mounted read-only into worker pods).
      await upsertResource(
        conn,
        `/api/v1/namespaces/${ns}/configmaps`,
        `/api/v1/namespaces/${ns}/configmaps/${caName}`,
        {
          apiVersion: 'v1',
          kind: 'ConfigMap',
          metadata: {
            name: caName,
            namespace: ns,
            labels: {
              'agent-kit.elastic': 'true',
              'agent-kit.pool': poolLabel,
            },
            annotations: { 'agent-kit.io/pool-id': req.poolId },
          },
          data: {
            'ca.crt': req.config.caCertPem,
          },
        }
      );

      // 2. Proxy Admin Secret (keeps admin token out of plaintext Deployment spec).
      await upsertResource(
        conn,
        `/api/v1/namespaces/${ns}/secrets`,
        `/api/v1/namespaces/${ns}/secrets/${secName}`,
        {
          apiVersion: 'v1',
          kind: 'Secret',
          type: 'Opaque',
          metadata: {
            name: secName,
            namespace: ns,
            labels: {
              'agent-kit.elastic': 'true',
              'agent-kit.pool': poolLabel,
            },
            annotations: { 'agent-kit.io/pool-id': req.poolId },
          },
          stringData: { token: req.adminToken },
        }
      );

      // 3. Proxy Deployment (`Recreate` + readinessProbe so PUT /admin/config never hits a terminating pod).
      await upsertResource(
        conn,
        `/apis/apps/v1/namespaces/${ns}/deployments`,
        `/apis/apps/v1/namespaces/${ns}/deployments/${pName}`,
        {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          metadata: {
            name: pName,
            namespace: ns,
            labels: {
              'agent-kit.elastic': 'true',
              'agent-kit.elastic-role': 'proxy',
              'agent-kit.pool': poolLabel,
            },
            annotations: { 'agent-kit.io/pool-id': req.poolId },
          },
          spec: {
            replicas: 1,
            strategy: { type: 'Recreate' },
            selector: {
              matchLabels: {
                'agent-kit.elastic-role': 'proxy',
                'agent-kit.pool': poolLabel,
              },
            },
            template: {
              metadata: {
                labels: {
                  'agent-kit.elastic': 'true',
                  'agent-kit.elastic-role': 'proxy',
                  'agent-kit.pool': poolLabel,
                },
                annotations: { 'agent-kit.io/pool-id': req.poolId },
              },
              spec: {
                automountServiceAccountToken: false,
                securityContext: { runAsNonRoot: true, runAsUser: 1000 },
                containers: [
                  {
                    name: 'egress-proxy',
                    image,
                    imagePullPolicy: 'IfNotPresent',
                    args: [
                      'agent-kit',
                      'egress-proxy',
                      '--proxy-host',
                      '0.0.0.0',
                      '--proxy-port',
                      String(DEFAULT_PROXY_PORT),
                      '--admin-host',
                      '0.0.0.0',
                      '--admin-port',
                      String(DEFAULT_PROXY_ADMIN_PORT),
                    ],
                    env: [
                      {
                        name: 'AGENT_KIT_PROXY_ADMIN_TOKEN',
                        valueFrom: {
                          secretKeyRef: { name: secName, key: 'token' },
                        },
                      },
                    ],
                    ports: [
                      { name: 'proxy', containerPort: DEFAULT_PROXY_PORT },
                      {
                        name: 'admin',
                        containerPort: DEFAULT_PROXY_ADMIN_PORT,
                      },
                    ],
                    readinessProbe: {
                      tcpSocket: { port: DEFAULT_PROXY_ADMIN_PORT },
                      initialDelaySeconds: 1,
                      periodSeconds: 2,
                    },
                    securityContext: {
                      allowPrivilegeEscalation: false,
                      capabilities: { drop: ['ALL'] },
                    },
                    resources: {
                      requests: { cpu: '100m', memory: '128Mi' },
                      limits: { cpu: '1', memory: '512Mi' },
                    },
                  },
                ],
              },
            },
          },
        }
      );

      // 4. ClusterIP Service for the proxy (so we can read its literal ClusterIP).
      let svc = await k8sRequest<{ spec?: { clusterIP?: string } }>(
        conn,
        'GET',
        `/api/v1/namespaces/${ns}/services/${pName}`
      );
      if (svc.status === 404) {
        svc = await k8sRequest<{ spec?: { clusterIP?: string } }>(
          conn,
          'POST',
          `/api/v1/namespaces/${ns}/services`,
          {
            apiVersion: 'v1',
            kind: 'Service',
            metadata: {
              name: pName,
              namespace: ns,
              labels: {
                'agent-kit.elastic': 'true',
                'agent-kit.elastic-role': 'proxy',
                'agent-kit.pool': poolLabel,
              },
              annotations: { 'agent-kit.io/pool-id': req.poolId },
            },
            spec: {
              type: 'ClusterIP',
              selector: {
                'agent-kit.elastic-role': 'proxy',
                'agent-kit.pool': poolLabel,
              },
              ports: [
                {
                  name: 'proxy',
                  port: DEFAULT_PROXY_PORT,
                  targetPort: DEFAULT_PROXY_PORT,
                },
                {
                  name: 'admin',
                  port: DEFAULT_PROXY_ADMIN_PORT,
                  targetPort: DEFAULT_PROXY_ADMIN_PORT,
                },
              ],
            },
          }
        );
      }
      if (svc.status < 200 || svc.status >= 300) {
        throw new Error(
          `Failed to ensure proxy Service ${pName} (${svc.status}): ${svc.raw}`
        );
      }
      const clusterIp = svc.body?.spec?.clusterIP;
      if (!clusterIp || clusterIp === 'None') {
        throw new Error(`Proxy Service ${pName} has no ClusterIP.`);
      }

      // 5. NetworkPolicy isolating worker pods so ONLY egress to this pool's proxy:3128 is allowed.
      await upsertResource(
        conn,
        `/apis/networking.k8s.io/v1/namespaces/${ns}/networkpolicies`,
        `/apis/networking.k8s.io/v1/namespaces/${ns}/networkpolicies/${npName}`,
        {
          apiVersion: 'networking.k8s.io/v1',
          kind: 'NetworkPolicy',
          metadata: {
            name: npName,
            namespace: ns,
            labels: {
              'agent-kit.elastic': 'true',
              'agent-kit.pool': poolLabel,
            },
            annotations: { 'agent-kit.io/pool-id': req.poolId },
          },
          spec: {
            podSelector: {
              matchLabels: {
                'agent-kit.elastic-role': 'worker',
                'agent-kit.pool': poolLabel,
              },
            },
            policyTypes: ['Ingress', 'Egress'],
            ingress: [
              {
                ports: [{ protocol: 'TCP', port: DEFAULT_WORKER_PORT }],
              },
            ],
            egress: [
              {
                to: [
                  {
                    podSelector: {
                      matchLabels: {
                        'agent-kit.elastic-role': 'proxy',
                        'agent-kit.pool': poolLabel,
                      },
                    },
                  },
                ],
                ports: [{ protocol: 'TCP', port: DEFAULT_PROXY_PORT }],
              },
            ],
          },
        }
      );

      // 6. Wait for proxy admin readiness via K8s Service Proxy and push `PUT /admin/config`.
      const adminProxyBase = `/api/v1/namespaces/${ns}/services/http:${pName}:${DEFAULT_PROXY_ADMIN_PORT}/proxy`;
      const deadline = Date.now() + podReadyTimeoutMs;
      let ready = false;
      while (Date.now() < deadline) {
        const h = await k8sRequest(
          conn,
          'GET',
          `${adminProxyBase}/admin/health`,
          undefined,
          { [PROXY_ADMIN_TOKEN_HEADER]: req.adminToken },
          5_000
        ).catch(() => null);
        if (h && h.status === 200) {
          ready = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      if (!ready) {
        throw new Error(
          `Kubernetes egress proxy ${pName} did not become ready.`
        );
      }

      const cfgRes = await k8sRequest(
        conn,
        'PUT',
        `${adminProxyBase}/admin/config`,
        req.config,
        { [PROXY_ADMIN_TOKEN_HEADER]: req.adminToken }
      );
      if (cfgRes.status < 200 || cfgRes.status >= 300) {
        throw new Error(
          `Failed to configure K8s egress proxy (${cfgRes.status}): ${cfgRes.raw}`
        );
      }

      const userEnc = encodeURIComponent(req.config.proxyUser);
      const passEnc = encodeURIComponent(req.config.proxyPassword);
      return {
        poolId: req.poolId,
        proxyExternalId: `${ns}/${pName}`,
        adminUrl: `${conn.server}${adminProxyBase}`,
        adminToken: req.adminToken,
        adminHeaders: conn.bearerToken
          ? { authorization: `Bearer ${conn.bearerToken}` }
          : undefined,
        tls: k8sTls(conn),
        workerProxyUrl: `http://${userEnc}:${passEnc}@${clusterIp}:${DEFAULT_PROXY_PORT}`,
        networkId: ns,
        caCertPem: req.config.caCertPem,
      };
    },

    async removePoolProxy(poolId, driverConfig): Promise<void> {
      const conn = await getConn(driverConfig);
      const ns = conn.namespace;
      await Promise.all([
        k8sRequest(
          conn,
          'DELETE',
          `/apis/apps/v1/namespaces/${ns}/deployments/${proxyName(poolId)}`
        ).catch(() => {}),
        k8sRequest(
          conn,
          'DELETE',
          `/api/v1/namespaces/${ns}/services/${proxyName(poolId)}`
        ).catch(() => {}),
        k8sRequest(
          conn,
          'DELETE',
          `/apis/networking.k8s.io/v1/namespaces/${ns}/networkpolicies/${netPolName(poolId)}`
        ).catch(() => {}),
        k8sRequest(
          conn,
          'DELETE',
          `/api/v1/namespaces/${ns}/configmaps/${caMapName(poolId)}`
        ).catch(() => {}),
        k8sRequest(
          conn,
          'DELETE',
          `/api/v1/namespaces/${ns}/secrets/${proxySecretName(poolId)}`
        ).catch(() => {}),
      ]);
    },

    async create(req: DriverCreateRequest): Promise<DriverInstanceHandle> {
      const image = assertSafeTokenArg(req.image, 'image');
      const conn = await getConn(req.driverConfig);
      await ensureNamespace(conn);
      const ns = conn.namespace;
      const isManaged = req.kind === 'managed' || Boolean(req.persistentDiskId);
      const podName = isManaged
        ? `${managedStsName(req.instanceId)}-0`
        : workerPodName(req.instanceId);
      const stsName = isManaged ? managedStsName(req.instanceId) : null;
      const diskId = isManaged
        ? assertSafeTokenArg(
            req.persistentDiskId || req.poolId,
            'persistentDiskId'
          )
        : null;
      const poolLabel = sanitizeName(req.poolId, 63);
      const envMap = buildWorkerContainerEnv(req);

      const resources: {
        requests: Record<string, string>;
        limits: Record<string, string>;
      } = { requests: {}, limits: {} };
      if (req.limits.cpu && req.limits.cpu > 0) {
        const limitMilli = Math.max(10, Math.round(req.limits.cpu * 1000));
        const reqMilli = Math.min(
          limitMilli,
          Math.max(100, Math.round(limitMilli / 4))
        );
        resources.requests.cpu = `${reqMilli}m`;
        resources.limits.cpu = `${limitMilli}m`;
      }
      if (req.limits.memoryMb && req.limits.memoryMb > 0) {
        const limitMb = Math.max(32, Math.floor(req.limits.memoryMb));
        const reqMb = Math.min(limitMb, Math.max(256, Math.round(limitMb / 2)));
        resources.requests.memory = `${reqMb}Mi`;
        resources.limits.memory = `${limitMb}Mi`;
      }

      const volumes: Record<string, unknown>[] = [];
      const volumeMounts: Record<string, unknown>[] = [];
      if (req.poolProxy) {
        volumes.push({
          name: 'agent-kit-ca',
          configMap: { name: caMapName(req.poolId) },
        });
        volumeMounts.push({
          name: 'agent-kit-ca',
          mountPath: '/etc/agent-kit',
          readOnly: true,
        });
      }

      if (isManaged && diskId && stsName) {
        const claimName = pvcName(diskId);
        const existingPvc = await k8sRequest(
          conn,
          'GET',
          `/api/v1/namespaces/${ns}/persistentvolumeclaims/${claimName}`
        );
        if (existingPvc.status === 404) {
          const rawDiskGb = req.limits.diskGb;
          const storageGb =
            typeof rawDiskGb === 'number' && Number.isFinite(rawDiskGb)
              ? Math.max(1, Math.floor(rawDiskGb))
              : 10;
          const storageClass =
            typeof req.driverConfig?.storageClass === 'string' &&
            req.driverConfig.storageClass.trim()
              ? assertSafeStorageClass(req.driverConfig.storageClass.trim())
              : undefined;
          const pvcManifest = {
            apiVersion: 'v1',
            kind: 'PersistentVolumeClaim',
            metadata: {
              name: claimName,
              namespace: ns,
              labels: {
                'agent-kit.elastic': 'true',
                'agent-kit.disk': sanitizeName(diskId, 63),
              },
              annotations: {
                'agent-kit.io/disk-id': diskId,
              },
            },
            spec: {
              accessModes: ['ReadWriteOnce'],
              ...(storageClass && { storageClassName: storageClass }),
              resources: {
                requests: { storage: `${storageGb}Gi` },
              },
            },
          };
          const createdPvc = await k8sRequest(
            conn,
            'POST',
            `/api/v1/namespaces/${ns}/persistentvolumeclaims`,
            pvcManifest
          );
          if (
            createdPvc.status !== 409 &&
            (createdPvc.status < 200 || createdPvc.status >= 300)
          ) {
            throw new Error(
              `Failed to create PVC ${claimName} (${createdPvc.status}): ${createdPvc.raw}`
            );
          }
        } else if (existingPvc.status !== 200) {
          throw new Error(
            `Failed to inspect PVC ${claimName} (${existingPvc.status}): ${existingPvc.raw}`
          );
        }

        volumes.push({
          name: 'managed-disk',
          persistentVolumeClaim: { claimName },
        });
        volumeMounts.push(
          {
            name: 'managed-disk',
            mountPath: '/workspace',
            subPath: 'workspace',
          },
          {
            name: 'managed-disk',
            mountPath: '/var/lib/agent-kit',
            subPath: 'agent-kit',
          }
        );
      }

      const containerSpec = {
        name: 'worker',
        image,
        imagePullPolicy: 'IfNotPresent',
        args: [
          'agent-kit',
          'worker',
          '--host',
          '0.0.0.0',
          '--port',
          String(DEFAULT_WORKER_PORT),
        ],
        env: Object.entries(envMap).map(([name, value]) => ({
          name,
          value,
        })),
        ports: [{ name: 'worker', containerPort: DEFAULT_WORKER_PORT }],
        securityContext: {
          allowPrivilegeEscalation: false,
          capabilities: { drop: ['ALL'] },
        },
        ...(Object.keys(resources.limits).length > 0 && { resources }),
        ...(volumeMounts.length > 0 && { volumeMounts }),
      };

      const podLabels = {
        'agent-kit.elastic': 'true',
        'agent-kit.elastic-role': 'worker',
        'agent-kit.elastic-kind': isManaged ? 'managed' : 'scalable',
        'agent-kit.pool': poolLabel,
        'agent-kit.instance': sanitizeName(req.instanceId, 63),
        ...(diskId && { 'agent-kit.disk': sanitizeName(diskId, 63) }),
      };
      const podAnnotations = {
        'agent-kit.io/pool-id': req.poolId,
        'agent-kit.io/instance-id': req.instanceId,
        ...(diskId && { 'agent-kit.io/disk-id': diskId }),
      };

      if (isManaged && stsName) {
        const stsManifest = {
          apiVersion: 'apps/v1',
          kind: 'StatefulSet',
          metadata: {
            name: stsName,
            namespace: ns,
            labels: podLabels,
            annotations: podAnnotations,
          },
          spec: {
            serviceName: stsName,
            replicas: 1,
            selector: {
              matchLabels: {
                'agent-kit.elastic': 'true',
                'agent-kit.elastic-kind': 'managed',
                'agent-kit.instance': sanitizeName(req.instanceId, 63),
              },
            },
            template: {
              metadata: {
                labels: podLabels,
                annotations: podAnnotations,
              },
              spec: {
                automountServiceAccountToken: false,
                enableServiceLinks: false,
                securityContext: {
                  runAsNonRoot: true,
                  runAsUser: 1000,
                  runAsGroup: 1000,
                  fsGroup: 1000,
                  fsGroupChangePolicy: 'OnRootMismatch',
                },
                containers: [containerSpec],
                ...(volumes.length > 0 && { volumes }),
              },
            },
          },
        };
        await upsertResource(
          conn,
          `/apis/apps/v1/namespaces/${ns}/statefulsets`,
          `/apis/apps/v1/namespaces/${ns}/statefulsets/${stsName}`,
          stsManifest
        );
      } else {
        const podManifest = {
          apiVersion: 'v1',
          kind: 'Pod',
          metadata: {
            name: podName,
            namespace: ns,
            labels: podLabels,
            annotations: podAnnotations,
          },
          spec: {
            restartPolicy: 'Never',
            automountServiceAccountToken: false,
            enableServiceLinks: false,
            securityContext: { runAsNonRoot: true, runAsUser: 1000 },
            containers: [containerSpec],
            ...(volumes.length > 0 && { volumes }),
          },
        };

        const created = await k8sRequest(
          conn,
          'POST',
          `/api/v1/namespaces/${ns}/pods`,
          podManifest
        );
        if (created.status < 200 || created.status >= 300) {
          throw new Error(
            `Failed to create worker Pod ${podName} (${created.status}): ${created.raw}`
          );
        }
      }

      // Wait until the Pod reaches Running, reusing `conn` and cleaning up on failure/timeout.
      try {
        const deadline = Date.now() + podReadyTimeoutMs;
        let ready = false;
        let lastStatus: DriverInspectResult = { state: 'creating' };
        while (Date.now() < deadline) {
          lastStatus = await inspectWithConn(conn, ns, podName);
          if (lastStatus.state === 'running') {
            ready = true;
            break;
          }
          if (lastStatus.state === 'oom' || lastStatus.state === 'exited') {
            throw new Error(
              lastStatus.message ??
                `Worker Pod ${podName} terminated during startup (${lastStatus.state}).`
            );
          }
          await new Promise((r) => setTimeout(r, 250));
        }
        if (!ready) {
          throw new Error(
            `Worker Pod ${podName} did not become ready within ${Math.round(podReadyTimeoutMs / 1000)}s${lastStatus.message ? ` (${lastStatus.message})` : ''}.`
          );
        }
      } catch (err) {
        if (isManaged && stsName) {
          await k8sRequest(
            conn,
            'DELETE',
            `/apis/apps/v1/namespaces/${ns}/statefulsets/${stsName}`
          ).catch(() => {});
        } else {
          await k8sRequest(
            conn,
            'DELETE',
            `/api/v1/namespaces/${ns}/pods/${podName}?gracePeriodSeconds=0`
          ).catch(() => {});
        }
        throw err;
      }

      const proxyPath = `/api/v1/namespaces/${ns}/pods/http:${podName}:${DEFAULT_WORKER_PORT}/proxy`;
      const wsServer = conn.server.replace(/^http/, 'ws');
      const authHeaders = conn.bearerToken
        ? { authorization: `Bearer ${conn.bearerToken}` }
        : undefined;

      return {
        externalId:
          isManaged && stsName ? `sts:${ns}/${stsName}` : `${ns}/${podName}`,
        workerUrl: `${conn.server}${proxyPath}`,
        workerHeaders: authHeaders,
        wsUrl: `${wsServer}${proxyPath}/ws`,
        wsHeaders: authHeaders,
        tls: k8sTls(conn),
      };
    },

    async destroy(externalId, driverConfig): Promise<void> {
      const conn = await getConn(driverConfig);
      const parsed = parseExternalId(externalId, conn.namespace);
      if (parsed.kind === 'sts') {
        await k8sRequest(
          conn,
          'DELETE',
          `/apis/apps/v1/namespaces/${parsed.ns}/statefulsets/${parsed.name}`
        ).catch(() => {});
        return;
      }
      await k8sRequest(
        conn,
        'DELETE',
        `/api/v1/namespaces/${parsed.ns}/pods/${parsed.name}?gracePeriodSeconds=0`
      ).catch(() => {});
    },

    async inspect(externalId, driverConfig): Promise<DriverInspectResult> {
      const conn = await getConn(driverConfig);
      const parsed = parseExternalId(externalId, conn.namespace);
      if (parsed.kind === 'sts') {
        const res = await k8sRequest<{
          spec?: { replicas?: number };
          status?: { readyReplicas?: number };
        }>(
          conn,
          'GET',
          `/apis/apps/v1/namespaces/${parsed.ns}/statefulsets/${parsed.name}`
        );
        if (res.status === 404) return { state: 'missing' };
        if (res.status !== 200) {
          return {
            state: 'missing',
            message: `K8s inspect statefulset failed (${res.status})`,
          };
        }
        if ((res.body?.spec?.replicas ?? 0) === 0) {
          return { state: 'sleeping' };
        }
        return inspectWithConn(conn, parsed.ns, `${parsed.name}-0`);
      }
      return inspectWithConn(conn, parsed.ns, parsed.name);
    },

    async list(poolId, driverConfig): Promise<DriverListedInstance[]> {
      const conn = await getConn(driverConfig);
      const ns = conn.namespace;
      const selector = poolId
        ? `agent-kit.elastic=true,agent-kit.pool=${sanitizeName(poolId, 63)}`
        : 'agent-kit.elastic=true';
      const [podRes, stsRes] = await Promise.all([
        k8sRequest<{
          items?: {
            metadata?: {
              name?: string;
              namespace?: string;
              labels?: Record<string, string>;
              annotations?: Record<string, string>;
            };
            status?: { phase?: string };
          }[];
        }>(
          conn,
          'GET',
          `/api/v1/namespaces/${ns}/pods?labelSelector=${encodeURIComponent(selector)}`
        ),
        k8sRequest<{
          items?: {
            metadata?: {
              name?: string;
              namespace?: string;
              labels?: Record<string, string>;
              annotations?: Record<string, string>;
            };
            spec?: { replicas?: number };
            status?: { readyReplicas?: number };
          }[];
        }>(
          conn,
          'GET',
          `/apis/apps/v1/namespaces/${ns}/statefulsets?labelSelector=${encodeURIComponent(selector)}`
        ),
      ]);
      if (podRes.status !== 404 && podRes.status !== 200) {
        throw new Error(
          `K8s list pods failed (${podRes.status}): ${podRes.raw}`
        );
      }
      if (stsRes.status !== 404 && stsRes.status !== 200) {
        throw new Error(
          `K8s list statefulsets failed (${stsRes.status}): ${stsRes.raw}`
        );
      }
      const out: DriverListedInstance[] = [];
      for (const p of podRes.status === 200 ? (podRes.body?.items ?? []) : []) {
        const labels = p.metadata?.labels ?? {};
        // Skip Pods owned by Managed StatefulSets (listed below as `sts:<ns>/<name>`).
        if (labels['agent-kit.elastic-kind'] === 'managed') continue;
        const annotations = p.metadata?.annotations ?? {};
        const name = p.metadata?.name ?? '';
        const podNs = p.metadata?.namespace ?? ns;
        out.push({
          externalId: `${podNs}/${name}`,
          poolId:
            annotations['agent-kit.io/pool-id'] ??
            labels['agent-kit.pool'] ??
            '',
          instanceId:
            annotations['agent-kit.io/instance-id'] ??
            labels['agent-kit.instance'] ??
            name,
          role:
            labels['agent-kit.elastic-role'] === 'proxy' ? 'proxy' : 'worker',
          running: p.status?.phase === 'Running',
        });
      }
      if (stsRes.status === 200) {
        for (const s of stsRes.body?.items ?? []) {
          const labels = s.metadata?.labels ?? {};
          const annotations = s.metadata?.annotations ?? {};
          const name = s.metadata?.name ?? '';
          const stsNs = s.metadata?.namespace ?? ns;
          out.push({
            externalId: `sts:${stsNs}/${name}`,
            poolId:
              annotations['agent-kit.io/pool-id'] ??
              labels['agent-kit.pool'] ??
              '',
            instanceId:
              annotations['agent-kit.io/instance-id'] ??
              labels['agent-kit.instance'] ??
              name,
            role: 'worker',
            running: (s.status?.readyReplicas ?? 0) > 0,
          });
        }
      }
      return out;
    },

    async logs(externalId, tail = 200, driverConfig): Promise<string> {
      const conn = await getConn(driverConfig);
      const parsed = parseExternalId(externalId, conn.namespace);
      const podName = parsed.kind === 'sts' ? `${parsed.name}-0` : parsed.name;
      const clamped = Math.max(1, Math.min(2000, Math.floor(tail)));
      const res = await k8sRequest<string>(
        conn,
        'GET',
        `/api/v1/namespaces/${parsed.ns}/pods/${podName}/log?tailLines=${clamped}`
      );
      if (res.status !== 200) return '';
      return res.raw;
    },

    async sleep(externalId, driverConfig): Promise<void> {
      const conn = await getConn(driverConfig);
      const parsed = parseExternalId(externalId, conn.namespace);
      if (parsed.kind !== 'sts') {
        throw new Error(
          `Cannot sleep ephemeral Kubernetes Pod "${externalId}" (only Managed StatefulSets support sleep).`
        );
      }
      const res = await k8sRequest(
        conn,
        'PATCH',
        `/apis/apps/v1/namespaces/${parsed.ns}/statefulsets/${parsed.name}/scale`,
        { spec: { replicas: 0 } },
        { 'content-type': 'application/merge-patch+json' }
      );
      if (res.status < 200 || res.status >= 300) {
        throw new Error(
          `Failed to scale StatefulSet ${parsed.name} to 0 (${res.status}): ${res.raw}`
        );
      }
      // Wait briefly until pod-0 terminates so compute is released cleanly.
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const st = await inspectWithConn(conn, parsed.ns, `${parsed.name}-0`);
        if (st.state === 'missing') break;
        await new Promise((r) => setTimeout(r, 250));
      }
    },

    async wake(
      externalId,
      opts?: DriverWakeOptions
    ): Promise<DriverInstanceHandle> {
      const conn = await getConn(opts?.driverConfig);
      const parsed = parseExternalId(externalId, conn.namespace);
      if (parsed.kind !== 'sts') {
        throw new Error(
          `Cannot wake ephemeral Kubernetes Pod "${externalId}" (only Managed StatefulSets support wake).`
        );
      }
      // Refresh proxy env vars on the StatefulSet when a current poolProxy is supplied
      // (e.g. if the ClusterIP Service was recreated while the StatefulSet slept).
      if (opts?.poolProxy?.workerProxyUrl) {
        const stsPath = `/apis/apps/v1/namespaces/${parsed.ns}/statefulsets/${parsed.name}`;
        const existing = await k8sRequest<{
          spec?: {
            template?: {
              spec?: {
                containers?: {
                  name?: string;
                  env?: { name: string; value?: string }[];
                }[];
              };
            };
          };
        }>(conn, 'GET', stsPath);
        if (existing.status === 200) {
          const worker = existing.body?.spec?.template?.spec?.containers?.find(
            (c) => c.name === 'worker'
          );
          const proxyKeys = new Set([
            'HTTP_PROXY',
            'HTTPS_PROXY',
            'http_proxy',
            'https_proxy',
          ]);
          const nextEnv = [
            ...(worker?.env ?? []).filter((e) => !proxyKeys.has(e.name)),
            ...[...proxyKeys].map((name) => ({
              name,
              value: opts.poolProxy!.workerProxyUrl,
            })),
          ];
          await k8sRequest(
            conn,
            'PATCH',
            stsPath,
            {
              spec: {
                template: {
                  spec: {
                    containers: [{ name: 'worker', env: nextEnv }],
                  },
                },
              },
            },
            { 'content-type': 'application/strategic-merge-patch+json' }
          );
        }
      }
      const res = await k8sRequest(
        conn,
        'PATCH',
        `/apis/apps/v1/namespaces/${parsed.ns}/statefulsets/${parsed.name}/scale`,
        { spec: { replicas: 1 } },
        { 'content-type': 'application/merge-patch+json' }
      );
      if (res.status < 200 || res.status >= 300) {
        throw new Error(
          `Failed to scale StatefulSet ${parsed.name} to 1 (${res.status}): ${res.raw}`
        );
      }
      const podName = `${parsed.name}-0`;
      const deadline = Date.now() + podReadyTimeoutMs;
      let ready = false;
      let lastStatus: DriverInspectResult = { state: 'creating' };
      while (Date.now() < deadline) {
        lastStatus = await inspectWithConn(conn, parsed.ns, podName);
        if (lastStatus.state === 'running') {
          ready = true;
          break;
        }
        if (lastStatus.state === 'oom' || lastStatus.state === 'exited') {
          throw new Error(
            lastStatus.message ??
              `Managed Pod ${podName} terminated during wake (${lastStatus.state}).`
          );
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      if (!ready) {
        throw new Error(
          `Managed Pod ${podName} did not become ready within ${Math.round(podReadyTimeoutMs / 1000)}s${lastStatus.message ? ` (${lastStatus.message})` : ''}.`
        );
      }
      const proxyPath = `/api/v1/namespaces/${parsed.ns}/pods/http:${podName}:${DEFAULT_WORKER_PORT}/proxy`;
      const wsServer = conn.server.replace(/^http/, 'ws');
      const authHeaders = conn.bearerToken
        ? { authorization: `Bearer ${conn.bearerToken}` }
        : undefined;
      return {
        externalId: `sts:${parsed.ns}/${parsed.name}`,
        workerUrl: `${conn.server}${proxyPath}`,
        workerHeaders: authHeaders,
        wsUrl: `${wsServer}${proxyPath}/ws`,
        wsHeaders: authHeaders,
        tls: k8sTls(conn),
      };
    },

    async deleteDisk(diskId, driverConfig): Promise<void> {
      const conn = await getConn(driverConfig);
      const claimName = pvcName(assertSafeTokenArg(diskId, 'diskId'));
      await k8sRequest(
        conn,
        'DELETE',
        `/api/v1/namespaces/${conn.namespace}/persistentvolumeclaims/${claimName}`
      ).catch(() => {});
    },
  };
}
