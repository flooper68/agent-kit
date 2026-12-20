import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  WORKER_TOKEN_HEADER,
  type AgentInfo,
  type WorkerCommand,
  type WorkerPollResponse,
} from '@agent-kit/protocol';
import type {
  AgentAdapter,
  AgentEvent,
  AgentSession,
} from '../adapters/types.ts';
import { claudeProjectDir, packClaudeSession } from './session-bundle.ts';
import {
  createElasticWorker,
  WorkerEventBuffer,
  type ElasticWorkerHandle,
} from './worker.ts';

const cleanups: (() => Promise<void>)[] = [];
const dirs: string[] = [];

const makeDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'ak-wk-'));
  dirs.push(d);
  return d;
};

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const createMockAdapter = (opts?: {
  onOpen?: (
    tools: { url: string; token: string } | null,
    setupEnv: Record<string, string>,
    setupHome: string | null,
    emit: (ev: AgentEvent) => void
  ) => void;
  sessionIdOverride?: string;
}): AgentAdapter => ({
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
      models: [{ id: 'sonnet', name: 'Sonnet', efforts: ['low', 'high'] }],
      permissions: ['ask', 'edits', 'auto', 'full'],
      commands: [],
      problem: null,
    };
  },
  async open(config, setup, emit): Promise<AgentSession> {
    opts?.onOpen?.(config.tools, setup.env, setup.home, emit);
    const session: AgentSession = {
      async send(input) {
        emit({
          type: 'session',
          sessionId:
            opts?.sessionIdOverride ??
            config.sessionId ??
            '11111111-2222-3333-4444-555555555555',
        });
        emit({ type: 'text_delta', id: 'm1', text: 'Hel' });
        emit({ type: 'text_delta', id: 'm1', text: 'lo ' });
        emit({
          type: 'text_ended',
          id: 'm1',
          kind: 'text',
          text: `Hello ${input.text}`,
        });
        emit({
          type: 'tool_ended',
          callId: 'c1',
          output: 'ok',
          isError: false,
          mcpApp: {
            server: 'demo',
            tool: 'chart',
            resourceUri: 'ui://demo/chart',
          },
        });
        emit({ type: 'turn_ended', outcome: 'completed' });
      },
      async interrupt() {},
      async answer() {},
      async update() {
        return true;
      },
      async mcpAppReadResource(_server, uri) {
        return {
          uri,
          mimeType: 'text/html;profile=mcp-app',
          html: '<h1>Eager App HTML</h1>',
        };
      },
      async mcpAppGetToolInfo(_server, tool) {
        return { name: tool, readOnly: true, callable: true };
      },
      async mcpAppCallTool(_server, tool, args) {
        return {
          content: [{ type: 'text', text: `${tool}:${JSON.stringify(args)}` }],
        };
      },
      async close() {},
    };
    return session;
  },
});

const unixFetch = (
  sockPath: string,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; json: unknown }> =>
  new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        socketPath: sockPath,
        method,
        path,
        headers: payload
          ? {
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(payload),
            }
          : undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            json: JSON.parse(Buffer.concat(chunks).toString('utf8')),
          });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });

