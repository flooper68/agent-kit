import { InputError } from './threads';
import {
  allowedBinding,
  type Provider,
  type SecretRef,
} from './credential-ref';
export type { Provider, SecretRef };
type Store = { DB: D1Database; COMPUTE?: Fetcher };
export type Credential = {
  id: string;
  provider: Provider;
  alias: string;
  slot: string;
  version: number;
  expires_at: number;
  updated_at: number;
};
export type Slot = { provider: Provider; slot: string };
const week = 7 * 86400000;
export function expiryStatus(expires: number, now = Date.now()) {
  return expires <= now
    ? 'Expired'
    : expires <= now + week
      ? 'Expiring soon'
      : 'Active';
}
export async function listCredentials(db: D1Database, user: string) {
  const rows = await db
    .prepare(
      'SELECT id,provider,alias,slot,version,expires_at,updated_at FROM user_credentials WHERE user_id=? ORDER BY expires_at,provider,alias'
    )
    .bind(user)
    .all<Credential>();
  return rows.results.map((row) => ({
    ...row,
    status: expiryStatus(row.expires_at),
  }));
}
export async function slots(env: Store, user: string): Promise<Slot[]> {
  if (!env.COMPUTE) throw new InputError('Private compute is unavailable.');
  try {
    const res = await env.COMPUTE.fetch('https://internal/credentials', {
      method: 'POST',
      body: JSON.stringify({ user }),
    });
    if (!res.ok) throw Error();
    const { bindings } = await res.json<{ bindings: Slot[] }>();
    return bindings
      .filter((b) => allowedBinding(user, b.provider, b.slot))
      .map(({ provider, slot }) => ({ provider, slot }));
  } catch {
    throw new InputError('Cannot list private compute bindings.');
  }
}
export type Link = Slot & { alias: string; expiresAt: string };
export type Change =
  | ({ action: 'link' } & Link)
  | {
      action: 'rotate';
      id: string;
      version: number;
      slot: string;
      expiresAt: string;
    }
  | { action: 'expiry'; id: string; version: number; expiresAt: string }
  | { action: 'remove'; id: string; version: number }
  | { action: 'remove_all'; confirm: 'REMOVE ALL' }
  | {
      action: 'rotate_all';
      replacements: {
        id: string;
        version: number;
        slot: string;
        expiresAt: string;
      }[];
    };

