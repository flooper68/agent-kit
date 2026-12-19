import { createHash } from 'node:crypto';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createConnection, createServer, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WS_PROTOCOL } from '@agent-kit/protocol';
import type { Connection } from '../shared.ts';
import { PortForwardManager } from './forwards.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const wsFrame = (opcode: number, payload: Buffer) => {
  const len = payload.length;
  const header =
    len < 126
      ? Buffer.from([0x80 | opcode, len])
      : Buffer.from([0x80 | opcode, 126, (len >> 8) & 0xff, len & 0xff]);
  return Buffer.concat([header, payload]);
};

/** Minimal RFC 6455 WS-to-TCP bridge server for testing without extra deps. */
async function startMockService(token: string, targetPort: number) {
  const httpServer = createHttpServer();
  httpServer.on('upgrade', (req, socket) => {
    const proto = String(req.headers['sec-websocket-protocol'] ?? '');
    const key = String(req.headers['sec-websocket-key'] ?? '');
    if (!proto.includes(`token.${token}`) || !key) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    const accept = createHash('sha1')
      .update(key + WS_GUID)
      .digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        `Sec-WebSocket-Protocol: ${WS_PROTOCOL}`,
        '\r\n',
      ].join('\r\n')
    );

    const tcp = createConnection({ host: '127.0.0.1', port: targetPort });
    tcp.on('data', (chunk: Buffer) => {
      if (socket.writable) socket.write(wsFrame(0x2, chunk));
    });
    tcp.on('end', () => {
      if (socket.writable) socket.end(wsFrame(0x8, Buffer.from([0x03, 0xe8])));
    });
    tcp.on('error', () => socket.destroy());

    let buf = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0]! & 0x0f;
        const masked = (buf[1]! & 0x80) !== 0;
        let len = buf[1]! & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + len) return;
        const mask = masked ? buf.subarray(offset, offset + 4) : null;
        offset += maskLen;
        const payload = Buffer.from(buf.subarray(offset, offset + len));
        buf = buf.subarray(offset + len);
        if (mask) {
          for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i % 4]!;
        }
        if (opcode === 0x8) {
          tcp.end();
          socket.end();
          return;
        }
        if (opcode === 0x2 && tcp.writable) tcp.write(payload);
      }
    });
    socket.on('close', () => tcp.destroy());
    socket.on('error', () => tcp.destroy());
  });

  await new Promise<void>((resolve) =>
    httpServer.listen(0, '127.0.0.1', resolve)
  );
  const port = (httpServer.address() as AddressInfo).port;
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        httpServer.closeAllConnections();
        httpServer.close(() => resolve());
      })
  );
  return { url: `http://127.0.0.1:${port}`, port };
}

