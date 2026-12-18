import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { formatSshError, openSshTunnel, SshTunnelManager } from './ssh.ts';

/** Tiny fake `ssh` script that parses `-L 127.0.0.1:<local>:127.0.0.1:<remote>` and forwards TCP. */
const FAKE_SSH = `#!/usr/bin/env node
const net = require('node:net');
const args = process.argv.slice(2);
const lIdx = args.indexOf('-L');
const spec = lIdx >= 0 ? args[lIdx + 1] : '';
const parts = spec.split(':');
const localPort = Number(parts[1]);
const remotePort = Number(parts[3]);
const target = args[args.length - 1];
if (target === 'denied-host') {
  process.stderr.write('Permission denied (publickey).\\n');
  process.exit(255);
}
if (target === 'slow-host') {
  setTimeout(() => process.exit(0), 10_000);
  process.on('SIGTERM', () => process.exit(0));
  return;
}
const server = net.createServer((client) => {
  const upstream = net.createConnection({ host: '127.0.0.1', port: remotePort });
  client.pipe(upstream);
  upstream.pipe(client);
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
});
server.listen(localPort, '127.0.0.1');
process.on('SIGTERM', () => {
  server.close();
  process.exit(0);
});
`;

describe('SshTunnelManager', () => {
  let tmp: string | null = null;
  let upstream: ReturnType<typeof createHttpServer> | null = null;
  const manager = new SshTunnelManager();
  const prevAppData = process.env.AGENT_KIT_APP_DATA;
  const prevSshBin = process.env.AGENT_KIT_SSH_BIN;

  afterEach(async () => {
    manager.stopAll();
    if (upstream) {
      await new Promise<void>((r) => upstream!.close(() => r()));
      upstream = null;
    }
    if (tmp) {
      rmSync(tmp, { recursive: true, force: true });
      tmp = null;
    }
    if (prevAppData === undefined) delete process.env.AGENT_KIT_APP_DATA;
    else process.env.AGENT_KIT_APP_DATA = prevAppData;
    if (prevSshBin === undefined) delete process.env.AGENT_KIT_SSH_BIN;
    else process.env.AGENT_KIT_SSH_BIN = prevSshBin;
  });

  const setupFakeSsh = () => {
    tmp = mkdtempSync(join(tmpdir(), 'ak-fake-ssh-'));
    const script = join(tmp, 'fake-ssh');
    writeFileSync(script, FAKE_SSH, 'utf8');
    chmodSync(script, 0o755);
    process.env.AGENT_KIT_APP_DATA = tmp;
    process.env.AGENT_KIT_SSH_BIN = script;
  };

  it('starts non-blockingly, notifies onReady, forwards HTTP, and detaches/stops cleanly', async () => {
    setupFakeSsh();
    upstream = createHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((r) => upstream!.listen(0, '127.0.0.1', r));
    const remotePort = (upstream.address() as { port: number }).port;

    const ready = new Promise<string>((resolve) => {
      const off = manager.onReady((id) => {
        off();
        resolve(id);
      });
    });

    // Synchronous ensure returns '' while connecting (never exposes an unbound port).
    expect(manager.ensure('vps-1', 'dev@vps.example.com', remotePort)).toBe('');
    // Repeated ensure calls while connecting do not spawn duplicates.
    expect(manager.ensure('vps-1', 'dev@vps.example.com', remotePort)).toBe('');
    expect(await ready).toBe('vps-1');

    const url = manager.ensure('vps-1', 'dev@vps.example.com', remotePort);
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const res = await fetch(url);
    expect(await res.json()).toEqual({ ok: true });

    // Detaching removes supervision immediately and lets caller close the active tunnel.
    const detached = manager.detach('vps-1');
    expect(detached?.url).toBe(url);
    expect(manager.urlOf('vps-1')).toBeNull();
    detached?.stop();
    await new Promise((r) => setTimeout(r, 100));
    await expect(fetch(url)).rejects.toThrow();
  });

  it('adopts an existing pairing tunnel and aborts in-flight connects on cancel', async () => {
    setupFakeSsh();
    upstream = createHttpServer((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    await new Promise<void>((r) => upstream!.listen(0, '127.0.0.1', r));
    const remotePort = (upstream.address() as { port: number }).port;

    const active = await openSshTunnel('dev@vps.example.com', remotePort);
    const adoptedUrl = manager.adopt(
      'vps-adopted',
      'dev@vps.example.com',
      remotePort,
      active
    );
    expect(adoptedUrl).toBe(active.url);
    expect(manager.urlOf('vps-adopted')).toBe(active.url);

    // Aborting an in-flight slow tunnel rejects promptly and kills its process.
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 120);
    await expect(
      openSshTunnel('slow-host', remotePort, 5_000, controller.signal)
    ).rejects.toThrow('SSH tunnel cancelled.');
  });

  it('surfaces clear errors for auth, host key, refused, and timeout failures', async () => {
    setupFakeSsh();
    await expect(openSshTunnel('denied-host', 4780, 3_000)).rejects.toThrow(
      'SSH authentication failed for denied-host'
    );
    expect(
      formatSshError('Host key verification failed.\n', 'box.example.com')
    ).toContain('Connect once in a terminal');
    expect(
      formatSshError('ssh: connect to host x port 22: Connection refused', 'x')
    ).toBe('SSH connection to x was refused.');
    expect(formatSshError('Operation timed out', 'slow.example.com')).toBe(
      'SSH connection to slow.example.com timed out.'
    );
  });
});
