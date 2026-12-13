import { verdictSteps } from './review-flow';
import { InputError, eventStmt } from './threads';
import type { Platform } from './runs';
import type { References } from './credential-ref';
import { resolveCredentials, revision } from './credentials';
import { OWNER_ID } from './owner';
import { chatDefaults, validReview, type ReviewConfig } from './review-config';

type Cloud = Pick<Platform, 'DB' | 'APP_QUEUE'> & { COMPUTE?: Fetcher };
export type Workspace = {
  reviewBase?: string;
  packages?: string[];
  bun?: string;
  ffmpeg?: string;
  image?: string;
  setup?: 'passed';
  sha: string;
  node: string;
  pnpm: string;
  git: string;
  claude: string;
};
type Receipt = {
  checkpoint?: string;
  failure?: string;
  body: string;
  input: number;
  output: number;
  cached: number;
  model: string;
};
type Source = {
  environment: string;
  user?: string;
  review: string | null;
  profile: string;
  checkout_sha?: string | null;
  reviewBase?: string | null;
  thread_id?: string;
  cloud_checkpoint?: string | null;
};
async function credentials(db: D1Database, source: Source, required = true) {
  const config = source.review
    ? (JSON.parse(source.review) as ReviewConfig)
    : null;
  const refs = await resolveCredentials(
    db,
    source.user ?? OWNER_ID,
    source.environment,
    required ? source.profile : '',
    config?.privateRepo ? config.githubProfile || 'default' : undefined
  );
  for (const [provider, alias] of [
    ['claude', required && !refs.claude ? source.profile : null],
    [
      'github',
      config?.privateRepo && !refs.github
        ? config.githubProfile || 'default'
        : null,
    ],
  ] as const) {
    if (!alias) continue;
    const link = await db
      .prepare(
        'SELECT expires_at FROM user_credentials WHERE user_id=? AND environment IS ? AND provider=? AND alias=?'
      )
      .bind(
        source.user ?? OWNER_ID,
        provider === 'claude' ? null : source.environment,
        provider,
        alias
      )
      .first<{ expires_at: number }>();
    const label = provider === 'claude' ? 'Claude' : 'GitHub';
    if (link && link.expires_at <= Date.now())
      throw new InputError(
        label +
          ' credential expired. Rotate it in Settings → ' +
          (provider === 'claude' ? 'Providers' : 'Environment credentials') +
          '.'
      );
    if (provider === 'claude')
      throw new InputError(
        'Connect the Claude provider account “' +
          alias +
          '” in Settings → Providers.'
      );
    throw new InputError(
      'No ' +
        label +
        ' credential linked to this environment for “' +
        alias +
        '”. Open Settings → Environment credentials.'
    );
  }
  return refs;
}
const failures: Record<string, string> = {
  session:
    'The native Claude session could not be restored or saved. Start a new thread if its snapshot expired.',
  diff: 'Cannot review an empty, binary or oversized diff. Submit a smaller text change.',
  profile:
    'Claude binding is unavailable on private compute. Check Settings → Providers.',
  packages:
    'Failed to install Debian packages. Check names and bookworm availability.',
  setup: 'Workspace setup failed. Check the script and installed tools.',
  image: 'That image is unavailable on private compute.',
  github: 'GitHub read access is missing on the compute Worker.',
  oauth_unavailable:
    'Claude declined subscription authentication for this request. Check whether your plan and organization permit Claude Code OAuth.',
  credential_format:
    'Invalid Claude credential format. Store only the raw, single-line value in Cloudflare.',
  credential_rejected:
    'Claude rejected the credential. Verify the provider and rotate the credential in Settings → Providers.',
  access_denied:
    'Claude denied access. Check provider permissions, plan and organization policy.',
  login_required:
    'Claude Code did not recognize an active sign-in. Check the provider authentication method.',
  authentication:
    'Claude sign-in failed. Check the selected Claude credential.',
  limit: 'Claude reported a usage limit.',
  model: 'Claude rejected this model or effort. Check your plan.',
  turns: 'Claude reached the review step limit. Try a narrower question.',
};
function compute(
  env: Pick<Cloud, 'COMPUTE'>,
  action: string,
  id: string,
  data?: unknown,
  thread?: string
) {
  if (!env.COMPUTE) throw new InputError('Cloudflare compute is unavailable.');
  return env.COMPUTE.fetch(
    'https://internal/' +
      action +
      '/' +
      id +
      (thread ? '?thread=' + thread : ''),
    {
      method: 'POST',
      body: JSON.stringify(data),
      headers: { 'content-type': 'application/json' },
    }
  );
}
export async function checkout(
  env: Pick<Cloud, 'DB' | 'COMPUTE'>,
  id: string,
  source: Source,
  mode: 'test' | { approved: References }
) {
  if (!source.review) throw new InputError('No checkout configured.');
  const config: ReviewConfig = JSON.parse(source.review);
  if (source.checkout_sha) config.ref = source.checkout_sha;
  if (!validReview(config)) throw new InputError('Invalid review environment.');
  // Use the same version-checked references for preparation, even across a rotation.
  const test = mode === 'test';
  const refs = test
    ? config.privateRepo
      ? await credentials(env.DB, source, false)
      : { claude: null, github: null }
    : mode.approved;
  const result = await compute(
    env,
    test ? 'test' : 'prepare',
    id,
    {
      ...config,
      environment: source.environment,
      reviewBase: source.reviewBase || undefined,
      checkpoint: source.cloud_checkpoint || undefined,
      credentials: { claude: null, github: refs.github },
      providerIdentity:
        !test && refs.claude
          ? { id: refs.claude.id, version: refs.claude.version }
          : null,
    },
    test ? undefined : source.thread_id
  );
  if (!result.ok)
    throw new InputError(
      'Checkout failed. Check repository access, ref and compute availability.'
    );
  const { workspace, failure } = await result.json<{
    workspace: Workspace;
    failure?: string;
  }>();
  if (failure) throw new InputError(failures[failure] || 'Checkout failed.');
  if (
    !workspace ||
    (source.reviewBase && workspace.reviewBase !== source.reviewBase) ||
    (config.setup && workspace.setup !== 'passed') ||
    (config.packages?.length &&
      JSON.stringify(config.packages) !== JSON.stringify(workspace.packages)) ||
    (config.image && workspace.image !== config.image) ||
    !/^[a-f0-9]{40}$/.test(workspace.sha) ||
    (/^[a-f0-9]{40}$/i.test(config.ref) &&
      config.ref.toLowerCase() !== workspace.sha) ||
    ![workspace.node, workspace.pnpm, workspace.git, workspace.claude].every(
      (v) => typeof v === 'string' && v.length && v.length < 100
    )
  )
    throw new InputError('Invalid checkout receipt.');
  return { workspace };
}
export async function testCheckout(
  env: Pick<Cloud, 'DB' | 'COMPUTE'>,
  revision: string,
  user = OWNER_ID
) {
  const source = await env.DB.prepare(
    "SELECT id AS environment,review,profile FROM environments WHERE id=? AND target='Cloud sandbox' AND revoked IS NULL AND review IS NOT NULL"
  )
    .bind(revision)
    .first<Source>();
  if (!source) throw new InputError('Choose an active cloud review revision.');
  try {
    return await checkout(
      env,
      crypto.randomUUID(),
      { ...source, user },
      'test'
    );
  } catch (e) {
    if (e instanceof InputError) throw e;
    throw new InputError('Cloudflare checkout unavailable.');
  }
}
async function fail(db: D1Database, id: string, reason: string) {
  await db.batch([
    db
      .prepare(
        `UPDATE turns SET state='failed',finished=?,partial=NULL,failure=CASE WHEN stop_requested IS NULL THEN ? ELSE 'stopped' END
      WHERE message=? AND controller='cloud-review' AND state='claimed'`
      )
      .bind(Date.now(), reason, id),
    db
      .prepare(
        `INSERT OR IGNORE INTO activity(thread_id,cause,event,at)
      SELECT thread_id,message,'turn.failed',finished FROM turns JOIN messages ON id=message
      WHERE message=? AND controller='cloud-review' AND state='failed'`
      )
      .bind(id),
  ]);
}

