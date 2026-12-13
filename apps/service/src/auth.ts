import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './db.ts';
import { newId } from './threads.ts';

export const newToken = () => randomBytes(32).toString('base64url');
export const hash = (token: string) =>
  createHash('sha256').update(token).digest('hex');

export interface Device {
  id: string;
  name: string;
  kind: 'app' | 'machine';
}

export const tokenFile = (home: string) => join(home, 'device-token');

export type Auth = ReturnType<typeof createAuth>;

export function createAuth(db: Db, home: string) {
  /** Tokens of open agent sessions. They end with the service. */
  const sessions = new Map<string, string>();

  const addDevice = (name: string, kind: Device['kind']) => {
    const token = newToken();
    const id = newId('d');
    db.run(
      'INSERT INTO devices VALUES (?, ?, ?, ?, ?, NULL)',
      id,
      name,
      kind,
      hash(token),
      Date.now()
    );
    return { id, token };
  };

  const device = (token: string | null): Device | null => {
    if (!token) return null;
    const row = db.one(
      'SELECT id, name, kind FROM devices WHERE token_hash = ?',
      hash(token)
    );
    if (!row) return null;
    db.run(
      'UPDATE devices SET last_seen = ? WHERE id = ?',
      Date.now(),
      row.id as string
    );
    return row as unknown as Device;
  };

  return {
    addDevice,
    device,
    /** The app on this machine reads its token from a file only the user can read. */
    ensureLocalToken() {
      const path = tokenFile(home);
      if (existsSync(path) && device(readFileSync(path, 'utf8').trim())) return;
      writeFileSync(path, addDevice('This computer', 'app').token, {
        mode: 0o600,
      });
      chmodSync(path, 0o600);
    },
    grantSession(threadId: string) {
      const token = newToken();
      for (const [key, id] of sessions)
        if (id === threadId) sessions.delete(key);
      sessions.set(hash(token), threadId);
      return token;
    },
    revokeSession(threadId: string) {
      for (const [key, id] of sessions)
        if (id === threadId) sessions.delete(key);
    },
    sessionThread: (token: string | null) =>
      token ? (sessions.get(hash(token)) ?? null) : null,
  };
}
