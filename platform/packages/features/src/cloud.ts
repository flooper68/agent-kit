import { InputError, eventStmt } from './threads';
import type { Platform } from './runs';
import type { References } from './credential-ref';
import { resolveCredentials, revision } from './credentials';
import { OWNER_ID } from './owner';
import { chatDefaults, validReview, type ReviewConfig } from './review-config';

type Cloud = Pick<Platform, 'DB' | 'APP_QUEUE'> & { COMPUTE?: Fetcher };
export type Workspace = {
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
  failure?: string;
  body: string;
  input: number;
  output: number;
  cached: number;
  model: string;
};
type Source = {
  user?: string;
  review: string | null;
  profile: string;
  checkout_sha?: string | null;
};
async function credentials(db: D1Database, source: Source, required = true) {
  const config = source.review
    ? (JSON.parse(source.review) as ReviewConfig)
    : null;
  const refs = await resolveCredentials(
    db,
    source.user ?? OWNER_ID,
    source.profile,
    config?.privateRepo ? config.githubProfile || 'default' : undefined
  );
  if (required && !refs.claude)
    throw new InputError(
      'Claude subscription missing or expired. Open Settings → Credentials.'
    );
  if (config?.privateRepo && !refs.github)
    throw new InputError(
      'GitHub credential missing or expired. Open Settings → Credentials.'
    );
  return refs;
}
const failures: Record<string, string> = {
  profile:
    'Claude subscription is missing on compute. Configure the profile in Credentials or use Chat on a paired machine.',
  packages:
    'Failed to install Debian packages. Check names and bookworm availability.',
  setup: 'Workspace setup failed. Check the script and installed tools.',
  image: 'That image is unavailable on private compute.',
  github: 'GitHub read access is missing on the compute Worker.',
  authentication: 'Claude sign-in failed. Check the subscription profile.',
  limit: 'Claude reported a usage limit.',
  model: 'Claude rejected this model or effort. Check your plan.',
  turns: 'Claude reached the review step limit. Try a narrower question.',
};
function compute(
  env: Pick<Cloud, 'COMPUTE'>,
  action: string,
  id: string,
  data?: unknown
) {
  if (!env.COMPUTE) throw new InputError('Cloudflare compute is unavailable.');
  return env.COMPUTE.fetch('https://internal/' + action + '/' + id, {
    method: 'POST',
    body: JSON.stringify(data),
    headers: { 'content-type': 'application/json' },
  });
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
  const refs = test ? await credentials(env.DB, source, false) : mode.approved;
  const result = await compute(env, test ? 'test' : 'prepare', id, {
    ...config,
    profile: source.profile,
    credentials: refs,
  });
  if (!result.ok)
    throw new InputError(
      'Checkout failed. Check repository access, ref and compute availability.'
    );
  const { workspace, configured, failure } = await result.json<{
    workspace: Workspace;
    configured: boolean;
    failure?: string;
  }>();
  if (failure) throw new InputError(failures[failure] || 'Checkout failed.');
  if (
    !workspace ||
    (config.setup && workspace.setup !== 'passed') ||
    (config.packages?.length &&
      JSON.stringify(config.packages) !== JSON.stringify(workspace.packages)) ||
    (config.image && workspace.image !== config.image) ||
    typeof configured !== 'boolean' ||
    !/^[a-f0-9]{40}$/.test(workspace.sha) ||
    (/^[a-f0-9]{40}$/i.test(config.ref) &&
      config.ref.toLowerCase() !== workspace.sha) ||
    ![workspace.node, workspace.pnpm, workspace.git, workspace.claude].every(
      (v) => typeof v === 'string' && v.length && v.length < 100
    )
  )
    throw new InputError('Invalid checkout receipt.');
  return { workspace, configured: !!refs.claude && configured };
}
export async function testCheckout(
  env: Pick<Cloud, 'DB' | 'COMPUTE'>,
  revision: string,
  user = OWNER_ID
) {
  const source = await env.DB.prepare(
    "SELECT review,profile FROM environments WHERE id=? AND target='Cloud sandbox' AND revoked IS NULL AND review IS NOT NULL"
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

// Only the authenticated, same-origin owner route calls this. Saving a message,
// scheduling work or sending an MCP request never implies permission to spend.
export async function approveReview(
  env: Cloud,
  thread: string,
  id: string,
  user = OWNER_ID
) {
  if (!env.COMPUTE) throw new InputError('Cloudflare compute is unavailable.');
  const db = env.DB;
  // Check bindings without starting a guest or consuming the message.
  const source = await db
    .prepare(
      `SELECT t.target,t.account_id,t.github_account_id,t.credential_user AS user,coalesce(t.account,e.profile,'default') AS profile,e.review FROM threads t LEFT JOIN environments e ON e.id=t.environment_id
    JOIN messages m ON m.thread_id=t.id WHERE t.id=? AND t.credential_user=? AND m.id=? AND (t.target='Chat' OR (t.target='Cloud sandbox' AND e.review IS NOT NULL)) AND e.revoked IS NULL AND m.received_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM turns WHERE message=m.id)`
    )
    .bind(thread, user, id)
    .first<
      Source & {
        target: string;
        account_id: string | null;
        github_account_id: string | null;
      }
    >();
  if (!source)
    throw new InputError('Review message or environment unavailable.');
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
      chat: source.target === 'Chat',
      privateRepo: !!refs.github,
    });
    if (!response.ok) throw Error();
    const status = await response.json<{
      configured?: boolean;
      chat?: boolean;
      scoped?: boolean;
      failure?: string;
    }>();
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
          ' Check Credentials before approving.'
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
        `INSERT OR IGNORE INTO turns(message,controller,started,state,partial,credential_revision)
    SELECT m.id,'cloud-review',?,'claimed','Waiting for Cloudflare…',? FROM messages m
    JOIN threads t ON t.id=m.thread_id LEFT JOIN environments e ON e.id=t.environment_id
    WHERE m.id=? AND t.id=? AND (t.account_id IS NULL OR t.account_id=?) AND (t.github_account_id IS NULL OR t.github_account_id=?) AND m.received_at IS NULL AND m.reply_to IS NULL
      AND t.harness='Claude Code' AND t.state='active'
      AND ((t.target='Chat' AND t.role='Chat' AND t.environment_id IS NULL) OR
           (t.target='Cloud sandbox' AND e.target=t.target AND e.review IS NOT NULL AND e.revoked IS NULL))`
      )
      .bind(
        Date.now(),
        revision(refs),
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
  ]);
  if (!claim!.meta.changes)
    throw new InputError(
      'Cannot start this turn. Check for an active cloud review, a revoked environment or a token limit.'
    );
  try {
    await eventStmt(db, thread, id, 'cloud.approved').run();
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
  const response = await compute(env, 'stop', id).catch(() => null);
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
  if (!claim.meta.changes) return;
  let reason = 'Cloudflare checkout failed.';
  try {
    const source = await db
      .prepare(
        `SELECT m.thread_id,m.body,t.target,t.credential_user AS user,coalesce(t.account,e.profile,'default') AS profile,e.review,t.checkout_sha,u.credential_revision FROM messages m JOIN turns u ON u.message=m.id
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
        }
      >();
    if (!source) throw new InputError('Environment unavailable.');
    const currentRefs = async () => {
      const refs = await credentials(db, source);
      if (revision(refs) !== source.credential_revision)
        throw new InputError(
          'Credentials changed after approval. Submit a new request.'
        );
      return refs;
    };
    const approved = await currentRefs();
    const chat = source.target === 'Chat';
    const workspace = chat
      ? null
      : (await checkout(env, id, source, { approved })).workspace;
    const history = await db
      .prepare(
        `SELECT m.body AS question,r.body AS answer FROM messages m JOIN messages r ON r.reply_to=m.id
      WHERE m.thread_id=? ORDER BY r.created_at DESC,r.rowid DESC LIMIT 4`
      )
      .bind(source.thread_id)
      .all();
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
    const response = await compute(env, chat ? 'chat' : 'review', id, {
      credentials: await currentRefs(),
      previous: history.results.reverse(),
      question: source.body,
    });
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
    if (
      receipt.failure ||
      !matches ||
      !hasUsage ||
      typeof receipt.body !== 'string' ||
      !receipt.body.trim() ||
      receipt.body.length > 8000
    ) {
      if (hasUsage)
        await db
          .prepare(
            "UPDATE turns SET input_tokens=?,output_tokens=?,cached_tokens=?,model=? WHERE message=? AND state='claimed'"
          )
          .bind(receipt.input, receipt.output, receipt.cached, model, id)
          .run();
      throw new InputError(
        receipt.failure
          ? failures[receipt.failure] || reason
          : !matches
            ? 'Claude did not confirm the requested model. Review withheld.'
            : reason
      );
    }
    const now = Date.now();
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
    ]);
    if (!settled!.meta.changes) await fail(db, id, 'stopped');
  } catch (e) {
    await fail(db, id, e instanceof InputError ? e.message : reason);
  } finally {
    await compute(env, 'cleanup', id).catch(() => null);
  }
}
