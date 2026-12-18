import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  WS_PROTOCOL,
  type PortForward,
  type Thread,
} from '@agent-kit/protocol';
import { call, home, service } from './harness.ts';

const waitFor = async (check: () => Promise<boolean>, ms = 5_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for condition.');
};

let upstream: Server;
let upstreamPort = 0;

beforeAll(async () => {
  upstream = createHttpServer((req, res) => {
    res.writeHead(200, {
      'content-type': 'text/plain',
      connection: 'close',
    });
    res.end(`forwarded:${req.url ?? '/'}`);
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, '127.0.0.1', resolve)
  );
  upstreamPort = (upstream.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
});

const httpOverWs = (forwardId: string, path: string, token: string) =>
  new Promise<string>((resolve, reject) => {
    const ws = new WebSocket(
      `ws://127.0.0.1:${service.port}/api/v1/forwards/${forwardId}`,
      [WS_PROTOCOL, `token.${token}`]
    );
    const chunks: Buffer[] = [];
    ws.on('open', () => {
      ws.send(
        Buffer.from(
          `GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`
        ),
        { binary: true }
      );
    });
    ws.on('message', (data, isBinary) => {
      if (!isBinary) return;
      chunks.push(
        Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)
      );
    });
    ws.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
    ws.on('error', reject);
  });