// The grant is supplied by the authenticated transport. A tool argument cannot opt in.
export type RunClient = { user: string; allowRuns?: number } & (
  | { apiKeyId: string }
  | { consent: string; sessionId: string; expiresAt: number }
);
export function runGrant(client: RunClient) {
  if (client.allowRuns !== 1)
    throw new InputError(
      'Reconnect the OAuth client or use an API key with threads and runs permissions.'
    );
  return 'apiKeyId' in client
    ? 'key:' + client.apiKeyId
    : JSON.stringify({
        consent: client.consent,
        session: client.sessionId,
        expires: client.expiresAt,
      });
}
async function checkRunGrant(
  db: D1Database,
  user: string,
  grant: string | null
) {
  if (!grant) return;
  const now = Date.now();
  let active;
  if (grant.startsWith('key:')) {
    active = await db
      .prepare(
        `SELECT 1 FROM cli_keys k JOIN user u ON u.id=k.user_id
      WHERE k.user_id=? AND k.id=? AND EXISTS(SELECT 1 FROM json_each(k.permissions) WHERE value='runs')
      AND k.expires_at>? AND u.email_verified=1 AND coalesce(u.banned,0)=0`
      )
      .bind(user, grant.slice(4), now)
      .first();
  } else {
    const { consent, session, expires } = JSON.parse(grant);
    active =
      expires > now &&
      (await db
        .prepare(
          `SELECT 1 FROM oauth_consent c JOIN oauth_client a ON a.client_id=c.client_id
      JOIN session s ON s.user_id=c.user_id JOIN user u ON u.id=c.user_id
      WHERE c.user_id=? AND c.id=? AND coalesce(a.disabled,0)=0 AND c.owner_runs>0
      AND s.id=? AND s.expires_at>? AND u.email_verified=1 AND coalesce(u.banned,0)=0`
        )
        .bind(user, consent, session, now)
        .first());
  }
  if (!active) throw new InputError('Cloud run access expired or was revoked.');
}

