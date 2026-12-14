import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication } from '@playwright/test';

const root = join(import.meta.dirname, '..');

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

/** A service with the scripted agent and an app beside it, both with their own data. */
export class Harness {
  readonly folder = mkdtempSync(join(tmpdir(), 'agent-kit-e2e-'));
  private env: Record<string, string> = {};
  private service: ChildProcess | null = null;
  private app: ElectronApplication | null = null;

  async startService() {
    this.env = {
      ...(process.env as Record<string, string>),
      AGENT_KIT_HOME: join(this.folder, 'home'),
      AGENT_KIT_APP_DATA: join(this.folder, 'app'),
      AGENT_KIT_PORT: this.env.AGENT_KIT_PORT ?? String(await freePort()),
      AGENT_KIT_FAKE: '1',
    };
    const service = spawn(
      'node',
      [join(root, '../service/src/cli.ts'), 'run'],
      {
        env: this.env,
      }
    );
    this.service = service;
    await new Promise<void>((resolve, reject) => {
      service.stdout.on(
        'data',
        (text) => String(text).includes('listens') && resolve()
      );
      service.stderr.on('data', (text) => process.stderr.write(text));
      service.once('exit', () => reject(new Error('The service ended.')));
    });
  }

  async stopService(signal: NodeJS.Signals = 'SIGTERM') {
    const { service } = this;
    if (!service) return;
    this.service = null;
    const ended = new Promise((resolve) => service.once('exit', resolve));
    service.kill(signal);
    await ended;
  }

  async openApp() {
    this.app = await _electron.launch({ args: [root], env: this.env });
    const page = await this.app.firstWindow();
    return { app: this.app, page };
  }

  async closeApp() {
    await this.app?.close();
    this.app = null;
  }

  async call<T>(method: string, path: string, body?: object): Promise<T> {
    const { AGENT_KIT_HOME, AGENT_KIT_PORT } = this.env;
    const token = readFileSync(join(AGENT_KIT_HOME!, 'device-token'), 'utf8');
    const response = await fetch(
      `http://127.0.0.1:${AGENT_KIT_PORT}/api/v1/${path}`,
      {
        method,
        headers: { authorization: `Bearer ${token}` },
        ...(body && { body: JSON.stringify(body) }),
      }
    );
    return (await response.json()) as T;
  }

  async close() {
    await this.closeApp();
    await this.stopService();
    rmSync(this.folder, { recursive: true, force: true });
  }
}