const mcpCall = async (threadId: string, name: string, args: object) => {
  const res = (await service.tools.handleThread(threadId, {
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as unknown as {
    result: { content: { text: string }[]; isError?: boolean };
  };
  return res.result;
};

describe('port forwards', () => {
  it('creates, reuses, tunnels binary HTTP traffic, and closes a forward', async () => {
    const thread = await call<Thread>('POST', 'threads', {
      agent: 'fake',
      folder: home,
      message: { text: 'hello' },
    });
    await waitFor(
      async () =>
        (await call<Thread>('GET', `threads/${thread.id}`)).status === 'idle'
    );

    // Invalid ports (including non-numeric types) and the service's own port are rejected.
    await expect(
      call('POST', 'forwards', { threadId: thread.id, port: 0 })
    ).rejects.toThrow(/1 to 65535/);
    await expect(
      call('POST', 'forwards', { threadId: thread.id, port: true })
    ).rejects.toThrow(/1 to 65535/);
    await expect(
      call('POST', 'forwards', { threadId: thread.id, port: [80] })
    ).rejects.toThrow(/1 to 65535/);
    await expect(
      call('POST', 'forwards', { threadId: thread.id, port: service.port })
    ).rejects.toThrow(/service port cannot be forwarded/);
    await expect(
      call('POST', 'forwards', { threadId: 't_missing', port: upstreamPort })
    ).rejects.toThrow(/does not exist/);

    const fwd = await call<PortForward>('POST', 'forwards', {
      threadId: thread.id,
      port: upstreamPort,
      label: 'Preview',
    });
    expect(fwd).toMatchObject({
      threadId: thread.id,
      port: upstreamPort,
      label: 'Preview',
    });

    // Idempotent for the same (threadId, port), updating label if changed.
    const same = await call<PortForward>('POST', 'forwards', {
      threadId: thread.id,
      port: upstreamPort,
      label: 'Dev server',
    });
    expect(same.id).toBe(fwd.id);
    expect(same.label).toBe('Dev server');

    // Tunnel an HTTP request end-to-end through the WebSocket.
    const response = await httpOverWs(fwd.id, '/ping', service.auth.localToken);
    expect(response).toContain('HTTP/1.1 200 OK');
    expect(response).toContain('forwarded:/ping');

    // Unauthenticated upgrade is rejected.
    await expect(httpOverWs(fwd.id, '/nope', 'bad-token')).rejects.toThrow();

    // Closing removes it from the active list.
    await call('DELETE', `forwards/${fwd.id}`);
    const after = await call<{ forwards: PortForward[] }>(
      'GET',
      `forwards?thread=${thread.id}`
    );
    expect(after.forwards).toEqual([]);
  });

  it('supports port_forward and port_unforward MCP tools scoped to the calling thread', async () => {
    const a = await call<Thread>('POST', 'threads', {
      agent: 'fake',
      folder: home,
      message: { text: 'a' },
    });
    const b = await call<Thread>('POST', 'threads', {
      agent: 'fake',
      folder: home,
      message: { text: 'b' },
    });
    await waitFor(
      async () =>
        (await call<Thread>('GET', `threads/${a.id}`)).status === 'idle' &&
        (await call<Thread>('GET', `threads/${b.id}`)).status === 'idle'
    );

    const openRes = await mcpCall(a.id, 'port_forward', {
      port: upstreamPort,
      label: 'Web app',
    });
    expect(openRes.isError).toBe(false);
    expect(openRes.content[0]?.text).toContain(
      `Forwarding port ${upstreamPort}`
    );

    const listed = await call<{ forwards: PortForward[] }>(
      'GET',
      `forwards?thread=${a.id}`
    );
    expect(listed.forwards).toHaveLength(1);
    const fwdId = listed.forwards[0]!.id;

    // Another thread cannot stop thread A's forward.
    const forbidden = await mcpCall(b.id, 'port_unforward', { id: fwdId });
    expect(forbidden.isError).toBe(true);

    // Thread A stops its own forward by port.
    const stopRes = await mcpCall(a.id, 'port_unforward', {
      port: upstreamPort,
    });
    expect(stopRes.isError).toBe(false);
    const afterStop = await call<{ forwards: PortForward[] }>(
      'GET',
      `forwards?thread=${a.id}`
    );
    expect(afterStop.forwards).toEqual([]);
  });

  it('auto-cleans forwards when a thread is settled or deleted', async () => {
    const t1 = await call<Thread>('POST', 'threads', {
      agent: 'fake',
      folder: home,
      message: { text: 'settle me' },
    });
    const t2 = await call<Thread>('POST', 'threads', {
      agent: 'fake',
      folder: home,
      message: { text: 'delete me' },
    });
    await waitFor(
      async () =>
        (await call<Thread>('GET', `threads/${t1.id}`)).status === 'idle' &&
        (await call<Thread>('GET', `threads/${t2.id}`)).status === 'idle'
    );

    await call<PortForward>('POST', 'forwards', {
      threadId: t1.id,
      port: upstreamPort,
    });
    await call<PortForward>('POST', 'forwards', {
      threadId: t2.id,
      port: upstreamPort,
    });

    // Settling t1 closes only t1's forward.
    await call('PATCH', `threads/${t1.id}`, { archived: true });
    expect(
      (
        await call<{ forwards: PortForward[] }>(
          'GET',
          `forwards?thread=${t1.id}`
        )
      ).forwards
    ).toEqual([]);
    expect(
      (
        await call<{ forwards: PortForward[] }>(
          'GET',
          `forwards?thread=${t2.id}`
        )
      ).forwards
    ).toHaveLength(1);

    // Deleting t2 closes t2's forward.
    await call('DELETE', `threads/${t2.id}`);
    expect(
      (
        await call<{ forwards: PortForward[] }>(
          'GET',
          `forwards?thread=${t2.id}`
        )
      ).forwards
    ).toEqual([]);
  });

  it('falls back to IPv6 loopback (::1) when upstream listens only on ::1', async () => {
    const v6 = createHttpServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain', connection: 'close' });
      res.end(`v6:${req.url ?? '/'}`);
    });
    const started = await new Promise<boolean>((resolve) => {
      v6.once('error', () => resolve(false));
      v6.listen(0, '::1', () => resolve(true));
    });
    if (!started) return;
    try {
      const v6Port = (v6.address() as AddressInfo).port;
      const thread = await call<Thread>('POST', 'threads', {
        agent: 'fake',
        folder: home,
        message: { text: 'v6' },
      });
      await waitFor(
        async () =>
          (await call<Thread>('GET', `threads/${thread.id}`)).status === 'idle'
      );
      const fwd = await call<PortForward>('POST', 'forwards', {
        threadId: thread.id,
        port: v6Port,
      });
      const response = await httpOverWs(
        fwd.id,
        '/ipv6',
        service.auth.localToken
      );
      expect(response).toContain('HTTP/1.1 200 OK');
      expect(response).toContain('v6:/ipv6');
      await call('DELETE', `forwards/${fwd.id}`);
    } finally {
      await new Promise<void>((resolve) => v6.close(() => resolve()));
    }
  });

  it('terminates active forward tunnels on device revocation and enforces MAX_FORWARDS', async () => {
    const thread = await call<Thread>('POST', 'threads', {
      agent: 'fake',
      folder: home,
      message: { text: 'limits' },
    });
    await waitFor(
      async () =>
        (await call<Thread>('GET', `threads/${thread.id}`)).status === 'idle'
    );

    // Slow upstream that holds the connection open until closed.
    const slow = createHttpServer(() => {});
    await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve));
    const slowPort = (slow.address() as AddressInfo).port;
    try {
      const fwd = await call<PortForward>('POST', 'forwards', {
        threadId: thread.id,
        port: slowPort,
      });
      const device = service.auth.addDevice('revoked-app', 'app');
      const ws = new WebSocket(
        `ws://127.0.0.1:${service.port}/api/v1/forwards/${fwd.id}`,
        [WS_PROTOCOL, `token.${device.token}`]
      );
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      const closed = new Promise<void>((resolve) =>
        ws.once('close', () => resolve())
      );
      service.auth.revoke(device.id);
      await closed;
      await call('DELETE', `forwards/${fwd.id}`);

      // Fill up to MAX_FORWARDS (24) and verify the 25th is rejected with 409.
      const created: PortForward[] = [];
      let port = 41000;
      while (created.length < 24) {
        if (port === service.port) port++;
        created.push(
          await call<PortForward>('POST', 'forwards', {
            threadId: thread.id,
            port: port++,
          })
        );
      }
      await expect(
        call('POST', 'forwards', {
          threadId: thread.id,
          port: port === service.port ? port + 1 : port,
        })
      ).rejects.toThrow(/At most 24 ports/);
      await call('DELETE', `threads/${thread.id}`);
    } finally {
      slow.closeAllConnections();
      await new Promise<void>((resolve) => slow.close(() => resolve()));
    }
  });
});
