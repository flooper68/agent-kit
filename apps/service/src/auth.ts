import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { Device, PairingCode } from '@agent-kit/protocol';
import { newId, UserError } from './common.ts';
import type { Db } from './db.ts';

export const newToken = () => randomBytes(32).toString('base64url');
export const hash = (token: string) =>
  createHash('sha256').update(token).digest('hex');

const CODE_MS = 10 * 60_000;
const MAX_WRONG = 10;
/** Without letters and digits that look alike. */
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const plain = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

export type Auth = ReturnType<typeof createAuth>;

/** Who is who. Only hashes of tokens and codes are stored. */
export function createAuth(db: Db, onRevoked: (deviceId: string) => void) {
  /** Tokens of open agent sessions. They end with the service. */
  const sessions = new Map<string, string>();
  /** Pairing codes that were not used yet, and when they end. */
  const codes = new Map<string, number>();
  let wrong = 0;

  /** For the app on this computer, which gets it through the local socket. */
  const localToken = newToken();
  const localHash = hash(localToken);

  const toDevice = (row: Record<string, unknown>): Device => ({
    id: row.id as string,
    name: row.name as string,
    kind: row.kind as Device['kind'],
    createdAt: row.created_at as number,
    lastSeen: row.last_seen as number | null,
  });

  return {
    localToken,

    newCode(): PairingCode {
      const part = () =>
        Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]);
      const code = `${part().join('')}-${part().join('')}`;
      const expiresAt = Date.now() + CODE_MS;
      codes.set(hash(plain(code)), expiresAt);
      wrong = 0;
      return { code, expiresAt };
    },
    /** Uses the code up. After too many wrong ones, none is valid any more. */
    useCode(code: unknown) {
      const key = hash(plain(String(code ?? '')));
      const expiresAt = codes.get(key);
      codes.delete(key);
      if (expiresAt && expiresAt > Date.now()) return;
      if (++wrong >= MAX_WRONG) codes.clear();
      throw new UserError(
        'This code is wrong, used or older than ten minutes. Run agent-kit pair again.',
        403
      );
    },

    addDevice(name: string, kind: Device['kind']) {
      const token = newToken();
      const id = newId('d');
      db.run(
        'INSERT INTO devices VALUES (?, ?, ?, ?, ?, NULL)',
        id,
        name.trim().slice(0, 80) || 'Unnamed',
        kind,
        hash(token),
        Date.now()
      );
      return { id, token };
    },
    renameDevice: (id: string, name: string) =>
      void db.run('UPDATE devices SET name = ? WHERE id = ?', name, id),
    device(token: string | null): Device | null {
      if (!token) return null;
      const key = hash(token);
      if (key === localHash)
        return {
          id: 'local',
          name: 'This computer',
          kind: 'app',
          createdAt: 0,
          lastSeen: null,
        };
      const row = db.one('SELECT * FROM devices WHERE token_hash = ?', key);
      if (!row) return null;
      db.run(
        'UPDATE devices SET last_seen = ? WHERE id = ?',
        Date.now(),
        row.id as string
      );
      return toDevice(row);
    },
    /** An app that only listened was there until now. */
    seen: (id: string) =>
      void db.run(
        'UPDATE devices SET last_seen = ? WHERE id = ?',
        Date.now(),
        id
      ),
    devices: () =>
      db.all('SELECT * FROM devices ORDER BY created_at').map(toDevice),
    /** The token stops working at once, also on an open connection. */
    revoke(id: string) {
      if (!db.run('DELETE FROM devices WHERE id = ?', id)) return false;
      onRevoked(id);
      return true;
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
