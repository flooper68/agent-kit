import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PROXY_ADMIN_TOKEN_HEADER,
  type ElasticLimits,
  type ProxyPoolConfig,
} from '@agent-kit/protocol';
import { createDockerDriver, type DockerExec } from './docker.ts';

const dirs: string[] = [];
const makeDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'ak-docker-test-'));
  dirs.push(d);
  return d;
};

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const LIMITS: ElasticLimits = {
  maxInstances: 3,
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

describe('createDockerDriver', () => {
  it('probes docker version and handles daemon unavailable cleanly', async () => {
    const okDriver = createDockerDriver({
      exec: async () => ({ stdout: '29.1.3\n', stderr: '' }),
    });
    const ok = await okDriver.probe();
    expect(ok.ok).toBe(true);
    expect(ok.name).toContain('29.1.3');
    expect(ok.capabilities.networkPolicy).toBe(true);

    const badDriver = createDockerDriver({
      exec: async () => {
        throw new Error('Cannot connect to the Docker daemon');
      },
    });
    const bad = await badDriver.probe();
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('Docker daemon');
  });

  it('provisions dual-homed proxy with bridge-only admin bind, isolates worker containers, and rejects flag/env injection', async () => {
    const calls: string[][] = [];
    const putBodies: unknown[] = [];
    const stateDir = makeDir();

    const exec: DockerExec = async (args) => {
      calls.push(args);
      if (args[0] === 'inspect' && args[2] === '{{.Id}}|{{.State.Running}}') {
        throw new Error('No such object');
      }
      if (args[0] === 'run') {
        return { stdout: 'cid_1234567890\n', stderr: '' };
      }
      if (args[0] === 'port') {
        return { stdout: '127.0.0.1:49155\n', stderr: '' };
      }
      if (args[0] === 'inspect' && args[2] === '{{json .State}}') {
        return {
          stdout: JSON.stringify({
            Running: false,
            OOMKilled: true,
            ExitCode: 137,
          }),
          stderr: '',
        };
      }
      if (args[0] === 'ps') {
        return {
          stdout:
            JSON.stringify({
              ID: 'cid_123',
              Labels:
                'agent-kit.elastic=true,agent-kit.pool=pool-a,agent-kit.instance=inst-1,agent-kit.elastic-role=worker',
              State: 'running',
            }) + '\n',
          stderr: '',
        };
      }
      if (args[0] === 'logs') {
        return { stdout: 'worker ready\n', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    };

    const fetchFn = (async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      const url = String(input);
      const headers = init?.headers as Record<string, string> | undefined;
      expect(headers?.[PROXY_ADMIN_TOKEN_HEADER]).toBe('adm-secret');
      if (url.endsWith('/admin/health')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith('/admin/config') && init?.method === 'PUT') {
        putBodies.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const driver = createDockerDriver({ stateDir, exec, fetchFn });

    const proxyCfg: ProxyPoolConfig = {
      poolId: 'pool-a',
      proxyUser: 'pool-a',
      proxyPassword: 'pw+1',
      egressMode: 'allowlist',
      rules: [],
      secrets: { claude: 'real-token' },
      caCertPem:
        '-----BEGIN CERTIFICATE-----\nFAKECA\n-----END CERTIFICATE-----\n',
      caKeyPem:
        '-----BEGIN PRIVATE KEY-----\nFAKEKEY\n-----END PRIVATE KEY-----\n',
    };

    const proxy = await driver.ensurePoolProxy({
      poolId: 'pool-a',
      image: 'agent-kit-worker:base',
      adminToken: 'adm-secret',
      config: proxyCfg,
    });

    expect(proxy.adminUrl).toBe('http://127.0.0.1:49155');
    expect(proxy.networkId).toBe('ak-internal-pool-a');
    expect(proxy.workerProxyUrl).toBe('http://pool-a:pw%2B1@egress-proxy:3128');
    expect(putBodies).toHaveLength(1);

    // Verify `--admin-host first-ipv4` binds admin strictly to bridge interface (never `--internal`).
    const proxyRun = calls.find(
      (c) => c[0] === 'run' && c.includes('egress-proxy')
    )!;
    expect(proxyRun).toContain('127.0.0.1:0:4781');
    expect(proxyRun).toContain('--admin-host');
    expect(proxyRun).toContain('first-ipv4');
    expect(proxyRun).toContain('--cap-drop');
    expect(proxyRun).toContain('ALL');

    // Create worker attached strictly to `--internal` network with CA mount & limits.
    const inst = await driver.create({
      poolId: 'pool-a',
      instanceId: 'inst-1',
      image: 'agent-kit-worker:base',
      workerToken: 'wtok-1',
      limits: LIMITS,
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'dummy-placeholder' },
      poolProxy: proxy,
      machineName: 'Local Docker',
    });

    expect(inst.workerUrl).toBe(
      'http://127.0.0.1:49155/admin/tunnel/ak-worker-inst-1/4780'
    );
    expect(inst.wsUrl).toBe(
      'ws://127.0.0.1:49155/admin/tunnel/ak-worker-inst-1/4780/ws'
    );

    // Rejects flag injection in image / externalId and `=` in env key.
    await expect(
      driver.create({
        poolId: 'pool-a',
        instanceId: 'inst-bad',
        image: '--privileged',
        workerToken: 'wtok',
        limits: LIMITS,
        env: {},
      })
    ).rejects.toThrow(/Invalid image/);
    await expect(
      driver.create({
        poolId: 'pool-a',
        instanceId: 'inst-bad2',
        image: 'agent-kit-worker:base',
        workerToken: 'wtok',
        limits: LIMITS,
        env: { 'HTTP_PROXY=http://evil': '1' },
      })
    ).rejects.toThrow(/Invalid environment variable name/);

    const caFile = join(stateDir, 'ca', 'pool-a.crt');
    expect(existsSync(caFile)).toBe(true);
    expect(readFileSync(caFile, 'utf8')).toContain('FAKECA');

    expect((await driver.inspect(inst.externalId)).state).toBe('oom');
    expect(await driver.list('pool-a')).toEqual([
      {
        externalId: 'cid_123',
        poolId: 'pool-a',
        instanceId: 'inst-1',
        role: 'worker',
        running: true,
      },
    ]);
    expect(await driver.logs(inst.externalId, 50)).toContain('worker ready');

    // Direct worker without proxy publishes 127.0.0.1:0:4780.
    const direct = await driver.create({
      poolId: 'pool-open',
      instanceId: 'inst-direct',
      image: 'agent-kit-worker:base',
      workerToken: 'wtok-2',
      limits: LIMITS,
      env: {},
    });
    expect(direct.workerUrl).toBe('http://127.0.0.1:49155');

    // buildImage hashes both Dockerfile and service bundle.
    const bundleDir = makeDir();
    const bundleFile = join(bundleDir, 'agent-kit.js');
    writeFileSync(bundleFile, 'console.log("v1");');
    const logs: string[] = [];
    const b1 = await driver.buildImage!(
      { dockerfile: 'FROM node:24-slim', serviceBundlePath: bundleFile },
      (l) => logs.push(l)
    );
    writeFileSync(bundleFile, 'console.log("v2");');
    const b2 = await driver.buildImage!(
      { dockerfile: 'FROM node:24-slim', serviceBundlePath: bundleFile },
      (l) => logs.push(l)
    );
    expect(b1.imageTag).not.toBe(b2.imageTag);

    await driver.removePoolProxy('pool-a');
    expect(existsSync(caFile)).toBe(false);
  });

  it('supports managed persistent volumes, sleep/wake lifecycle, sleeping inspect state, and deleteDisk', async () => {
    const calls: string[][] = [];
    let running = true;

    const exec: DockerExec = async (args) => {
      calls.push(args);
      if (args[0] === 'run') return { stdout: 'cid_managed_1\n', stderr: '' };
      if (args[0] === 'stop') {
        running = false;
        return { stdout: 'cid_managed_1\n', stderr: '' };
      }
      if (args[0] === 'start') {
        running = true;
        return { stdout: 'cid_managed_1\n', stderr: '' };
      }
      if (args[0] === 'inspect' && args[2] === '{{json .State}}') {
        return {
          stdout: JSON.stringify({
            Running: running,
            OOMKilled: false,
            ExitCode: 0,
          }),
          stderr: '',
        };
      }
      if (
        args[0] === 'inspect' &&
        args[2] === '{{index .Config.Labels "agent-kit.elastic-kind"}}'
      ) {
        return { stdout: 'managed\n', stderr: '' };
      }
      if (args[0] === 'inspect' && args[2] === '{{.Name}}') {
        return { stdout: '/ak-worker-ins-m1\n', stderr: '' };
      }
      if (args[0] === 'port')
        return { stdout: '127.0.0.1:49201\n', stderr: '' };
      return { stdout: '', stderr: '' };
    };

    const stateDir = makeDir();
    const driver = createDockerDriver({ exec, stateDir });
    expect(driver.capabilities.kinds).toEqual(['scalable', 'managed']);
    expect(driver.capabilities.sleep).toBe(true);
    expect(driver.capabilities.persistentDisk).toBe(true);
    expect(driver.capabilities.browseFolders).toBe(true);

    const inst = await driver.create({
      poolId: 'el_mgr_1',
      instanceId: 'ins_m1',
      kind: 'managed',
      persistentDiskId: 'el_mgr_1',
      image: 'agent-kit-worker:base',
      workerToken: 'wtok-m1',
      limits: LIMITS,
      env: {},
    });
    expect(inst.externalId).toBe('cid_managed_1');
    expect(inst.workerUrl).toBe('http://127.0.0.1:49201');

    // Both named persistent volumes were created and mounted at /workspace and /var/lib/agent-kit.
    const volCreates = calls.filter(
      (c) => c[0] === 'volume' && c[1] === 'create'
    );
    expect(volCreates).toHaveLength(2);
    const runCall = calls.find((c) => c[0] === 'run')!;
    expect(runCall).toContain('agent-kit.elastic-kind=managed');
    expect(runCall.some((a) => a.endsWith(':/workspace'))).toBe(true);
    expect(runCall.some((a) => a.endsWith(':/var/lib/agent-kit'))).toBe(true);

    // Sleep stops the container and inspect reports `sleeping`.
    await driver.sleep!(inst.externalId);
    expect((await driver.inspect(inst.externalId)).state).toBe('sleeping');

    // Wake without poolProxy uses loopback port lookup.
    const wokenDirect = await driver.wake!(inst.externalId);
    expect(wokenDirect.workerUrl).toBe('http://127.0.0.1:49201');

    // Wake with poolProxy recreates the CA cert file on disk before `docker start` and reconnects the network.
    const caPath = join(stateDir, 'ca', 'el-mgr-1-53ff20.crt');
    expect(existsSync(caPath)).toBe(false);
    const woken = await driver.wake!(inst.externalId, {
      poolProxy: {
        poolId: 'el_mgr_1',
        proxyExternalId: 'proxy-1',
        adminUrl: 'http://127.0.0.1:49155',
        adminToken: 'adm-tok',
        workerProxyUrl: 'http://u:p@egress-proxy:3128',
        networkId: 'ak-internal-el-mgr-1',
        caCertPem: 'RECREATED-CA',
      },
    });
    expect((await driver.inspect(inst.externalId)).state).toBe('running');
    expect(woken.workerUrl).toBe(
      'http://127.0.0.1:49155/admin/tunnel/ak-worker-ins-m1/4780'
    );
    expect(
      calls.some(
        (c) =>
          c[0] === 'network' &&
          c[1] === 'connect' &&
          c[2] === '--' &&
          c[3] === 'ak-internal-el-mgr-1'
      )
    ).toBe(true);

    // Rejects flag injection in persistentDiskId / diskId / sleep / wake.
    await expect(
      driver.wake!(inst.externalId, {
        poolProxy: {
          poolId: 'el_mgr_1',
          proxyExternalId: 'proxy-1',
          adminUrl: 'http://127.0.0.1:49155',
          adminToken: 'adm-tok',
          workerProxyUrl: 'http://u:p@egress-proxy:3128',
          caCertPem: 'CA',
        },
      })
    ).rejects.toThrow(/requires poolProxy\.networkId/);
    await expect(driver.deleteDisk!('--bad')).rejects.toThrow(/Invalid diskId/);
    await expect(driver.sleep!('--bad')).rejects.toThrow(/Invalid externalId/);

    // deleteDisk removes both named volumes.
    await driver.deleteDisk!('el_mgr_1');
    expect(
      calls.some(
        (c) =>
          c[0] === 'volume' &&
          c[1] === 'rm' &&
          c.some((a) => a.endsWith('-ws')) &&
          c.some((a) => a.endsWith('-data'))
      )
    ).toBe(true);
  });
});