const pollUntil = async (
  base: string,
  token: string,
  predicate: (events: WorkerPollResponse['events']) => boolean
): Promise<WorkerPollResponse> => {
  const all: WorkerPollResponse['events'] = [];
  let seq = 0;
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${base}/poll?after=${seq}&wait=200`, {
      headers: { [WORKER_TOKEN_HEADER]: token },
    });
    const body = (await res.json()) as WorkerPollResponse;
    seq = body.seq;
    all.push(...body.events);
    if (predicate(all)) return { seq, events: all };
  }
  return { seq, events: all };
};

describe('WorkerEventBuffer', () => {
  it('compacts finished text deltas when text is present, preserves deltas when text is undefined, and enforces memory cap', () => {
    const buf = new WorkerEventBuffer(400);
    buf.push('t1', { type: 'text_delta', id: 'm1', text: 'aaaa' });
    buf.push('t1', { type: 'text_delta', id: 'm1', text: 'bbbb' });
    buf.push('t1', {
      type: 'text_ended',
      id: 'm1',
      kind: 'text',
      text: 'aaaabbbb',
    });
    const events = buf.since(0);
    expect(events).toHaveLength(1);
    expect(events[0]!.event.type).toBe('text_ended');

    // When text_ended omits text (e.g. Claude thinking blocks / Antigravity), deltas MUST NOT be dropped.
    const buf2 = new WorkerEventBuffer(4096);
    buf2.push('t1', { type: 'reasoning_delta', id: 'r1', text: 'thought 1 ' });
    buf2.push('t1', { type: 'reasoning_delta', id: 'r1', text: 'thought 2' });
    buf2.push('t1', { type: 'text_ended', id: 'r1', kind: 'reasoning' });
    expect(buf2.since(0).map((e) => e.event.type)).toEqual([
      'reasoning_delta',
      'reasoning_delta',
      'text_ended',
    ]);

    for (let i = 0; i < 20; i++) {
      buf.push('t1', { type: 'text_delta', id: `x${i}`, text: 'x'.repeat(40) });
    }
    expect(buf.byteSize()).toBeLessThanOrEqual(400);
  });
});

describe('createElasticWorker', () => {
  const boot = async (opts?: {
    adapter?: AgentAdapter;
    initialEnv?: Record<string, string>;
  }): Promise<{
    worker: ElasticWorkerHandle;
    base: string;
    token: string;
    workspace: string;
    claudeDir: string;
    cliSocket: string;
  }> => {
    const root = makeDir();
    const workspace = join(root, 'workspace');
    const dataDir = join(root, 'data');
    const claudeDir = join(root, 'claude');
    const cliSocket = join(root, 'service.sock');
    const token = 'worker-token-secret-abc';
    const worker = createElasticWorker({
      host: '127.0.0.1',
      port: 0,
      token,
      workspaceRoot: workspace,
      dataDir,
      claudeConfigDir: claudeDir,
      cliSocketPath: cliSocket,
      adapters: [opts?.adapter ?? createMockAdapter()],
      initialEnv: opts?.initialEnv,
    });
    await worker.start();
    cleanups.push(() => worker.close());
    const { port } = worker.address();
    return {
      worker,
      base: `http://127.0.0.1:${port}`,
      token,
      workspace,
      claudeDir,
      cliSocket,
    };
  };

  it('requires X-Agent-Kit-Worker-Token, runs turns with NO_PROXY & CLAUDE_* env, eagerly captures MCP App HTML, and detects resume_missed', async () => {
    let capturedEnv: Record<string, string> = {};
    let capturedHome: string | null = null;
    const adapter = createMockAdapter({
      sessionIdOverride: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      onOpen: (_tools, env, home) => {
        capturedEnv = env;
        capturedHome = home;
      },
    });
    const { base, token, workspace, claudeDir } = await boot({
      adapter,
      initialEnv: {
        CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-akproxy-claude',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
    });

    // Rejects Authorization header alone (must use X-Agent-Kit-Worker-Token).
    const bad = await fetch(`${base}/health`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(bad.status).toBe(401);

    const health = await fetch(`${base}/health`, {
      headers: { [WORKER_TOKEN_HEADER]: token },
    });
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      ok: true,
      workspaceReady: true,
    });

    const cmd: WorkerCommand = {
      idempotencyKey: 'k1',
      threadId: 't_1',
      type: 'turn_start',
      agent: 'claude',
      folder: workspace,
      model: 'sonnet',
      effort: 'high',
      fast: false,
      permission: 'full',
      instructions: null,
      sessionId: '11111111-2222-3333-4444-555555555555',
      input: { text: 'world', images: [] },
    };

    const r1 = await fetch(`${base}/cmd`, {
      method: 'POST',
      headers: {
        [WORKER_TOKEN_HEADER]: token,
        'content-type': 'application/json',
      },
      body: JSON.stringify(cmd),
    });
    expect(r1.status).toBe(200);

    // Idempotent replay does not run a second turn.
    const r2 = await fetch(`${base}/cmd`, {
      method: 'POST',
      headers: {
        [WORKER_TOKEN_HEADER]: token,
        'content-type': 'application/json',
      },
      body: JSON.stringify(cmd),
    });
    expect(await r2.json()).toEqual({ ok: true });

    expect(capturedEnv.CLAUDE_CODE_OAUTH_TOKEN).toBe(
      'sk-ant-oat01-akproxy-claude'
    );
    expect(capturedEnv.NO_PROXY).toContain('127.0.0.1');
    expect(capturedEnv.no_proxy).toContain('localhost');
    expect(capturedHome).toBe(claudeDir);

    // Poll deterministically until turn_ended arrives; eager MCP App HTML fetch MUST preserve order.
    const polled = await pollUntil(base, token, (evs) =>
      evs.some((e) => e.event.type === 'turn_ended')
    );
    expect(polled.events.some((e) => e.event.type === 'resume_missed')).toBe(
      true
    );
    const toolEnded = polled.events.find((e) => e.event.type === 'tool_ended');
    const turnEnded = polled.events.find((e) => e.event.type === 'turn_ended');
    expect(
      toolEnded?.event.type === 'tool_ended' && toolEnded.event.mcpApp?.html
    ).toBe('<h1>Eager App HTML</h1>');
    expect(toolEnded!.seq).toBeLessThan(turnEnded!.seq);

    // Interactive MCP App commands bridge cleanly over POST /cmd.
    const appCall = await fetch(`${base}/cmd`, {
      method: 'POST',
      headers: {
        [WORKER_TOKEN_HEADER]: token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'app1',
        threadId: 't_1',
        type: 'mcp_app_call_tool',
        server: 'demo',
        tool: 'chart',
        arguments: { n: 3 },
      } satisfies WorkerCommand),
    });
    expect(await appCall.json()).toMatchObject({
      ok: true,
      toolResult: { content: [{ type: 'text', text: 'chart:{"n":3}' }] },
    });

    // Ack drains buffer.
    await fetch(`${base}/ack`, {
      method: 'POST',
      headers: {
        [WORKER_TOKEN_HEADER]: token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ seq: polled.seq }),
    });
    const afterAck = (await (
      await fetch(`${base}/poll?after=0&wait=0`, {
        headers: { [WORKER_TOKEN_HEADER]: token },
      })
    ).json()) as WorkerPollResponse;
    expect(afterAck.events).toHaveLength(0);
  });

  it('relays loopback /mcp and unprivileged CLI Unix socket while blocking privileged routes', async () => {
    let toolsRef: { url: string; token: string } | null = null;
    const adapter = createMockAdapter({
      onOpen: (tools) => {
        toolsRef = tools;
      },
    });
    const { base, token, workspace, cliSocket } = await boot({ adapter });

    // Start a session so loopback `/mcp` has an active per-session bearer token.
    await fetch(`${base}/cmd`, {
      method: 'POST',
      headers: {
        [WORKER_TOKEN_HEADER]: token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'start-mcp',
        threadId: 't_mcp',
        type: 'turn_start',
        agent: 'claude',
        folder: workspace,
        model: null,
        effort: null,
        fast: false,
        permission: 'full',
        instructions: null,
        sessionId: null,
        input: { text: 'hi', images: [] },
      } satisfies WorkerCommand),
    });

    // Drain initial turn events deterministically before triggering mcp_request.
    const p0 = await pollUntil(base, token, (evs) =>
      evs.some((e) => e.event.type === 'turn_ended')
    );

    // 1. Agent calls loopback /mcp -> emits mcp_request -> controller replies mcp_response.
    const mcpCallPromise = fetch(toolsRef!.url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${toolsRef!.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });

    const p1 = (await (
      await fetch(`${base}/poll?after=${p0.seq}&wait=1000`, {
        headers: { [WORKER_TOKEN_HEADER]: token },
      })
    ).json()) as WorkerPollResponse;
    const mcpEv = p1.events.find((e) => e.event.type === 'mcp_request');
    expect(mcpEv).toBeDefined();
    const callId =
      mcpEv!.event.type === 'mcp_request' ? mcpEv!.event.callId : '';

    await fetch(`${base}/cmd`, {
      method: 'POST',
      headers: {
        [WORKER_TOKEN_HEADER]: token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'mcp-rep-1',
        threadId: 't_mcp',
        type: 'mcp_response',
        callId,
        status: 200,
        body: { jsonrpc: '2.0', id: 1, result: { tools: ['thread_start'] } },
      } satisfies WorkerCommand),
    });

    const mcpHttpRes = await mcpCallPromise;
    expect(mcpHttpRes.status).toBe(200);
    expect(await mcpHttpRes.json()).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { tools: ['thread_start'] },
    });

    // 2. Unprivileged CLI Unix socket allows GET /api/v1/machine and POST /api/v1/outside ONLY.
    const machineRes = await unixFetch(cliSocket, 'GET', '/api/v1/machine');
    expect(machineRes.status).toBe(200);
    expect(machineRes.json).toMatchObject({ name: 'elastic-worker' });

    const forbidden = await unixFetch(cliSocket, 'POST', '/api/v1/pairing', {});
    expect(forbidden.status).toBe(403);
    const forbiddenCmd = await unixFetch(cliSocket, 'POST', '/cmd', {});
    expect(forbiddenCmd.status).toBe(403);

    const cliPromise = unixFetch(cliSocket, 'POST', '/api/v1/outside', {
      action: 'thread_list',
    });
    const p2 = (await (
      await fetch(`${base}/poll?after=${p1.seq}&wait=1000`, {
        headers: { [WORKER_TOKEN_HEADER]: token },
      })
    ).json()) as WorkerPollResponse;
    const outEv = p2.events.find((e) => e.event.type === 'outside_request');
    expect(outEv).toBeDefined();
    const outCallId =
      outEv!.event.type === 'outside_request' ? outEv!.event.callId : '';

    await fetch(`${base}/cmd`, {
      method: 'POST',
      headers: {
        [WORKER_TOKEN_HEADER]: token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'out-rep-1',
        threadId: 't_mcp',
        type: 'outside_response',
        callId: outCallId,
        status: 200,
        body: { threads: [] },
      } satisfies WorkerCommand),
    });
    expect(await cliPromise).toEqual({ status: 200, json: { threads: [] } });
  });

  it('stages attachments, serves safe guest files while blocking symlinks/escapes, syncs sessions, and bridges WS port forwards', async () => {
    const { base, token, workspace, claudeDir } = await boot();

    // Stage an attachment via PUT /files/:id.
    const up = await fetch(`${base}/files/f_1?name=note.txt`, {
      method: 'PUT',
      headers: { [WORKER_TOKEN_HEADER]: token },
      body: 'hello attachment',
    });
    expect(up.status).toBe(200);
    const { path: stagedPath } = (await up.json()) as { path: string };
    expect(readFileSync(stagedPath, 'utf8')).toBe('hello attachment');

    // Safe GET /file inside cwd succeeds; symlink escape and parent escape return 403.
    mkdirSync(join(workspace, 'sub'), { recursive: true });
    writeFileSync(join(workspace, 'sub', 'ok.txt'), 'safe content');
    symlinkSync('/etc/hosts', join(workspace, 'sub', 'escape.txt'));

    const okFile = await fetch(
      `${base}/file?path=ok.txt&cwd=${encodeURIComponent(join(workspace, 'sub'))}`,
      { headers: { [WORKER_TOKEN_HEADER]: token } }
    );
    expect(okFile.status).toBe(200);
    expect(await okFile.text()).toBe('safe content');

    const symRes = await fetch(
      `${base}/file?path=escape.txt&cwd=${encodeURIComponent(join(workspace, 'sub'))}`,
      { headers: { [WORKER_TOKEN_HEADER]: token } }
    );
    expect(symRes.status).toBe(403);

    const parentRes = await fetch(
      `${base}/file?path=${encodeURIComponent('/etc/hosts')}&cwd=${encodeURIComponent(workspace)}`,
      { headers: { [WORKER_TOKEN_HEADER]: token } }
    );
    expect(parentRes.status).toBe(403);

    // Session PUT & GET round-trip.
    const sid = '22222222-3333-4444-5555-666666666666';
    const srcDir = makeDir();
    writeFileSync(join(srcDir, `${sid}.jsonl`), '{"turn":1}\n');
    const bundle = packClaudeSession(srcDir, sid)!;

    const putSes = await fetch(
      `${base}/session/t_s?cwd=${encodeURIComponent(workspace)}&sessionId=${sid}`,
      {
        method: 'PUT',
        headers: { [WORKER_TOKEN_HEADER]: token },
        body: new Uint8Array(bundle),
      }
    );
    expect(putSes.status).toBe(200);
    expect(
      readFileSync(
        join(claudeProjectDir(claudeDir, workspace), `${sid}.jsonl`),
        'utf8'
      )
    ).toBe('{"turn":1}\n');

    const getSes = await fetch(
      `${base}/session/t_s?cwd=${encodeURIComponent(workspace)}&sessionId=${sid}`,
      { headers: { [WORKER_TOKEN_HEADER]: token } }
    );
    expect(getSes.status).toBe(200);

    // WS /ws?kind=forward bridges raw TCP loopback port inside container.
    const echo = net.createServer((s) => s.on('data', (d) => s.write(d)));
    await new Promise<void>((r) => echo.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise<void>((r) => echo.close(() => r())));
    const echoPort = (echo.address() as { port: number }).port;

    const wsUrl =
      base.replace(/^http/, 'ws') + `/ws?kind=forward&port=${echoPort}`;
    const echoed = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(wsUrl, {
        headers: { [WORKER_TOKEN_HEADER]: token },
      });
      ws.on('error', reject);
      ws.on('open', () => ws.send(Buffer.from('ping-tcp')));
      ws.on('message', (data) => {
        ws.close();
        resolve(Buffer.from(data as Buffer).toString('utf8'));
      });
    });
    expect(echoed).toBe('ping-tcp');

    // Path-based /ws/forward/<port> works without query strings (Kubernetes Pod Proxy strips query on Upgrade).
    const pathEchoed = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(
        `${base.replace(/^http/, 'ws')}/ws/forward/${echoPort}`,
        { headers: { [WORKER_TOKEN_HEADER]: token } }
      );
      ws.on('error', reject);
      ws.on('open', () => ws.send(Buffer.from('ping-path-tcp')));
      ws.on('message', (data) => {
        ws.close();
        resolve(Buffer.from(data as Buffer).toString('utf8'));
      });
    });
    expect(pathEchoed).toBe('ping-path-tcp');

    // Attachments remain readable via GET /file even when cwd is specified.
    const stagedRead = await fetch(
      `${base}/file?path=${encodeURIComponent(stagedPath)}&cwd=${encodeURIComponent(join(workspace, 'sub'))}`,
      { headers: { [WORKER_TOKEN_HEADER]: token } }
    );
    expect(stagedRead.status).toBe(200);
    expect(await stagedRead.text()).toBe('hello attachment');

    // FIFOs inside workspace are rejected immediately without hanging.
    if (process.platform !== 'win32') {
      const fifoPath = join(workspace, 'sub', 'evil.pipe');
      execFileSync('mkfifo', [fifoPath]);
      const fifoRes = await fetch(
        `${base}/file?path=evil.pipe&cwd=${encodeURIComponent(join(workspace, 'sub'))}`,
        { headers: { [WORKER_TOKEN_HEADER]: token } }
      );
      expect(fifoRes.status).toBe(400);
    }

    // Forwarding to the worker's own control or MCP port is forbidden (403).
    const ownPort = Number(new URL(base).port);
    const blockedForward = await new Promise<number>((resolve) => {
      const ws = new WebSocket(
        base.replace(/^http/, 'ws') + `/ws?kind=forward&port=${ownPort}`,
        { headers: { [WORKER_TOKEN_HEADER]: token } }
      );
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.on('error', () => {});
    });
    expect(blockedForward).toBe(403);

    // Path-based forwarding to own port is also 403, and malformed terminal percent-encoding is 400.
    const blockedPathForward = await new Promise<number>((resolve) => {
      const ws = new WebSocket(
        `${base.replace(/^http/, 'ws')}/ws/forward/${ownPort}`,
        { headers: { [WORKER_TOKEN_HEADER]: token } }
      );
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.on('error', () => {});
    });
    expect(blockedPathForward).toBe(403);

    const badTermEncoding = await new Promise<number>((resolve) => {
      const ws = new WebSocket(
        `${base.replace(/^http/, 'ws')}/ws/terminal/%ZZ`,
        { headers: { [WORKER_TOKEN_HEADER]: token } }
      );
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.on('error', () => {});
    });
    expect(badTermEncoding).toBe(400);
  });

  it('caches probeAgents across /health calls, deduplicates concurrent idempotency keys, and validates workspace_prepare', async () => {
    let probeCalls = 0;
    let sendCalls = 0;
    const baseAdapter = createMockAdapter();
    const adapter: AgentAdapter = {
      ...baseAdapter,
      async probe(setup) {
        probeCalls++;
        return baseAdapter.probe(setup);
      },
      async open(cfg, setup, emit) {
        const s = await baseAdapter.open(cfg, setup, emit);
        return {
          ...s,
          async send(input, how) {
            sendCalls++;
            await new Promise((r) => setTimeout(r, 25));
            return s.send(input, how);
          },
        };
      },
    };
    const { base, token, workspace } = await boot({ adapter });

    // Multiple /health requests reuse cached probe().
    await fetch(`${base}/health`, {
      headers: { [WORKER_TOKEN_HEADER]: token },
    });
    await fetch(`${base}/health`, {
      headers: { [WORKER_TOKEN_HEADER]: token },
    });
    expect(probeCalls).toBe(1);

    // provider_update invalidates the probe cache.
    await fetch(`${base}/cmd`, {
      method: 'POST',
      headers: {
        [WORKER_TOKEN_HEADER]: token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'pu-1',
        threadId: '',
        type: 'provider_update',
        env: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-new' },
      } satisfies WorkerCommand),
    });
    await fetch(`${base}/health`, {
      headers: { [WORKER_TOKEN_HEADER]: token },
    });
    expect(probeCalls).toBe(2);

    // Concurrent duplicate idempotencyKey executes send() only once.
    const dupCmd: WorkerCommand = {
      idempotencyKey: 'concurrent-k',
      threadId: 't_conc',
      type: 'turn_start',
      agent: 'claude',
      folder: workspace,
      model: null,
      effort: null,
      fast: false,
      permission: 'full',
      instructions: null,
      sessionId: null,
      input: { text: 'once', images: [] },
    };
    const [c1, c2] = await Promise.all([
      fetch(`${base}/cmd`, {
        method: 'POST',
        headers: {
          [WORKER_TOKEN_HEADER]: token,
          'content-type': 'application/json',
        },
        body: JSON.stringify(dupCmd),
      }),
      fetch(`${base}/cmd`, {
        method: 'POST',
        headers: {
          [WORKER_TOKEN_HEADER]: token,
          'content-type': 'application/json',
        },
        body: JSON.stringify(dupCmd),
      }),
    ]);
    expect(c1.status).toBe(200);
    expect(c2.status).toBe(200);
    expect(sendCalls).toBe(1);

    // workspace_prepare rejects git option injection via ref and runs setupScript safely.
    const badGit = await fetch(`${base}/cmd`, {
      method: 'POST',
      headers: {
        [WORKER_TOKEN_HEADER]: token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'ws-bad',
        threadId: '',
        type: 'workspace_prepare',
        cwd: workspace,
        workspace: {
          kind: 'git',
          repo: 'org/repo',
          ref: '--upload-pack=evil',
        },
      } satisfies WorkerCommand),
    });
    expect(badGit.status).toBe(400);

    const goodScript = await fetch(`${base}/cmd`, {
      method: 'POST',
      headers: {
        [WORKER_TOKEN_HEADER]: token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'ws-good',
        threadId: '',
        type: 'workspace_prepare',
        cwd: workspace,
        setupScript: 'echo ready > setup-marker.txt',
      } satisfies WorkerCommand),
    });
    expect(goodScript.status).toBe(200);
    expect(
      readFileSync(join(workspace, 'setup-marker.txt'), 'utf8').trim()
    ).toBe('ready');

    // Terminal REST lifecycle works on the worker.
    const createTerm = await fetch(`${base}/terminals`, {
      method: 'POST',
      headers: {
        [WORKER_TOKEN_HEADER]: token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ folder: workspace }),
    });
    expect(createTerm.status).toBe(201);
    const term = (await createTerm.json()) as { id: string };

    // Path-based /ws/terminal/<id> attaches cleanly with no query string.
    const termOpened = await new Promise<boolean>((resolve, reject) => {
      const ws = new WebSocket(
        `${base.replace(/^http/, 'ws')}/ws/terminal/${encodeURIComponent(term.id)}`,
        { headers: { [WORKER_TOKEN_HEADER]: token } }
      );
      ws.on('error', reject);
      ws.on('open', () => {
        ws.close();
        resolve(true);
      });
    });
    expect(termOpened).toBe(true);

    const listTerms = await fetch(`${base}/terminals`, {
      headers: { [WORKER_TOKEN_HEADER]: token },
    });
    const listBody = (await listTerms.json()) as { terminals: unknown[] };
    expect(listBody.terminals).toHaveLength(1);
    const delTerm = await fetch(`${base}/terminals/${term.id}`, {
      method: 'DELETE',
      headers: { [WORKER_TOKEN_HEADER]: token },
    });
    expect(delTerm.status).toBe(200);
  });

  it('merges CLOUDFLARE_CA with system CAs into ca-bundle.crt and exports SSL_CERT_FILE/GIT_SSL_CAINFO/CURL_CA_BUNDLE', async () => {
    const cfCaDir = mkdtempSync(join(tmpdir(), 'ak-cf-ca-test-'));
    const cfCaPath = join(cfCaDir, 'cloudflare-ca.crt');
    const fakeCfPem =
      '-----BEGIN CERTIFICATE-----\nMIIFAKECLOUDFLARECACERT\n-----END CERTIFICATE-----\n';
    writeFileSync(cfCaPath, fakeCfPem);
    const prevCfCa = process.env.CLOUDFLARE_CA;
    process.env.CLOUDFLARE_CA = cfCaPath;
    let capturedEnv: Record<string, string> = {};
    try {
      const adapter = createMockAdapter({
        onOpen: (_tools, env) => {
          capturedEnv = env;
        },
      });
      const { base, token, workspace } = await boot({ adapter });
      const res = await fetch(`${base}/cmd`, {
        method: 'POST',
        headers: {
          [WORKER_TOKEN_HEADER]: token,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          idempotencyKey: 'cf-ca-k1',
          threadId: 't_cf_ca',
          type: 'turn_start',
          agent: 'claude',
          folder: workspace,
          model: 'sonnet',
          effort: 'high',
          fast: false,
          permission: 'full',
          instructions: null,
          sessionId: null,
          input: { text: 'check ca', images: [] },
        } satisfies WorkerCommand),
      });
      expect(res.status).toBe(200);
      expect(capturedEnv.SSL_CERT_FILE).toBeTruthy();
      expect(capturedEnv.GIT_SSL_CAINFO).toBe(capturedEnv.SSL_CERT_FILE);
      expect(capturedEnv.CURL_CA_BUNDLE).toBe(capturedEnv.SSL_CERT_FILE);
      const bundle = readFileSync(capturedEnv.SSL_CERT_FILE!, 'utf8');
      expect(bundle).toContain('MIIFAKECLOUDFLARECACERT');
    } finally {
      if (prevCfCa === undefined) delete process.env.CLOUDFLARE_CA;
      else process.env.CLOUDFLARE_CA = prevCfCa;
      rmSync(cfCaDir, { recursive: true, force: true });
    }
  });
});
