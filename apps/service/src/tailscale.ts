import { accessSync, constants } from 'node:fs';
import { findProgram, runProgram } from './system.ts';

// Tailscale publishes the service's port with HTTPS to the owner's own devices.

const PLACES = [
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  // From WSL: the network belongs to Windows, which passes ports on to Linux.
  '/mnt/c/Program Files/Tailscale/tailscale.exe',
];

const program = () => {
  const found = findProgram('tailscale');
  if (found) return found;
  return (
    PLACES.find((path) => {
      try {
        accessSync(path, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    }) ?? null
  );
};

/** Without a terminal, the program inside the Mac app would open the app. */
const tailscale = (path: string, args: string[], timeout: number) =>
  runProgram(path, args, timeout, { TAILSCALE_BE_CLI: '1' });

const ask = async <T>(...args: string[]): Promise<T | null> => {
  const path = program();
  if (!path) return null;
  const { ok, output } = await tailscale(path, args, 8_000);
  try {
    return ok ? (JSON.parse(output.slice(output.indexOf('{'))) as T) : null;
  } catch {
    return null;
  }
};

interface Served {
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
}

/** What is published on this port: nothing, our service, or something else. */
const served = async (port: number) => {
  const config = await ask<Served>('serve', 'status', '--json');
  const [host, web] =
    Object.entries(config?.Web ?? {}).find(([key]) =>
      key.endsWith(`:${port}`)
    ) ?? [];
  if (!host || !web) return null;
  const target = web.Handlers?.['/']?.Proxy ?? '';
  return { address: `https://${host}`, ours: target.endsWith(`:${port}`) };
};

/** Where the other computers reach this port, or null. */
export async function findAddress(port: number) {
  const fixed = process.env.AGENT_KIT_ADDRESS;
  if (fixed) return fixed;
  const found = await served(port);
  return found?.ours ? found.address : null;
}

/** Why other machines cannot reach this one. Null when they can. */
export async function publishProblem(port: number): Promise<string | null> {
  if (await findAddress(port)) return null;
  if (!program()) return 'Tailscale is not installed.';
  const state = await ask<{ BackendState?: string }>('status', '--json');
  if (state?.BackendState !== 'Running') return 'Tailscale is not connected.';
  const other = await served(port);
  return other
    ? `Another program is published on port ${port}.`
    : 'It is not published. Run: agent-kit service install';
}

/** Publishes the port inside the owner's Tailscale network, never outside. */
export async function publish(port: number) {
  if (await served(port)) return;
  const path = program();
  if (!path) return;
  await tailscale(
    path,
    ['serve', '--bg', `--https=${port}`, `http://127.0.0.1:${port}`],
    20_000
  );
}

export async function unpublish(port: number) {
  const path = program();
  if (path && (await served(port))?.ours)
    await tailscale(path, ['serve', `--https=${port}`, 'off'], 20_000);
}
