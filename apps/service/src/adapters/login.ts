import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { agentEnv, findProgram, runProgram } from '../system.ts';
import type { SignInEvents, SignInRun } from './types.ts';

// Signing in through an agent's own program, which keeps the account itself.
// What it prints has the link in it, so nothing of it is logged or passed on.

/**
 * Some programs go on when their input ends. This shell sees that the service
 * is gone, even after a crash, and ends the program with all that it started.
 */
const GUARD = `
exec 4<&0
"$@" <&4 4<&- 3<&- &
program=$!
exec 4<&-
(trap '' TERM; read -r _ <&3; kill -TERM 0; sleep 3; kill -KILL 0) >/dev/null 2>&1 &
guard=$!
trap : TERM
wait $program
code=$?
# The wait ends early when the group is ended. The program may need a moment.
while kill -0 $program 2>/dev/null; do wait $program; code=$?; done
kill -KILL $guard
exit $code
`;
const KILL_MS = 3_000;

export interface Program {
  path: string;
  args: string[];
  /** What the owner adds to the environment. */
  env: Record<string, string>;
}

export const runAccount = async ({ path, args, env }: Program) =>
  (await runProgram(path, args, undefined, env)).ok;

/** Starts a program that never outlives the service. */
export function startGuarded({ path, args, env }: Program) {
  const child = spawn('/bin/sh', ['-c', GUARD, 'sh', path, ...args], {
    env: { ...agentEnv(), ...env },
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    // A group of its own, so that all of it can be ended.
    detached: true,
  });
  child.stdin!.on('error', () => {});
  child.stdio[3]!.on('error', () => {});
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-child.pid!, name);
    } catch {
      // It has ended.
    }
  };
  return {
    child,
    kill: () => {
      if (!child.pid || child.exitCode !== null || child.signalCode) return;
      signal('SIGTERM');
      setTimeout(() => signal('SIGKILL'), KILL_MS).unref();
    },
  };
}

/**
 * The program shows a link, and wants the code from the page behind it.
 * `again` is what it says when it lets the person paste another one.
 */
export function signInWithLink(
  { path, args, env }: Program,
  on: SignInEvents,
  again?: RegExp
): SignInRun {
  const { child, kill } = startGuarded({
    path,
    args,
    // It must not open the page itself: the person may sit elsewhere.
    env: { ...env, BROWSER: findProgram('true') ?? 'true' },
  });
  let linked = false;
  let pasted = false;
  let over = false;
  let text = '';
  const end = (code: number | null) => {
    if (over) return;
    over = true;
    on.ended(code === 0 ? null : pasted ? 'code' : 'other');
  };
  const read = (data: Buffer) => {
    if (over) return;
    text = `${text}${data}`.slice(-20_000);
    if (!linked) {
      // The space after it says that the link is complete.
      const link = /https:\/\/\S+(?=\s)/.exec(stripVTControlCharacters(text));
      if (!link) return;
      linked = true;
      text = '';
      on.link({ url: link[0] });
    } else if (pasted && again?.test(text)) {
      pasted = false;
      text = '';
      on.refused();
    }
  };
  child.stdout!.on('data', read);
  child.stderr!.on('data', read);
  child.on('error', () => end(1));
  child.on('close', end);
  return {
    finish: (code) => {
      pasted = true;
      text = '';
      child.stdin!.write(`${code}\n`);
    },
    cancel: () => {
      over = true;
      kill();
    },
  };
}
