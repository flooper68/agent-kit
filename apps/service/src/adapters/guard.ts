import { spawn } from 'node:child_process';
import { agentEnv } from '../system.ts';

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
  env: NodeJS.ProcessEnv;
  cwd?: string;
}

/** Starts a program that never outlives the service. */
export function startGuarded({ path, args, env, cwd }: Program) {
  const child = spawn('/bin/sh', ['-c', GUARD, 'sh', path, ...args], {
    cwd,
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
