import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Machine, Running, ThreadList } from '@agent-kit/protocol';
import { message, UserError } from './common.ts';
import { control } from './control.ts';
import { daemon } from './daemon.ts';
import {
  agentEnv,
  logFile,
  nameFile,
  runProgram,
  serviceHome,
  servicePort,
} from './system.ts';
import { publish, unpublish } from './tailscale.ts';

const commandLink = join(homedir(), '.local/bin/agent-kit');

/** Node calls `node:sqlite` experimental at every start. That is known. */
const QUIET = '--disable-warning=ExperimentalWarning';

/** The copy that the service runs from. */
const ownProgram = () => join(serviceHome(), 'bin/agent-kit.js');
/** True when this program is another one than the service here runs. */
export const isNewHere = () =>
  daemon.installed() && builtProgram() !== ownProgram();

/** The file this runs from. Only the built one can be installed. */
export const builtProgram = () => {
  const source = fileURLToPath(import.meta.url);
  if (!source.endsWith('.js'))
    throw new Error('Build first: bun run build, then run dist/agent-kit.js.');
  return source;
};

export async function start() {
  if (!daemon.installed())
    throw new Error(
      'The service is not installed. Run: agent-kit service install'
    );
  await daemon.start();
}

export const stop = async () => {
  if (daemon.installed()) await daemon.stop();
};

export const waitUntilRunning = async () => {
  for (let i = 0; i < 120; i++) {
    const found = await control<Machine>('GET', 'machine').catch(() => null);
    if (found?.agents.length) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`The service does not answer. Its log: ${logFile()}`);
};

/**
 * The service keeps its own copy of Node, so that removing or changing the
 * person's version does not stop it. A Node that cannot be copied is used in place.
 */
const ownNode = async () => {
  const own = join(serviceHome(), 'bin/node');
  if (process.execPath === own) return own;
  const copy = `${own}.new`;
  copyFileSync(process.execPath, copy);
  chmodSync(copy, 0o755);
  const { ok, output } = await runProgram(copy, ['--version']);
  if (ok && output === process.version) {
    renameSync(copy, own);
    return own;
  }
  rmSync(copy, { force: true });
  return process.execPath;
};

/** Something runs, or may run, that an update or a restart would end. */
export class Busy extends Error {
  /** Empty when that is not known. */
  threads: Running[];
  constructor(message: string, threads: Running[] = []) {
    super(message);
    this.threads = threads;
  }
}
const WHY = {
  works: 'works',
  waits: 'waits for you in its turn',
  background: 'runs something in the background',
};

/** An update or a restart ends what runs, so it waits for a person to say so. */
export const checkIdle = async () => {
  const { threads } = await control<ThreadList>(
    'GET',
    'threads',
    undefined,
    10_000
  ).catch((error: unknown) => {
    // What does not run has nothing to end.
    if (error instanceof UserError && error.status === 503)
      return { threads: [] };
    throw new Busy(
      `It is not known what works here: ${message(error)} Try again, or use --force in a terminal.`
    );
  });
  const busy = threads
    .filter((t) => t.startedAt !== null || t.background)
    .map(
      ({ title, startedAt, status }): Running => ({
        title,
        why:
          startedAt === null
            ? 'background'
            : status === 'needs_you'
              ? 'waits'
              : 'works',
      })
    );
  if (!busy.length) return;
  const one = busy.length === 1;
  throw new Busy(
    [
      `${one ? 'A thread is' : `${busy.length} threads are`} working here:`,
      ...busy.map((t) => `  “${t.title}” ${WHY[t.why]}`),
      `Wait for ${one ? 'it' : 'them'}, or use --force in a terminal to interrupt.`,
    ].join('\n'),
    busy
  );
};

/** Copies this program into the service's folder, so that the app can move or go. */
export async function install(name?: string, force = false) {
  if (Number(process.versions.node.split('.')[0]) < 24)
    throw new Error(`Node 24 or newer is needed. This is ${process.version}.`);
  const source = builtProgram();
  if (!force) await checkIdle();
  const program = ownProgram();
  mkdirSync(dirname(program), { recursive: true, mode: 0o700 });
  const node = await ownNode();
  if (name) writeFileSync(nameFile(), name);
  await stop();
  if (source !== program) copyFileSync(source, program);

  const command = join(serviceHome(), 'bin/agent-kit');
  writeFileSync(
    command,
    `#!/bin/sh\nexec "${node}" ${QUIET} "${program}" "$@"\n`
  );
  chmodSync(command, 0o755);
  mkdirSync(dirname(commandLink), { recursive: true });
  if (ownsLink(command)) {
    rmSync(commandLink, { force: true });
    symlinkSync(command, commandLink);
  }

  const env: Record<string, string> = { PATH: agentEnv().PATH! };
  for (const [key, value] of Object.entries(process.env))
    if (/^AGENT_KIT_(HOME|PORT|ADDRESS|FAKE)$/.test(key) && value)
      env[key] = value;
  await daemon.write([node, QUIET, program, 'run'], env);
  if (!env.AGENT_KIT_ADDRESS) await publish(servicePort());
  await daemon.start();
}

/** True when the command's place is free or already ours. */
const ownsLink = (command: string) => {
  try {
    return (
      lstatSync(commandLink).isSymbolicLink() &&
      readlinkSync(commandLink) === command
    );
  } catch {
    return true;
  }
};

/** Removes the program. Threads and files stay. */
export async function uninstall() {
  await stop();
  await unpublish(servicePort());
  const command = join(serviceHome(), 'bin/agent-kit');
  if (ownsLink(command)) rmSync(commandLink, { force: true });
  await daemon.remove();
  rmSync(join(serviceHome(), 'bin'), { recursive: true, force: true });
}
