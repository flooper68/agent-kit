import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { platform } from 'node:os';
import { join } from 'node:path';
import type { Thread } from '@agent-kit/protocol';
import { message, UserError } from './common.ts';
import { agentEnv } from './system.ts';

// An agent asks for the update of Agent Kit. It starts when that agent's turn
// has ended, outside the service, because the update restarts the service. The
// update itself waits until no thread works on any machine. When it has ended,
// the agent gets a message that says how it went, from the new service.

/** Where the update runs: a unit of systemd, or a process. */
export type Runner = { unit: string } | { pid: number };

/** What was asked, kept in a file so that the next service still knows it. */
interface Asked {
  thread: string;
  folder: string;
  script: string;
  skipOffline: boolean;
  launched?: number;
  runner?: Runner;
}

/** Starts the update so that it outlives the service. */
export type Launch = (command: string[], folder: string, log: string) => Runner;

export const SENDER = { kind: 'outside', title: 'Agent Kit update' } as const;

/** The script of a checkout that updates what runs here. */
export const scriptOf = (os = platform()) =>
  os === 'darwin' ? 'scripts/update-mac.sh' : 'scripts/update.sh';

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * systemd ends every process of the service when it stops, so on Linux the
 * update runs as a unit of its own. On macOS a new session is enough.
 */
export const launchOutside: Launch = (command, folder, log) => {
  const env = agentEnv();
  const code = `${log}.code`;
  // The code is written whole, so that it is never read half.
  const shell = [
    'sh',
    '-c',
    `"$@" >>${quoted(log)} 2>&1; echo $? >${quoted(`${code}.new`)}; mv ${quoted(`${code}.new`)} ${quoted(code)}`,
    'sh',
    ...command,
  ];
  if (platform() === 'linux') {
    const unit = `agent-kit-update-${Date.now()}`;
    const started = spawnSync(
      'systemd-run',
      [
        '--user',
        '--collect',
        '--quiet',
        `--unit=${unit}`,
        `--working-directory=${folder}`,
        ...['PATH', 'HOME', 'LANG', 'SSH_AUTH_SOCK'].flatMap((key) =>
          env[key] ? [`--setenv=${key}=${env[key]}`] : []
        ),
        ...shell,
      ],
      { encoding: 'utf8', timeout: 10_000 }
    );
    // Inside the service's own unit the restart would end the update itself.
    if (started.status !== 0)
      throw new Error(
        `systemd-run did not start it: ${(started.stderr || started.error?.message || '').trim()}`
      );
    return { unit };
  }
  const out = openSync(log, 'a');
  try {
    const child = spawn(shell[0]!, shell.slice(1), {
      cwd: folder,
      env,
      detached: true,
      stdio: ['ignore', out, out],
    });
    child.on('error', () => {});
    child.unref();
    if (!child.pid) throw new Error('It did not start.');
    return { pid: child.pid };
  } finally {
    closeSync(out);
  }
};

/** Whether the update still runs. */
export const stillRuns = (runner: Runner) => {
  if ('unit' in runner)
    return /^(active|activating|reloading)$/.test(
      spawnSync('systemctl', ['--user', 'is-active', runner.unit], {
        encoding: 'utf8',
        timeout: 10_000,
      }).stdout?.trim() ?? ''
    );
  try {
    process.kill(runner.pid, 0);
    return true;
  } catch {
    return false;
  }
};

export type Updates = ReturnType<typeof createUpdates>;

