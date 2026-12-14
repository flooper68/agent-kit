#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Machine } from '@agent-kit/protocol';
import { tokenFile } from './auth.ts';
import { install, start, stop, uninstall } from './install.ts';
import { runService } from './run.ts';
import { logFile, serviceHome, servicePort } from './system.ts';

const USAGE = `Agent Kit

  agent-kit status              What runs here
  agent-kit logs                Follow the service's log
  agent-kit service install [name]
                                Install the service, start it at every login,
                                and call this machine by that name
  agent-kit service uninstall   Remove it. Threads stay.
  agent-kit service start | stop | restart
  agent-kit run                 Run the service in this terminal`;

const machine = async (): Promise<Machine | null> => {
  try {
    const token = readFileSync(tokenFile(serviceHome()), 'utf8').trim();
    const response = await fetch(
      `http://127.0.0.1:${servicePort()}/api/v1/machine`,
      {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5_000),
      }
    );
    return response.ok ? ((await response.json()) as Machine) : null;
  } catch {
    return null;
  }
};

const waitUntilRunning = async () => {
  for (let i = 0; i < 100; i++) {
    if ((await machine())?.agents.length) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`The service does not answer. Its log: ${logFile()}`);
};

const status = async () => {
  const found = await machine();
  if (!found) {
    console.log('The service is not running.');
    process.exitCode = 1;
    return;
  }
  console.log(
    `${found.name}: running, version ${found.version}, port ${servicePort()}`
  );
  for (const agent of found.agents)
    console.log(
      `  ${agent.name}: ${agent.problem ?? `ready, version ${agent.version}`}`
    );
};

const logs = () =>
  new Promise<void>((resolve) => {
    spawn('tail', ['-n', '100', '-f', logFile()], { stdio: 'inherit' }).on(
      'exit',
      () => resolve()
    );
  });

const commands: Record<string, (argument?: string) => Promise<void>> = {
  run: runService,
  status,
  logs,
  'service install': async (name) => {
    if (name && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(name))
      throw new Error('A name has small letters, digits and dashes only.');
    await install(name);
    await waitUntilRunning();
    await status();
  },
  'service uninstall': uninstall,
  'service start': async () => {
    await start();
    await waitUntilRunning();
  },
  'service stop': stop,
  'service restart': async () => {
    await stop();
    await start();
    await waitUntilRunning();
  },
  'service status': status,
  'service logs': logs,
};

const args = process.argv.slice(2);
const command = commands[args.join(' ')];
const named =
  args[0] === 'service' && args[1] === 'install' && args.length === 3;
const job = named
  ? commands['service install']!(args[2])
  : command
    ? command()
    : null;
if (!job) {
  console.log(USAGE);
  process.exitCode = args.length ? 1 : 0;
}
job?.catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
