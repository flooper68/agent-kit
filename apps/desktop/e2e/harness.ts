import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  _electron,
  expect,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type { AgentKind, PairingCode } from '@agent-kit/protocol';
import type { Invented as Numbers } from '../../service/src/resources/index.ts';
import {
  antigravityFile,
  type Invented,
} from '../../service/src/usage/invented.ts';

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
  private shell: string | undefined;
  private service: ChildProcess | null = null;
  private app: ElectronApplication | null = null;

  constructor(
    private name = 'test-mac',
    /** `all` has stand-ins for Claude, Codex and Antigravity. */
    private agents: '1' | 'all' = '1'
  ) {}

  /** A file in the folder of a program, as that program would write it. */
  history(kind: 'claude' | 'codex', name: string, lines: unknown[]) {
    const path = join(this.folder, 'home', 'history', kind, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  }

  /** A conversation of Antigravity. Its number is in its name. */
  conversation(number: number, answers: Invented[]) {
    const id = `${String(number).padStart(8, '0')}-1111-4222-8333-444444444444`;
    const folder = 'antigravity/antigravity-cli/conversations';
    antigravityFile(
      join(this.folder, 'home', 'history', folder, `${id}.db`),
      answers
    ).close();
  }

  /** What the service says about the machine. */
  measured(numbers: Numbers) {
    const path = join(this.folder, 'home', 'resources.json');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(numbers));
  }

  /** Changes the scripted programs: the newest versions, or one that is gone. */
  programs(newest: Partial<Record<AgentKind, string>>, gone?: AgentKind) {
    const folder = join(this.folder, 'home', 'programs');
    writeFileSync(join(folder, 'newest.json'), JSON.stringify(newest));
    if (gone) rmSync(join(folder, gone));
  }
  /** A program that was installed with npm or the like. */
  otherWay(kind: AgentKind) {
    writeFileSync(join(this.folder, 'home', 'programs', `${kind}.other`), '');
  }

  /** The list of prices, as the service keeps it. */
  prices(models: Record<string, Record<string, number>>) {
    const path = join(this.folder, 'home', 'prices.json');
    mkdirSync(dirname(path), { recursive: true });
    const at = Date.now();
    writeFileSync(path, JSON.stringify({ at, triedAt: at, models }));
  }

  /**
   * What the app runs in place of the installer, which would change this
   * computer. Give it before the app opens. A later one takes its place.
   */
  installer(script: string) {
    const path = join(this.folder, 'installer.sh');
    writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    this.shell = path;
  }
  /** Refuses as the true one does, and never installs. */
  refusingInstaller() {
    const cli = join(root, '../service/src/cli.ts');
    this.installer(`exec node '${cli}' service check --json`);
  }

  /** Where other services and apps reach this one. */
  get address() {
    return `http://127.0.0.1:${this.env.AGENT_KIT_PORT}`;
  }

  /** Only the app, as on a computer where no service was installed. */
  async noService() {
    const port = this.env.AGENT_KIT_PORT ?? String(await freePort());
    this.env = {
      ...(process.env as Record<string, string>),
      AGENT_KIT_HOME: join(this.folder, 'home'),
      AGENT_KIT_APP_DATA: join(this.folder, 'app'),
      AGENT_KIT_PORT: port,
      AGENT_KIT_ADDRESS: `http://127.0.0.1:${port}`,
      AGENT_KIT_MACHINE: this.name,
      AGENT_KIT_FAKE: this.agents,
    };
  }

  async startService() {
    await this.noService();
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
  /** Like a computer that falls asleep: connections stay open and silent. */
  sleep = () => this.service?.kill('SIGSTOP');
  wake = () => this.service?.kill('SIGCONT');

  async openApp(extraEnv?: Record<string, string>) {
    this.app = await _electron.launch({
      // The tests leave the person's keychain alone.
      args:
        process.platform === 'linux'
          ? [
              '--ozone-platform=x11',
              '--password-store=basic',
              ...['--require', join(import.meta.dirname, 'no-keyring.cjs')],
              root,
            ]
          : ['--use-mock-keychain', root],
      env: {
        ...this.env,
        ...(this.shell ? { SHELL: this.shell } : {}),
        ...extraEnv,
      },
    });
    const page = await this.app.firstWindow();
    return { app: this.app, page };
  }

  async closeApp() {
    await this.app?.close();
    this.app = null;
  }

  /** Chooses from the menu bar, which the keys of a test do not reach. */
  async menu(label: string) {
    await this.app?.evaluate(({ Menu }, label) => {
      const items = Menu.getApplicationMenu()!.items;
      items
        .flatMap((item) => item.submenu?.items ?? [])
        .find((item) => item.label === label)!
        .click();
    }, label);
  }

  /** As the app on this computer: the socket gives the token for the rest. */
  async call<T>(method: string, path: string, body?: object): Promise<T> {
    const { token } = await this.token();
    const res = await fetch(`${this.address}/api/v1/${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      body: body && JSON.stringify(body),
    });
    return (await res.json()) as T;
  }

  private token() {
    return new Promise<{ token: string }>((resolve, reject) => {
      const socketPath = join(this.env.AGENT_KIT_HOME!, 'service.sock');
      request({ socketPath, path: '/api/v1/token' }, (res) => {
        let text = '';
        res.on('data', (part) => (text += part));
        res.on('end', () => resolve(JSON.parse(text) as { token: string }));
      })
        .on('error', reject)
        .end();
    });
  }

  async close() {
    await this.closeApp();
    await this.stopService();
    rmSync(this.folder, { recursive: true, force: true });
  }
}

/** Lets the open app into a machine, and that into the others if wanted. */
export async function addMachine(page: Page, h: Harness, connect: boolean) {
  const panel = page.getByRole('dialog', { name: 'Settings' });
  const button = (name: string) =>
    panel.getByRole('button', { name, exact: true });
  // Settings opens at the section that was used last.
  await button('Machines').first().click();
  await button('Add a machine').first().click();
  await panel.getByLabel('Address').fill(h.address);
  const { code } = await h.call<PairingCode>('POST', 'pairing');
  await panel.getByLabel('One-time code').fill(code);
  await button('Add').click();
  await button(connect ? 'Connect' : 'Not now').click();
  await expect(panel.getByText(/ is added$/)).toBeHidden();
}

/** How the app calls the computer it runs on. */
export const COMPUTER = process.platform === 'darwin' ? 'Mac' : 'computer';

/** Keys as the app writes them here, from how a Mac writes them: `⇧⌘P`. */
export const keys = (mac: string) => {
  if (process.platform === 'darwin') return mac;
  const SIGNS: Record<string, string> = {
    '⌃': 'Ctrl',
    '⌥': 'Alt',
    '⇧': 'Shift',
    '⌘': 'Ctrl',
  };
  const held = new Set<string>();
  let rest = mac;
  while (rest && SIGNS[rest[0]!]) {
    held.add(SIGNS[rest[0]!]!);
    rest = rest.slice(1);
  }
  const mods = ['Ctrl', 'Alt', 'Shift'].filter((m) => held.has(m));
  return [...mods, rest].join('+');
};
