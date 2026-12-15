import { execFile, spawn, type ChildProcess } from 'node:child_process';
import {
  accessSync,
  constants,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { homedir, hostname, platform } from 'node:os';
import { delimiter, join } from 'node:path';
import { DEFAULT_PORT } from '@agent-kit/protocol';

export const serviceHome = () =>
  process.env.AGENT_KIT_HOME || join(homedir(), '.agent-kit');
/** The app and the command on this computer talk to the service through it. */
export const socketFile = (home: string) => join(home, 'service.sock');
export const databaseFile = (home: string) => join(home, 'agent-kit.db');
/** The keys and variables that the owner set for the agents' programs. */
export const secretsFile = (home: string) =>
  join(home, 'provider-secrets.json');
/**
 * What agents in a sandbox do not open: tokens, secrets and the socket. Every
 * new file with a secret in it belongs here. Real names, because a sandbox does
 * not follow a link to the service's folder.
 */
export const privateFiles = (home: string) => {
  const real = realpathSync(home);
  const database = databaseFile(real);
  return [
    database,
    `${database}-wal`,
    `${database}-shm`,
    secretsFile(real),
    socketFile(real),
  ];
};
export const logFile = () => join(serviceHome(), 'service.log');
export const servicePort = () =>
  Number(process.env.AGENT_KIT_PORT) || DEFAULT_PORT;

export const nameFile = () => join(serviceHome(), 'machine-name');

/** How this machine is called in thread addresses: `work-laptop/t_ab12cd`. */
export const machineName = () => {
  // A name given later, in the app or by the command, wins.
  try {
    const name = readFileSync(nameFile(), 'utf8').trim();
    if (name) return name;
  } catch {
    // No name was chosen.
  }
  if (process.env.AGENT_KIT_MACHINE) return process.env.AGENT_KIT_MACHINE;
  return hostname()
    .replace(/\.(local|lan|home)$/, '')
    .toLowerCase();
};

/** Keeps the computer awake while a thread works. The helper ends with the service. */
export function createKeepAwake(log: (line: string) => void) {
  let helper: ChildProcess | null = null;
  const command =
    platform() === 'darwin'
      ? ['caffeinate', '-i', '-w', String(process.pid)]
      : [
          'systemd-inhibit',
          '--what=sleep:idle',
          '--who=Agent Kit',
          '--why=An agent is working',
          'sleep',
          'infinity',
        ];
  return (working: number) => {
    if (working > 0 && !helper) {
      const child = spawn(command[0]!, command.slice(1), { stdio: 'ignore' });
      helper = child;
      child.on('error', (error) => log(`keep-awake: ${error.message}`));
      child.on('exit', () => {
        if (helper === child) helper = null;
      });
    } else if (working === 0 && helper) {
      helper.kill();
      helper = null;
    }
  };
}

/** Where agents are usually installed. A background service gets a short PATH. */
const extraPaths = () => {
  const home = homedir();
  const paths = [
    join(home, '.local/bin'),
    join(home, '.bun/bin'),
    join(home, '.volta/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ];
  try {
    const versions = join(home, '.nvm/versions/node');
    for (const version of readdirSync(versions).sort().reverse())
      paths.push(join(versions, version, 'bin'));
  } catch {
    // No nvm here.
  }
  return paths;
};

/**
 * The environment for an agent's process: the user's, without what another
 * agent session left behind. An agent started inside Claude Code or Codex would
 * otherwise think that it is that session's child.
 */
/**
 * In the programs of a thread, so that the command `agent-kit` knows who runs
 * it. It acts as that thread then.
 */
export const THREAD_ENV = 'AGENT_KIT_THREAD';

export function agentEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (
      value !== undefined &&
      !/^(CLAUDECODE$|CLAUDE_|AI_AGENT$|CODEX_(?!HOME$)|T3|AGENT_KIT_)/.test(
        key
      )
    )
      env[key] = value;
  const path = (env.PATH ?? '').split(delimiter).filter(Boolean);
  env.PATH = [...new Set([...path, ...extraPaths()])].join(delimiter);
  return env;
}

/** `chosen` is the owner's own choice. Then no other one is taken. */
export function findProgram(
  name: string,
  chosen: string | null = null
): string | null {
  const paths = chosen
    ? [chosen]
    : agentEnv()
        .PATH!.split(delimiter)
        .map((folder) => join(folder, name));
  for (const path of paths) {
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      // Try the next one.
    }
  }
  return null;
}

export const notFound = (name: string, chosen: string | null) =>
  chosen
    ? `There is no program at ${chosen} on this machine.`
    : `${name} is not installed on this machine.`;

export const runProgram = (
  path: string,
  args: string[],
  timeout = 20_000,
  env: NodeJS.ProcessEnv = {}
): Promise<{ ok: boolean; output: string }> =>
  new Promise((resolve) =>
    execFile(
      path,
      args,
      { env: { ...agentEnv(), ...env }, timeout, maxBuffer: 10_000_000 },
      (error, stdout, stderr) =>
        resolve({ ok: !error, output: `${stdout}${stderr}`.trim() })
    )
  );
