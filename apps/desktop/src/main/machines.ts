import { readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { app, safeStorage } from 'electron';
import { toAddress, type Pair, type Paired } from '@agent-kit/protocol';
import type {
  AddResult,
  Connection,
  NewMachine,
  SshConnectionInfo,
} from '../shared.ts';
import {
  DEFAULT_SSH_REMOTE_PORT,
  openSshTunnel,
  sshTunnels,
  type ActiveTunnel,
} from './ssh.ts';
import { parseSshTarget } from './sshConfig.ts';

/** "Mac" there, else "computer". */
const COMPUTER = process.platform === 'darwin' ? 'Mac' : 'computer';

// The other machines this app was let into. Their tokens are encrypted with a
// key from the system's keychain.

interface Known {
  name: string;
  url: string;
  /** Encrypted, as base64. */
  token: string;
  /** Present when reached over a supervised local SSH tunnel. */
  ssh?: SshConnectionInfo;
}

const sshIdentity = ({ target, remotePort }: SshConnectionInfo) =>
  `ssh://${target}/${remotePort}`;

const file = () => join(app.getPath('userData'), 'machines.json');
const read = (): Known[] => {
  try {
    return JSON.parse(readFileSync(file(), 'utf8')) as Known[];
  } catch {
    return [];
  }
};
const write = (machines: Known[]) =>
  writeFileSync(file(), JSON.stringify(machines, null, 2), { mode: 0o600 });

const decrypt = (token: string) => {
  try {
    return safeStorage.decryptString(Buffer.from(token, 'base64'));
  } catch {
    // The keychain was reset or closed to this app. The machine then has to be
    // added again, which the window says when an empty token is refused.
    return '';
  }
};

export const remoteConnections = (): Connection[] =>
  read().map(({ name, url, token, ssh }) => ({
    id: name,
    url: ssh ? sshTunnels.ensure(name, ssh.target, ssh.remotePort) : url,
    token: decrypt(token),
    ...(ssh && { ssh }),
  }));

/** Looks up a single remote machine without touching unrelated SSH tunnels. */
export const remoteConnection = (id: string): Connection | undefined => {
  const found = read().find((m) => m.name === id);
  if (!found) return undefined;
  return {
    id: found.name,
    url: found.ssh
      ? sshTunnels.ensure(found.name, found.ssh.target, found.ssh.remotePort)
      : found.url,
    token: decrypt(found.token),
    ...(found.ssh && { ssh: found.ssh }),
  };
};

const ask = async <T>(
  url: string,
  init: RequestInit,
  timeoutMs = 20_000
): Promise<T> => {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = (await response.json().catch(() => null)) as
    | (T & { error?: string })
    | null;
  if (!response.ok || !body)
    throw Object.assign(
      new Error(body?.error ?? `It answered ${response.status}.`),
      { status: response.status }
    );
  return body;
};

/** Trades a one-time code for a token, which only this process and the window see. */
export async function addMachine({
  address,
  code,
  own,
  localName,
  renamed = [],
  transport = 'tailscale',
  remotePort = DEFAULT_SSH_REMOTE_PORT,
}: NewMachine): Promise<AddResult> {
  if (!safeStorage.isEncryptionAvailable())
    return {
      problem: `The keychain of this ${COMPUTER} cannot be used.`,
      field: 'address',
    };

  if (transport === 'ssh') {
    const parsed = parseSshTarget(address);
    if (!parsed)
      return {
        problem:
          'Enter an SSH host alias from ~/.ssh/config or user@host[:port].',
        field: 'address',
      };
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535)
      return {
        problem: 'The remote service port must be between 1 and 65535.',
        field: 'remotePort',
      };
    let tunnel: ActiveTunnel | null = null;
    let tunnelOpened = false;
    try {
      tunnel = await openSshTunnel(parsed.canonical, remotePort);
      tunnelOpened = true;
      const body: Pair = { code, name: computerName() };
      const { token, machine } = await ask<Paired>(
        `${tunnel.url}/api/v1/pair`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }
      );
      if (machine === localName) {
        await leave(tunnel.url, token, 3_000);
        tunnel.stop();
        return {
          problem: `This ${COMPUTER} is called ${machine} too. Give one of them another name: agent-kit service install <name>.`,
          field: 'address',
        };
      }
      const ssh: SshConnectionInfo = { target: parsed.canonical, remotePort };
      const url = sshIdentity(ssh);
      const encrypted = safeStorage.encryptString(token).toString('base64');
      const existing = read();
      const replaced = existing.filter(
        (m) =>
          m.url === url || (m.name === machine && !renamed.includes(m.name))
      );
      for (const prev of replaced) {
        if (prev.ssh) sshTunnels.stop(prev.name);
      }
      const others = existing.filter(
        (m) => m.url !== url && (m.name !== machine || renamed.includes(m.name))
      );
      let id = machine;
      for (let n = 2; others.some((m) => m.name === id); n++)
        id = `${machine}-${n}`;
      write([...others, { name: id, url, token: encrypted, ssh }]);
      sshTunnels.adopt(id, ssh.target, ssh.remotePort, tunnel);
      tunnel = null;
      return { id };
    } catch (error) {
      tunnel?.stop();
      const { status, message } = error as Error & { status?: number };
      if (!tunnelOpened) return { problem: message, field: 'address' };
      if (status === 403) return { problem: message, field: 'code' };
      return {
        problem: status
          ? message
          : `SSH connected to ${parsed.canonical}, but Agent Kit did not answer on port ${remotePort}. Is the service running there?`,
        field: 'address',
      };
    }
  }

  const url = toAddress(address, own);
  if (!url)
    return {
      problem: own
        ? 'This is not the name of a machine.'
        : `This ${COMPUTER} has no address in Tailscale. Write the whole name, such as linux-box.tail1234.ts.net.`,
      field: 'address',
    };
  try {
    const body: Pair = { code, name: computerName() };
    const { token, machine } = await ask<Paired>(`${url}/api/v1/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (machine === localName) {
      await leave(url, token);
      return {
        problem: `This ${COMPUTER} is called ${machine} too. Give one of them another name: agent-kit service install <name>.`,
        field: 'address',
      };
    }
    const encrypted = safeStorage.encryptString(token).toString('base64');
    // The same machine added again takes the place of the old entry. The id is
    // only a key: a machine that was renamed keeps its old one, so a new
    // machine with that name gets another.
    const existing = read();
    for (const prev of existing) {
      if (
        prev.ssh &&
        (prev.url === url ||
          (prev.name === machine && !renamed.includes(prev.name)))
      ) {
        sshTunnels.stop(prev.name);
      }
    }
    const others = existing.filter(
      (m) => m.url !== url && (m.name !== machine || renamed.includes(m.name))
    );
    let id = machine;
    for (let n = 2; others.some((m) => m.name === id); n++)
      id = `${machine}-${n}`;
    write([...others, { name: id, url, token: encrypted }]);
    return { id };
  } catch (error) {
    const { status, message } = error as Error & { status?: number };
    if (status === 403) return { problem: message, field: 'code' };
    return {
      problem: status
        ? message
        : `Nothing answers at ${url.replace('https://', '')}. Is the machine awake, and is the service installed there?`,
      field: 'address',
    };
  }
}

const leave = (url: string, token: string, timeoutMs = 20_000) =>
  ask(
    `${url}/api/v1/device`,
    {
      method: 'DELETE',
      headers: { authorization: `Bearer ${token}` },
    },
    timeoutMs
  ).catch(() => {});

/** Tests give the computer an invented name, as they do the service. */
export const computerName = () =>
  process.env.AGENT_KIT_MACHINE || hostname().replace(/\.local$/, '');

/** Forgets the machine, and the token there too when it answers. */
export function removeMachine(name: string) {
  const machines = read();
  const found = machines.find((m) => m.name === name);
  if (!found) return;
  write(machines.filter((m) => m !== found));
  const token = decrypt(found.token);
  if (found.ssh) {
    const detached = sshTunnels.detach(found.name);
    if (detached) {
      if (token) {
        void leave(detached.url, token, 3_000).finally(() => detached.stop());
      } else {
        detached.stop();
      }
    }
  } else {
    void leave(found.url, token);
  }
}
