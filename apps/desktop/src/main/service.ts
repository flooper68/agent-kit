import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { app } from 'electron';
import type { Running } from '@agent-kit/protocol';
import type { Connection, Installed } from '../shared.ts';

const home = process.env.AGENT_KIT_HOME || join(homedir(), '.agent-kit');
const port = Number(process.env.AGENT_KIT_PORT) || 4780;

/** A new one at every start of the service. Empty while it does not run. */
const localToken = () =>
  new Promise<string>((resolve) => {
    const call = request(
      {
        socketPath: join(home, 'service.sock'),
        path: '/api/v1/token',
        timeout: 5_000,
      },
      (res) => {
        let text = '';
        res.on('data', (part) => (text += part));
        res.on('end', () => {
          try {
            resolve((JSON.parse(text) as { token: string }).token);
          } catch {
            resolve('');
          }
        });
      }
    );
    call.on('timeout', () => call.destroy());
    call.on('error', () => resolve(''));
    call.end();
  });

/** The service on this computer, once it has run here. */
export const localConnection = async (): Promise<Connection | null> =>
  existsSync(join(home, 'agent-kit.db'))
    ? {
        id: 'local',
        url: `http://127.0.0.1:${port}`,
        token: await localToken(),
      }
    : null;

/** Which threads stood in the way, as the installer says it in a line of its own. */
const busyIn = (output: string) => {
  const line = output.split('\n').findLast((l) => l.startsWith('{"busy":'));
  return line && (JSON.parse(line) as { busy: Running[] }).busy;
};

/**
 * Runs the installer that comes with the app, with the person's own Node. It
 * refuses while something runs and says what.
 */
export const installService = () =>
  new Promise<Installed>((resolve) => {
    const program = app.isPackaged
      ? join(process.resourcesPath, 'agent-kit.js')
      : join(app.getAppPath(), '../service/dist/agent-kit.js');
    // A login shell, because an app started from the Dock does not get the PATH.
    execFile(
      process.env.SHELL || '/bin/sh',
      ['-lic', 'exec node "$0" service install --json', program],
      { timeout: 60_000 },
      (error, stdout, stderr) =>
        resolve(
          error
            ? {
                ok: false,
                output: `${stdout}${stderr}`.trim() || String(error),
                busy: busyIn(stdout) || undefined,
              }
            : { ok: true }
        )
    );
  });
