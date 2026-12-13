import { InputError } from './threads';
import {
  allowedBinding,
  isApiBinding,
  type Provider,
  type SecretRef,
} from './credential-ref';
export type { Provider, SecretRef };
export { isApiBinding };
type Store = { DB: D1Database; COMPUTE?: Fetcher };
export type Credential = {
  id: string;
  environment: string | null;
  provider: Provider;
  alias: string;
  slot: string;
  version: number;
  expires_at: number;
  updated_at: number;
};
export type Slot = { provider: Provider; slot: string; environment?: string };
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
      'SELECT id,environment,provider,alias,slot,version,expires_at,updated_at FROM user_credentials WHERE user_id=? ORDER BY expires_at,provider,alias'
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
    const scopes = (
      await env.DB.prepare(
        'SELECT slot,environment FROM binding_scopes WHERE user_id=?'
      )
        .bind(user)
        .all<{ slot: string; environment: string }>()
    ).results;
    return bindings
      .filter((b) => allowedBinding(user, b.provider, b.slot))
      .map(({ provider, slot }) => ({
        provider,
        slot,
        environment: scopes.find((s) => s.slot === slot)?.environment,
      }));
  } catch {
    throw new InputError('Cannot list private compute bindings.');
  }
}
export type Link = Slot & { alias: string; expiresAt: string };
export type Change =
  | ({ action: 'link' } & Link)
  | { action: 'assign'; id: string; version: number; environment: string }
  | {
      action: 'rotate';
      id: string;
      version: number;
      slot: string;
      expiresAt: string;
    }
  | { action: 'expiry'; id: string; version: number; expiresAt: string }
  | { action: 'remove'; id: string; version: number }
  | { action: 'remove_all'; provider?: Provider; confirm: 'REMOVE ALL' }
  | {
      action: 'rotate_all';
      provider?: Provider;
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
      .prepare(
        'DELETE FROM user_credentials WHERE user_id=? AND (? IS NULL OR provider=?) RETURNING id'
      )
      .bind(user, input.provider ?? null, input.provider ?? null)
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
  function check(provider: Provider, slot: string, environment: string | null) {
    if (
      bindings.some(
        (b) => b.slot === slot && b.environment && b.environment !== environment
      )
    )
      throw new InputError('This binding belongs to another environment.');
    if (!bindings.some((b) => b.provider === provider && b.slot === slot))
      throw new InputError(
        'Choose an available binding for this user and provider.'
      );
  }
  if (input.action === 'link' || input.action === 'assign') {
    const existing =
      input.action === 'assign'
        ? (await listCredentials(db, user)).find(
            (c) =>
              c.id === input.id && c.version === input.version && !c.environment
          )
        : null;
    const provider =
      input.action === 'link' ? input.provider : existing?.provider;
    if (!provider) throw conflict();
    if (provider === 'claude') {
      if (input.environment || input.action === 'assign')
        throw new InputError(
          'Provider accounts are independent of environments.'
        );
    } else {
      const target =
        input.environment &&
        (await db
          .prepare(
            `SELECT coalesce(json_extract(review,'$.githubProfile'),'default') AS alias FROM environments WHERE id=? AND target='Cloud sandbox' AND review IS NOT NULL AND revoked IS NULL AND json_extract(review,'$.privateRepo')=1`
          )
          .bind(input.environment)
          .first<{ alias: string }>());
      if (!target)
        throw new InputError(
          'Choose an active cloud revision with private GitHub access.'
        );
      if (input.action === 'link') {
        if (input.alias && input.alias !== target.alias)
          throw new InputError(
            'Use this revision’s GitHub alias: ' + target.alias
          );
        input = { ...input, alias: target.alias };
      } else if (existing && existing.alias !== target.alias)
        throw new InputError('Select a revision matching this GitHub alias.');
    }
    if (input.action === 'assign' && existing) {
      check(existing.provider, existing.slot, input.environment);
      const result = await db
        .prepare(
          'UPDATE OR IGNORE user_credentials SET environment=?,updated_at=?,version=version+1 WHERE id=? AND user_id=? AND version=? AND environment IS NULL'
        )
        .bind(input.environment, now, input.id, user, input.version)
        .run();
      if (!result.meta.changes) throw conflict();
      return { assigned: 1 };
    }
  }
  if (input.action === 'link') {
    if (!validAlias(input.alias))
      throw new InputError(
        'Use a lowercase alias with letters, digits and underscores.'
      );
    check(input.provider, input.slot, input.environment ?? null);
    const id = crypto.randomUUID();
    const result = await db
      .prepare(
        'INSERT OR IGNORE INTO user_credentials(id,user_id,provider,alias,slot,expires_at,updated_at,environment) VALUES(?,?,?,?,?,?,?,?)'
      )
      .bind(
        id,
        user,
        input.provider,
        input.alias,
        input.slot,
        expires(input.expiresAt),
        now,
        input.environment ?? null
      )
      .run();
    if (!result.meta.changes)
      throw new InputError('This alias or binding is already linked.');
    return { id, version: 1 };
  }
  const all = input.action === 'rotate_all';
  const group = all ? (input.provider ?? null) : null;
  const rows = (await listCredentials(db, user)).filter(
    (r) => !group || r.provider === group
  );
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
    check(row.provider, r.slot, row.environment);
    if (isApiBinding(user, row.slot) !== isApiBinding(user, r.slot))
      throw new InputError(
        'Rotation must keep the same billing method. Link a separate alias to switch.'
      );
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
  AND (?=0 OR (SELECT count(*) FROM user_credentials WHERE user_id=? AND (? IS NULL OR provider=?))=?) RETURNING id`
    )
    .bind(
      JSON.stringify(updates),
      now,
      user,
      user,
      updates.length,
      Number(all),
      user,
      group,
      group,
      updates.length
    )
    .all();
  if (result.results.length !== updates.length) throw conflict();
  return { rotated: updates.length };
}

export async function resolveCredentials(
  db: D1Database,
  user: string,
  environment: string,
  profile: string,
  github?: string
) {
  const rows = (
    await db
      .prepare(
        `SELECT c.id,c.provider,c.alias,c.slot,c.expires_at,c.version,c.environment FROM user_credentials c
  WHERE c.user_id=? AND c.expires_at>? AND (
    (c.provider='claude' AND c.environment IS NULL AND c.alias=?) OR
    (c.provider='github' AND c.environment=? AND c.alias=? AND EXISTS(
      SELECT 1 FROM binding_scopes b JOIN environments e ON e.id=b.environment
      WHERE b.user_id=c.user_id AND b.slot=c.slot AND b.environment=c.environment AND e.revoked IS NULL AND json_extract(e.review,'$.privateRepo')=1
    )))`
      )
      .bind(user, Date.now(), profile, environment, github ?? null)
      .all<Credential>()
  ).results;
  function ref(provider: Provider, alias: string): SecretRef | null {
    const c = rows.find((r) => r.provider === provider && r.alias === alias);
    return c
      ? {
          user,
          environment: c.environment,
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

/** A setup check does not call Claude, launch a container or disclose a value. */
export async function agentSetup(
  env: Store,
  user: string,
  environment: string,
  account?: string
) {
  const target =
    environment === 'chat'
      ? { profile: 'default', review: null, name: 'Chat' }
      : await env.DB.prepare(
          "SELECT name,review,profile FROM environments WHERE id=? AND target='Cloud sandbox' AND review IS NOT NULL AND revoked IS NULL"
        )
          .bind(environment)
          .first<{ profile: string; review: string; name: string }>();
  if (!target) throw new InputError('Choose an active cloud revision or Chat.');
  const alias = account || 'default';
  if (!validAlias(alias)) throw new InputError('Invalid account alias.');
  const config = target.review ? JSON.parse(target.review) : null;
  const github = config?.privateRepo
    ? config.githubProfile || 'default'
    : undefined;
  const rows = (await listCredentials(env.DB, user)).filter(
    (c) => c.provider === 'claude' || c.environment === environment
  );
  const info = {
    environment,
    name: target.name,
    alias,
    settings: '/providers',
    githubAlias: github,
  };
  const next = (state: string, detail: string) => ({
    ...info,
    configured: false,
    state,
    detail,
    ...(state === 'github'
      ? {
          settings:
            '/credentials?environment=' + encodeURIComponent(environment),
        }
      : {}),
  });
  const bindings = await slots(env, user).catch(() => null);
  if (!bindings)
    return next(
      'unavailable',
      'Private compute is unavailable. Try again shortly.'
    );
  const linked = rows.find((c) => c.provider === 'claude' && c.alias === alias);
  if (!linked) {
    const free = bindings.filter(
      (b) =>
        b.provider === 'claude' &&
        (!b.environment || b.environment === environment) &&
        !rows.some((r) => r.slot === b.slot)
    );
    if (!free.length)
      return next(
        'missing_binding',
        'Add a Claude subscription or Anthropic API key to private compute, then link it here.'
      );
    return next(
      'unlinked',
      'Connect a provider account and set its expiration.'
    );
  }
  if (linked.status === 'Expired')
    return next(
      'expired',
      'Your Claude credential expired. Rotate it to continue.'
    );
  if (!bindings.some((b) => b.slot === linked.slot))
    return next(
      'missing_binding',
      'The linked Claude binding is missing on private compute.'
    );
  const refs = await resolveCredentials(
    env.DB,
    user,
    environment,
    alias,
    github
  );
  if (github && !refs.github)
    return next(
      'github',
      'Link an active read-only GitHub credential for this private repository.'
    );
  if (!refs.claude)
    return next('unavailable', 'Check the selected provider account.');
  const ready = await env.COMPUTE?.fetch(
    'https://internal/ready/' + crypto.randomUUID(),
    {
      method: 'POST',
      body: JSON.stringify({
        environment,
        chat: environment === 'chat',
        privateRepo: !!github,
        credentials: refs,
      }),
    }
  )
    .then((r) =>
      r.ok
        ? r.json<{
            configured?: boolean;
            chat?: boolean;
            scoped?: boolean;
            failure?: string;
          }>()
        : null
    )
    .catch(() => null);
  if (ready?.failure === 'credential_format')
    return next(
      'invalid_format',
      'The Cloudflare binding must contain only the raw credential on one line. Remove quotes, line breaks and variable names.'
    );
  if (
    !ready?.configured ||
    !ready.scoped ||
    (environment === 'chat' && !ready.chat)
  )
    return ready?.failure === 'github'
      ? next('github', 'The GitHub binding is unavailable.')
      : next(
          'unavailable',
          'Private compute could not verify the linked credential. Check the binding and try again.'
        );
  return {
    ...info,
    configured: true,
    state: 'ready',
    billing: isApiBinding(user, linked.slot)
      ? 'Anthropic API'
      : 'Claude subscription',
    detail:
      'Binding verified. Provider access is tested when you send a message.',
  };
}