export function createUpdates(deps: {
  home: string;
  /** Only the installed service may be updated by an agent. */
  allowed: boolean;
  version: string;
  thread: (id: string) => Thread | undefined;
  send: (id: string, text: string) => Promise<unknown>;
  note: (id: string, text: string) => void;
  launch?: Launch;
  runs?: (runner: Runner) => boolean;
  log: (line: string) => void;
}) {
  const file = join(deps.home, 'update.json');
  const logFile = join(deps.home, 'update.log');
  const codeFile = `${logFile}.code`;
  const launch = deps.launch ?? launchOutside;
  const runs = deps.runs ?? stillRuns;

  const read = (): Asked | null => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Asked;
    } catch {
      return null;
    }
  };
  const write = (asked: Asked) =>
    writeFileSync(file, JSON.stringify(asked), { mode: 0o600 });

  /** The lines that say what happened on each machine, and the last ones. */
  const outcome = () => {
    let text = '';
    try {
      text = readFileSync(logFile, 'utf8');
    } catch {
      // No log: nothing to quote.
    }
    const lines = text.split('\n').filter(Boolean);
    return {
      machines: lines.filter((line) =>
        /^(\S+: (not )?updated\b|Updated to )/.test(line)
      ),
      last: lines.slice(-15),
    };
  };
  const failed = (why: string) => {
    const { last } = outcome();
    return [
      `The update you asked for ${why}.${last.length ? ' Its last lines:' : ''}`,
      ...(last.length ? ['```', ...last, '```'] : []),
      `Its log: ${logFile}`,
    ].join('\n');
  };

  /** Tells the thread, once. The request is gone first, so that it is never sent twice. */
  const report = async (asked: Asked, text: string) => {
    rmSync(file, { force: true });
    rmSync(codeFile, { force: true });
    if (deps.thread(asked.thread)) await deps.send(asked.thread, text);
  };

  let busy = false;
  /** Starts what waits, and reports what has ended. Safe to call often. */
  const tick = async () => {
    if (busy) return;
    const asked = read();
    if (!asked) return;
    busy = true;
    try {
      if (!asked.launched) {
        const thread = deps.thread(asked.thread);
        if (!thread) return void rmSync(file, { force: true });
        if (thread.startedAt !== null) return;
        rmSync(logFile, { force: true });
        rmSync(codeFile, { force: true });
        let runner: Runner;
        try {
          runner = launch(
            [
              'sh',
              asked.script,
              ...(asked.skipOffline ? ['--skip-offline'] : []),
            ],
            asked.folder,
            logFile
          );
        } catch (error) {
          return await report(
            asked,
            `The update you asked for did not start: ${message(error)}`
          );
        }
        write({ ...asked, launched: Date.now(), runner });
        deps.note(
          asked.thread,
          'The update runs now. It waits until no thread works on any machine, and restarts the service.'
        );
        return;
      }
      if (existsSync(codeFile)) {
        const code = Number(readFileSync(codeFile, 'utf8').trim());
        const { machines } = outcome();
        return await report(
          asked,
          code === 0
            ? [
                `The update you asked for is done. This service runs Agent Kit ${deps.version}.`,
                ...machines,
                `Its log: ${logFile}`,
              ].join('\n')
            : failed(`failed (exit code ${code})`)
        );
      }
      // Ended without a word: the computer restarted, or it was stopped.
      if (!asked.runner || !runs(asked.runner))
        await report(asked, failed('ended without saying how it went'));
    } catch (error) {
      deps.log(`update: ${message(error)}`);
    } finally {
      busy = false;
    }
  };

  return {
    tick,
    /** An agent asks. It starts when that agent's turn has ended. */
    ask(id: string, folder: string, skipOffline: boolean) {
      if (!deps.allowed)
        throw new UserError(
          'This service runs from a folder of its own, for development. Only the installed service is updated this way.',
          409
        );
      const thread = deps.thread(id);
      if (thread?.elastic || thread?.permission !== 'full')
        throw new UserError(
          'Only a host thread with full access may ask for the update: it runs the scripts of a folder.',
          403
        );
      const script = scriptOf();
      if (!existsSync(join(folder, script)))
        throw new UserError(
          `${folder} is no checkout of Agent Kit: it has no ${script}.`,
          400
        );
      // What the script checks too, but only after the turn.
      const git = (...words: string[]) =>
        spawnSync('git', ['-C', folder, ...words], {
          encoding: 'utf8',
          timeout: 10_000,
        }).stdout?.trim();
      if (
        git('branch', '--show-current') !== 'main' ||
        git('status', '--porcelain')
      )
        throw new UserError(
          `${folder} is not on the branch main, or has changes that are not committed.`,
          400
        );
      const asked = read();
      if (asked)
        throw new UserError(
          asked.launched
            ? 'An update runs already.'
            : 'An update was asked for already. It starts when that turn has ended.',
          409
        );
      write({ thread: id, folder, script, skipOffline });
      return `The update starts when this turn has ended, from ${folder}, with ${script}. It waits until no thread works on any machine, then restarts the services. You get a message with how it went. End your turn now.`;
    },
  };
}
