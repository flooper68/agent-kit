import http from 'node:http';
import net from 'node:net';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { createCloudflareDriver, type ElasticDriver } from '@agent-kit/elastic';
import type {
  AgentInfo,
  DriverCapabilities,
  ElasticInstance,
  ElasticMachine,
  Folders,
  Machine,
  PortForward,
  Thread,
} from '@agent-kit/protocol';
import { createFakeAdapter } from '../adapters/fake.ts';
import type {
  AgentAdapter,
  AgentEvent,
  AgentSession,
} from '../adapters/types.ts';
import { startService, type Service } from '../service.ts';
import { createElasticController } from './controller.ts';
import { claudeProjectDir } from './session-bundle.ts';
import { createElasticWorker, type ElasticWorkerHandle } from './worker.ts';

const cleanups: (() => Promise<void>)[] = [];
const dirs: string[] = [];

const makeDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'ak-el-ctrl-'));
  dirs.push(d);
  return d;
};

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const CAPS: DriverCapabilities = {
  kinds: ['scalable'],
  environmentKind: 'dockerfile',
  buildLocalImage: true,
  sleep: false,
  hibernate: false,
  persistentDisk: false,
  browseFolders: false,
  adoptExisting: false,
  networkPolicy: true,
  proxyInjection: true,
  gpu: false,
  websocket: true,
  wakeTimeoutSec: 30,
};

/**
 * In-process ElasticDriver that spins up real `createElasticWorker()` instances
 * so we test the full HTTP/poll/ack/MCP/session-bundle/forward stack end-to-end.
 */
const createWorkerBackedDriver = (opts?: {
  onTurn?: (args: {
    sessionId: string;
    claudeDir: string;
    cwd: string;
    tools: { url: string; token: string } | null;
    emit: (ev: AgentEvent) => void;
    text: string;
  }) => Promise<void>;
}) => {
  const workers = new Map<
    string,
    { handle: ElasticWorkerHandle; claudeDir: string; workspace: string }
  >();
  let createdCount = 0;

  const driver: ElasticDriver = {
    id: 'docker',
    name: 'Docker (Test)',
    capabilities: CAPS,
    async probe() {
      return {
        id: 'docker',
        name: 'Docker (Test)',
        ok: true,
        capabilities: CAPS,
      };
    },
    async buildImage(_req, onLog) {
      onLog('Building test image...');
      return { imageTag: 'agent-kit-worker:test' };
    },
    async ensurePoolProxy(req) {
      return {
        poolId: req.poolId,
        proxyExternalId: `proxy-${req.poolId}`,
        adminUrl: 'http://127.0.0.1:1',
        adminToken: req.adminToken,
        workerProxyUrl: 'http://u:p@127.0.0.1:1',
        caCertPem: req.config.caCertPem,
      };
    },
    async removePoolProxy() {},
    async create(req) {
      createdCount++;
      const root = makeDir();
      const workspace = join(root, 'workspace');
      const dataDir = join(root, 'data');
      const claudeDir = join(root, 'claude');
      mkdirSync(workspace, { recursive: true });
      mkdirSync(claudeDir, { recursive: true });

      const sessionUuid = '11111111-2222-3333-4444-555555555555';
      const mockAdapter: AgentAdapter = {
        kind: 'claude',
        async probe(): Promise<AgentInfo> {
          return {
            kind: 'claude',
            name: 'Claude',
            installed: true,
            signedIn: true,
            version: '2.1.0',
            plan: null,
            windows: [],
            models: [{ id: 'sonnet', name: 'Sonnet', efforts: ['high'] }],
            permissions: ['ask', 'edits', 'auto', 'full'],
            commands: [],
            problem: null,
          };
        },
        async open(cfg, _setup, emit): Promise<AgentSession> {
          return {
            async send(input) {
              const sid = cfg.sessionId ?? sessionUuid;
              emit({ type: 'session', sessionId: sid });
              const projDir = claudeProjectDir(claudeDir, cfg.folder);
              mkdirSync(projDir, { recursive: true });
              const jsonl = join(projDir, `${sid}.jsonl`);
              const prev = (() => {
                try {
                  return readFileSync(jsonl, 'utf8');
                } catch {
                  return '';
                }
              })();
              writeFileSync(
                jsonl,
                `${prev}${JSON.stringify({ text: input.text })}\n`
              );

              if (opts?.onTurn) {
                await opts.onTurn({
                  sessionId: sid,
                  claudeDir,
                  cwd: cfg.folder,
                  tools: cfg.tools,
                  emit,
                  text: input.text,
                });
              }

              const replyText = prev
                ? `restored:${prev.trim()}|now:${input.text}`
                : `fresh:${input.text}`;
              emit({ type: 'text_delta', id: 'm1', text: replyText });
              emit({
                type: 'text_ended',
                id: 'm1',
                kind: 'text',
                text: replyText,
              });
              emit({
                type: 'usage',
                usage: { used: 1200, total: 200_000 },
              });
              emit({
                type: 'turn_ended',
                outcome: 'completed',
              });
            },
            async interrupt() {},
            async answer() {},
            async update() {
              return true;
            },
            async close() {},
          };
        },
      };

      const worker = createElasticWorker({
        host: '127.0.0.1',
        port: 0,
        token: req.workerToken,
        workspaceRoot: workspace,
        dataDir,
        claudeConfigDir: claudeDir,
        cliSocketPath: null,
        adapters: [mockAdapter],
      });
      await worker.start();
      const externalId = `ext_${req.instanceId}`;
      workers.set(externalId, { handle: worker, claudeDir, workspace });
      cleanups.push(() => worker.close());

      const { port } = worker.address();
      return {
        externalId,
        workerUrl: `http://127.0.0.1:${port}`,
        wsUrl: `ws://127.0.0.1:${port}/ws`,
      };
    },
    async destroy(externalId) {
      const found = workers.get(externalId);
      if (found) {
        workers.delete(externalId);
        await found.handle.close();
      }
    },
    async inspect(externalId) {
      return workers.has(externalId)
        ? { state: 'running', cpuPercent: 5, memoryMb: 128 }
        : { state: 'missing' };
    },
    async list() {
      return [];
    },
    async logs() {
      return 'worker ok\n';
    },
  };

  return { driver, workers, createdCount: () => createdCount };
};

const apiCall = async <T = unknown>(
  service: Service,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; data: T }> => {
  const res = await fetch(`http://127.0.0.1:${service.port}/api/v1/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${service.auth.localToken}`,
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : {}) as T };
};

const waitUntil = async (
  fn: () => boolean,
  label: string | (() => string) = 'condition',
  timeoutMs = 3_000
) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  const msg = typeof label === 'function' ? label() : label;
  throw new Error(`Timed out waiting for ${msg}.`);
};

