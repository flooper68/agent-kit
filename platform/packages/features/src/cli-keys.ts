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
export const apiPermissions = {
  read: 'Read threads, roles and environments',
  threads: 'Create threads, send messages and draft roles',
  setup: 'Create and test environments on Cloudflare',
  credentials: 'List and manage provider links and bindings',
  workflows:
    'Launch Mac Codex edits, checks, GitHub draft PRs and paid cloud reviews',
  runs: 'Run Claude on send using my provider account and Cloudflare compute',
};
const permissionByAction: Record<string, string> = {
  list_workspaces: 'read',
  workflow_status: 'read',
  start_implementation: 'workflows',
  cancel_implementation: 'workflows',
  list_threads: 'read',
  read_thread: 'read',
  list_roles: 'read',
  list_environments: 'read',
  start_thread: 'threads',
  start_environment_thread: 'threads',
  send_message: 'threads',
  draft_role: 'threads',
  request_child: 'threads',
  create_environment: 'setup',
  test_environment: 'setup',
  list_providers: 'credentials',
  get_setup: 'credentials',
  list_credentials: 'credentials',
  list_credential_bindings: 'credentials',
  manage_credentials: 'credentials',
};
export function permitted(permissions: string[], action: string) {
  const permission = permissionByAction[action];
  return !!permission && permissions.includes(permission);
}
export async function issueKey(
  db: D1Database,
  user: string,
  name: string,
  days: number,
  permissions: string[] = ['read']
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
  if (
    !permissions.length ||
    permissions.some((p) => !Object.hasOwn(apiPermissions, p)) ||
    (permissions.includes('runs') && !permissions.includes('threads'))
  )
    throw new InputError(
      'Choose permissions. Running Claude also requires sending messages.'
    );
  const key = 'ak_' + hex(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  const result = await db
    .prepare(
      'INSERT INTO cli_keys(id,user_id,name,digest,created_at,expires_at,permissions) VALUES(?,?,?,?,?,?,?) ON CONFLICT(user_id,name) DO NOTHING'
    )
    .bind(
      crypto.randomUUID(),
      user,
      name,
      await digest(key),
      now,
      now + 86400000 * days,
      JSON.stringify([...new Set(permissions)])
    )
    .run();
  if (!result.meta.changes)
    throw new InputError('Choose a different key name.');
  return key;
}
export async function keyCaller(db: D1Database, key: string) {
  if (!/^ak_[a-f0-9]{64}$/.test(key)) return null;
  const row = await db
    .prepare(
      `SELECT k.id AS apiKeyId,k.permissions,k.user_id AS user FROM cli_keys k JOIN user u ON u.id=k.user_id
 WHERE k.digest=? AND k.user_id=? AND k.expires_at>? AND u.email_verified=1 AND coalesce(u.banned,0)=0`
    )
    .bind(await digest(key), OWNER_ID, Date.now())
    .first<{ apiKeyId: string; user: string; permissions: string }>();
  if (!row) return null;
  const permissions: string[] = JSON.parse(row.permissions);
  return {
    ...row,
    permissions,
    allowWorkflows: Number(permissions.includes('workflows')),
    allowRuns: Number(permissions.includes('runs')),
  };
}
export async function revokeKey(db: D1Database, user: string, id: string) {
  await db
    .prepare('DELETE FROM cli_keys WHERE id=? AND user_id=?')
    .bind(id, user)
    .run();
}
