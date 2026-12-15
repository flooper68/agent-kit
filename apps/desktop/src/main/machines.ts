import { readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { app, safeStorage } from 'electron';
import { toAddress, type Pair, type Paired } from '@agent-kit/protocol';
import type { AddResult, Connection, NewMachine } from '../shared.ts';

/** "Mac" there, else "computer". */
const COMPUTER = process.platform === 'darwin' ? 'Mac' : 'computer';

// The other machines this app was let into. Their tokens are encrypted with a
// key from the system's keychain.

interface Known {
  name: string;
  url: string;
  /** Encrypted, as base64. */
  token: string;
}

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
  read().map(({ name, url, token }) => ({
    id: name,
    url,
    token: decrypt(token),
  }));

const ask = async <T>(url: string, init: RequestInit): Promise<T> => {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(20_000),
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
}: NewMachine): Promise<AddResult> {
  const url = toAddress(address, own);
  if (!url)
    return {
      problem: own
        ? 'This is not the name of a machine.'
        : `This ${COMPUTER} has no address in Tailscale. Write the whole name, such as linux-box.tail1234.ts.net.`,
      field: 'address',
    };
  if (!safeStorage.isEncryptionAvailable())
    return {
      problem: `The keychain of this ${COMPUTER} cannot be used.`,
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
    const others = read().filter(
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

const leave = (url: string, token: string) =>
  ask(`${url}/api/v1/device`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}` },
  }).catch(() => {});

/** Tests give the computer an invented name, as they do the service. */
export const computerName = () =>
  process.env.AGENT_KIT_MACHINE || hostname().replace(/\.local$/, '');

/** Forgets the machine, and the token there too when it answers. */
export function removeMachine(name: string) {
  const machines = read();
  const found = machines.find((m) => m.name === name);
  if (!found) return;
  write(machines.filter((m) => m !== found));
  void leave(found.url, decrypt(found.token));
}