describe('ElasticController end-to-end integration', () => {
  it('bypasses disabled host Claude, relays MCP with sandbox-to-host guards, syncs/restores Claude .jsonl across container destroy, and records usage & remote forwards', async () => {
    let hostThreadId = '';
    let mcpToolsCount = 0;

    const { driver, createdCount } = createWorkerBackedDriver({
      onTurn: async ({ tools, text }) => {
        if (!tools || text !== 'first-turn') return;
        // 1. Agent inside container calls loopback `/mcp` tools/list.
        const listRes = await fetch(tools.url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${tools.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        });
        const listJson = (await listRes.json()) as {
          result?: { tools?: unknown[] };
        };
        mcpToolsCount = listJson.result?.tools?.length ?? 0;

        // 2. Elastic `full` thread tries to send a message to a host `full` thread -> MUST BE HELD!
        await fetch(tools.url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${tools.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: 'thread_send',
              arguments: {
                thread: hostThreadId,
                message: 'hello from sandbox',
              },
            },
          }),
        });
      },
    });

    const home = makeDir();
    const hostFolder = makeDir();
    const service = await startService({
      home,
      port: 0,
      machineName: 'studio-mac',
      adapters: [
        createFakeAdapter({ stepMs: 10, kind: 'claude', name: 'Claude' }),
        createFakeAdapter({ stepMs: 10, kind: 'codex', name: 'Codex' }),
      ],
      elasticDrivers: [driver],
    });
    cleanups.push(() => service.close());

    // Create a host `full` thread on Codex while host Claude gets completely disabled.
    const hostStart = await apiCall<Thread>(service, 'POST', 'threads', {
      agent: 'codex',
      folder: hostFolder,
      permission: 'full',
      title: 'Host Thread',
    });
    expect(hostStart.status).toBe(200);
    hostThreadId = hostStart.data.id;

    // Now DISABLE host Claude completely! Elastic Claude MUST STILL WORK!
    const disableRes = await apiCall(service, 'PATCH', 'providers/claude', {
      enabled: false,
    });
    expect(disableRes.status).toBe(200);

    // Create an Elastic Machine with a Claude setup-token stored in elastic-secrets.json.
    const createMach = await apiCall<ElasticMachine>(
      service,
      'POST',
      'elastic/machines',
      {
        name: 'Local Docker Sandbox',
        kind: 'scalable',
        driver: 'docker',
        network: { ingressMode: 'none', egressMode: 'open', egressRules: [] },
        limits: {
          maxInstances: 1,
          whenFull: 'reject',
          destroyOnSettle: true,
          maxPermission: 'full',
        },
        providers: [
          { kind: 'claude', mode: 'setup-token', secretKey: 'claude-tok' },
        ],
        secrets: { 'claude-tok': 'sk-ant-oat01-SUPER-SECRET-TOKEN' },
      }
    );
    expect(createMach.status).toBe(200);
    const elasticId = createMach.data.id;
    expect(createMach.data.providers[0]!.hasSecret).toBe(true);
    // Secret value is NEVER returned by the API!
    expect(JSON.stringify(createMach.data)).not.toContain('SUPER-SECRET-TOKEN');

    // Machine advertises `elastic: true` and `elasticMachines`.
    const machRes = await apiCall<Machine>(service, 'GET', 'machine');
    expect(machRes.data.elastic).toBe(true);
    expect(machRes.data.elasticMachines).toHaveLength(1);

    // Start an elastic `full` thread while host Claude is disabled!
    const elStart = await apiCall<Thread>(service, 'POST', 'threads', {
      agent: 'claude',
      elasticMachine: elasticId,
      permission: 'full',
      message: { text: 'first-turn' },
    });
    expect(elStart.status).toBe(200);
    const elThreadId = elStart.data.id;
    expect(elStart.data.elastic?.machineId).toBe(elasticId);

    // Wait for Turn 1 to finish.
    await waitUntil(
      () => {
        const items = service.db.items(elThreadId);
        return items.some(
          (i) =>
            i.content.kind === 'text' &&
            i.state === 'done' &&
            i.content.text.includes('fresh:first-turn')
        );
      },
      () => `turn1 (items=${JSON.stringify(service.db.items(elThreadId))})`
    );

    // Verify verbatim MCP worked inside the worker.
    expect(mcpToolsCount).toBeGreaterThan(10);

    // Verify SANDBOX-TO-HOST GUARDS:
    // 1. Elastic `full` thread NEVER qualifies for host `isAllowedIn`.
    expect(service.threads.isAllowedIn('/workspace', 'full')).toBe(false);
    // 2. Host `full` thread HELD the message from the elastic `full` thread for human approval!
    const hostItems = service.db.items(hostThreadId);
    const heldMsg = hostItems.find(
      (i) =>
        i.content.kind === 'user' &&
        i.content.text.includes('hello from sandbox')
    );
    expect(heldMsg).toBeDefined();
    expect(heldMsg!.content.kind === 'user' && heldMsg!.content.held).toBe(
      true
    );

    // Verify usage rollup recorded the turn tokens.
    const usageRes = await apiCall<{
      summary: { turns: number; inputTokens: number };
    }>(service, 'GET', `elastic/machines/${elasticId}/usage`);
    expect(usageRes.data.summary.turns).toBe(1);
    expect(usageRes.data.summary.inputTokens).toBe(1200);

    // Verify PortForward on an elastic thread carries `remote: true` and bridges WS over path-based `/ws/forward/<port>`.
    const echoSrv = net.createServer((s) => s.on('data', (d) => s.write(d)));
    await new Promise<void>((r) => echoSrv.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise<void>((r) => echoSrv.close(() => r())));
    const echoPort = (echoSrv.address() as { port: number }).port;

    const fwdRes = await apiCall<PortForward>(service, 'POST', 'forwards', {
      threadId: elThreadId,
      port: echoPort,
      label: 'Dev server',
    });
    expect(fwdRes.status).toBe(200);
    expect(fwdRes.data.remote).toBe(true);

    // Bridge through the real host service `/api/v1/forwards/:id/ws` -> controller `bridgeWorkerWs` -> worker `/ws/forward/<port>`.
    const bridged = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${service.port}/api/v1/forwards/${fwdRes.data.id}`,
        { headers: { authorization: `Bearer ${service.auth.localToken}` } }
      );
      ws.on('error', reject);
      ws.on('open', () => ws.send(Buffer.from('bridge-ok')));
      ws.on('message', (d) => {
        ws.close();
        resolve(Buffer.from(d as Buffer).toString('utf8'));
      });
    });
    expect(bridged).toBe('bridge-ok');

    // Verify 404 fallback to legacy `/ws?kind=forward&port=...` for existing 0.8.0 worker images.
    const legacySeen: string[] = [];
    const legacyHttp = http.createServer((_req, res) =>
      res.writeHead(404).end()
    );
    const legacyWss = new WebSocketServer({ noServer: true });
    legacyHttp.on('upgrade', (req, sock, head) => {
      legacySeen.push(req.url ?? '');
      const u = new URL(req.url ?? '/', 'http://localhost');
      if (u.pathname !== '/ws') {
        sock.end('HTTP/1.1 404 Not Found\r\n\r\n');
        return;
      }
      legacyWss.handleUpgrade(req, sock, head, (ws) => {
        ws.on('message', (d) => ws.send(d));
      });
    });
    await new Promise<void>((r) => legacyHttp.listen(0, '127.0.0.1', r));
    cleanups.push(
      () =>
        new Promise<void>((r) => {
          legacyWss.close();
          legacyHttp.close(() => r());
        })
    );
    const legacyPort = (legacyHttp.address() as { port: number }).port;
    const activeInst = service.db.elasticInstanceForThread(elThreadId)!;
    const savedWsUrl = activeInst.wsUrl;
    activeInst.wsUrl = `ws://127.0.0.1:${legacyPort}/ws`;
    service.db.saveElasticInstance(activeInst);
    try {
      const legacyEcho = await new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${service.port}/api/v1/forwards/${fwdRes.data.id}`,
          { headers: { authorization: `Bearer ${service.auth.localToken}` } }
        );
        ws.on('error', reject);
        ws.on('open', () => ws.send(Buffer.from('legacy-fallback-ok')));
        ws.on('message', (d) => {
          ws.close();
          resolve(Buffer.from(d as Buffer).toString('utf8'));
        });
      });
      expect(legacyEcho).toBe('legacy-fallback-ok');
      expect(legacySeen).toEqual([
        `/ws/forward/${echoPort}`,
        `/ws?kind=forward&port=${echoPort}`,
      ]);
    } finally {
      activeInst.wsUrl = savedWsUrl;
      service.db.saveElasticInstance(activeInst);
    }

    // Verify maxInstances: 1 (`whenFull: 'reject'`) rejects a 2nd concurrent elastic thread on wake.
    const instList = await apiCall<{ instances: { id: string }[] }>(
      service,
      'GET',
      `elastic/instances?machine=${elasticId}`
    );
    expect(instList.data.instances).toHaveLength(1);
    const firstInstId = instList.data.instances[0]!.id;

    // Destroy container #1 -> closes container port forwards and sends Turn 2 -> fresh container #2 restores Claude `.jsonl`!
    await apiCall(service, 'DELETE', `elastic/instances/${firstInstId}`);
    expect(createdCount()).toBe(1);
    const fwdsAfterDestroy = await apiCall<{ forwards: PortForward[] }>(
      service,
      'GET',
      'forwards'
    );
    expect(fwdsAfterDestroy.status).toBe(200);
    expect(fwdsAfterDestroy.data.forwards).toHaveLength(0);

    await apiCall(service, 'POST', `threads/${elThreadId}/messages`, {
      text: 'second-turn',
    });
    await waitUntil(() => {
      const items = service.db.items(elThreadId);
      return items.some(
        (i) =>
          i.content.kind === 'text' &&
          i.state === 'done' &&
          i.content.text.includes('restored:') &&
          i.content.text.includes('first-turn') &&
          i.content.text.includes('now:second-turn')
      );
    }, 'turn2');
    expect(createdCount()).toBe(2);

    // Archiving (settling) the thread destroys the instance (`destroyOnSettle: true`).
    await apiCall(service, 'PATCH', `threads/${elThreadId}`, {
      archived: true,
    });
    await waitUntil(
      () => service.elastic.instanceForThread(elThreadId) === null,
      'settle'
    );
  });

  it('enforces maxInstances reject & queue, caps maxPermission, and supports Project Agent Member.elasticMachine', async () => {
    const { driver } = createWorkerBackedDriver();
    const home = makeDir();
    const service = await startService({
      home,
      port: 0,
      machineName: 'studio-mac',
      adapters: [
        createFakeAdapter({ stepMs: 10, kind: 'claude', name: 'Claude' }),
      ],
      elasticDrivers: [driver],
    });
    cleanups.push(() => service.close());

    // Disable host Claude to prove Project Agent on elastic still wakes.
    await apiCall(service, 'PATCH', 'providers/claude', { enabled: false });

    const created = await apiCall<ElasticMachine>(
      service,
      'POST',
      'elastic/machines',
      {
        name: 'Capped Pool',
        kind: 'scalable',
        driver: 'docker',
        network: { ingressMode: 'none', egressMode: 'open', egressRules: [] },
        limits: {
          maxInstances: 1,
          whenFull: 'reject',
          destroyOnSettle: true,
          maxPermission: 'edits',
        },
        providers: [
          { kind: 'claude', mode: 'setup-token', secretKey: 'tok-cap' },
        ],
        secrets: { 'tok-cap': 'sk-ant-oat01-TEST-ONLY' },
      }
    );
    expect(created.status).toBe(200);
    const machineId = created.data.id;

    // Build image endpoint updates builtImageTag.
    const buildRes = await apiCall<{ imageTag: string }>(
      service,
      'POST',
      `elastic/machines/${machineId}/build`
    );
    expect(buildRes.status).toBe(200);
    expect(buildRes.data.imageTag).toBe('agent-kit-worker:test');

    // Thread #1 requests `full` -> capped to `edits` both at start and on PATCH!
    const t1 = await apiCall<Thread>(service, 'POST', 'threads', {
      agent: 'claude',
      elasticMachine: machineId,
      permission: 'full',
      message: { text: 'slot-one' },
    });
    expect(t1.status).toBe(200);
    expect(t1.data.permission).toBe('edits');
    await waitUntil(
      () =>
        service.db
          .items(t1.data.id)
          .some((i) => i.content.kind === 'text' && i.state === 'done'),
      't1 done'
    );

    const patchCap = await apiCall<Thread>(
      service,
      'PATCH',
      `threads/${t1.data.id}`,
      { permission: 'full' }
    );
    expect(patchCap.status).toBe(200);
    expect(patchCap.data.permission).toBe('edits');

    // Instance logs & workspace search work on the running container.
    const inst = service.elastic.instanceForThread(t1.data.id)!;
    expect(inst).not.toBeNull();
    const logsRes = await apiCall<{ logs: string }>(
      service,
      'GET',
      `elastic/instances/${inst.id}/logs`
    );
    expect(logsRes.status).toBe(200);
    expect(logsRes.data.logs).toContain('worker ok');

    const wsRes = await apiCall<{ entries: unknown[] }>(
      service,
      'GET',
      `workspace?thread=${t1.data.id}&q=`
    );
    expect(wsRes.status).toBe(200);
    expect(Array.isArray(wsRes.data.entries)).toBe(true);

    // Thread #2 while pool is full (whenFull: 'reject') -> fails with limit error.
    const t2 = await apiCall<Thread>(service, 'POST', 'threads', {
      agent: 'claude',
      elasticMachine: machineId,
      permission: 'ask',
      message: { text: 'slot-two-rejected' },
    });
    expect(t2.status).toBe(200);
    await waitUntil(
      () =>
        service.db
          .items(t2.data.id)
          .some(
            (i) =>
              i.content.kind === 'error' && i.content.text.includes('limit')
          ),
      't2 rejected'
    );

    // Switch pool to `whenFull: 'queue'`, start a Project Agent bound to this elastic machine,
    // then archive Thread #1 so the queued Project Agent automatically wakes and finishes!
    await apiCall(service, 'PATCH', `elastic/machines/${machineId}`, {
      limits: { whenFull: 'queue' },
    });

    const putProj = await apiCall(service, 'PUT', 'projects/p_demo', {
      id: 'p_demo',
      name: 'Demo Project',
      notes: '',
      head: null,
      updated: Date.now(),
      members: [
        {
          id: 'm_worker',
          name: 'Builder',
          role: 'Builds things',
          machine: 'studio-mac',
          agent: 'claude',
          model: null,
          effort: null,
          folder: '/workspace',
          permission: 'edits',
          elasticMachine: machineId,
        },
      ],
    });
    expect(putProj.status).toBe(200);

    const memberThread = await apiCall<Thread>(service, 'POST', 'threads', {
      member: 'm_worker',
      message: { text: 'queued-project-agent' },
    });
    expect(memberThread.status).toBe(200);
    expect(memberThread.data.elastic?.machineId).toBe(machineId);

    // Release slot by settling t1 -> queued Project Agent immediately wakes and completes!
    await apiCall(service, 'PATCH', `threads/${t1.data.id}`, {
      archived: true,
    });
    await waitUntil(
      () =>
        service.db
          .items(memberThread.data.id)
          .some(
            (i) =>
              i.content.kind === 'text' &&
              i.state === 'done' &&
              i.content.text.includes('fresh:queued-project-agent')
          ),
      'queued project agent done'
    );
  });

  it('isolates GET /threads/:id/file to guest workspace, blocks service_update, and holds channel @mentions from elastic full agents to host full agents', async () => {
    let sawServiceUpdateInList = true;
    let serviceUpdateBlocked = false;
    const hostSecretPath = join(makeDir(), 'host-secret.txt');
    writeFileSync(hostSecretPath, 'HOST_ONLY_SECRET_DATA');

    const { driver, workers } = createWorkerBackedDriver({
      onTurn: async ({ tools, text }) => {
        if (!tools || text !== 'check-guards') return;
        const listRes = await fetch(tools.url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${tools.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        });
        const listJson = (await listRes.json()) as {
          result?: { tools?: { name: string }[] };
        };
        sawServiceUpdateInList = Boolean(
          listJson.result?.tools?.some((t) => t.name === 'service_update')
        );

        const updRes = await fetch(tools.url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${tools.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'service_update', arguments: {} },
          }),
        });
        const updJson = (await updRes.json()) as {
          result?: { isError?: boolean };
        };
        serviceUpdateBlocked = Boolean(updJson.result?.isError);
      },
    });

    const home = makeDir();
    const hostFolder = makeDir();
    const service = await startService({
      home,
      port: 0,
      machineName: 'studio-mac',
      adapters: [
        createFakeAdapter({ stepMs: 10, kind: 'claude', name: 'Claude' }),
      ],
      elasticDrivers: [driver],
    });
    cleanups.push(() => service.close());

    const created = await apiCall<ElasticMachine>(
      service,
      'POST',
      'elastic/machines',
      {
        name: 'Guard Pool',
        kind: 'scalable',
        driver: 'docker',
        network: { ingressMode: 'none', egressMode: 'open', egressRules: [] },
        limits: {
          maxInstances: 2,
          whenFull: 'reject',
          destroyOnSettle: true,
          maxPermission: 'full',
        },
        providers: [],
      }
    );
    const machineId = created.data.id;

    const t = await apiCall<Thread>(service, 'POST', 'threads', {
      agent: 'claude',
      elasticMachine: machineId,
      permission: 'full',
      message: { text: 'check-guards' },
    });
    await waitUntil(
      () =>
        service.db
          .items(t.data.id)
          .some((i) => i.content.kind === 'text' && i.state === 'done'),
      'check-guards done'
    );

    expect(sawServiceUpdateInList).toBe(false);
    expect(serviceUpdateBlocked).toBe(true);

    // Write a guest file inside the worker workspace; GET /threads/:id/file reads guest file, NEVER host file.
    const inst = service.elastic.instanceForThread(t.data.id)!;
    const workerEntry = workers.get(inst.externalId!)!;
    writeFileSync(join(workerEntry.workspace, 'hello.txt'), 'GUEST_OK');

    const guestFetch = await fetch(
      `http://127.0.0.1:${service.port}/api/v1/threads/${t.data.id}/file?path=hello.txt`,
      { headers: { authorization: `Bearer ${service.auth.localToken}` } }
    );
    expect(guestFetch.status).toBe(200);
    expect(await guestFetch.text()).toBe('GUEST_OK');

    const hostEscape = await fetch(
      `http://127.0.0.1:${service.port}/api/v1/threads/${t.data.id}/file?path=${encodeURIComponent(hostSecretPath)}`,
      { headers: { authorization: `Bearer ${service.auth.localToken}` } }
    );
    expect(hostEscape.status).not.toBe(200);
    expect(await hostEscape.text()).not.toContain('HOST_ONLY_SECRET_DATA');

    // Channel @mention from elastic `full` Project Agent to host `full` Project Agent -> HELD!
    const putProj = await apiCall(service, 'PUT', 'projects/p_sec', {
      id: 'p_sec',
      name: 'Security Project',
      notes: '',
      head: null,
      updated: Date.now(),
      members: [
        {
          id: 'm_sandbox',
          name: 'SandboxBot',
          role: 'Sandboxed agent',
          machine: 'studio-mac',
          agent: 'claude',
          model: null,
          effort: null,
          folder: '/workspace',
          permission: 'full',
          elasticMachine: machineId,
        },
        {
          id: 'm_host',
          name: 'HostAdmin',
          role: 'Host admin agent',
          machine: 'studio-mac',
          agent: 'claude',
          model: null,
          effort: null,
          folder: hostFolder,
          permission: 'full',
        },
      ],
      channels: [
        {
          id: 'c_ops',
          name: 'ops',
          createdAt: Date.now(),
        },
      ],
    });
    expect(putProj.status).toBe(200);

    service.channels.post('c_ops', {
      projectId: 'p_sec',
      author: { kind: 'member', id: 'm_sandbox', name: 'SandboxBot' },
      text: '@HostAdmin please run host command',
    });

    await waitUntil(() => {
      const hostThread = service.threads
        .list()
        .find((th) => th.member === 'm_host');
      if (!hostThread) return false;
      return service.db
        .items(hostThread.id)
        .some((i) => i.content.kind === 'user' && i.content.held === true);
    }, 'channel mention from elastic full agent held on host full agent');
  });

  it('supports managed machines: persistent disk, folders, concurrent multi-thread hub, pause/auto-wake, auto-sleep, reconcile & deleteDisk', async () => {
    const MANAGED_CAPS: DriverCapabilities = {
      ...CAPS,
      kinds: ['scalable', 'managed'],
      sleep: true,
      persistentDisk: true,
      browseFolders: true,
    };

    const disks = new Map<
      string,
      { workspace: string; dataDir: string; claudeDir: string }
    >();
    const containers = new Map<
      string,
      {
        diskId: string;
        workerToken: string;
        state: 'running' | 'sleeping';
        handle: ElasticWorkerHandle | null;
      }
    >();
    let createdCount = 0;
    let sleepCount = 0;
    let wakeCount = 0;
    const deletedDisks: string[] = [];
    const destroyedExternalIds: string[] = [];
    let orphanIds: string[] = [];

    const startWorkerForContainer = async (
      disk: { workspace: string; dataDir: string; claudeDir: string },
      workerToken: string
    ) => {
      const mockAdapter: AgentAdapter = {
        kind: 'claude',
        async probe(): Promise<AgentInfo> {
          return {
            kind: 'claude',
            name: 'Claude',
            installed: true,
            signedIn: true,
            version: '2.1.0',
            plan: null,
            windows: [],
            models: [{ id: 'sonnet', name: 'Sonnet', efforts: ['high'] }],
            permissions: ['ask', 'edits', 'auto', 'full'],
            commands: [],
            problem: null,
          };
        },
        async open(cfg, _setup, emit): Promise<AgentSession> {
          // Unique per-thread session UUID on persistent disk.
          const defaultSid = `${cfg.threadId
            .replace(/[^a-f0-9]/gi, '')
            .padEnd(8, '0')
            .slice(0, 8)}-1111-2222-3333-444455556666`;
          return {
            async send(input) {
              const sid = cfg.sessionId ?? defaultSid;
              emit({ type: 'session', sessionId: sid });
              // Slight delay to guarantee real overlap between concurrent threads.
              await new Promise((r) => setTimeout(r, 30));
              const projDir = claudeProjectDir(disk.claudeDir, cfg.folder);
              mkdirSync(projDir, { recursive: true });
              const jsonl = join(projDir, `${sid}.jsonl`);
              const prev = (() => {
                try {
                  return readFileSync(jsonl, 'utf8');
                } catch {
                  return '';
                }
              })();
              writeFileSync(
                jsonl,
                `${prev}${JSON.stringify({ text: input.text })}\n`
              );
              const replyText = prev
                ? `resumed(${cfg.folder}):${prev.trim()}|now:${input.text}`
                : `fresh(${cfg.folder}):${input.text}`;
              emit({ type: 'text_delta', id: 'm1', text: replyText });
              emit({
                type: 'text_ended',
                id: 'm1',
                kind: 'text',
                text: replyText,
              });
              emit({ type: 'turn_ended', outcome: 'completed' });
            },
            async interrupt() {},
            async answer() {},
            async update() {
              return true;
            },
            async close() {},
          };
        },
      };

      const worker = createElasticWorker({
        host: '127.0.0.1',
        port: 0,
        token: workerToken,
        workspaceRoot: disk.workspace,
        dataDir: disk.dataDir,
        claudeConfigDir: disk.claudeDir,
        cliSocketPath: null,
        adapters: [mockAdapter],
      });
      await worker.start();
      cleanups.push(() => worker.close().catch(() => {}));
      return worker;
    };

    const managedDriver: ElasticDriver = {
      id: 'docker',
      name: 'Docker Managed (Test)',
      capabilities: MANAGED_CAPS,
      async probe() {
        return {
          id: 'docker',
          name: 'Docker Managed (Test)',
          ok: true,
          capabilities: MANAGED_CAPS,
        };
      },
      async ensurePoolProxy(req) {
        return {
          poolId: req.poolId,
          proxyExternalId: `proxy-${req.poolId}`,
          adminUrl: 'http://127.0.0.1:1',
          adminToken: req.adminToken,
          workerProxyUrl: 'http://u:p@127.0.0.1:1',
          caCertPem: req.config.caCertPem,
        };
      },
      async removePoolProxy() {},
      async create(req) {
        createdCount++;
        const diskId = req.persistentDiskId ?? req.poolId;
        let disk = disks.get(diskId);
        if (!disk) {
          const root = makeDir();
          disk = {
            workspace: join(root, 'workspace'),
            dataDir: join(root, 'data'),
            claudeDir: join(root, 'claude'),
          };
          mkdirSync(disk.workspace, { recursive: true });
          mkdirSync(disk.dataDir, { recursive: true });
          mkdirSync(disk.claudeDir, { recursive: true });
          disks.set(diskId, disk);
        }
        const worker = await startWorkerForContainer(disk, req.workerToken);
        const externalId = `mgd_${req.instanceId}`;
        containers.set(externalId, {
          diskId,
          workerToken: req.workerToken,
          state: 'running',
          handle: worker,
        });
        const { port } = worker.address();
        return {
          externalId,
          workerUrl: `http://127.0.0.1:${port}`,
          wsUrl: `ws://127.0.0.1:${port}/ws`,
        };
      },
      async sleep(externalId) {
        sleepCount++;
        const c = containers.get(externalId);
        if (!c) throw new Error('Container not found');
        if (c.handle) {
          await c.handle.close();
          c.handle = null;
        }
        c.state = 'sleeping';
      },
      async wake(externalId) {
        wakeCount++;
        const c = containers.get(externalId);
        if (!c) throw new Error('Container not found');
        const disk = disks.get(c.diskId)!;
        const worker = await startWorkerForContainer(disk, c.workerToken);
        c.handle = worker;
        c.state = 'running';
        const { port } = worker.address();
        return {
          externalId,
          workerUrl: `http://127.0.0.1:${port}`,
          wsUrl: `ws://127.0.0.1:${port}/ws`,
        };
      },
      async destroy(externalId) {
        destroyedExternalIds.push(externalId);
        const c = containers.get(externalId);
        if (c) {
          if (c.handle) await c.handle.close().catch(() => {});
          containers.delete(externalId);
        }
      },
      async deleteDisk(diskId) {
        deletedDisks.push(diskId);
        disks.delete(diskId);
      },
      async inspect(externalId) {
        const c = containers.get(externalId);
        if (!c) return { state: 'missing' };
        return { state: c.state };
      },
      async list() {
        return [
          ...[...containers.entries()].map(([externalId, c]) => ({
            externalId,
            poolId: c.diskId,
            instanceId: externalId,
            role: 'worker' as const,
            running: c.state === 'running',
          })),
          ...orphanIds.map((externalId) => ({
            externalId,
            poolId: 'orphan',
            instanceId: externalId,
            role: 'worker' as const,
            running: true,
          })),
        ];
      },
      async logs() {
        return 'managed ok\n';
      },
    };

    const home = makeDir();
    const service = await startService({
      home,
      port: 0,
      machineName: 'studio-mac',
      adapters: [
        createFakeAdapter({ stepMs: 10, kind: 'claude', name: 'Claude' }),
      ],
      elasticDrivers: [managedDriver],
      elasticSweepMs: 40,
      tickMs: 25,
    });
    cleanups.push(() => service.close());

    // 1. Create Managed Machine with persistent login mode & verify defaults.
    const created = await apiCall<ElasticMachine>(
      service,
      'POST',
      'elastic/machines',
      {
        name: 'Dev Box',
        kind: 'managed',
        driver: 'docker',
        providers: [{ kind: 'claude', mode: 'persistent' }],
      }
    );
    expect(created.status).toBe(200);
    const machineId = created.data.id;
    expect(created.data.kind).toBe('managed');
    expect(created.data.limits.maxInstances).toBe(1);
    expect(created.data.limits.maxThreadsPerInstance).toBe(0);
    expect(created.data.limits.destroyOnSettle).toBe(false);
    expect(created.data.limits.idleSleepSec).toBe(900);
    expect(created.data.limits.idleDestroySec).toBe(0);
    expect(created.data.limits.diskGb).toBe(10);
    expect(created.data.limits.keepAwake).toBe(false);
    expect(created.data.network.egressMode).toBe('open');
    expect(created.data.network.ingressMode).toBe('port-forward');

    // Machine summary advertises `browseFolders: true`.
    const mach = await apiCall<Machine>(service, 'GET', 'machine');
    expect(mach.data.elasticMachines?.[0]?.browseFolders).toBe(true);

    // 2. Folder picker routes wake the Managed Machine and create persistent subfolders.
    const f0 = await apiCall<Folders>(
      service,
      'GET',
      `elastic/machines/${machineId}/folders`
    );
    expect(f0.status).toBe(200);
    expect(createdCount).toBe(1);

    const mkA = await apiCall<Folders>(
      service,
      'POST',
      `elastic/machines/${machineId}/folders`,
      { parent: '/workspace', name: 'app-a' }
    );
    expect(mkA.status).toBe(200);
    const mkB = await apiCall<Folders>(
      service,
      'POST',
      `elastic/machines/${machineId}/folders`,
      { path: '/workspace/app-b' }
    );
    expect(mkB.status).toBe(200);
    const f1 = await apiCall<Folders>(
      service,
      'GET',
      `elastic/machines/${machineId}/folders`
    );
    expect(f1.data.folders).toEqual(['app-a', 'app-b']);

    // 3. Concurrent multi-thread multiplexing on the SAME singleton instance with zero cross-talk.
    const [tA, tB] = await Promise.all([
      apiCall<Thread>(service, 'POST', 'threads', {
        agent: 'claude',
        elasticMachine: machineId,
        folder: '/workspace/app-a',
        permission: 'full',
        message: { text: 'alpha-task' },
      }),
      apiCall<Thread>(service, 'POST', 'threads', {
        agent: 'claude',
        elasticMachine: machineId,
        folder: '/workspace/app-b',
        permission: 'full',
        message: { text: 'beta-task' },
      }),
    ]);
    expect(tA.status).toBe(200);
    expect(tB.status).toBe(200);

    await waitUntil(
      () =>
        service.db
          .items(tA.data.id)
          .some((i) => i.content.kind === 'text' && i.state === 'done') &&
        service.db
          .items(tB.data.id)
          .some((i) => i.content.kind === 'text' && i.state === 'done'),
      'concurrent managed turns'
    );
    expect(createdCount).toBe(1);
    const textA = service.db
      .items(tA.data.id)
      .find((i) => i.content.kind === 'text')!;
    const textB = service.db
      .items(tB.data.id)
      .find((i) => i.content.kind === 'text')!;
    expect(textA.content.kind === 'text' && textA.content.text).toContain(
      'alpha-task'
    );
    expect(textA.content.kind === 'text' && textA.content.text).toContain(
      'app-a'
    );
    expect(textA.content.kind === 'text' && textA.content.text).not.toContain(
      'beta-task'
    );
    expect(textB.content.kind === 'text' && textB.content.text).toContain(
      'beta-task'
    );
    expect(textB.content.kind === 'text' && textB.content.text).toContain(
      'app-b'
    );
    expect(textB.content.kind === 'text' && textB.content.text).not.toContain(
      'alpha-task'
    );

    // Instance lists both threads.
    const insts = await apiCall<{ instances: ElasticInstance[] }>(
      service,
      'GET',
      `elastic/instances?machine=${machineId}`
    );
    expect(insts.data.instances).toHaveLength(1);
    expect(insts.data.instances[0]!.threadIds).toEqual(
      expect.arrayContaining([tA.data.id, tB.data.id])
    );

    // Archiving Thread A does NOT destroy or sleep the shared Managed Machine.
    await apiCall(service, 'PATCH', `threads/${tA.data.id}`, {
      archived: true,
    });
    expect(service.elastic.instanceForThread(tB.data.id)?.state).toBe(
      'running'
    );

    // Open a port forward on Thread B; manual Pause closes forwards and sleeps the container.
    const fwd = await apiCall<PortForward>(service, 'POST', 'forwards', {
      threadId: tB.data.id,
      port: 3000,
    });
    expect(fwd.status).toBe(200);

    const slept = await apiCall<{ instance: ElasticInstance | null }>(
      service,
      'POST',
      `elastic/machines/${machineId}/sleep`
    );
    expect(slept.status).toBe(200);
    expect(slept.data.instance?.state).toBe('sleeping');
    expect(sleepCount).toBe(1);
    const fwdsAfterSleep = await apiCall<{ forwards: PortForward[] }>(
      service,
      'GET',
      'forwards'
    );
    expect(fwdsAfterSleep.data.forwards).toHaveLength(0);

    // 4. Reading & deleting threads while paused MUST NOT wake the machine.
    const wakeBeforeReads = wakeCount;
    expect((await apiCall(service, 'GET', 'threads')).status).toBe(200);
    expect(
      (await apiCall(service, 'GET', `threads/${tB.data.id}`)).status
    ).toBe(200);
    expect(
      (await apiCall(service, 'GET', `terminals?thread=${tB.data.id}`)).status
    ).toBe(200);
    expect(
      (await apiCall(service, 'DELETE', `threads/${tA.data.id}`)).status
    ).toBe(200);
    expect(wakeCount).toBe(wakeBeforeReads);
    expect(service.elastic.instanceForThread(tB.data.id)).toBeNull();

    // 5. Follow-up message auto-wakes the sleeping container and resumes the persistent session!
    await apiCall(service, 'POST', `threads/${tB.data.id}/messages`, {
      text: 'after-pause',
    });
    await waitUntil(
      () =>
        service.threads.find(tB.data.id)?.status === 'idle' &&
        service.db
          .items(tB.data.id)
          .some(
            (i) =>
              i.content.kind === 'text' &&
              i.state === 'done' &&
              i.content.text.includes('resumed(') &&
              i.content.text.includes('beta-task') &&
              i.content.text.includes('now:after-pause')
          ),
      'follow-up auto-wake'
    );
    expect(wakeCount).toBe(1);
    expect(createdCount).toBe(1);

    // 6. Scheduled turn auto-wakes a paused Managed Machine.
    const sleep2 = await apiCall(
      service,
      'POST',
      `elastic/machines/${machineId}/sleep`
    );
    expect(sleep2.status).toBe(200);
    expect(sleepCount).toBe(2);
    const sched = await apiCall(
      service,
      'POST',
      `threads/${tB.data.id}/schedules`,
      {
        text: 'scheduled-wake',
        when: { kind: 'once', at: Date.now() + 60 },
      }
    );
    expect(sched.status).toBe(200);
    await waitUntil(
      () =>
        service.threads.find(tB.data.id)?.status === 'idle' &&
        service.db
          .items(tB.data.id)
          .some(
            (i) =>
              i.content.kind === 'text' &&
              i.state === 'done' &&
              i.content.text.includes('scheduled-wake')
          ),
      'scheduled auto-wake'
    );
    expect(wakeCount).toBe(2);

    // 7. Project Agent `@mention` auto-wakes a paused Managed Machine.
    await apiCall(service, 'PUT', 'projects/p_mgd', {
      id: 'p_mgd',
      name: 'Managed Project',
      notes: '',
      head: null,
      updated: Date.now(),
      members: [
        {
          id: 'm_dev',
          name: 'DevAgent',
          role: 'Dev box agent',
          machine: 'studio-mac',
          agent: 'claude',
          model: null,
          effort: null,
          folder: '/workspace/app-b',
          permission: 'full',
          elasticMachine: machineId,
        },
      ],
      channels: [{ id: 'c_dev', name: 'dev', createdAt: Date.now() }],
    });
    await apiCall(service, 'POST', `elastic/machines/${machineId}/sleep`);
    expect(sleepCount).toBe(3);

    service.channels.post('c_dev', {
      projectId: 'p_mgd',
      author: { kind: 'person' },
      text: '@DevAgent check build status',
    });
    await waitUntil(() => {
      const mThread = service.threads
        .list()
        .find((th) => th.member === 'm_dev');
      if (!mThread || mThread.status !== 'idle') return false;
      return service.db
        .items(mThread.id)
        .some((i) => i.content.kind === 'text' && i.state === 'done');
    }, 'project agent mention auto-wake');
    expect(wakeCount).toBe(3);

    // 8. Auto-sleep respects `keepAwake` and active forwards, then pauses when idle.
    await apiCall(service, 'PATCH', `elastic/machines/${machineId}`, {
      limits: { idleSleepSec: 1, keepAwake: true },
    });
    const activeInst = service.elastic.instanceForThread(tB.data.id)!;
    activeInst.lastActiveAt = Date.now() - 10_000;
    service.db.saveElasticInstance(activeInst);
    await new Promise((r) => setTimeout(r, 120));
    expect(sleepCount).toBe(3); // keepAwake kept it running

    // Turn off keepAwake while an active port forward holds it awake.
    const holdFwd = await apiCall<PortForward>(service, 'POST', 'forwards', {
      threadId: tB.data.id,
      port: 4000,
    });
    await apiCall(service, 'PATCH', `elastic/machines/${machineId}`, {
      limits: { keepAwake: false },
    });
    await new Promise((r) => setTimeout(r, 120));
    expect(sleepCount).toBe(3); // open forward kept it awake

    // Close the forward -> sweeper auto-sleeps!
    await apiCall(service, 'DELETE', `forwards/${holdFwd.data.id}`);
    await waitUntil(() => sleepCount === 4, 'auto-sleep after forward closed');

    // 9. `reconcileOnStart()` preserves sleeping Managed instance while sweeping orphans.
    orphanIds = ['orphan-worker-1'];
    await service.elastic.reconcileOnStart();
    expect(destroyedExternalIds).toContain('orphan-worker-1');
    expect(destroyedExternalIds).not.toContain(activeInst.externalId);
    const afterReconcile = service.db.elasticInstanceForMachine(machineId);
    expect(afterReconcile?.state).toBe('sleeping');
    orphanIds = [];

    // 10. Manual wake works, then deleting the Managed Machine destroys container & calls `deleteDisk`.
    const woken = await apiCall<{ instance: ElasticInstance }>(
      service,
      'POST',
      `elastic/machines/${machineId}/wake`
    );
    expect(woken.status).toBe(200);
    expect(woken.data.instance.state).toBe('running');
    expect(wakeCount).toBe(4);

    // Pause again and verify DELETE removes BOTH the sleeping container AND persistent disk.
    await apiCall(service, 'POST', `elastic/machines/${machineId}/sleep`);
    const del = await apiCall(
      service,
      'DELETE',
      `elastic/machines/${machineId}`
    );
    expect(del.status).toBe(200);
    expect(destroyedExternalIds).toContain(activeInst.externalId);
    expect(deletedDisks).toContain(machineId);
  });

  it('hardens managed machines against path traversal, threadId spoofing, Docker short-ID reconcile, concurrent wakes, and missing-container fallback', async () => {
    const MANAGED_CAPS: DriverCapabilities = {
      ...CAPS,
      kinds: ['scalable', 'managed'],
      sleep: true,
      persistentDisk: true,
      browseFolders: true,
    };

    const disks = new Map<
      string,
      { workspace: string; dataDir: string; claudeDir: string }
    >();
    const containers = new Map<
      string,
      {
        diskId: string;
        instanceId: string;
        workerToken: string;
        state: 'running' | 'sleeping';
        handle: ElasticWorkerHandle | null;
      }
    >();
    let createCalls = 0;
    let wakeCalls = 0;
    const destroyedIds: string[] = [];

    const startWorker = async (
      disk: { workspace: string; dataDir: string; claudeDir: string },
      token: string
    ) => {
      const worker = createElasticWorker({
        host: '127.0.0.1',
        port: 0,
        token,
        workspaceRoot: disk.workspace,
        dataDir: disk.dataDir,
        claudeConfigDir: disk.claudeDir,
        cliSocketPath: null,
        adapters: [
          createFakeAdapter({ stepMs: 40, kind: 'claude', name: 'Claude' }),
        ],
      });
      await worker.start();
      cleanups.push(() => worker.close().catch(() => {}));
      return worker;
    };

    const driver: ElasticDriver = {
      id: 'docker',
      name: 'Docker Hardened (Test)',
      capabilities: MANAGED_CAPS,
      async probe() {
        return {
          id: 'docker',
          name: 'Docker Hardened (Test)',
          ok: true,
          capabilities: MANAGED_CAPS,
        };
      },
      async ensurePoolProxy(req) {
        return {
          poolId: req.poolId,
          proxyExternalId: `proxy-${req.poolId}`,
          adminUrl: 'http://127.0.0.1:1',
          adminToken: req.adminToken,
          workerProxyUrl: 'http://u:p@127.0.0.1:1',
          caCertPem: req.config.caCertPem,
        };
      },
      async removePoolProxy() {},
      async create(req) {
        createCalls++;
        const diskId = req.persistentDiskId ?? req.poolId;
        let disk = disks.get(diskId);
        if (!disk) {
          const root = makeDir();
          disk = {
            workspace: join(root, 'workspace'),
            dataDir: join(root, 'data'),
            claudeDir: join(root, 'claude'),
          };
          mkdirSync(disk.workspace, { recursive: true });
          mkdirSync(disk.dataDir, { recursive: true });
          mkdirSync(disk.claudeDir, { recursive: true });
          disks.set(diskId, disk);
        }
        const worker = await startWorker(disk, req.workerToken);
        // Realistic 64-hex Docker container ID (while `list()` returns 12-char short IDs).
        const externalId = `${createCalls.toString(16).padStart(8, '0')}${'a'.repeat(56)}`;
        containers.set(externalId, {
          diskId,
          instanceId: req.instanceId,
          workerToken: req.workerToken,
          state: 'running',
          handle: worker,
        });
        const { port } = worker.address();
        return {
          externalId,
          workerUrl: `http://127.0.0.1:${port}`,
          wsUrl: `ws://127.0.0.1:${port}/ws`,
        };
      },
      async sleep(externalId) {
        const c = containers.get(externalId);
        if (!c) throw new Error('Container not found');
        if (c.handle) {
          await c.handle.close();
          c.handle = null;
        }
        c.state = 'sleeping';
      },
      async wake(externalId) {
        wakeCalls++;
        await new Promise((r) => setTimeout(r, 40));
        const c = containers.get(externalId);
        if (!c) throw new Error('No such container');
        const disk = disks.get(c.diskId)!;
        const worker = await startWorker(disk, c.workerToken);
        c.handle = worker;
        c.state = 'running';
        const { port } = worker.address();
        return {
          externalId,
          workerUrl: `http://127.0.0.1:${port}`,
          wsUrl: `ws://127.0.0.1:${port}/ws`,
        };
      },
      async destroy(externalId) {
        destroyedIds.push(externalId);
        const c = containers.get(externalId);
        if (c) {
          if (c.handle) await c.handle.close().catch(() => {});
          containers.delete(externalId);
        }
      },
      async deleteDisk(diskId) {
        disks.delete(diskId);
      },
      async inspect(externalId) {
        const c = containers.get(externalId);
        return c ? { state: c.state } : { state: 'missing' };
      },
      async list() {
        return [
          // Short 12-char Docker IDs + proxy entry (must NOT be destroyed on reconcile!).
          ...[...containers.entries()].map(([externalId, c]) => ({
            externalId: externalId.slice(0, 12),
            poolId: c.diskId,
            instanceId: c.instanceId,
            role: 'worker' as const,
            running: c.state === 'running',
          })),
          {
            externalId: 'proxy-container-1234',
            poolId: 'p',
            instanceId: '',
            role: 'proxy' as const,
            running: true,
          },
        ];
      },
      async logs() {
        return '';
      },
    };

    const home = makeDir();
    const service = await startService({
      home,
      port: 0,
      machineName: 'studio-mac',
      adapters: [
        createFakeAdapter({ stepMs: 40, kind: 'claude', name: 'Claude' }),
      ],
      elasticDrivers: [driver],
    });
    cleanups.push(() => service.close());

    // Scalable machine rejects managed-only routes with 400.
    const scalable = await apiCall<ElasticMachine>(
      service,
      'POST',
      'elastic/machines',
      { name: 'Scalable Only', kind: 'scalable', driver: 'docker' }
    );
    expect(
      (
        await apiCall(
          service,
          'POST',
          `elastic/machines/${scalable.data.id}/sleep`
        )
      ).status
    ).toBe(400);
    expect(
      (
        await apiCall(
          service,
          'POST',
          `elastic/machines/${scalable.data.id}/wake`
        )
      ).status
    ).toBe(400);
    expect(
      (
        await apiCall(
          service,
          'GET',
          `elastic/machines/${scalable.data.id}/folders`
        )
      ).status
    ).toBe(400);

    const managed = await apiCall<ElasticMachine>(
      service,
      'POST',
      'elastic/machines',
      { name: 'Hardened Box', kind: 'managed', driver: 'docker' }
    );
    const machineId = managed.data.id;

    // 1. Folder traversal & invalid input rejections on /folders.
    const okMk = await apiCall<Folders>(
      service,
      'POST',
      `elastic/machines/${machineId}/folders`,
      { parent: '/workspace', name: 'safe-dir' }
    );
    expect(okMk.status).toBe(200);
    expect(
      (
        await apiCall(
          service,
          'GET',
          `elastic/machines/${machineId}/folders?path=/etc`
        )
      ).status
    ).toBe(403);
    expect(
      (
        await apiCall(
          service,
          'GET',
          `elastic/machines/${machineId}/folders?path=/workspace/../../etc`
        )
      ).status
    ).toBe(403);
    expect(
      (
        await apiCall(
          service,
          'POST',
          `elastic/machines/${machineId}/folders`,
          { parent: '/workspace', name: '../escape' }
        )
      ).status
    ).toBe(400);
    expect(
      (
        await apiCall(
          service,
          'POST',
          `elastic/machines/${machineId}/folders`,
          { parent: '/workspace', name: 123 }
        )
      ).status
    ).toBe(400);

    // 2. Docker 12-char short IDs & proxy entries survive `reconcileOnStart()`.
    await apiCall(service, 'POST', `elastic/machines/${machineId}/sleep`);
    await service.elastic.reconcileOnStart();
    expect(destroyedIds).not.toContain('proxy-container-1234');
    expect(containers.size).toBe(1);
    expect(service.db.elasticInstanceForMachine(machineId)?.state).toBe(
      'sleeping'
    );

    // 3. Concurrent wakes deduplicate into a SINGLE driver.wake() call.
    const [w1, w2] = await Promise.all([
      apiCall<{ instance: ElasticInstance }>(
        service,
        'POST',
        `elastic/machines/${machineId}/wake`
      ),
      apiCall<{ instance: ElasticInstance }>(
        service,
        'POST',
        `elastic/machines/${machineId}/wake`
      ),
    ]);
    expect(w1.status).toBe(200);
    expect(w2.status).toBe(200);
    expect(wakeCalls).toBe(1);

    // 4. Missing-container fallback on wake recreates on the SAME persistent disk.
    await apiCall(service, 'POST', `elastic/machines/${machineId}/sleep`);
    const sleepingInst = service.db.elasticInstanceForMachine(machineId)!;
    // Simulate external deletion of the stopped container while disk remains.
    containers.delete(sleepingInst.externalId!);
    const recovered = await apiCall<Folders>(
      service,
      'GET',
      `elastic/machines/${machineId}/folders`
    );
    expect(recovered.status).toBe(200);
    expect(recovered.data.folders).toContain('safe-dir');
    expect(createCalls).toBe(2);

    // 5. `POST /terminals` auto-wakes a sleeping Managed Machine.
    const t = await apiCall<Thread>(service, 'POST', 'threads', {
      agent: 'claude',
      elasticMachine: machineId,
      folder: '/workspace/safe-dir',
      permission: 'full',
    });
    await apiCall(service, 'POST', `elastic/machines/${machineId}/sleep`);
    const wakeBeforeTerm = wakeCalls;
    const termRes = await apiCall<{ id: string }>(
      service,
      'POST',
      'terminals',
      {
        thread: t.data.id,
        folder: '/workspace/safe-dir',
      }
    );
    expect(termRes.status).toBe(200);
    expect(termRes.data.id).toBeTruthy();
    expect(wakeCalls).toBe(wakeBeforeTerm + 1);

    // 6. Spoofed `mcp_request` threadId is rejected with 403 and NEVER reaches `handleMcp`.
    let handleMcpCalledWithSpoof = false;
    let spoofReplyStatus = 0;
    const maliciousServer = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            version: '0.9.0',
            agents: [],
            uptimeMs: 1,
            workspaceReady: true,
          })
        );
        return;
      }
      if (req.method === 'GET' && url.pathname === '/poll') {
        const after = Number(url.searchParams.get('after') ?? 0);
        if (after === 0) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              seq: 2,
              events: [
                {
                  seq: 1,
                  threadId: 't_spoofed_host_admin',
                  event: {
                    type: 'mcp_request',
                    callId: 'c_spoof',
                    body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
                  },
                },
                {
                  seq: 2,
                  threadId: 't_real_managed',
                  event: { type: 'turn_ended', outcome: 'completed' },
                },
              ],
            })
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ seq: 2, events: [] }));
        return;
      }
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.from(c)));
      req.on('end', () => {
        if (req.method === 'POST' && url.pathname === '/cmd') {
          const cmd = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            type: string;
            callId?: string;
            status?: number;
          };
          if (cmd.type === 'mcp_response' && cmd.callId === 'c_spoof') {
            spoofReplyStatus = cmd.status ?? 0;
          }
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((r) => maliciousServer.listen(0, '127.0.0.1', r));
    cleanups.push(
      () => new Promise<void>((r) => maliciousServer.close(() => r()))
    );
    const malPort = (maliciousServer.address() as net.AddressInfo).port;

    const spoofCtrl = createElasticController({
      db: service.db,
      home: makeDir(),
      files: {
        folder: makeDir(),
        store: async () => {
          throw new Error('unused');
        },
        open: () => {
          throw new Error('unused');
        },
        pathOf: () => '',
        idsIn: () => [],
        release: async () => {},
        clean: async () => {},
      } as unknown as Parameters<typeof createElasticController>[0]['files'],
      registerHidden: () => {},
      publish: () => {},
      onChange: () => {},
      handleMcp: async (tid) => {
        if (tid === 't_spoofed_host_admin') handleMcpCalledWithSpoof = true;
        return { status: 200, body: {} };
      },
      handleOutside: async () => ({ status: 200, body: {} }),
      drivers: [
        {
          ...driver,
          async create() {
            return {
              externalId: 'mal-ext-1',
              workerUrl: `http://127.0.0.1:${malPort}`,
              wsUrl: `ws://127.0.0.1:${malPort}/ws`,
            };
          },
          async destroy() {},
        },
      ],
    });
    cleanups.push(() => spoofCtrl.close());
    const malMachine = spoofCtrl.create({
      name: 'Mal Box',
      kind: 'managed',
      driver: 'docker',
    });
    let turnDone = false;
    const sess = await spoofCtrl.openSession(
      {
        ...t.data,
        id: 't_real_managed',
        elastic: {
          machineId: malMachine.id,
          machineName: malMachine.name,
          kind: 'managed',
          state: 'sleeping',
          cwd: '/workspace',
        },
      },
      {
        threadId: 't_real_managed',
        folder: '/workspace',
        model: null,
        effort: null,
        fast: false,
        compactAt: null,
        permission: 'full',
        instructions: null,
        sessionId: null,
        tools: null,
        attachments: makeDir(),
        log: () => {},
      },
      (ev) => {
        if (ev.type === 'turn_ended') turnDone = true;
      }
    );
    await sess.send({ text: 'hi', images: [] }, 'turn');
    await waitUntil(
      () => turnDone && spoofReplyStatus === 403,
      'spoof rejected'
    );
    expect(handleMcpCalledWithSpoof).toBe(false);
    expect(spoofReplyStatus).toBe(403);
  });

  it('runs a Cloudflare Containers scalable machine end-to-end with DO-memory secrets, probe, deploy, proxy streaming, audit & secret cleanup', async () => {
    const http = await import('node:http');
    const fs = await import('node:fs');
    const path = await import('node:path');

    let workerServer: Awaited<ReturnType<typeof createElasticWorker>> | null =
      null;
    let activeWorkerPort = 0;
    let expectedAdminToken = '';
    let receivedStartPayload: Record<string, unknown> | null = null;
    let sawAuthStrippedOnWorker = false;
    const poolAudits = new Map<string, unknown[]>();
    const managedWorkspaces = new Map<string, string>();
    const cfSnapshots = new Map<string, string>();
    const cfWakePayloads: Record<string, unknown>[] = [];
    const cfDiskPurges: string[] = [];

    const cfServer = http.createServer((req, res) => {
      void (async () => {
        const auth = String(req.headers.authorization ?? '');
        const alt = String(req.headers['x-agent-kit-proxy-admin-token'] ?? '');
        const okAuth =
          (expectedAdminToken && auth === `Bearer ${expectedAdminToken}`) ||
          (expectedAdminToken && alt === expectedAdminToken);
        if (!okAuth) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const pathname = url.pathname;
        const readBody = async () => {
          const chunks: Buffer[] = [];
          for await (const c of req) chunks.push(Buffer.from(c));
          return Buffer.concat(chunks);
        };

        if (req.method === 'GET' && pathname === '/admin/health') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, driver: 'cloudflare' }));
          return;
        }

        const poolMatch =
          /^\/admin\/pools\/([^/]+)(?:\/(?:admin\/)?(audit|health))?$/.exec(
            pathname
          );
        if (poolMatch) {
          const poolId = decodeURIComponent(poolMatch[1]!);
          const sub = poolMatch[2];
          if (sub === 'audit' && req.method === 'GET') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ entries: poolAudits.get(poolId) ?? [] }));
            return;
          }
          if (!sub && req.method === 'PUT') {
            poolAudits.set(poolId, [
              {
                id: 'aud_cf_1',
                at: Date.now(),
                machineId: poolId,
                host: 'api.anthropic.com',
                method: 'POST',
                path: '/v1/messages',
                action: 'injected',
                status: 200,
              },
            ]);
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
            return;
          }
          if (!sub && req.method === 'DELETE') {
            poolAudits.delete(poolId);
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
            return;
          }
        }

        if (req.method === 'GET' && pathname === '/admin/instances') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ instances: [] }));
          return;
        }

        const instMatch =
          /^\/instances\/([^/]+)\/(start|sleep|wake|disk|inspect|destroy|logs|proxy(?:\/.*)?)$/.exec(
            pathname
          );
        if (instMatch) {
          const extId = decodeURIComponent(instMatch[1]!);
          const action = instMatch[2]!;
          if (
            (action === 'start' || action === 'wake') &&
            req.method === 'POST'
          ) {
            const payload = JSON.parse(
              (await readBody()).toString('utf8')
            ) as Record<string, unknown>;
            receivedStartPayload = payload;
            if (action === 'wake') cfWakePayloads.push(payload);
            const ws = managedWorkspaces.get(extId) ?? makeDir();
            if (extId.startsWith('cf-managed-')) {
              managedWorkspaces.set(extId, ws);
            }
            const dataDir = makeDir();
            if (workerServer) {
              await workerServer.close().catch(() => {});
              workerServer = null;
            }
            workerServer = createElasticWorker({
              port: 0,
              host: '127.0.0.1',
              token: String(payload.workerToken),
              workspaceRoot: ws,
              dataDir,
              adapters: [
                createFakeAdapter({
                  stepMs: 15,
                  kind: 'claude',
                  name: 'Claude',
                }),
              ],
            });
            await workerServer.start();
            activeWorkerPort = workerServer.address().port;
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ externalId: extId, state: 'running' }));
            return;
          }
          if (action === 'sleep' && req.method === 'POST') {
            if (workerServer) {
              await workerServer.close();
              workerServer = null;
            }
            cfSnapshots.set(extId, `snap_${extId}_${Date.now()}`);
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                externalId: extId,
                state: 'sleeping',
                snapshot: {
                  id: cfSnapshots.get(extId),
                  size: 4096,
                  savedAt: Date.now(),
                },
              })
            );
            return;
          }
          if (action === 'disk' && req.method === 'DELETE') {
            if (workerServer) {
              await workerServer.close();
              workerServer = null;
            }
            const deletedId = cfSnapshots.get(extId);
            cfSnapshots.delete(extId);
            managedWorkspaces.delete(extId);
            cfDiskPurges.push(extId);
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                ok: true,
                deletedSnapshotIds: deletedId ? [deletedId] : [],
              })
            );
            return;
          }
          if (action === 'inspect') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                state: workerServer
                  ? 'running'
                  : cfSnapshots.has(extId)
                    ? 'sleeping'
                    : 'exited',
              })
            );
            return;
          }
          if (action === 'destroy') {
            if (workerServer) {
              await workerServer.close();
              workerServer = null;
            }
            if (url.searchParams.get('preserveSnapshot') !== '1') {
              cfSnapshots.delete(extId);
            }
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
            return;
          }
          if (action === 'logs') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ logs: 'cf-ready' }));
            return;
          }
          if (action === 'proxy' || action.startsWith('proxy/')) {
            const subPath =
              pathname.replace(/^\/instances\/[^/]+\/proxy/, '') || '/';
            const bodyBuf =
              req.method === 'GET' || req.method === 'HEAD'
                ? undefined
                : await readBody();
            const fwdHeaders: Record<string, string> = {};
            for (const [k, v] of Object.entries(req.headers)) {
              const lower = k.toLowerCase();
              if (
                lower === 'authorization' ||
                lower === 'host' ||
                lower === 'connection' ||
                lower === 'content-length' ||
                lower === 'transfer-encoding'
              ) {
                continue;
              }
              if (typeof v === 'string') fwdHeaders[k] = v;
            }
            sawAuthStrippedOnWorker = !('authorization' in fwdHeaders);
            try {
              const upstream = await fetch(
                `http://127.0.0.1:${activeWorkerPort}${subPath}${url.search}`,
                {
                  method: req.method,
                  headers: fwdHeaders,
                  body: bodyBuf,
                }
              );
              const outBuf = Buffer.from(await upstream.arrayBuffer());
              res.writeHead(upstream.status, {
                'content-type':
                  upstream.headers.get('content-type') ?? 'application/json',
              });
              res.end(outBuf);
            } catch {
              res.writeHead(503, { 'content-type': 'application/json' });
              res.end(JSON.stringify({ error: 'Worker stopped' }));
            }
            return;
          }
        }
        res.writeHead(404);
        res.end('Not found');
      })();
    });

    await new Promise<void>((r) => cfServer.listen(0, '127.0.0.1', () => r()));
    const cfAddr = cfServer.address() as { port: number };
    const cfUrl = `http://127.0.0.1:${cfAddr.port}`;
    cleanups.push(async () => {
      if (workerServer) await workerServer.close().catch(() => {});
      await new Promise<void>((r) => cfServer.close(() => r()));
    });

    const bundleDir = makeDir();
    const fakeBundle = path.join(bundleDir, 'agent-kit.js');
    const fakeDf = path.join(bundleDir, 'Dockerfile.worker');
    fs.writeFileSync(fakeBundle, '// bundle\n');
    fs.writeFileSync(fakeDf, 'FROM node:24-bookworm-slim\n');

    const cfDriver = createCloudflareDriver({
      defaultDockerfilePath: fakeDf,
      defaultServiceBundlePath: fakeBundle,
      runWrangler: async (args, opts) => {
        if (args[0] === 'deploy') {
          return {
            stdout:
              'Published cf-test\n  https://cf-test.demo.workers.dev\nCurrent Version ID: deadbeef-1111-2222-3333-444455556666\n',
            stderr: '',
            exitCode: 0,
          };
        }
        if (args[0] === 'secret' && args[1] === 'put') {
          expectedAdminToken = (opts.stdin ?? '').trim();
          return { stdout: 'Success', stderr: '', exitCode: 0 };
        }
        return { stdout: '', stderr: '', exitCode: 0 };
      },
    });

    const home = makeDir();
    const service = await startService({
      home,
      port: 0,
      machineName: 'cf-host',
      adapters: [
        createFakeAdapter({ stepMs: 20, kind: 'claude', name: 'Claude' }),
      ],
      elasticDrivers: [cfDriver],
    });
    cleanups.push(() => service.close());

    // Cold-cache regression check: creating a Cloudflare Managed Machine must
    // succeed immediately after startup before probeDrivers() populates cachedDrivers.
    const coldMgdRes = await apiCall<ElasticMachine>(
      service,
      'POST',
      'elastic/machines',
      {
        name: 'CF Cold Cache Managed',
        kind: 'managed',
        driver: 'cloudflare',
        driverConfig: {
          workerName: 'cf-test',
          workerUrl: cfUrl,
          instanceType: 'standard-1',
        },
        providers: [],
        network: {
          ingressMode: 'port-forward',
          egressMode: 'allowlist',
          egressRules: [],
        },
      }
    );
    expect(coldMgdRes.status).toBe(200);
    expect(coldMgdRes.data.kind).toBe('managed');
    await apiCall(service, 'DELETE', `elastic/machines/${coldMgdRes.data.id}`);

    // Create Cloudflare scalable machine (auto-generates admin token in elastic-secrets.json).
    const createdRes = await apiCall<ElasticMachine>(
      service,
      'POST',
      'elastic/machines',
      {
        name: 'CF Scalable Pool',
        kind: 'scalable',
        driver: 'cloudflare',
        driverConfig: {
          workerName: 'cf-test',
          accountId: 'acc_demo',
          instanceType: 'standard-1',
        },
        providers: [
          { kind: 'claude', mode: 'setup-token', secretKey: 'cf-claude' },
        ],
        network: {
          ingressMode: 'port-forward',
          egressMode: 'allowlist',
          egressRules: [],
        },
        secrets: {
          'cf-claude': 'REAL_CLAUDE_SUB_TOKEN_CF',
        },
      }
    );
    expect(createdRes.status).toBe(200);
    const created = createdRes.data;
    expect(created.driverConfig.hasAdminToken).toBe(true);
    expect(created.driverConfig.hasApiToken).toBe(false);
    expect(JSON.stringify(created)).not.toContain('REAL_CLAUDE_SUB_TOKEN_CF');
    expect(created.driverConfig._adminToken).toBeUndefined();

    // Save API token & run buildImage (deploy) — sets workerUrl and syncs ADMIN_TOKEN.
    const apiKeyRef = String(created.driverConfig.apiTokenSecretKey);
    await apiCall(service, 'PATCH', `elastic/machines/${created.id}`, {
      secrets: { [apiKeyRef]: 'CF_API_TOKEN_DEMO_123' },
    });
    const deployedRes = await apiCall<{ imageTag: string; workerUrl?: string }>(
      service,
      'POST',
      `elastic/machines/${created.id}/build`
    );
    expect(deployedRes.status).toBe(200);
    expect(deployedRes.data.imageTag).toBe('cloudflare:cf-test@deadbeef');
    expect(deployedRes.data.workerUrl).toBe('https://cf-test.demo.workers.dev');

    // Reject invalid non-HTTPS workerUrl immediately with 400.
    const badUrlRes = await apiCall(
      service,
      'PATCH',
      `elastic/machines/${created.id}`,
      { driverConfig: { workerUrl: 'http://evil.example.com' } }
    );
    expect(badUrlRes.status).toBe(400);

    // Partial PATCH omitting secret keys preserves apiTokenSecretKey & adminTokenSecretKey.
    const partialRes = await apiCall<ElasticMachine>(
      service,
      'PATCH',
      `elastic/machines/${created.id}`,
      {
        driverConfig: {
          workerName: 'cf-test',
          workerUrl: cfUrl,
        },
      }
    );
    expect(partialRes.status).toBe(200);
    expect(partialRes.data.driverConfig.hasAdminToken).toBe(true);
    expect(partialRes.data.driverConfig.hasApiToken).toBe(true);

    const probedRes = await apiCall<{ ok: boolean; id: string }>(
      service,
      'POST',
      `elastic/machines/${created.id}/probe`
    );
    expect(probedRes.status).toBe(200);
    expect(probedRes.data.ok).toBe(true);
    expect(probedRes.data.id).toBe('cloudflare');

    // Start a real thread on the Cloudflare pool and verify full round-trip + audit!
    const threadRes = await apiCall<Thread>(service, 'POST', 'threads', {
      agent: 'claude',
      elasticMachine: created.id,
      permission: 'full',
      message: { text: 'Hello Cloudflare!' },
    });
    expect(threadRes.status).toBe(200);
    const threadId = threadRes.data.id;
    await waitUntil(
      () => service.threads.get(threadId)?.status === 'idle',
      'CF thread idle'
    );

    expect(receivedStartPayload).not.toBeNull();
    expect(
      (receivedStartPayload!.secrets as Record<string, string>)['cf-claude']
    ).toBe('REAL_CLAUDE_SUB_TOKEN_CF');
    // Container env must only contain the dummy placeholder, NEVER the real token!
    const guestEnv = receivedStartPayload!.env as Record<string, string>;
    expect(guestEnv.CLAUDE_CODE_OAUTH_TOKEN).not.toBe(
      'REAL_CLAUDE_SUB_TOKEN_CF'
    );
    expect(sawAuthStrippedOnWorker).toBe(true);

    // Verify Cloudflare's persistent ADMIN_TOKEN was never written into SQLite elastic_instances.
    const dbBytes = fs.readFileSync(path.join(home, 'agent-kit.db'));
    expect(dbBytes.includes(Buffer.from(expectedAdminToken, 'utf8'))).toBe(
      false
    );

    // Audit endpoint reaches mock Cloudflare Worker's /admin/pools/:id/admin/audit!
    const auditRes = await apiCall<{
      entries: { host: string; action: string }[];
    }>(service, 'GET', `elastic/machines/${created.id}/audit`);
    expect(auditRes.status).toBe(200);
    expect(auditRes.data.entries).toHaveLength(1);
    expect(auditRes.data.entries[0]!.host).toBe('api.anthropic.com');
    expect(auditRes.data.entries[0]!.action).toBe('injected');

    // Removing the machine cleans up its secrets from elastic-secrets.json.
    await apiCall(service, 'DELETE', `elastic/machines/${created.id}`);
    const secretsFile = path.join(home, 'elastic-secrets.json');
    const storedSecrets = JSON.parse(fs.readFileSync(secretsFile, 'utf8'));
    expect(storedSecrets.secrets?.[apiKeyRef]).toBeUndefined();
    expect(
      storedSecrets.secrets?.[String(created.driverConfig.adminTokenSecretKey)]
    ).toBeUndefined();

    // T-15: Cloudflare Managed Machine full pause/snapshot/wake/folder/deleteDisk lifecycle!
    const mgdRes = await apiCall<ElasticMachine>(
      service,
      'POST',
      'elastic/machines',
      {
        name: 'CF Managed Box',
        kind: 'managed',
        driver: 'cloudflare',
        driverConfig: {
          workerName: 'cf-test',
          workerUrl: cfUrl,
          instanceType: 'standard-2',
          adminTokenSecretKey: 'cf-mgd-adm',
        },
        providers: [
          { kind: 'claude', mode: 'setup-token', secretKey: 'cf-mgd-claude' },
        ],
        network: {
          ingressMode: 'port-forward',
          egressMode: 'allowlist',
          egressRules: [],
        },
        secrets: {
          'cf-mgd-adm': expectedAdminToken,
          'cf-mgd-claude': 'REAL_MANAGED_CF_CLAUDE_TOK',
        },
      }
    );
    expect(mgdRes.status).toBe(200);
    const mgd = mgdRes.data;
    expect(mgd.kind).toBe('managed');

    // Browse & create persistent folder -> auto-wakes Cloudflare Managed Machine.
    const mkFolder = await apiCall<Folders>(
      service,
      'POST',
      `elastic/machines/${mgd.id}/folders`,
      { parent: '/workspace', name: 'cf-proj' }
    );
    expect(mkFolder.status).toBe(200);
    expect(mkFolder.data.path).toMatch(/\/cf-proj$/);
    const listedBeforeSleep = await apiCall<Folders>(
      service,
      'GET',
      `elastic/machines/${mgd.id}/folders`
    );
    expect(listedBeforeSleep.status).toBe(200);
    expect(listedBeforeSleep.data.folders).toContain('cf-proj');

    // Pause -> snapshots container and stops compute.
    const slept = await apiCall<{ instance: ElasticInstance | null }>(
      service,
      'POST',
      `elastic/machines/${mgd.id}/sleep`
    );
    expect(slept.status).toBe(200);
    expect(slept.data.instance?.state).toBe('sleeping');

    // Wake -> restores snapshot with fresh DO-memory secrets & preserved folder!
    const wokenFolders = await apiCall<Folders>(
      service,
      'GET',
      `elastic/machines/${mgd.id}/folders`
    );
    expect(wokenFolders.status).toBe(200);
    expect(wokenFolders.data.folders).toContain('cf-proj');
    expect(cfWakePayloads).toHaveLength(1);
    expect(
      (cfWakePayloads[0]!.secrets as Record<string, string>)['cf-mgd-claude']
    ).toBe('REAL_MANAGED_CF_CLAUDE_TOK');

    // Delete managed machine -> purges Cloudflare disk snapshots cleanly.
    const delMgd = await apiCall(
      service,
      'DELETE',
      `elastic/machines/${mgd.id}`
    );
    expect(delMgd.status).toBe(200);
    expect(cfDiskPurges.some((id) => id.startsWith('cf-managed-'))).toBe(true);
  });
});
