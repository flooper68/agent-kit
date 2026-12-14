import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { app } from 'electron';
import type { Connection } from '../shared.ts';

const home = process.env.AGENT_KIT_HOME || join(homedir(), '.agent-kit');
const port = Number(process.env.AGENT_KIT_PORT) || 4780;

/** The service on this computer, once it has run here and left its token. */
export async function localConnection(): Promise<Connection | null> {
  try {
    const token = (await readFile(join(home, 'device-token'), 'utf8')).trim();
    return { id: 'local', url: `http://127.0.0.1:${port}`, token };
  } catch {
    return null;
  }
}

/** Runs the installer that comes with the app, with the person's own Node. */
export const installService = () =>
  new Promise<{ ok: boolean; output: string }>((resolve) => {
    const program = app.isPackaged
      ? join(process.resourcesPath, 'agent-kit.js')
      : join(app.getAppPath(), '../service/dist/agent-kit.js');
    // A login shell, because an app started from the Dock does not get the PATH.
    execFile(
      process.env.SHELL || '/bin/sh',
      ['-lic', 'exec node "$0" service install', program],
      { timeout: 60_000 },
      (error, stdout, stderr) =>
        resolve({
          ok: !error,
          output: `${stdout}${stderr}`.trim() || String(error ?? ''),
        })
    );
  });
