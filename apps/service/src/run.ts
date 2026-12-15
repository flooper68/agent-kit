import {
  existsSync,
  mkdirSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fakeSources } from './adapters/fake-programs.ts';
import { createFakeAdapter } from './adapters/fake.ts';
import { realAdapters } from './adapters/index.ts';
import type { AgentAdapter } from './adapters/types.ts';
import { SOURCES } from './programs.ts';
import type { Invented } from './resources/index.ts';
import { startService } from './service.ts';
import { PRICE_LIST } from './usage/prices.ts';
import { readInProcess } from './usage/process.ts';
import { findAddress } from './tailscale.ts';
import {
  createKeepAwake,
  logFile,
  machineName,
  nameFile,
  serviceHome,
  servicePort,
} from './system.ts';

const MAX_LOG = 10_000_000;

const log = (line: string) =>
  console.log(`${new Date().toISOString()} ${line}`);

/**
 * A scripted agent in place of the real ones, for tests and for working on the
 * app. With `AGENT_KIT_FAKE=all` one in the place of each.
 */
const fakes = (which: string): AgentAdapter[] =>
  which === 'all'
    ? (
        [
          ['claude', 'Claude'],
          ['codex', 'Codex'],
          ['antigravity', 'Antigravity'],
        ] as const
      ).map(([kind, name]) =>
        createFakeAdapter({
          stepMs: 40,
          kind,
          name,
          programs: join(serviceHome(), 'programs'),
        })
      )
    : [createFakeAdapter({ stepMs: 40 })];

/** The numbers of the machine as a test wrote them down, or none. */
const invented = async () => {
  const path = join(serviceHome(), 'resources.json');
  return JSON.parse(await readFile(path, 'utf8').catch(() => '{}')) as Invented;
};

/** Runs the service in this process until it is told to stop. */
export async function runService() {
  try {
    if (statSync(logFile()).size > MAX_LOG) truncateSync(logFile());
  } catch {
    // There is no log yet.
  }
  // A new name of the computer must not rename the machine.
  if (!existsSync(nameFile()) && !process.env.AGENT_KIT_MACHINE) {
    mkdirSync(serviceHome(), { recursive: true, mode: 0o700 });
    writeFileSync(nameFile(), machineName());
  }
  const service = await startService({
    home: serviceHome(),
    port: servicePort(),
    machineName: machineName(),
    onRename: (name) => writeFileSync(nameFile(), name),
    adapters: process.env.AGENT_KIT_FAKE
      ? fakes(process.env.AGENT_KIT_FAKE)
      : realAdapters,
    sources:
      process.env.AGENT_KIT_FAKE === 'all'
        ? fakeSources(join(serviceHome(), 'programs'), [
            'claude',
            'codex',
            'antigravity',
          ])
        : process.env.AGENT_KIT_FAKE
          ? undefined
          : SOURCES,
    keepMs: process.env.AGENT_KIT_FAKE ? 0 : undefined,
    onWorking: createKeepAwake(log),
    // A service of its own folder is for development: it is never updated so.
    updates: {
      allowed: !process.env.AGENT_KIT_HOME && !process.env.AGENT_KIT_FAKE,
    },
    findAddress,
    log,
    readHistory: readInProcess,
    priceList: process.env.AGENT_KIT_FAKE ? undefined : PRICE_LIST,
    meter: process.env.AGENT_KIT_FAKE
      ? { measure: invented, check: invented }
      : undefined,
    watchMs: process.env.AGENT_KIT_FAKE ? 300 : undefined,
    // The scripted agents have a history of their own, or none.
    homeOf: process.env.AGENT_KIT_FAKE
      ? (kind) => join(serviceHome(), 'history', kind)
      : undefined,
  });
  log(`Agent Kit listens on 127.0.0.1:${service.port}`);

  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => {
      log(`${signal}: stopping`);
      setTimeout(() => process.exit(1), 5_000).unref();
      void service.close().then(() => process.exit(0));
    });
}
