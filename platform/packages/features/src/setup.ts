import { checkout } from './cloud';
import { environmentInsert, validateCloud } from './environments';
import { InputError } from './threads';
import type { ReviewConfig } from './review-config';

export type SetupCaller =
  | { message: string; controller: string }
  | {
      apiKeyId: string;
      user: string;
      allowWorkflows?: number;
      allowRuns?: number;
    }
  | {
      consent: string;
      user: string;
      allowWorkflows?: number;
      allowRuns?: number;
      sessionId: string;
      expiresAt: number;
    };
export type SetupEnv = { DB: D1Database; COMPUTE?: Fetcher; APP_URL: string };
export type Definition = ReviewConfig & { name: string; profile: string };

// Recheck the grant after the asynchronous guest test, inside the publication batch.
function access(caller: SetupCaller) {
  if ('apiKeyId' in caller)
    return {
      sql: `EXISTS(SELECT 1 FROM cli_keys k JOIN user u ON u.id=k.user_id WHERE k.id=? AND k.user_id=? AND k.expires_at>unixepoch('subsec')*1000 AND u.email_verified=1 AND coalesce(u.banned,0)=0)`,
      args: [caller.apiKeyId, caller.user],
    };
  if ('consent' in caller)
    return {
      sql: "EXISTS(SELECT 1 FROM oauth_consent c JOIN oauth_client a ON a.client_id=c.client_id JOIN session s ON s.user_id=c.user_id WHERE c.id=? AND c.user_id=? AND coalesce(a.disabled,0)=0 AND s.id=? AND min(s.expires_at,?)>unixepoch('subsec')*1000)",
      args: [caller.consent, caller.user, caller.sessionId, caller.expiresAt],
    };
  return {
    sql: `EXISTS(SELECT 1 FROM turns u JOIN messages m ON m.id=u.message
    JOIN threads t ON t.id=m.thread_id JOIN controllers c ON c.id=u.controller
    WHERE u.message=? AND u.controller=? AND u.state='claimed' AND u.stop_requested IS NULL
    AND t.state='active' AND t.role='Chat' AND t.role_id IS NULL AND t.environment_id IS NULL
    AND m.actor='Owner' AND m.sender_id IS NULL
    AND ((t.target='Chat' AND u.controller='cloud-review' AND u.sequence=2)
    OR (t.target IN ('Mac controller','SSH host') AND c.revoked IS NULL AND EXISTS(
      SELECT 1 FROM assignments a WHERE a.thread=t.id AND a.controller=u.controller))))`,
    args: [caller.message, caller.controller],
  };
}

export async function assertSetupAccess(env: SetupEnv, caller: SetupCaller) {
  const grant = access(caller);
  const row =
    'user' in caller
      ? await env.DB.prepare('SELECT ? AS user WHERE ' + grant.sql)
          .bind(caller.user, ...grant.args)
          .first<{ user: string }>()
      : await env.DB.prepare(
          'SELECT t.credential_user AS user FROM messages m JOIN threads t ON t.id=m.thread_id WHERE m.id=? AND ' +
            grant.sql
        )
          .bind(caller.message, ...grant.args)
          .first<{ user: string }>();
  if (!row)
    throw new InputError(
      'Environment tools require an approved, active Chat turn or authorized client.'
    );
  return row.user;
}

export async function prepareEnvironment(
  env: SetupEnv,
  caller: SetupCaller,
  definition: Definition,
  existing?: string
) {
  const user = await assertSetupAccess(env, caller);
  const { name, profile, ...config } = definition;
  if (!name.trim() || name.length > 60)
    throw new InputError('Choose an environment name.');
  validateCloud(profile, config);
  const grant = access(caller);
  const message = 'message' in caller ? caller.message : null;
  // Keep the per-client setup limit and receipts distinct from OAuth grants.
  const consent =
    'apiKeyId' in caller
      ? 'key:' + caller.apiKeyId
      : 'consent' in caller
        ? caller.consent
        : null;
  const db = env.DB;
  const run = crypto.randomUUID();
  const now = Date.now();
  const started = await db
    .prepare(
      `INSERT INTO environment_runs(id,message,consent,name,created)
    SELECT ?,?,?,?,? WHERE ${grant.sql}
    AND (SELECT count(*) FROM environment_runs WHERE message=? OR (consent=? AND created>?))<3`
    )
    .bind(
      run,
      message,
      consent,
      name,
      now,
      ...grant.args,
      message,
      consent,
      now - 60000
    )
    .run();
  if (!started.meta.changes)
    throw new InputError(
      'Inactive authorization or setup limit reached (three tests per chat turn or client minute).'
    );
  try {
    const id = existing || crypto.randomUUID();
    const verified = await checkout(
      env,
      run,
      {
        profile,
        user,
        environment: id,
        review: JSON.stringify(config),
      },
      'test'
    );
    const commit = verified.workspace.sha;
    const pinned = !existing || config.ref.toLowerCase() === commit;
    const finish = db
      .prepare(
        `UPDATE environment_runs SET finished=?, receipt=? WHERE id=? AND ${grant.sql}
     AND (? IS NULL OR EXISTS (SELECT 1 FROM environments WHERE id=? AND revoked IS NULL))`
      )
      .bind(
        Date.now(),
        JSON.stringify(verified),
        run,
        ...grant.args,
        existing ?? null,
        existing ?? null
      );
    const [saved] = await db.batch([
      finish,
      ...(!existing
        ? [
            environmentInsert(
              db,
              {
                target: 'Cloud sandbox',
                profile,
                name,
                selected: [],
                review: JSON.stringify({ ...config, ref: commit }),
              },
              id,
              run
            ),
          ]
        : []),
      db
        .prepare(
          'UPDATE environment_runs SET environment=? WHERE id=? AND receipt IS NOT NULL'
        )
        .bind(id, run),
    ]);
    if (!saved!.meta.changes)
      throw new InputError('Stopped or revoked before completion.');
    const revision = await db
      .prepare('SELECT revision FROM environments WHERE id=?')
      .bind(id)
      .first<{ revision: number }>();
    return {
      id,
      name,
      revision: revision?.revision,
      ...verified,
      status: 'Checkout verified. Select a provider when starting a thread.',
      ...(pinned
        ? { start: env.APP_URL + '/app?cloud=' + id }
        : {
            note: 'This revision follows a moving ref. Use create_environment with the verified SHA for a pinned thread.',
          }),
    };
  } catch (error) {
    const failure =
      error instanceof InputError
        ? error.message
        : 'Cloud setup failed. Check compute availability.';
    await db
      .prepare(
        'UPDATE environment_runs SET failure=?,finished=? WHERE id=? AND receipt IS NULL'
      )
      .bind(failure, Date.now(), run)
      .run();
    throw new InputError(failure);
  }
}
