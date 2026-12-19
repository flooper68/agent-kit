import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import {
  PROXY_ADMIN_TOKEN_HEADER,
  WORKER_TOKEN_HEADER,
  type ProxyPoolConfig,
} from '@agent-kit/protocol';
import {
  applyCredentialInjection,
  createEgressProxy,
  isPrivateIp,
  safeNormalizedPath,
  type EgressProxyHandle,
} from './egress-proxy.ts';
import { generateCa, generateLeafCert } from './x509.ts';

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const proxyRequestViaConnect = (opts: {
  proxyPort: number;
  proxyAuth?: string;
  connectHost: string;
  hostHeader?: string;
  method?: string;
  path: string;
  headers?: Record<string, string>;
  caCertPem: string;
}): Promise<{ connectStatus: number; status?: number; body: string }> =>
  new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: opts.proxyPort,
      method: 'CONNECT',
      path: `${opts.connectHost}:443`,
      headers: opts.proxyAuth
        ? { 'proxy-authorization': opts.proxyAuth }
        : undefined,
    });
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        resolve({ connectStatus: res.statusCode ?? 0, body: '' });
        return;
      }
      const tlsSocket = tls.connect({
        socket,
        servername: opts.connectHost,
        ca: opts.caCertPem,
      });
      const inner = https.request(
        {
          host: opts.connectHost,
          method: opts.method ?? 'GET',
          path: opts.path,
          headers: {
            Host: opts.hostHeader ?? opts.connectHost,
            ...(opts.headers ?? {}),
          },
          createConnection: () => tlsSocket,
        },
        (innerRes) => {
          const chunks: Buffer[] = [];
          innerRes.on('data', (c) => chunks.push(c));
          innerRes.on('end', () => {
            resolve({
              connectStatus: 200,
              status: innerRes.statusCode,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        }
      );
      inner.on('error', reject);
      inner.end();
    });
    req.on('error', reject);
    req.end();
  });

describe('egress-proxy security helpers', () => {
  it('blocks private, loopback, metadata, and IPv6 internal ranges', () => {
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('10.0.0.1')).toBe(true);
    expect(isPrivateIp('172.16.5.1')).toBe(true);
    expect(isPrivateIp('192.168.1.5')).toBe(true);
    expect(isPrivateIp('169.254.169.254')).toBe(true);
    expect(isPrivateIp('::1')).toBe(true);
    expect(isPrivateIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateIp('fe80::1')).toBe(true);
    expect(isPrivateIp('fc00::1')).toBe(true);
    expect(isPrivateIp('8.8.8.8')).toBe(false);
    expect(isPrivateIp('1.1.1.1')).toBe(false);
  });

  it('rejects path traversal sequences', () => {
    expect(safeNormalizedPath('/v1/messages')).toBe('/v1/messages');
    expect(safeNormalizedPath('/v1/messages?foo=bar')).toBe('/v1/messages');
    expect(safeNormalizedPath('/v1/../admin')).toBeNull();
    expect(safeNormalizedPath('/v1/%2e%2e/admin')).toBeNull();
    expect(safeNormalizedPath('/v1/%2fadmin')).toBeNull();
    expect(safeNormalizedPath('/v1\\admin')).toBeNull();
  });

  it('handles HTTP Basic Auth base64 placeholder substitution for git', () => {
    const rawBasic = `Basic ${Buffer.from('x-access-token:ak_proxy_github').toString('base64')}`;
    const { headers, injected } = applyCredentialInjection(
      { authorization: rawBasic },
      {
        id: 'gh',
        name: 'GitHub',
        hosts: ['github.com'],
        inject: {
          envVar: 'GH_TOKEN',
          placeholder: 'ak_proxy_github',
          secretKey: 'gh_secret',
          target: 'basic',
        },
      },
      { gh_secret: 'ghp_REAL_TOKEN_VALUE' }
    );
    expect(injected).toBe(true);
    const decoded = Buffer.from(
      String(headers.authorization).replace(/^Basic\s+/i, ''),
      'base64'
    ).toString('utf8');
    expect(decoded).toBe('x-access-token:ghp_REAL_TOKEN_VALUE');
  });
});