async function startUpstream(
  body: string
): Promise<{ server: Server; port: number }> {
  const server = createHttpServer((_, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', connection: 'close' });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      })
  );
  return { server, port };
}

describe('PortForwardManager', () => {
  it('tunnels HTTP requests over the authenticated WebSocket and cleans up on sync([])', async () => {
    const upstream = await startUpstream('hello-over-tunnel');
    const mock = await startMockService('secret-tok', upstream.port);
    const conn: Connection = {
      id: 'remote-1',
      url: mock.url,
      token: 'secret-tok',
    };
    const mgr = new PortForwardManager((id) =>
      id === 'remote-1' ? conn : null
    );
    cleanups.push(() => mgr.stopAll());

    // upstream.port is already bound locally, so manager falls back to an ephemeral port.
    const ports = await mgr.sync('remote-1', [
      { id: 'fwd_1', port: upstream.port },
    ]);
    const localPort = ports.fwd_1;
    expect(localPort).toBeGreaterThan(0);
    expect(localPort).not.toBe(upstream.port);

    const res = await fetch(`http://127.0.0.1:${localPort}/test`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('hello-over-tunnel');

    // Syncing an empty list tears down the local listener.
    expect(await mgr.sync('remote-1', [])).toEqual({});
    await expect(fetch(`http://127.0.0.1:${localPort}/test`)).rejects.toThrow();
  });

  it('reuses the preferred port when free and keeps the same localPort when target URL updates', async () => {
    const upA = await startUpstream('upstream-A');
    const upB = await startUpstream('upstream-B');
    const svcA = await startMockService('tok-a', upA.port);
    const svcB = await startMockService('tok-b', upB.port);

    // Find a free port to use as preferredPort.
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const freePort = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    let current: Connection = { id: 'vps', url: svcA.url, token: 'tok-a' };
    const mgr = new PortForwardManager((id) => (id === 'vps' ? current : null));
    cleanups.push(() => mgr.stopAll());

    const first = await mgr.sync('vps', [{ id: 'fwd_keep', port: freePort }]);
    expect(first.fwd_keep).toBe(freePort);
    expect(await (await fetch(`http://127.0.0.1:${freePort}/`)).text()).toBe(
      'upstream-A'
    );

    // Update connection URL/token (e.g. SSH tunnel restarted on a new port).
    current = { id: 'vps', url: svcB.url, token: 'tok-b' };
    const second = await mgr.sync('vps', [{ id: 'fwd_keep', port: freePort }]);
    expect(second.fwd_keep).toBe(freePort);
    expect(await (await fetch(`http://127.0.0.1:${freePort}/`)).text()).toBe(
      'upstream-B'
    );

    mgr.stopForConnection('vps');
    await expect(fetch(`http://127.0.0.1:${freePort}/`)).rejects.toThrow();
  });

  it('cancels in-flight sync cleanly when stopForConnection races with it', async () => {
    const upstream = await startUpstream('race-body');
    const mock = await startMockService('tok', upstream.port);
    const conn: Connection = { id: 'race', url: mock.url, token: 'tok' };
    const mgr = new PortForwardManager((id) => (id === 'race' ? conn : null));
    cleanups.push(() => mgr.stopAll());

    const pending = mgr.sync('race', [{ id: 'fwd_race', port: upstream.port }]);
    mgr.stopForConnection('race');
    expect(await pending).toEqual({});
  });

  it('supports async getConnection for local-remote elastic container port forwards', async () => {
    const upstream = await startUpstream('elastic-container-app');
    const mock = await startMockService('local-tok', upstream.port);
    const localConn: Connection = {
      id: 'local',
      url: mock.url,
      token: 'local-tok',
    };
    const mgr = new PortForwardManager(async (id) => {
      await new Promise((r) => setTimeout(r, 10));
      return id === 'local' ? localConn : null;
    });
    cleanups.push(() => mgr.stopAll());

    const ports = await mgr.sync('local', [
      { id: 'fwd_elastic', port: upstream.port },
    ]);
    expect(ports.fwd_elastic).toBeGreaterThan(0);
    const body = await (
      await fetch(`http://127.0.0.1:${ports.fwd_elastic}/`)
    ).text();
    expect(body).toBe('elastic-container-app');

    mgr.stopForConnection('local');
  });

  it('does not cancel a queued sync when an earlier async getConnection returns null', async () => {
    const upstream = await startUpstream('recovered-local');
    const mock = await startMockService('tok2', upstream.port);
    let calls = 0;
    const mgr = new PortForwardManager(async (id) => {
      const attempt = ++calls;
      await new Promise((r) => setTimeout(r, 15));
      return id === 'local' && attempt > 1
        ? { id: 'local', url: mock.url, token: 'tok2' }
        : null;
    });
    cleanups.push(() => mgr.stopAll());

    const first = mgr.sync('local', [{ id: 'fwd_1', port: upstream.port }]);
    const second = mgr.sync('local', [{ id: 'fwd_1', port: upstream.port }]);

    expect(await first).toEqual({});
    const ports = await second;
    expect(ports.fwd_1).toBeGreaterThan(0);
    mgr.stopForConnection('local');
  });
});