export function validAlias(value: string) {
  return /^[a-z][a-z0-9_]{0,30}$/.test(value) && value !== 'gateway';
}
function expires(value: string) {
  const at = Date.parse(value);
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?Z$/.test(value) ||
    !Number.isFinite(at) ||
    at <= Date.now() ||
    new Date(at).toISOString().slice(0, 16) !== value.slice(0, 16)
  )
    throw new InputError('Supply a future UTC expiration time.');
  return at;
}
export async function changeCredential(
  env: Store,
  user: string,
  input: Change
) {
  const db = env.DB;
  if (input.action === 'remove_all') {
    if (input.confirm !== 'REMOVE ALL')
      throw new InputError('Type REMOVE ALL to unlink every credential.');
    const result = await db
      .prepare('DELETE FROM user_credentials WHERE user_id=? RETURNING id')
      .bind(user)
      .all();
    return { removed: result.results.length };
  }
  const conflict = () =>
    new InputError('Credential unavailable or changed. Refresh and retry.');
  if (input.action === 'remove') {
    const result = await db
      .prepare(
        'DELETE FROM user_credentials WHERE user_id=? AND id=? AND version=?'
      )
      .bind(user, input.id, input.version)
      .run();
    if (!result.meta.changes) throw conflict();
    return { removed: 1 };
  }
  const now = Date.now();
  if (input.action === 'expiry') {
    const result = await db
      .prepare(
        'UPDATE user_credentials SET expires_at=?,updated_at=?,version=version+1 WHERE user_id=? AND id=? AND version=? AND expires_at>?'
      )
      .bind(expires(input.expiresAt), now, user, input.id, input.version, now)
      .run();
    if (!result.meta.changes)
      throw new InputError(
        'Refresh and retry. Expired credentials must be rotated.'
      );
    return { updated: 1 };
  }
  const bindings = await slots(env, user);
  function check(provider: Provider, slot: string) {
    if (!bindings.some((b) => b.provider === provider && b.slot === slot))
      throw new InputError(
        'Choose an available binding for this user and provider.'
      );
  }
  if (input.action === 'link') {
    if (!validAlias(input.alias))
      throw new InputError(
        'Use a lowercase alias with letters, digits and underscores.'
      );
    check(input.provider, input.slot);
    const id = crypto.randomUUID();
    const result = await db
      .prepare(
        'INSERT OR IGNORE INTO user_credentials(id,user_id,provider,alias,slot,expires_at,updated_at) VALUES(?,?,?,?,?,?,?)'
      )
      .bind(
        id,
        user,
        input.provider,
        input.alias,
        input.slot,
        expires(input.expiresAt),
        now
      )
      .run();
    if (!result.meta.changes)
      throw new InputError('This alias or binding is already linked.');
    return { id, version: 1 };
  }
  const rows = await listCredentials(db, user);
  const all = input.action === 'rotate_all';
  const requested = all ? input.replacements : [input];
  if (
    !requested.length ||
    new Set(requested.map((r) => r.id)).size !== requested.length ||
    (all && requested.length !== rows.length)
  )
    throw conflict();
  const updates = requested.map((r) => {
    const row = rows.find((c) => c.id === r.id && c.version === r.version);
    if (!row) throw conflict();
    check(row.provider, r.slot);
    if (rows.some((c) => c.provider === row.provider && c.slot === r.slot))
      throw new InputError(
        'Rotation needs a fresh binding. Keep the same alias for the same account.'
      );
    return {
      id: r.id,
      version: r.version,
      slot: r.slot,
      expiry: expires(r.expiresAt),
      provider: row.provider,
    };
  });
  if (
    new Set(updates.map((r) => r.provider + '/' + r.slot)).size !==
    updates.length
  )
    throw new InputError('Each replacement must use a separate binding.');
  // Match the entire submitted set and all versions in one statement, or change nothing.
  const result = await db
    .prepare(
      `WITH changes AS (SELECT json_extract(value,'$.id') id,json_extract(value,'$.version') version,json_extract(value,'$.slot') slot,json_extract(value,'$.expiry') expiry FROM json_each(?))
  UPDATE user_credentials SET slot=changes.slot,expires_at=changes.expiry,updated_at=?,version=user_credentials.version+1 FROM changes
  WHERE user_credentials.id=changes.id AND user_credentials.user_id=? AND user_credentials.version=changes.version
  AND (SELECT count(*) FROM user_credentials u JOIN changes c ON c.id=u.id AND c.version=u.version WHERE u.user_id=?)=?
  AND (?=0 OR (SELECT count(*) FROM user_credentials WHERE user_id=?)=?) RETURNING id`
    )
    .bind(
      JSON.stringify(updates),
      now,
      user,
      user,
      updates.length,
      Number(all),
      user,
      updates.length
    )
    .all();
  if (result.results.length !== updates.length) throw conflict();
  return { rotated: updates.length };
}

export async function resolveCredentials(
  db: D1Database,
  user: string,
  profile: string,
  github?: string
) {
  const rows = await listCredentials(db, user);
  function ref(provider: Provider, alias: string): SecretRef | null {
    const c = rows.find(
      (r) =>
        r.provider === provider && r.alias === alias && r.status !== 'Expired'
    );
    return c
      ? {
          user,
          provider,
          slot: c.slot,
          expires: c.expires_at,
          id: c.id,
          version: c.version,
        }
      : null;
  }
  return {
    claude: ref('claude', profile),
    github: github ? ref('github', github) : null,
  };
}
export function revision(refs: Awaited<ReturnType<typeof resolveCredentials>>) {
  return JSON.stringify(
    [refs.claude, refs.github].map((c) => (c ? [c.id, c.version] : null))
  );
}
