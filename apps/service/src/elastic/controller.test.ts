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
import type { ElasticDriver } from '@agent-kit/elastic';
import type {
  AgentInfo,
  DriverCapabilities,
  ElasticMachine,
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
});
