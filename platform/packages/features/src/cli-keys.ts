import { OWNER_ID } from './owner';
import { InputError } from './threads';

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
async function digest(key: string) {
  return hex(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
    )
  );
}
export async function issueKey(
  db: D1Database,
  user: string,
  name: string,
  days: number
) {
  name = name.trim();
  if (
    !name ||
    name.length > 60 ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > 90
  )
    throw new InputError(
      'Enter a key name and a lifetime between 1 and 90 days.'
    );
  const key = 'ak_' + hex(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  const result = await db
    .prepare(
      'INSERT INTO cli_keys(id,user_id,name,digest,created_at,expires_at) VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,name) DO NOTHING'
    )
    .bind(
      crypto.randomUUID(),
      user,
      name,
      await digest(key),
      now,
      now + 86400000 * days
    )
    .run();
  if (!result.meta.changes)
    throw new InputError('Choose a different key name.');
  return key;
}
export async function keyCaller(db: D1Database, key: string) {
  if (!/^ak_[a-f0-9]{64}$/.test(key)) return null;
  return db
    .prepare(
      `SELECT k.id AS apiKeyId,k.user_id AS user FROM cli_keys k JOIN user u ON u.id=k.user_id
 WHERE k.digest=? AND k.user_id=? AND k.expires_at>? AND u.email_verified=1 AND coalesce(u.banned,0)=0`
    )
    .bind(await digest(key), OWNER_ID, Date.now())
    .first<{ apiKeyId: string; user: string }>();
}
export async function revokeKey(db: D1Database, user: string, id: string) {
  await db
    .prepare('DELETE FROM cli_keys WHERE id=? AND user_id=?')
    .bind(id, user)
    .run();
}