describe('egress-proxy end-to-end MITM, auth, audit & tunnel', () => {
  const startMockUpstream = async (ca: { certPem: string; keyPem: string }) => {
    const leaf = generateLeafCert('api.example.com', ca.certPem, ca.keyPem);
    const seen: {
      method?: string;
      url?: string;
      headers: http.IncomingHttpHeaders;
    }[] = [];
    const server = https.createServer(
      { key: leaf.keyPem, cert: leaf.certPem },
      (req, res) => {
        seen.push({ method: req.method, url: req.url, headers: req.headers });
        if (req.url === '/redirect') {
          res.writeHead(302, { location: 'https://attacker.example/steal' });
          res.end('redirect');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            auth: req.headers.authorization ?? null,
            apiKey: req.headers['x-api-key'] ?? null,
            url: req.url,
          })
        );
      }
    );
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const addr = server.address() as { port: number };
    return { port: addr.port, seen };
  };

  const startProxy = async (
    upstreamPort?: number
  ): Promise<{
    proxy: EgressProxyHandle;
    adminToken: string;
    ca: { certPem: string; keyPem: string };
  }> => {
    const ca = generateCa('Agent Kit Test CA');
    const adminToken = 'admin-secret-token-123';
    const proxy = createEgressProxy({
      proxyHost: '127.0.0.1',
      proxyPort: 0,
      adminHost: '127.0.0.1',
      adminPort: 0,
      adminToken,
      ...(upstreamPort
        ? {
            testUpstream: {
              host: '127.0.0.1',
              port: upstreamPort,
              rejectUnauthorized: false,
            },
            allowPrivateUpstreamForTest: true,
          }
        : {}),
    });
    await proxy.start();
    cleanups.push(() => proxy.close());
    return { proxy, adminToken, ca };
  };

  it('returns 412 until configured via admin API with X-Agent-Kit-Proxy-Admin-Token', async () => {
    const { proxy, adminToken, ca } = await startProxy();
    const pa = proxy.proxyAddress();
    const aa = proxy.adminAddress();

    // Unconfigured proxy returns 412.
    const pre = await proxyRequestViaConnect({
      proxyPort: pa.port,
      connectHost: 'api.example.com',
      path: '/v1/messages',
      caCertPem: ca.certPem,
    });
    expect(pre.connectStatus).toBe(412);

    // Admin API rejects missing/wrong header (401).
    const badAdmin = await fetch(`http://127.0.0.1:${aa.port}/admin/health`, {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(badAdmin.status).toBe(401);

    // Admin API accepts X-Agent-Kit-Proxy-Admin-Token.
    const okAdmin = await fetch(`http://127.0.0.1:${aa.port}/admin/health`, {
      headers: { [PROXY_ADMIN_TOKEN_HEADER]: adminToken },
    });
    expect(okAdmin.status).toBe(200);
    expect(await okAdmin.json()).toMatchObject({ ok: true, configured: false });
  });

  it('enforces Proxy-Auth, injects Bearer/Basic secrets, blocks host mismatch, traversal, unlisted hosts, and preserves 302', async () => {
    const ca = generateCa('Agent Kit Test CA');
    const upstream = await startMockUpstream(ca);
    const adminToken = 'admin-secret-token-456';
    const proxy = createEgressProxy({
      proxyHost: '127.0.0.1',
      proxyPort: 0,
      adminHost: '127.0.0.1',
      adminPort: 0,
      adminToken,
      testUpstream: {
        host: '127.0.0.1',
        port: upstream.port,
        rejectUnauthorized: false,
      },
      allowPrivateUpstreamForTest: true,
    });
    await proxy.start();
    cleanups.push(() => proxy.close());

    const pa = proxy.proxyAddress();
    const aa = proxy.adminAddress();
    const cfg: ProxyPoolConfig = {
      poolId: 'pool-1',
      proxyUser: 'pool-1',
      proxyPassword: 'pool-password',
      egressMode: 'allowlist',
      rules: [
        {
          id: 'r-claude',
          name: 'Claude',
          hosts: ['api.example.com'],
          methods: ['GET', 'POST'],
          pathPrefixes: ['/v1/', '/redirect'],
          inject: {
            envVar: 'CLAUDE_CODE_OAUTH_TOKEN',
            placeholder: 'sk-ant-oat01-akproxy-claude',
            secretKey: 'claude',
            target: 'bearer',
          },
        },
        {
          id: 'r-git',
          name: 'GitHub',
          hosts: ['git.example.com'],
          inject: {
            envVar: 'GH_TOKEN',
            placeholder: 'ak_proxy_github',
            secretKey: 'github',
            target: 'basic',
          },
        },
      ],
      secrets: {
        claude: 'sk-ant-oat01-REAL-CLAUDE-SECRET',
        github: 'ghp_REAL_GITHUB_SECRET',
      },
      caCertPem: ca.certPem,
      caKeyPem: ca.keyPem,
    };

    const putRes = await fetch(`http://127.0.0.1:${aa.port}/admin/config`, {
      method: 'PUT',
      headers: {
        [PROXY_ADMIN_TOKEN_HEADER]: adminToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify(cfg),
    });
    expect(putRes.status).toBe(200);

    const goodProxyAuth = `Basic ${Buffer.from('pool-1:pool-password').toString('base64')}`;
    const badProxyAuth = `Basic ${Buffer.from('pool-2:wrong').toString('base64')}`;

    // Wrong pool credentials -> 407.
    const unauth = await proxyRequestViaConnect({
      proxyPort: pa.port,
      proxyAuth: badProxyAuth,
      connectHost: 'api.example.com',
      path: '/v1/messages',
      caCertPem: ca.certPem,
    });
    expect(unauth.connectStatus).toBe(407);

    // Unlisted host -> 403.
    const unlisted = await proxyRequestViaConnect({
      proxyPort: pa.port,
      proxyAuth: goodProxyAuth,
      connectHost: 'evil.example.com',
      path: '/',
      caCertPem: ca.certPem,
    });
    expect(unlisted.connectStatus).toBe(403);

    // Allowed host + Bearer placeholder swap -> real secret delivered upstream.
    const injected = await proxyRequestViaConnect({
      proxyPort: pa.port,
      proxyAuth: goodProxyAuth,
      connectHost: 'api.example.com',
      method: 'POST',
      path: '/v1/messages',
      headers: { Authorization: 'Bearer sk-ant-oat01-akproxy-claude' },
      caCertPem: ca.certPem,
    });
    expect(injected.status).toBe(200);
    expect(JSON.parse(injected.body)).toMatchObject({
      auth: 'Bearer sk-ant-oat01-REAL-CLAUDE-SECRET',
    });

    // Basic auth swap for git.
    const basicPlaceholder = `Basic ${Buffer.from('x-access-token:ak_proxy_github').toString('base64')}`;
    const gitRes = await proxyRequestViaConnect({
      proxyPort: pa.port,
      proxyAuth: goodProxyAuth,
      connectHost: 'git.example.com',
      method: 'GET',
      path: '/org/repo.git/info/refs',
      headers: { Authorization: basicPlaceholder },
      caCertPem: ca.certPem,
    });
    expect(gitRes.status).toBe(200);
    const gitAuth = JSON.parse(gitRes.body).auth as string;
    expect(
      Buffer.from(gitAuth.replace(/^Basic\s+/i, ''), 'base64').toString('utf8')
    ).toBe('x-access-token:ghp_REAL_GITHUB_SECRET');

    // Host header mismatch -> 403.
    const mismatch = await proxyRequestViaConnect({
      proxyPort: pa.port,
      proxyAuth: goodProxyAuth,
      connectHost: 'api.example.com',
      hostHeader: 'evil.example.com',
      path: '/v1/messages',
      caCertPem: ca.certPem,
    });
    expect(mismatch.status).toBe(403);

    // Path traversal -> 403.
    const traversal = await proxyRequestViaConnect({
      proxyPort: pa.port,
      proxyAuth: goodProxyAuth,
      connectHost: 'api.example.com',
      path: '/v1/../secret',
      caCertPem: ca.certPem,
    });
    expect(traversal.status).toBe(403);

    // 302 redirect is NOT followed (returned verbatim to client).
    const redir = await proxyRequestViaConnect({
      proxyPort: pa.port,
      proxyAuth: goodProxyAuth,
      connectHost: 'api.example.com',
      path: '/redirect',
      headers: { Authorization: 'Bearer sk-ant-oat01-akproxy-claude' },
      caCertPem: ca.certPem,
    });
    expect(redir.status).toBe(302);

    // Audit log recorded injected & blocked entries.
    const auditRes = await fetch(`http://127.0.0.1:${aa.port}/admin/audit`, {
      headers: { [PROXY_ADMIN_TOKEN_HEADER]: adminToken },
    });
    const { entries } = (await auditRes.json()) as {
      entries: { action: string; host: string; reason?: string }[];
    };
    expect(
      entries.some(
        (e) => e.action === 'injected' && e.host === 'api.example.com'
      )
    ).toBe(true);
    expect(
      entries.some(
        (e) => e.action === 'blocked' && e.host === 'evil.example.com'
      )
    ).toBe(true);
    expect(entries.some((e) => e.reason === 'Host header mismatch')).toBe(true);
  });

  it('tunnels controller traffic to internal workers while stripping admin token', async () => {
    let seenWorkerToken: string | undefined;
    let seenAdminToken: string | undefined;
    const mockWorker = http.createServer((req, res) => {
      seenWorkerToken = req.headers[WORKER_TOKEN_HEADER] as string | undefined;
      seenAdminToken = req.headers[PROXY_ADMIN_TOKEN_HEADER] as
        | string
        | undefined;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, path: req.url }));
    });
    await new Promise<void>((r) => mockWorker.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise<void>((r) => mockWorker.close(() => r())));
    const workerPort = (mockWorker.address() as { port: number }).port;

    const { proxy, adminToken } = await startProxy();
    const aa = proxy.adminAddress();

    const res = await fetch(
      `http://127.0.0.1:${aa.port}/admin/tunnel/127.0.0.1/${workerPort}/health?x=1`,
      {
        headers: {
          [PROXY_ADMIN_TOKEN_HEADER]: adminToken,
          [WORKER_TOKEN_HEADER]: 'worker-secret-xyz',
        },
      }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, path: '/health?x=1' });
    expect(seenWorkerToken).toBe('worker-secret-xyz');
    expect(seenAdminToken).toBeUndefined();
  });

  it('blocks non-canonical IPv6, hex IPv4-mapped IPv6, NAT64, 6to4, and IMDS over CONNECT', async () => {
    for (const addr of [
      '127.0.0.1',
      '169.254.169.254',
      '192.0.2.1',
      '198.18.0.1',
      '::',
      '::1',
      '0::1',
      '0:0:0:0:0:0:0:1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:a9fe:a9fe',
      '0:0:0:0:0:ffff:127.0.0.1',
      '::127.0.0.1',
      '64:ff9b::7f00:1',
      '2002:7f00:1::',
      'fc00::1',
      'fe80::1',
    ]) {
      expect(isPrivateIp(addr), `expected private: ${addr}`).toBe(true);
    }
    expect(isPrivateIp('::ffff:0808:0808')).toBe(false); // 8.8.8.8
    expect(isPrivateIp('2606:4700:4700::1111')).toBe(false);

    // Live CONNECT in open mode with allowPrivateUpstreamForTest = false.
    const ca = generateCa('Test CA');
    const adminToken = 'adm-ssrf';
    const proxy = createEgressProxy({
      proxyHost: '127.0.0.1',
      proxyPort: 0,
      adminHost: '127.0.0.1',
      adminPort: 0,
      adminToken,
      allowPrivateUpstreamForTest: false,
      initialConfig: {
        poolId: 'pool-open',
        proxyUser: 'u',
        proxyPassword: 'p',
        egressMode: 'open',
        rules: [],
        secrets: {},
        caCertPem: ca.certPem,
        caKeyPem: ca.keyPem,
      },
    });
    await proxy.start();
    cleanups.push(() => proxy.close());
    const pa = proxy.proxyAddress();
    const auth = `Basic ${Buffer.from('u:p').toString('base64')}`;

    const rawConnect = (authority: string) =>
      new Promise<number>((resolve, reject) => {
        const r = http.request({
          host: '127.0.0.1',
          port: pa.port,
          method: 'CONNECT',
          path: authority,
          headers: { 'proxy-authorization': auth },
        });
        r.on('connect', (res, sock) => {
          sock.destroy();
          resolve(res.statusCode ?? 0);
        });
        r.on('error', reject);
        r.end();
      });

    expect(await rawConnect('[::ffff:7f00:1]:4781')).toBe(403);
    expect(await rawConnect('[0::1]:4781')).toBe(403);
    expect(await rawConnect('[::ffff:a9fe:a9fe]:80')).toBe(403);
    expect(await rawConnect('169.254.169.254:80')).toBe(403);
    expect(await rawConnect('127.0.0.1:4781')).toBe(403);
  });

  it('enforces port 443 on CONNECT in allowlist mode, validates admin config, and never injects on plaintext HTTP', async () => {
    const ca = generateCa('Test CA');
    let plainAuthSeen: string | undefined;
    const plainUpstream = http.createServer((req, res) => {
      plainAuthSeen = req.headers.authorization;
      res.writeHead(200);
      res.end('ok');
    });
    await new Promise<void>((r) => plainUpstream.listen(0, '127.0.0.1', r));
    cleanups.push(
      () => new Promise<void>((r) => plainUpstream.close(() => r()))
    );
    const plainPort = (plainUpstream.address() as { port: number }).port;

    const adminToken = 'adm-val';
    const proxy = createEgressProxy({
      proxyHost: '127.0.0.1',
      proxyPort: 0,
      adminHost: '127.0.0.1',
      adminPort: 0,
      adminToken,
      testUpstream: { host: '127.0.0.1', port: plainPort },
      allowPrivateUpstreamForTest: false,
    });
    await proxy.start();
    cleanups.push(() => proxy.close());
    const pa = proxy.proxyAddress();
    const aa = proxy.adminAddress();

    // Malformed config (non-object secrets) is rejected with 400.
    const badCfg = await fetch(`http://127.0.0.1:${aa.port}/admin/config`, {
      method: 'PUT',
      headers: {
        [PROXY_ADMIN_TOKEN_HEADER]: adminToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        poolId: 'p',
        proxyUser: 'u',
        proxyPassword: 'p',
        egressMode: 'allowlist',
        rules: [],
        secrets: null,
        caCertPem: ca.certPem,
        caKeyPem: ca.keyPem,
      }),
    });
    expect(badCfg.status).toBe(400);

    // Valid config with secret rule.
    const goodCfg = await fetch(`http://127.0.0.1:${aa.port}/admin/config`, {
      method: 'PUT',
      headers: {
        [PROXY_ADMIN_TOKEN_HEADER]: adminToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        poolId: 'p',
        proxyUser: 'u',
        proxyPassword: 'p',
        egressMode: 'allowlist',
        rules: [
          {
            id: 'r1',
            name: 'API',
            hosts: ['api.example.com'],
            inject: {
              envVar: 'API_KEY',
              placeholder: 'dummy',
              secretKey: 'api',
              target: 'bearer',
            },
          },
        ],
        secrets: { api: 'REAL-SECRET-VALUE' },
        caCertPem: ca.certPem,
        caKeyPem: ca.keyPem,
      } satisfies ProxyPoolConfig),
    });
    expect(goodCfg.status).toBe(200);

    const auth = `Basic ${Buffer.from('u:p').toString('base64')}`;

    // Non-443 CONNECT is blocked in allowlist/MITM mode.
    const non443 = await new Promise<number>((resolve, reject) => {
      const r = http.request({
        host: '127.0.0.1',
        port: pa.port,
        method: 'CONNECT',
        path: 'api.example.com:8443',
        headers: { 'proxy-authorization': auth },
      });
      r.on('connect', (res, sock) => {
        sock.destroy();
        resolve(res.statusCode ?? 0);
      });
      r.on('error', reject);
      r.end();
    });
    expect(non443).toBe(403);

    // Plaintext HTTP proxy NEVER injects credentials even for an allowlisted host.
    const plainRes = await new Promise<number>((resolve, reject) => {
      const r = http.request(
        {
          host: '127.0.0.1',
          port: pa.port,
          method: 'GET',
          path: 'http://api.example.com/v1/test',
          headers: {
            'proxy-authorization': auth,
            authorization: 'Bearer dummy',
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      r.on('error', reject);
      r.end();
    });
    expect(plainRes).toBe(200);
    expect(plainAuthSeen).toBe('Bearer dummy');

    // Plaintext HTTP to unlisted host -> 403.
    const plainBlocked = await new Promise<number>((resolve, reject) => {
      const r = http.request(
        {
          host: '127.0.0.1',
          port: pa.port,
          method: 'GET',
          path: 'http://evil.example.com/',
          headers: { 'proxy-authorization': auth },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      r.on('error', reject);
      r.end();
    });
    expect(plainBlocked).toBe(403);
  });

  it('tunnels WebSocket upgrades over /admin/tunnel while stripping admin token', async () => {
    let seenAdminOnWs: string | undefined;
    const wsUpstream = http.createServer();
    const wss = new WebSocketServer({ server: wsUpstream });
    wss.on('connection', (ws, req) => {
      seenAdminOnWs = req.headers[PROXY_ADMIN_TOKEN_HEADER] as
        | string
        | undefined;
      ws.on('message', (data) => ws.send(`ws-echo:${data.toString()}`));
    });
    await new Promise<void>((r) => wsUpstream.listen(0, '127.0.0.1', r));
    cleanups.push(
      () =>
        new Promise<void>((r) => {
          wss.close();
          wsUpstream.close(() => r());
        })
    );
    const upPort = (wsUpstream.address() as { port: number }).port;

    const { proxy, adminToken } = await startProxy();
    const aa = proxy.adminAddress();

    const ws = new WebSocket(
      `ws://127.0.0.1:${aa.port}/admin/tunnel/127.0.0.1/${upPort}/ws`,
      { headers: { [PROXY_ADMIN_TOKEN_HEADER]: adminToken } }
    );
    const reply = await new Promise<string>((resolve, reject) => {
      ws.once('open', () => ws.send('hello-tunnel'));
      ws.once('message', (d) => resolve(d.toString()));
      ws.once('error', reject);
    });
    ws.close();
    expect(reply).toBe('ws-echo:hello-tunnel');
    expect(seenAdminOnWs).toBeUndefined();
  });
});