// Save the message even if its environment needs attention. Only a fresh
// direct send dispatches automatically. No scanning or replaying old messages.
export async function dispatchMessage(
  env: Cloud,
  thread: string,
  id: string,
  user: string,
  client?: RunClient
) {
  const message = await env.DB.prepare(
    `SELECT m.actor FROM messages m JOIN threads t ON t.id=m.thread_id WHERE t.id=? AND m.id=? AND t.credential_user=? AND t.target IN ('Chat','Cloud sandbox') AND m.sender_id IS NULL AND m.received_at IS NULL AND NOT EXISTS(SELECT 1 FROM turns WHERE message=m.id)`
  )
    .bind(thread, id, user)
    .first<{ actor: string }>();
  if (!message) return;
  if (
    client
      ? client.user !== user ||
        !['CLI client', 'MCP client'].includes(message.actor)
      : message.actor !== 'Owner'
  )
    throw new InputError('Message sender mismatch.');
  try {
    await startCloudTurn(env, thread, id, user, client);
  } catch (e) {
    const reason =
      e instanceof InputError
        ? e.message
        : 'Cloud run unavailable. Check your environment.';
    await env.DB.prepare(
      'UPDATE messages SET cloud_error=? WHERE id=? AND NOT EXISTS(SELECT 1 FROM turns WHERE message=?)'
    )
      .bind(reason, id, id)
      .run();
    if (client) throw new InputError(reason);
  }
}
export async function startCloudTurn(
  env: Cloud,
  thread: string,
  id: string,
  user = OWNER_ID,
  client?: RunClient,
  automaticReview = false
) {
  const grant = client ? runGrant(client) : null;
  if (!env.COMPUTE) throw new InputError('Cloudflare compute is unavailable.');
  const db = env.DB;
  // Check bindings without starting a guest or consuming the message.
  const source = await db
    .prepare(
      `SELECT coalesce(t.environment_id,'chat') AS environment,t.target,t.account_id,t.github_account_id,t.credential_user AS user,coalesce(t.account,'default') AS profile,e.review FROM threads t LEFT JOIN environments e ON e.id=t.environment_id
    JOIN messages m ON m.thread_id=t.id WHERE t.id=? AND t.credential_user=? AND m.id=? AND ((?=0 AND m.sender_id IS NULL AND ((? IS NULL AND m.actor='Owner') OR (? IS NOT NULL AND m.actor IN ('CLI client','MCP client')))) OR (?=1 AND m.actor='Review request' AND EXISTS(SELECT 1 FROM authorized_flows f JOIN review_rounds r ON r.message=f.request WHERE f.phase='queued' AND f.request=m.id AND f.parent=m.sender_id AND r.child=t.id AND r.head=t.checkout_sha))) AND (t.target='Chat' OR (t.target='Cloud sandbox' AND e.review IS NOT NULL)) AND e.revoked IS NULL AND m.received_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM turns WHERE message=m.id)`
    )
    .bind(
      thread,
      user,
      id,
      Number(automaticReview),
      grant,
      grant,
      Number(automaticReview)
    )
    .first<
      Source & {
        target: string;
        account_id: string | null;
        github_account_id: string | null;
      }
    >();
  if (!source)
    throw new InputError('Review message or environment unavailable.');
  await checkRunGrant(db, user, grant);
  const refs = await credentials(db, source);
  if (
    (source.account_id && source.account_id !== refs.claude!.id) ||
    (source.github_account_id && source.github_account_id !== refs.github?.id)
  )
    throw new InputError(
      'This thread’s account was removed. Start a new thread with the replacement.'
    );
  try {
    const response = await compute(env, 'ready', id, {
      credentials: refs,
      environment: source.environment,
      chat: source.target === 'Chat',
      privateRepo: !!refs.github,
    });
    if (!response.ok) throw Error();
    const status = await response.json<{
      configured?: boolean;
      chat?: boolean;
      scoped?: boolean;
      continuity?: number;
      failure?: string;
    }>();
    if (status.configured && status.continuity !== 1)
      throw new InputError(
        'Upgrade private compute for native sessions and commit reviews.'
      );
    if (status.configured && !status.scoped)
      throw new InputError(
        'Upgrade private compute to use per-user credentials.'
      );
    if (source.target === 'Chat' && status.configured && !status.chat)
      throw new InputError(
        'The Chat service is unavailable. Check the compute deployment.'
      );
    if (!status.configured)
      throw new InputError(
        (failures[status.failure || 'profile'] || 'Compute is unavailable.') +
          ' Check Providers and environment credentials.'
      );
  } catch (e) {
    if (e instanceof InputError) throw e;
    throw new InputError(
      'Cannot reach the Cloudflare review service. Your message is still waiting.'
    );
  }
  const [claim] = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO turns(message,controller,started,state,partial,credential_revision,run_grant)
    SELECT m.id,'cloud-review',?,'claimed','Waiting for Cloudflare…',?,? FROM messages m
    JOIN threads t ON t.id=m.thread_id LEFT JOIN environments e ON e.id=t.environment_id
    WHERE m.id=? AND t.id=? AND (t.account_id IS NULL OR t.account_id=?) AND (t.github_account_id IS NULL OR t.github_account_id=?) AND m.received_at IS NULL AND m.reply_to IS NULL
      AND (m.sender_id IS NULL OR EXISTS (SELECT 1 FROM review_flows f WHERE f.request=m.id AND f.phase='queued')) AND t.harness='Claude Code' AND t.state='active'
      AND ((t.target='Chat' AND t.role='Chat' AND t.environment_id IS NULL) OR
           (t.target='Cloud sandbox' AND e.target=t.target AND e.review IS NOT NULL AND e.revoked IS NULL))`
      )
      .bind(
        Date.now(),
        revision(refs),
        grant,
        id,
        thread,
        refs.claude!.id,
        refs.github?.id ?? null
      ),
    db
      .prepare(
        `UPDATE threads SET account_id=?,github_account_id=? WHERE id=? AND account_id IS NULL AND EXISTS (SELECT 1 FROM turns WHERE message=? AND credential_revision=? AND state='claimed')`
      )
      .bind(
        refs.claude!.id,
        refs.github?.id ?? null,
        thread,
        id,
        revision(refs)
      ),
    ...(automaticReview
      ? [
          db
            .prepare(
              "UPDATE review_flows SET phase='review',updated=? WHERE request=? AND phase='queued' AND EXISTS(SELECT 1 FROM turns WHERE message=? AND state='claimed')"
            )
            .bind(Date.now(), id, id),
        ]
      : []),
  ]);
  if (!claim!.meta.changes)
    throw new InputError(
      'Cannot start this turn. Check for an active cloud turn or a revoked environment.'
    );
  try {
    await eventStmt(db, thread, id, 'cloud.dispatched').run();
    await env.APP_QUEUE.send({ id, kind: 'cloud.review' });
  } catch {
    await fail(db, id, 'Queue unavailable.');
    throw new InputError('Could not enqueue this review. Check Activity.');
  }
}
export async function stopReview(env: Cloud, thread: string, id: string) {
  const stopping = await env.DB.prepare(
    `SELECT 1 FROM turns u JOIN messages m ON m.id=u.message
    WHERE m.thread_id=? AND u.message=? AND controller='cloud-review' AND u.state='claimed' AND stop_requested IS NOT NULL`
  )
    .bind(thread, id)
    .first();
  if (!stopping) return;
  const response = await compute(env, 'stop', id, undefined, thread).catch(
    () => null
  );
  if (!response?.ok)
    throw new InputError(
      'Cloudflare has not confirmed the stop. Retry Stop or wait for the turn to finish.'
    );
  await fail(env.DB, id, 'stopped');
}

export async function processReview(env: Cloud, id: string) {
  const db = env.DB;
  // A redelivery can never re-enter checkout or repeat a model call.
  const claim = await db
    .prepare(
      `UPDATE turns SET sequence=1,heartbeat=?,partial='Starting an isolated workspace…'
    WHERE message=? AND controller='cloud-review' AND state='claimed' AND sequence=0 AND stop_requested IS NULL`
    )
    .bind(Date.now(), id)
    .run();
  if (!claim.meta.changes) {
    if (
      await db
        .prepare(
          "SELECT 1 FROM turns WHERE message=? AND controller='cloud-review' AND state='claimed' AND sequence=0 AND stop_requested IS NOT NULL"
        )
        .bind(id)
        .first()
    )
      await fail(db, id, 'stopped');
    return;
  }
  let reason = 'Cloudflare checkout failed.';
  let thread: string | undefined;
  try {
    const source = await db
      .prepare(
        `SELECT (SELECT f.base FROM review_flows f WHERE f.request=m.id AND f.phase='review') AS reviewBase,t.cloud_checkpoint,coalesce(t.environment_id,'chat') AS environment,u.run_grant,m.thread_id,m.body,t.target,t.credential_user AS user,coalesce(t.account,'default') AS profile,e.review,t.checkout_sha,u.credential_revision FROM messages m JOIN turns u ON u.message=m.id
      JOIN threads t ON t.id=m.thread_id LEFT JOIN environments e ON e.id=t.environment_id
      WHERE m.id=? AND e.revoked IS NULL AND t.state='active'`
      )
      .bind(id)
      .first<
        Source & {
          thread_id: string;
          body: string;
          target: string;
          credential_revision: string;
          run_grant: string | null;
        }
      >();
    if (!source) throw new InputError('Environment unavailable.');
    thread = source.thread_id;
    const currentRefs = async () => {
      await checkRunGrant(db, source.user!, source.run_grant);
      if (
        source.reviewBase &&
        !(await db
          .prepare(
            "SELECT 1 FROM authorized_flows WHERE request=? AND phase='review'"
          )
          .bind(id)
          .first())
      )
        throw new InputError('Workflow access ended.');
      const refs = await credentials(db, source);
      if (revision(refs) !== source.credential_revision)
        throw new InputError(
          'Credentials changed after dispatch. Submit a new request.'
        );
      return refs;
    };
    const approved = await currentRefs();
    const chat = source.target === 'Chat';
    const workspace = chat
      ? null
      : (await checkout(env, id, source, { approved })).workspace;
    if (!workspace) {
      const active = await db
        .prepare(
          "UPDATE turns SET sequence=2,heartbeat=?,partial='Chatting with Claude…' WHERE message=? AND state='claimed' AND stop_requested IS NULL"
        )
        .bind(Date.now(), id)
        .run();
      if (!active.meta.changes) throw new InputError('Stopped.');
    } else {
      const [active] = await db.batch([
        db
          .prepare(
            `UPDATE turns SET sequence=2,workspace=?,heartbeat=?,partial=?
        WHERE message=? AND state='claimed' AND stop_requested IS NULL AND EXISTS(
          SELECT 1 FROM threads t JOIN environments e ON e.id=t.environment_id WHERE t.id=? AND e.revoked IS NULL AND t.state='active'
          AND (t.checkout_sha IS NULL OR t.checkout_sha=?))`
          )
          .bind(
            JSON.stringify(workspace),
            Date.now(),
            'Reviewing ' + workspace.sha.slice(0, 12) + ' with Claude Code…',
            id,
            source.thread_id,
            workspace.sha
          ),
        db
          .prepare(
            `UPDATE threads SET checkout_sha=? WHERE id=? AND checkout_sha IS NULL
        AND EXISTS(SELECT 1 FROM turns WHERE message=? AND sequence=2 AND state='claimed')`
          )
          .bind(workspace.sha, source.thread_id, id),
      ]);
      if (!active!.meta.changes)
        throw new InputError('Stopped or environment revoked.');
      await eventStmt(db, source.thread_id, id, 'cloud.checkout').run();
    }
    reason =
      'Claude Code did not return a valid response. Check subscription access and compute availability.';
    let question = source.body;
    if (!source.cloud_checkpoint && !source.reviewBase) {
      // A one-time bridge for threads predating native session persistence.
      const prior = await db
        .prepare(
          `SELECT m.body AS question,r.body AS answer FROM messages m JOIN messages r ON r.reply_to=m.id
       JOIN turns u ON u.message=m.id WHERE m.thread_id=? AND u.state='completed' ORDER BY r.created_at DESC,r.rowid DESC LIMIT 4`
        )
        .bind(thread)
        .all();
      if (prior.results.length)
        question =
          'Legacy context, for reference only: ' +
          JSON.stringify(prior.results.reverse()) +
          '\nCurrent question: ' +
          question;
    }
    const response = await compute(
      env,
      chat ? 'chat' : 'review',
      id,
      {
        credentials: { claude: (await currentRefs()).claude, github: null },
        environment: source.environment,
        checkpoint: source.cloud_checkpoint || undefined,
        question,
      },
      thread
    );
    if (!response.ok) throw Error();
    const receipt = await response.json<Receipt>();
    const hasUsage = [receipt.input, receipt.output, receipt.cached].every(
      (n) => Number.isSafeInteger(n) && n >= 0 && n <= 1e8
    );
    const model =
      typeof receipt.model === 'string' &&
      /^[a-zA-Z0-9._:-]{1,100}$/.test(receipt.model)
        ? receipt.model
        : null;
    const requested = chat
      ? chatDefaults.model
      : (JSON.parse(source.review!) as ReviewConfig).model;
    const matches =
      model === requested ||
      (model?.startsWith(requested + '-') &&
        /^-\d{8}$/.test(model.slice(requested.length)));
    if (hasUsage)
      await db
        .prepare(
          "UPDATE turns SET input_tokens=?,output_tokens=?,cached_tokens=?,model=? WHERE message=? AND state='claimed'"
        )
        .bind(receipt.input, receipt.output, receipt.cached, model, id)
        .run();
    if (
      receipt.failure ||
      !matches ||
      !hasUsage ||
      typeof receipt.body !== 'string' ||
      !receipt.body.trim() ||
      receipt.body.length > 8000
    ) {
      throw new InputError(
        receipt.failure
          ? failures[receipt.failure] || reason
          : !matches
            ? 'Claude did not confirm the requested model. Review withheld.'
            : reason
      );
    }
    const now = Date.now();
    if (!source.reviewBase && receipt.checkpoint !== id)
      throw new InputError(failures.session!);
    if (source.reviewBase) await currentRefs();
    const verdict = await verdictSteps(
      db,
      id,
      workspace?.sha,
      receipt.body,
      now
    );
    const [settled] = await db.batch([
      db
        .prepare(
          `UPDATE turns SET state='completed',partial=NULL,finished=?,model=?,input_tokens=?,output_tokens=?,cached_tokens=?
        WHERE message=? AND state='claimed' AND stop_requested IS NULL`
        )
        .bind(
          now,
          receipt.model,
          receipt.input,
          receipt.output,
          receipt.cached,
          id
        ),
      db
        .prepare(
          `UPDATE messages SET received_at=? WHERE id=? AND EXISTS(SELECT 1 FROM turns WHERE message=? AND state='completed')`
        )
        .bind(now, id, id),
      db
        .prepare(
          `INSERT INTO messages(id,thread_id,actor,body,created_at,received_at,reply_to)
        SELECT ?,thread_id,'Claude Code',?,?,?,id FROM messages WHERE id=? AND received_at IS NOT NULL`
        )
        .bind(crypto.randomUUID(), receipt.body, now, now, id),
      db
        .prepare(
          `INSERT OR IGNORE INTO activity(thread_id,cause,event,at)
        SELECT thread_id,id,'turn.completed',? FROM messages WHERE id=? AND received_at IS NOT NULL`
        )
        .bind(now, id),
      ...(!source.reviewBase
        ? [
            db
              .prepare(
                "UPDATE threads SET cloud_checkpoint=? WHERE id=? AND EXISTS(SELECT 1 FROM turns WHERE message=? AND state='completed')"
              )
              .bind(id, thread, id),
          ]
        : []),
      ...verdict,
    ]);
    if (!settled!.meta.changes) await fail(db, id, 'stopped');
  } catch (e) {
    await fail(db, id, e instanceof InputError ? e.message : reason);
  } finally {
    await compute(env, 'cleanup', id, undefined, thread).catch(() => null);
  }
}

// The queued phase is a durable outbox. A concurrent caller cannot claim
// the same message twice. Busy cloud lanes are rechecked on settlement/cron.
export async function dispatchQueuedReview(env: Cloud) {
  const db = env.DB;
  const row = await db
    .prepare(
      `SELECT r.message,r.child,f.parent FROM review_flows f JOIN review_rounds r ON r.message=f.request
 WHERE f.phase='queued' AND NOT EXISTS(SELECT 1 FROM turns WHERE controller='cloud-review' AND state='claimed')
 ORDER BY f.updated LIMIT 1`
    )
    .first<{ message: string; child: string; parent: string }>();
  if (!row) return;
  try {
    await startCloudTurn(
      env,
      row.child,
      row.message,
      OWNER_ID,
      undefined,
      true
    );
  } catch (e) {
    const reason =
      e instanceof InputError ? e.message : 'Review service unavailable.';
    await db.batch([
      db
        .prepare(
          `UPDATE review_flows SET phase='blocked',reason=?,updated=? WHERE request=? AND phase='queued' AND NOT EXISTS(SELECT 1 FROM turns WHERE controller='cloud-review' AND state='claimed')`
        )
        .bind(reason, Date.now(), row.message),
      db
        .prepare(
          "UPDATE threads SET state='active' WHERE id=? AND state='sleeping' AND EXISTS(SELECT 1 FROM review_flows WHERE request=? AND phase='blocked')"
        )
        .bind(row.parent, row.message),
      db
        .prepare(
          "UPDATE messages SET cloud_error=? WHERE id=? AND EXISTS(SELECT 1 FROM review_flows WHERE request=? AND phase='blocked')"
        )
        .bind(reason, row.message, row.message),
    ]);
  }
}
