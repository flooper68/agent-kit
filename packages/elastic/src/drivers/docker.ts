import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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
  assertSafeTokenArg,
  buildWorkerContainerEnv,
  sanitizeName,
  WORKER_CA_PATH,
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

const execFileAsync = promisify(execFile);

export type DockerExec = (
  args: string[],
  opts?: { timeoutMs?: number }
) => Promise<{ stdout: string; stderr: string }>;

export interface DockerDriverOptions {
  /** Private directory for storing pool CA certs mounted read-only into containers. */
  stateDir?: string;
  /** Path to the bundled `Dockerfile.worker` (used when no custom Dockerfile is set). */
  defaultDockerfilePath?: string;
  /** Path to built `apps/service/dist/agent-kit.js` (or repo root) for default image builds. */
  defaultServiceBundlePath?: string;
  /** Injectable command runner for unit tests. */
  exec?: DockerExec;
  /** Injectable fetch for unit tests. */
  fetchFn?: typeof fetch;
}

const DOCKER_CAPABILITIES: DriverCapabilities = {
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
  wakeTimeoutSec: 45,
};

const defaultExec: DockerExec = async (args, opts) => {
  const res = await execFileAsync('docker', args, {
    timeout: opts?.timeoutMs ?? 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return { stdout: res.stdout, stderr: res.stderr };
};

const parseHostPort = (portOutput: string): number | null => {
  for (const line of portOutput.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const colon = trimmed.lastIndexOf(':');
    if (colon === -1) continue;
    const p = Number(trimmed.slice(colon + 1));
    if (Number.isInteger(p) && p > 0 && p <= 65535) return p;
  }
  return null;
};

const waitForProxyAdmin = async (
  adminUrl: string,
  adminToken: string,
  fetchFn: typeof fetch,
  timeoutMs = 20_000
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  let lastErr = 'proxy did not become ready';
  while (Date.now() < deadline) {
    try {
      const res = await fetchFn(`${adminUrl}/admin/health`, {
        headers: { [PROXY_ADMIN_TOKEN_HEADER]: adminToken },
      });
      if (res.ok) return;
      lastErr = `HTTP ${res.status}`;
    } catch (err) {
      lastErr = (err as Error).message;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Egress proxy failed to start (${lastErr}).`);
};

const resolveBundleFile = (rawPath?: string): string | null => {
  if (!rawPath || !existsSync(rawPath)) return null;
  const st = statSync(rawPath);
  if (st.isFile()) return rawPath;
  if (st.isDirectory()) {
    const candidate = join(rawPath, 'apps', 'service', 'dist', 'agent-kit.js');
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
};

const parseDockerLabels = (raw: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const pair of raw.split(',')) {
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    out[pair.slice(0, eq).trim()] = pair.slice(eq + 1);
  }
  return out;
};

export function createDockerDriver(
  options: DockerDriverOptions = {}
): ElasticDriver {
  const run = options.exec ?? defaultExec;
  const fetchFn = options.fetchFn ?? fetch;
  const stateDir = resolve(
    options.stateDir ?? join(homedir(), '.agent-kit', 'elastic', 'docker')
  );

  const poolNetName = (poolId: string) =>
    `ak-internal-${sanitizeName(poolId, 32)}`;
  const poolProxyName = (poolId: string) =>
    `ak-proxy-${sanitizeName(poolId, 32)}`;
  const workerName = (instanceId: string) =>
    `ak-worker-${sanitizeName(instanceId, 36)}`;

  return {
    id: 'docker',
    name: 'Docker (Local)',
    capabilities: DOCKER_CAPABILITIES,

    async probe(): Promise<ElasticDriverInfo> {
      try {
        const { stdout } = await run([
          'version',
          '--format',
          '{{.Server.Version}}',
        ]);
        const ver = stdout.trim();
        return {
          id: 'docker',
          name: ver ? `Docker (${ver})` : 'Docker (Local)',
          ok: true,
          capabilities: DOCKER_CAPABILITIES,
        };
      } catch (err) {
        return {
          id: 'docker',
          name: 'Docker (Local)',
          ok: false,
          error: (err as Error).message,
          capabilities: DOCKER_CAPABILITIES,
        };
      }
    },

    async buildImage(
      req: DriverBuildRequest,
      onLog: (line: string) => void
    ): Promise<{ imageTag: string }> {
      const dockerfileContent =
        req.dockerfile?.trim() ||
        (options.defaultDockerfilePath &&
        existsSync(options.defaultDockerfilePath)
          ? readFileSync(options.defaultDockerfilePath, 'utf8')
          : '');
      if (!dockerfileContent) {
        throw new Error(
          'No Dockerfile provided and default Dockerfile.worker was not found.'
        );
      }

      const bundleFile = resolveBundleFile(
        req.serviceBundlePath ?? options.defaultServiceBundlePath
      );
      const hasher = createHash('sha256').update(dockerfileContent);
      if (bundleFile) hasher.update(readFileSync(bundleFile));
      const hash = hasher.digest('hex').slice(0, 12);
      const imageTag = assertSafeTokenArg(
        req.imageTag || `agent-kit-worker:${hash}`,
        'imageTag'
      );

      const ctxDir = mkdtempSync(join(tmpdir(), 'ak-docker-build-'));
      try {
        const dfPath = join(ctxDir, 'Dockerfile');
        writeFileSync(dfPath, dockerfileContent, 'utf8');

        if (bundleFile) {
          const dest = join(ctxDir, 'apps', 'service', 'dist', 'agent-kit.js');
          mkdirSync(dirname(dest), { recursive: true });
          copyFileSync(bundleFile, dest);
        }

        if (options.exec) {
          const { stdout, stderr } = await run(
            ['build', '-t', imageTag, '-f', dfPath, ctxDir],
            { timeoutMs: 600_000 }
          );
          for (const line of `${stdout}\n${stderr}`.split(/\r?\n/)) {
            if (line.trim()) onLog(line);
          }
        } else {
          await new Promise<void>((res, rej) => {
            const child = spawn(
              'docker',
              ['build', '-t', imageTag, '-f', dfPath, ctxDir],
              { stdio: ['ignore', 'pipe', 'pipe'] }
            );
            const makeForwarder = () => {
              let partial = '';
              return {
                push(chunk: Buffer) {
                  partial += chunk.toString('utf8');
                  const lines = partial.split(/\r?\n/);
                  partial = lines.pop() ?? '';
                  for (const line of lines) {
                    if (line.trim()) onLog(line);
                  }
                },
                flush() {
                  if (partial.trim()) onLog(partial);
                  partial = '';
                },
              };
            };
            const outBuf = makeForwarder();
            const errBuf = makeForwarder();
            child.stdout.on('data', (c: Buffer) => outBuf.push(c));
            child.stderr.on('data', (c: Buffer) => errBuf.push(c));
            child.on('error', rej);
            child.on('close', (code) => {
              outBuf.flush();
              errBuf.flush();
              if (code === 0) res();
              else rej(new Error(`docker build exited with code ${code}`));
            });
          });
        }
        return { imageTag };
      } finally {
        rmSync(ctxDir, { recursive: true, force: true });
      }
    },

    async ensurePoolProxy(
      req: DriverPoolProxyRequest
    ): Promise<DriverPoolProxyHandle> {
      const image = assertSafeTokenArg(req.image, 'image');
      const netName = poolNetName(req.poolId);
      const proxyName = poolProxyName(req.poolId);

      // 1. Ensure `--internal` Docker network exists (blocks all direct internet egress).
      await run([
        'network',
        'create',
        '--internal',
        '--label',
        'agent-kit.elastic=true',
        '--label',
        `agent-kit.pool=${req.poolId}`,
        netName,
      ]).catch((err: Error) => {
        if (!/already exists/i.test(err.message)) throw err;
      });

      // 2. Reuse existing healthy proxy container when it accepts our adminToken.
      let adminPort: number | null = null;
      let existingId = '';
      let createdFresh = false;
      try {
        const { stdout } = await run([
          'inspect',
          '--format',
          '{{.Id}}|{{.State.Running}}',
          proxyName,
        ]);
        const [id, running] = stdout.trim().split('|');
        if (id && running === 'true') {
          const portRes = await run([
            'port',
            proxyName,
            `${DEFAULT_PROXY_ADMIN_PORT}/tcp`,
          ]);
          const p = parseHostPort(portRes.stdout);
          if (p) {
            const health = await fetchFn(`http://127.0.0.1:${p}/admin/health`, {
              headers: { [PROXY_ADMIN_TOKEN_HEADER]: req.adminToken },
            }).catch(() => null);
            if (health?.ok) {
              // Ensure it is still attached to `--internal` (idempotent).
              await run([
                'network',
                'connect',
                '--alias',
                'egress-proxy',
                netName,
                proxyName,
              ]).catch((err: Error) => {
                if (!/already exists/i.test(err.message)) throw err;
              });
              adminPort = p;
              existingId = id;
            }
          }
        }
      } catch {
        // Container does not exist yet.
      }

      try {
        if (!adminPort) {
          await run(['rm', '-f', proxyName]).catch(() => {});

          // Start dual-homed egress proxy on default bridge ONLY first so
          // `--admin-host first-ipv4` binds :4781 strictly to the bridge IP
          // and NEVER listens on the `--internal` worker network.
          const createRes = await run([
            'run',
            '-d',
            '--init',
            '--name',
            proxyName,
            '--label',
            'agent-kit.elastic=true',
            '--label',
            'agent-kit.elastic-role=proxy',
            '--label',
            `agent-kit.pool=${req.poolId}`,
            '--label',
            `agent-kit.instance=${proxyName}`,
            '--security-opt',
            'no-new-privileges:true',
            '--cap-drop',
            'ALL',
            '--pids-limit',
            '256',
            '--memory',
            '512m',
            '-p',
            `127.0.0.1:0:${DEFAULT_PROXY_ADMIN_PORT}`,
            '-e',
            `AGENT_KIT_PROXY_ADMIN_TOKEN=${req.adminToken}`,
            image,
            'agent-kit',
            'egress-proxy',
            '--proxy-host',
            '0.0.0.0',
            '--proxy-port',
            String(DEFAULT_PROXY_PORT),
            '--admin-host',
            'first-ipv4',
            '--admin-port',
            String(DEFAULT_PROXY_ADMIN_PORT),
          ]);
          existingId = createRes.stdout.trim();
          createdFresh = true;

          const portRes = await run([
            'port',
            proxyName,
            `${DEFAULT_PROXY_ADMIN_PORT}/tcp`,
          ]);
          adminPort = parseHostPort(portRes.stdout);
          if (!adminPort) {
            throw new Error(
              `Could not determine loopback admin port for proxy ${proxyName}.`
            );
          }

          // Wait for adminServer to bind eth0 (bridge IP) BEFORE attaching `--internal`.
          await waitForProxyAdmin(
            `http://127.0.0.1:${adminPort}`,
            req.adminToken,
            fetchFn
          );

          // Now connect the proxy onto `--internal` as `egress-proxy` (:3128 reachable, :4781 unreachable).
          await run([
            'network',
            'connect',
            '--alias',
            'egress-proxy',
            netName,
            proxyName,
          ]);
        }

        const adminUrl = `http://127.0.0.1:${adminPort}`;
        const putRes = await fetchFn(`${adminUrl}/admin/config`, {
          method: 'PUT',
          headers: {
            [PROXY_ADMIN_TOKEN_HEADER]: req.adminToken,
            'content-type': 'application/json',
          },
          body: JSON.stringify(req.config),
        });
        if (!putRes.ok) {
          const body = await putRes.text().catch(() => '');
          throw new Error(
            `Failed to configure egress proxy (${putRes.status}): ${body}`
          );
        }

        const caDir = join(stateDir, 'ca');
        mkdirSync(caDir, { recursive: true, mode: 0o755 });
        const caFile = join(caDir, `${sanitizeName(req.poolId, 32)}.crt`);
        writeFileSync(caFile, req.config.caCertPem, 'utf8');
        chmodSync(caFile, 0o644);

        const userEnc = encodeURIComponent(req.config.proxyUser);
        const passEnc = encodeURIComponent(req.config.proxyPassword);
        return {
          poolId: req.poolId,
          proxyExternalId: existingId || proxyName,
          adminUrl,
          adminToken: req.adminToken,
          workerProxyUrl: `http://${userEnc}:${passEnc}@egress-proxy:${DEFAULT_PROXY_PORT}`,
          networkId: netName,
          caCertPem: req.config.caCertPem,
        };
      } catch (err) {
        if (createdFresh) {
          await run(['rm', '-f', proxyName]).catch(() => {});
        }
        throw err;
      }
    },

    async removePoolProxy(poolId: string): Promise<void> {
      const proxyName = poolProxyName(poolId);
      const netName = poolNetName(poolId);
      await run(['rm', '-f', proxyName]).catch(() => {});
      await run(['network', 'rm', netName]).catch(() => {});
      const caFile = join(stateDir, 'ca', `${sanitizeName(poolId, 32)}.crt`);
      rmSync(caFile, { force: true });
    },

    async create(req: DriverCreateRequest): Promise<DriverInstanceHandle> {
      const image = assertSafeTokenArg(req.image, 'image');
      if (req.poolProxy && !req.poolProxy.networkId) {
        throw new Error(
          'Docker driver requires poolProxy.networkId when poolProxy is set.'
        );
      }

      const name = workerName(req.instanceId);
      const env = buildWorkerContainerEnv(req);
      const isManaged = req.kind === 'managed' || Boolean(req.persistentDiskId);
      const diskId = req.persistentDiskId
        ? assertSafeTokenArg(req.persistentDiskId, 'persistentDiskId')
        : isManaged
          ? assertSafeTokenArg(req.poolId, 'poolId')
          : null;
      const wsVol = diskId ? `ak-vol-${sanitizeName(diskId, 32)}-ws` : null;
      const dataVol = diskId ? `ak-vol-${sanitizeName(diskId, 32)}-data` : null;

      if (diskId && wsVol && dataVol) {
        for (const vol of [wsVol, dataVol]) {
          await run([
            'volume',
            'create',
            '--label',
            'agent-kit.elastic=true',
            '--label',
            `agent-kit.disk=${diskId}`,
            vol,
          ]);
        }
      }

      const args: string[] = [
        'run',
        '-d',
        '--init',
        '--name',
        name,
        '--label',
        'agent-kit.elastic=true',
        '--label',
        'agent-kit.elastic-role=worker',
        '--label',
        `agent-kit.elastic-kind=${isManaged ? 'managed' : 'scalable'}`,
        '--label',
        `agent-kit.pool=${req.poolId}`,
        '--label',
        `agent-kit.instance=${req.instanceId}`,
        ...(diskId ? ['--label', `agent-kit.disk=${diskId}`] : []),
        '--security-opt',
        'no-new-privileges:true',
        '--cap-drop',
        'ALL',
        '--pids-limit',
        '512',
      ];

      if (wsVol && dataVol) {
        args.push('-v', `${wsVol}:/workspace`);
        args.push('-v', `${dataVol}:/var/lib/agent-kit`);
      }

      if (req.limits.cpu && req.limits.cpu > 0) {
        args.push('--cpus', String(req.limits.cpu));
      }
      if (req.limits.memoryMb && req.limits.memoryMb > 0) {
        args.push('--memory', `${Math.floor(req.limits.memoryMb)}m`);
      }

      if (req.poolProxy?.networkId) {
        // Attach ONLY to `--internal` network so direct internet bypass is impossible.
        args.push('--network', req.poolProxy.networkId);
        // Mount root CA cert read-only; explicit chmod ignores restrictive host umask.
        const caDir = join(stateDir, 'ca');
        mkdirSync(caDir, { recursive: true, mode: 0o755 });
        const caFile = join(caDir, `${sanitizeName(req.poolId, 32)}.crt`);
        writeFileSync(caFile, req.poolProxy.caCertPem, 'utf8');
        chmodSync(caFile, 0o644);
        args.push('-v', `${caFile}:${WORKER_CA_PATH}:ro`);
      } else {
        // No proxy isolation requested: publish loopback-only worker control port.
        args.push('-p', `127.0.0.1:0:${DEFAULT_WORKER_PORT}`);
      }

      for (const [k, v] of Object.entries(env)) {
        args.push('-e', `${k}=${v}`);
      }

      args.push(
        image,
        'agent-kit',
        'worker',
        '--host',
        '0.0.0.0',
        '--port',
        String(DEFAULT_WORKER_PORT)
      );

      const { stdout } = await run(args);
      const containerId = stdout.trim() || name;

      if (req.poolProxy) {
        const wsAdmin = req.poolProxy.adminUrl.replace(/^http/, 'ws');
        return {
          externalId: containerId,
          workerUrl: `${req.poolProxy.adminUrl}/admin/tunnel/${name}/${DEFAULT_WORKER_PORT}`,
          workerHeaders: {
            [PROXY_ADMIN_TOKEN_HEADER]: req.poolProxy.adminToken,
          },
          wsUrl: `${wsAdmin}/admin/tunnel/${name}/${DEFAULT_WORKER_PORT}/ws`,
          wsHeaders: {
            [PROXY_ADMIN_TOKEN_HEADER]: req.poolProxy.adminToken,
          },
        };
      }

      try {
        const portRes = await run([
          'port',
          containerId,
          `${DEFAULT_WORKER_PORT}/tcp`,
        ]);
        const hostPort = parseHostPort(portRes.stdout);
        if (!hostPort) {
          throw new Error(
            `Could not determine loopback worker port for container ${name}.`
          );
        }
        return {
          externalId: containerId,
          workerUrl: `http://127.0.0.1:${hostPort}`,
          wsUrl: `ws://127.0.0.1:${hostPort}/ws`,
        };
      } catch (err) {
        await run(['rm', '-f', containerId]).catch(() => {});
        throw err;
      }
    },

    async destroy(externalId: string): Promise<void> {
      const id = assertSafeTokenArg(externalId, 'externalId');
      await run(['rm', '-f', '--', id]).catch(() => {});
    },

    async inspect(externalId: string): Promise<DriverInspectResult> {
      const id = assertSafeTokenArg(externalId, 'externalId');
      try {
        const { stdout } = await run([
          'inspect',
          '--format',
          '{{json .State}}',
          '--',
          id,
        ]);
        const state = JSON.parse(stdout.trim()) as {
          Running?: boolean;
          OOMKilled?: boolean;
          ExitCode?: number;
          Error?: string;
        };
        if (state.Running) {
          let cpuPercent: number | undefined;
          let memoryMb: number | undefined;
          try {
            const st = await run([
              'stats',
              '--no-stream',
              '--format',
              '{{.CPUPerc}}|{{.MemUsage}}',
              '--',
              id,
            ]);
            const [cpuStr, memStr] = st.stdout.trim().split('|');
            const cpu = parseFloat((cpuStr ?? '').replace('%', ''));
            if (Number.isFinite(cpu)) cpuPercent = cpu;
            const memMatch = /^([\d.]+)\s*([KMG]i?B|B)/i.exec(
              (memStr ?? '').split('/')[0]?.trim() ?? ''
            );
            if (memMatch) {
              const val = parseFloat(memMatch[1]!);
              const unit = memMatch[2]!.toUpperCase();
              if (unit.startsWith('G')) memoryMb = Math.round(val * 1024);
              else if (unit.startsWith('M')) memoryMb = Math.round(val);
              else if (unit.startsWith('K')) memoryMb = Math.round(val / 1024);
              else memoryMb = 0;
            }
          } catch {
            // Stats are best-effort.
          }
          return { state: 'running', cpuPercent, memoryMb };
        }
        if (state.OOMKilled || state.ExitCode === 137) {
          return {
            state: 'oom',
            oomKilled: true,
            exitCode: state.ExitCode ?? 137,
            message: 'Container was killed for exceeding its memory limit.',
          };
        }
        if (state.ExitCode === 0 || state.ExitCode === 143) {
          try {
            const lbl = await run([
              'inspect',
              '--format',
              '{{index .Config.Labels "agent-kit.elastic-kind"}}',
              '--',
              id,
            ]);
            if (lbl.stdout.trim() === 'managed') {
              return { state: 'sleeping', exitCode: state.ExitCode ?? 0 };
            }
          } catch {
            // Fall through to exited.
          }
        }
        return {
          state: 'exited',
          exitCode: state.ExitCode ?? 0,
          message: state.Error || undefined,
        };
      } catch (err) {
        const msg = (err as Error).message;
        if (/no such/i.test(msg)) return { state: 'missing' };
        return { state: 'missing', message: msg };
      }
    },

    async list(poolId?: string): Promise<DriverListedInstance[]> {
      const args = ['ps', '-a', '--filter', 'label=agent-kit.elastic=true'];
      if (poolId) args.push('--filter', `label=agent-kit.pool=${poolId}`);
      args.push('--format', '{{json .}}');
      const { stdout } = await run(args);
      const out: DriverListedInstance[] = [];
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let row: { ID?: string; Labels?: string; State?: string };
        try {
          row = JSON.parse(trimmed) as {
            ID?: string;
            Labels?: string;
            State?: string;
          };
        } catch {
          continue;
        }
        const labels = parseDockerLabels(row.Labels ?? '');
        const externalId = row.ID ?? '';
        const pool = labels['agent-kit.pool'] ?? '';
        if (!externalId || !pool) continue;
        out.push({
          externalId,
          poolId: pool,
          instanceId: labels['agent-kit.instance'] || externalId,
          role:
            labels['agent-kit.elastic-role'] === 'proxy' ? 'proxy' : 'worker',
          running: row.State === 'running',
        });
      }
      return out;
    },

    async logs(externalId: string, tail = 200): Promise<string> {
      const id = assertSafeTokenArg(externalId, 'externalId');
      const clamped = Math.max(1, Math.min(2000, Math.floor(tail)));
      const { stdout, stderr } = await run([
        'logs',
        '--tail',
        String(clamped),
        '--',
        id,
      ]);
      return [stdout, stderr].filter(Boolean).join('\n');
    },

    async sleep(externalId: string): Promise<void> {
      const id = assertSafeTokenArg(externalId, 'externalId');
      await run(['stop', '-t', '10', '--', id]);
    },

    async wake(
      externalId: string,
      opts?: DriverWakeOptions
    ): Promise<DriverInstanceHandle> {
      const id = assertSafeTokenArg(externalId, 'externalId');
      if (opts?.poolProxy) {
        if (!opts.poolProxy.networkId) {
          throw new Error(
            'Docker driver requires poolProxy.networkId when poolProxy is set.'
          );
        }
        const netId = assertSafeTokenArg(
          opts.poolProxy.networkId,
          'poolProxy.networkId'
        );
        // Ensure bind-mounted pool CA file exists and matches the active proxy CA before `docker start`.
        const caDir = join(stateDir, 'ca');
        mkdirSync(caDir, { recursive: true, mode: 0o755 });
        const caFile = join(
          caDir,
          `${sanitizeName(opts.poolProxy.poolId, 32)}.crt`
        );
        writeFileSync(caFile, opts.poolProxy.caCertPem, 'utf8');
        chmodSync(caFile, 0o644);

        // Ensure container is attached to the current internal pool network (e.g. if proxy recreated).
        try {
          await run(['network', 'connect', '--', netId, id]);
        } catch (err) {
          const msg = (err as Error).message;
          if (!/already exists|already connected/i.test(msg)) {
            throw err;
          }
        }
      }
      await run(['start', '--', id]);
      const nameRes = await run(['inspect', '--format', '{{.Name}}', '--', id]);
      const containerName = nameRes.stdout.trim().replace(/^\/+/, '') || id;
      if (opts?.poolProxy) {
        const wsAdmin = opts.poolProxy.adminUrl.replace(/^http/, 'ws');
        return {
          externalId: id,
          workerUrl: `${opts.poolProxy.adminUrl}/admin/tunnel/${containerName}/${DEFAULT_WORKER_PORT}`,
          workerHeaders: {
            [PROXY_ADMIN_TOKEN_HEADER]: opts.poolProxy.adminToken,
          },
          wsUrl: `${wsAdmin}/admin/tunnel/${containerName}/${DEFAULT_WORKER_PORT}/ws`,
          wsHeaders: {
            [PROXY_ADMIN_TOKEN_HEADER]: opts.poolProxy.adminToken,
          },
        };
      }
      const portRes = await run(['port', id, `${DEFAULT_WORKER_PORT}/tcp`]);
      const hostPort = parseHostPort(portRes.stdout);
      if (!hostPort) {
        throw new Error(
          `Could not determine loopback worker port for container ${containerName}.`
        );
      }
      return {
        externalId: id,
        workerUrl: `http://127.0.0.1:${hostPort}`,
        wsUrl: `ws://127.0.0.1:${hostPort}/ws`,
      };
    },

    async deleteDisk(diskId: string): Promise<void> {
      const safe = assertSafeTokenArg(diskId, 'diskId');
      const wsVol = `ak-vol-${sanitizeName(safe, 32)}-ws`;
      const dataVol = `ak-vol-${sanitizeName(safe, 32)}-data`;
      await run(['volume', 'rm', '-f', '--', wsVol, dataVol]).catch(() => {});
    },
  };
}
