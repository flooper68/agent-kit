import type { ElasticDriverInfo } from '@agent-kit/protocol';
import type {
  DriverBuildRequest,
  DriverCreateRequest,
  DriverPoolProxyRequest,
  DriverWakeOptions,
  ElasticDriver,
} from './driver.ts';
import { createCloudflareDriver } from './drivers/cloudflare.ts';
import { createDockerDriver } from './drivers/docker.ts';
import { createK8sDriver } from './drivers/k8s.ts';

// Bundled Elastic Sidecar process (forked by `apps/service` via Node IPC).
// Isolates Docker/K8s/cloud driver SDKs and CLI shells from the main service
// event loop so a driver hang or crash cannot take down active threads.

export type SidecarMethod =
  | 'probeAll'
  | 'probe'
  | 'buildImage'
  | 'ensurePoolProxy'
  | 'removePoolProxy'
  | 'create'
  | 'destroy'
  | 'inspect'
  | 'list'
  | 'logs'
  | 'sleep'
  | 'wake'
  | 'deleteDisk';

export interface SidecarRequest {
  kind: 'req';
  id: string;
  method: SidecarMethod;
  driver?: string;
  params?: Record<string, unknown>;
}

export type SidecarMessage =
  | { kind: 'ready' }
  | { kind: 'res'; id: string; ok: true; result: unknown }
  | { kind: 'res'; id: string; ok: false; error: string }
  | { kind: 'log'; id: string; line: string };

export interface SidecarRegistryOptions {
  stateDir?: string;
  defaultDockerfilePath?: string;
  defaultServiceBundlePath?: string;
  drivers?: ElasticDriver[];
}

export function createDriverRegistry(
  options: SidecarRegistryOptions = {}
): Map<string, ElasticDriver> {
  const list = options.drivers ?? [
    createDockerDriver({
      stateDir: options.stateDir,
      defaultDockerfilePath: options.defaultDockerfilePath,
      defaultServiceBundlePath: options.defaultServiceBundlePath,
    }),
    createK8sDriver({
      defaultDockerfilePath: options.defaultDockerfilePath,
      defaultServiceBundlePath: options.defaultServiceBundlePath,
    }),
    createCloudflareDriver({
      defaultDockerfilePath: options.defaultDockerfilePath,
      defaultServiceBundlePath: options.defaultServiceBundlePath,
    }),
  ];
  return new Map(list.map((d) => [d.id, d]));
}

export async function dispatchSidecarRequest(
  drivers: Map<string, ElasticDriver>,
  req: SidecarRequest,
  onLog: (line: string) => void
): Promise<unknown> {
  const params = req.params ?? {};

  if (req.method === 'probeAll') {
    const results: ElasticDriverInfo[] = await Promise.all(
      [...drivers.values()].map((d) => d.probe())
    );
    return results;
  }

  const driver = req.driver ? drivers.get(req.driver) : undefined;
  if (!driver) {
    throw new Error(`Unknown elastic driver: "${req.driver ?? ''}"`);
  }

  switch (req.method) {
    case 'probe':
      return driver.probe(
        params.driverConfig as Record<string, unknown> | undefined
      );
    case 'buildImage': {
      if (!driver.buildImage) {
        throw new Error(`Driver "${driver.id}" does not build local images.`);
      }
      return driver.buildImage(params.req as DriverBuildRequest, onLog);
    }
    case 'ensurePoolProxy':
      return driver.ensurePoolProxy(params.req as DriverPoolProxyRequest);
    case 'removePoolProxy':
      await driver.removePoolProxy(
        String(params.poolId ?? ''),
        params.driverConfig as Record<string, unknown> | undefined
      );
      return { ok: true };
    case 'create':
      return driver.create(params.req as DriverCreateRequest);
    case 'destroy':
      await driver.destroy(
        String(params.externalId ?? ''),
        params.driverConfig as Record<string, unknown> | undefined
      );
      return { ok: true };
    case 'inspect':
      return driver.inspect(
        String(params.externalId ?? ''),
        params.driverConfig as Record<string, unknown> | undefined
      );
    case 'list':
      return driver.list(
        params.poolId as string | undefined,
        params.driverConfig as Record<string, unknown> | undefined
      );
    case 'logs':
      return driver.logs(
        String(params.externalId ?? ''),
        params.tail as number | undefined,
        params.driverConfig as Record<string, unknown> | undefined
      );
    case 'sleep':
      if (!driver.sleep) {
        throw new Error(`Driver "${driver.id}" does not support sleep.`);
      }
      await driver.sleep(
        String(params.externalId ?? ''),
        params.driverConfig as Record<string, unknown> | undefined
      );
      return { ok: true };
    case 'wake':
      if (!driver.wake) {
        throw new Error(`Driver "${driver.id}" does not support wake.`);
      }
      return driver.wake(
        String(params.externalId ?? ''),
        params.opts as DriverWakeOptions | undefined
      );
    case 'deleteDisk':
      if (!driver.deleteDisk) {
        throw new Error(`Driver "${driver.id}" does not support deleteDisk.`);
      }
      await driver.deleteDisk(
        String(params.diskId ?? ''),
        params.driverConfig as Record<string, unknown> | undefined
      );
      return { ok: true };
    default:
      throw new Error(`Unknown sidecar method: "${String(req.method)}"`);
  }
}

/** Starts the Node IPC sidecar loop when executed as a forked child process. */
export function runSidecarIpc(options: SidecarRegistryOptions = {}) {
  const drivers = createDriverRegistry({
    stateDir: options.stateDir ?? process.env.AGENT_KIT_ELASTIC_STATE_DIR,
    defaultDockerfilePath:
      options.defaultDockerfilePath ?? process.env.AGENT_KIT_WORKER_DOCKERFILE,
    defaultServiceBundlePath:
      options.defaultServiceBundlePath ?? process.env.AGENT_KIT_SERVICE_BUNDLE,
    drivers: options.drivers,
  });

  const send = (msg: SidecarMessage) => {
    if (typeof process.send === 'function' && process.connected) {
      process.send(msg);
    }
  };

  process.on('message', (raw: unknown) => {
    const req = raw as SidecarRequest;
    if (!req || req.kind !== 'req' || typeof req.id !== 'string') return;
    void dispatchSidecarRequest(drivers, req, (line) =>
      send({ kind: 'log', id: req.id, line })
    )
      .then((result) => send({ kind: 'res', id: req.id, ok: true, result }))
      .catch((err: unknown) =>
        send({
          kind: 'res',
          id: req.id,
          ok: false,
          error: (err as Error)?.message ?? String(err),
        })
      );
  });

  const shutdown = () => process.exit(0);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('disconnect', shutdown);

  send({ kind: 'ready' });
}

// Auto-run only when spawned as an IPC child entrypoint.
const isDirectEntry =
  typeof process.send === 'function' &&
  process.argv[1] &&
  (process.argv[1].endsWith('sidecar.ts') ||
    process.argv[1].endsWith('sidecar.js') ||
    process.argv[1].endsWith('elastic-sidecar.js'));
if (isDirectEntry) {
  runSidecarIpc();
}
