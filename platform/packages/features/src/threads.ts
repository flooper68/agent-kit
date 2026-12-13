import { OWNER_ID } from './owner';
export type Thread = {
  account: string | null;
  checkout_sha: string | null;
  environment_id: string | null;
  role_id: string | null;
  id: string;
  parent_id: string | null;
  role: string;
  harness: string;
  title: string;
  target: string;
  state: string;
  depth: number;
  created_at: number;
  pending: number;
  last_at: number;
};
export type Message = {
  id: string;
  thread_id: string;
  sender_id: string | null;
  actor: string;
  body: string;
  created_at: number;
  received_at: number | null;
  reply_to: string | null;
};
export type Activity = { id: number; cause: string; event: string; at: number };
export const roles = [
  'Chat',
  'Product manager',
  'Developer',
  'Reviewer',
  'Support',
  'Video Maker',
  'Incident manager',
  'Researcher',
];
export const harnesses = [
  'Manual',
  'Claude Code',
  'Codex',
  'Antigravity',
  'Pi',
];
export const targets = [
  'Chat',
  'Owner inbox',
  'Mac controller',
  'Cloud sandbox',
  'Office GPU',
  'SSH host',
  'Kubernetes',
];
export class InputError extends Error {}
export function field(form: FormData, key: string, max = 120) {
  const value = String(form.get(key) ?? '').trim();
  if (!value || value.length > max)
    throw new InputError('Check the ' + key + ' field.');
  return value;
}
function option(form: FormData, key: string, allowed: string[]) {
  const value = field(form, key);
  if (!allowed.includes(value)) throw new InputError('Unknown ' + key + '.');
  return value;
}
export async function listThreads(db: D1Database) {
  return (
    await db
      .prepare(
        `SELECT t.id,t.parent_id,t.title,t.role,t.role_id,t.harness,t.target,t.state,t.depth,t.created_at,t.environment_id,t.checkout_sha,t.account, coalesce((SELECT max(created_at) FROM messages WHERE thread_id=t.id),t.created_at) AS last_at,
    (SELECT count(*) FROM messages WHERE thread_id=t.id AND received_at IS NULL AND NOT EXISTS (SELECT 1 FROM turns WHERE message=messages.id)) AS pending
    FROM threads t WHERE t.harness!='Local fixture' ORDER BY t.state='archived', last_at DESC`
      )
      .all<Thread>()
  ).results;
}
export async function threadHistory(db: D1Database, id: string) {
  const [messages, events] = await db.batch([
    db
      .prepare(
        'SELECT * FROM messages WHERE thread_id=? ORDER BY created_at DESC,rowid DESC LIMIT 100'
      )
      .bind(id),
    db
      .prepare(
        'SELECT * FROM activity WHERE thread_id=? ORDER BY id DESC LIMIT 40'
      )
      .bind(id),
  ]);
  return {
    messages: (messages!.results as Message[]).reverse(),
    events: events!.results as Activity[],
  };
}
export function eventStmt(
  db: D1Database,
  id: string,
  cause: string,
  event: string
) {
  return db
    .prepare(
      'INSERT OR IGNORE INTO activity(thread_id,cause,event,at) VALUES (?,?,?,?)'
    )
    .bind(id, cause, event, Date.now());
}
export async function createThread(
  db: D1Database,
  form: FormData,
  launch?: {
    device: string;
    message?: { key: string; body: string };
    user?: string;
  }
) {
  const parent = String(form.get('parent') || '') || null;
  const title = field(form, 'title');
  const revision = String(form.get('revision') || '') || null;
  const pinned = revision
    ? await db
        .prepare(
          'SELECT * FROM roles WHERE id=? AND published IS NOT NULL AND retired IS NULL'
        )
        .bind(revision)
        .first<{
          name: string;
          harness: string;
          environment: string | null;
        }>()
    : null;
  if (revision && !pinned) throw new InputError('Role unavailable');

  const id = crypto.randomUUID();
  const role = pinned?.name ?? option(form, 'role', roles),
    harness = pinned?.harness ?? option(form, 'harness', harnesses),
    target = pinned ? 'Mac controller' : option(form, 'target', targets);
  if (
    !harnesses.includes(harness) ||
    (target === 'Chat' &&
      (launch?.device ||
        form.get('environment') ||
        harness !== 'Claude Code' ||
        role !== 'Chat')) ||
    (!revision &&
      role === 'Chat' &&
      (form.get('environment') ||
        !['Claude Code', 'Codex'].includes(harness) ||
        !['Chat', 'Mac controller', 'SSH host'].includes(target))) ||
    ![
      'Chat',
      'Mac controller',
      'Owner inbox',
      'SSH host',
      'Cloud sandbox',
    ].includes(target) ||
    (target === 'Cloud sandbox' &&
      (harness !== 'Claude Code' ||
        !!launch?.device ||
        !form.get('environment'))) ||
    (target === 'Owner inbox' && harness !== 'Manual')
  )
    throw new InputError(
      'Choose a connected harness with a compatible target.'
    );
  const environment = pinned
    ? pinned.environment
    : String(form.get('environment') || '') || null;
  if (
    environment &&
    !(await db
      .prepare(
        "SELECT 1 FROM environments WHERE id=? AND target=? AND revoked IS NULL AND profile!='gateway' AND (target!='Cloud sandbox' OR review IS NOT NULL)"
      )
      .bind(environment, target)
      .first())
  )
    throw new InputError(
      'Choose an active revision that matches the target and sign-in method.'
    );
  const device = launch?.device;
  if (device) {
    const machine = await db
      .prepare(
        'SELECT capabilities,last_check FROM controllers WHERE id=? AND revoked IS NULL'
      )
      .bind(device)
      .first<{ capabilities: string; last_check: number | null }>();
    if (!machine || target === 'Owner inbox')
      throw new InputError('Choose a paired machine for this target.');
    const features: string[] = JSON.parse(machine.capabilities);
    if (
      (target === 'SSH host' && !features.includes('SSH host')) ||
      (harness !== 'Manual' &&
        !features.includes(harness) &&
        (machine.last_check || !['Claude Code', 'Codex'].includes(harness)))
    )
      throw new InputError(
        'This machine does not report the chosen harness or target.'
      );
  }
  const account = String(form.get('account') || '').trim() || null;
  if (
    account &&
    (!['Chat', 'Cloud sandbox'].includes(target) ||
      account === 'gateway' ||
      !/^[a-z][a-z0-9_]{0,30}$/.test(account))
  )
    throw new InputError('Choose a valid cloud account alias.');
  if (
    account &&
    !(await db
      .prepare(
        "SELECT 1 FROM user_credentials WHERE user_id=? AND provider='claude' AND environment IS NULL AND alias=? AND expires_at>?"
      )
      .bind(launch?.user ?? OWNER_ID, account, Date.now())
      .first())
  )
    throw new InputError('Choose a linked Claude provider account.');
  const first = launch?.message;
  const insert = db
    .prepare(
      `INSERT INTO threads(id,parent_id,title,role,harness,target,state,depth,budget,created_at,environment_id,role_id,credential_user,account)
   SELECT ?,?,?,?,?,?,'active',coalesce(t.depth+1,0),?,?,?,?,?,? FROM (SELECT 1) LEFT JOIN threads t ON t.id=?
   WHERE ? IS NULL OR (t.depth < 3 AND t.state!='archived')`
    )
    .bind(
      id,
      parent,
      title,
      role,
      harness,
      target,
      1, // Legacy NOT NULL column. No token ceiling.
      Date.now(),
      environment,
      revision,
      launch?.user ?? OWNER_ID,
      account,
      parent,
      parent
    );
  const [result] = await db.batch([
    insert,
    db
      .prepare(
        "INSERT INTO activity(thread_id,cause,event,at) SELECT id,id,'thread.created',created_at FROM threads WHERE id=?"
      )
      .bind(id),
    ...(device
      ? [
          db
            .prepare(
              'INSERT INTO assignments(thread,controller) SELECT id,? FROM threads WHERE id=?'
            )
            .bind(device, id),
          db
            .prepare(
              "INSERT INTO activity(thread_id,cause,event,at) SELECT id,id,'machine.assigned',created_at FROM threads WHERE id=?"
            )
            .bind(id),
        ]
      : []),
    ...(first
      ? [
          db
            .prepare(
              "INSERT INTO messages(id,thread_id,actor,body,created_at) SELECT ?,id,'Owner',?,created_at FROM threads WHERE id=?"
            )
            .bind(first.key, first.body, id),
        ]
      : []),
  ]);
  if (!result!.meta.changes)
    throw new InputError('Check the parent and depth.');
  return id;
}
export async function actOnThread(
  db: D1Database,
  form: FormData,
  actor: 'Owner' | 'MCP client' | 'CLI client' = 'Owner',
  onSend?: (id: string, request: string) => Promise<void>
) {
  const action = field(form, 'action');
  if (action === 'create') return createThread(db, form);
  const id = field(form, 'thread');
  const thread = await db
    .prepare('SELECT * FROM threads WHERE id=?')
    .bind(id)
    .first<Thread>();
  if (!thread) throw new InputError('Thread not found.');
  if (
    await db
      .prepare(
        `SELECT 1 FROM review_flows f LEFT JOIN review_rounds r ON r.parent=f.parent WHERE (f.parent=? OR r.child=?) AND (f.phase NOT IN ('approved','blocked','cancelled') OR ? NOT IN ('archived','active'))`
      )
      .bind(id, id, action)
      .first()
  )
    throw new InputError('Use workflow controls on the implementation thread.');
  if (action === 'stop') {
    const message = field(form, 'messageId');
    const changed = await db
      .prepare(
        "UPDATE turns SET stop_requested=? WHERE message=? AND state='claimed' AND EXISTS (SELECT 1 FROM messages WHERE id=? AND thread_id=?)"
      )
      .bind(Date.now(), message, message, id)
      .run();
    if (changed.meta.changes)
      await eventStmt(db, id, message, 'turn.stop-requested').run();
    return id;
  }
  if (action === 'send' || action === 'forward') {
    if (thread.harness === 'Local fixture')
      throw new InputError('Thread unavailable.');
    const dest = action === 'send' ? id : field(form, 'recipient');
    if (
      action === 'forward' &&
      (await db
        .prepare(
          'SELECT 1 FROM review_flows WHERE parent=? UNION SELECT 1 FROM review_rounds WHERE child=?'
        )
        .bind(dest, dest)
        .first())
    )
      throw new InputError('Cannot forward into a managed workflow.');
    const body = field(form, 'message', 8000);
    const requestId = field(form, 'request');
    if (!/^[a-f0-9-]{36}$/.test(requestId))
      throw new InputError('Invalid delivery key.');
    const result = await db
      .prepare(
        `INSERT INTO messages(id,thread_id,sender_id,actor,body,created_at)
    SELECT ?,id,?,?,?,? FROM threads WHERE id=? AND harness!='Local fixture' AND state!='archived' AND EXISTS(SELECT 1 FROM threads WHERE id=? AND state!='archived')
    ON CONFLICT(id) DO NOTHING`
      )
      .bind(
        requestId,
        action === 'forward' ? id : null,
        actor,
        body,
        Date.now(),
        dest,
        id
      )
      .run();
    if (!result.meta.changes) {
      const existing = await db
        .prepare(
          `SELECT m.cloud_error,t.failure FROM messages m LEFT JOIN turns t ON t.message=m.id
        WHERE m.id=? AND m.thread_id=? AND m.body=? AND m.actor=?`
        )
        .bind(requestId, dest, body, actor)
        .first<{ cloud_error: string | null; failure: string | null }>();
      if (!existing) throw new InputError('This destination is unavailable.');
      if (actor !== 'Owner' && (existing.cloud_error || existing.failure))
        throw new InputError(existing.cloud_error || existing.failure!);
    }
    if (result.meta.changes && action === 'send')
      await onSend?.(dest, requestId);
    return dest;
  }
  if (action === 'ack') {
    if (thread.harness !== 'Manual' || thread.state === 'archived')
      throw new InputError(
        'Only manual inboxes can be acknowledged by the owner.'
      );
    await db
      .prepare(
        'UPDATE messages SET received_at=? WHERE thread_id=? AND id=? AND received_at IS NULL'
      )
      .bind(Date.now(), id, field(form, 'messageId'))
      .run();
    return id;
  }
  const state = option(form, 'action', ['active', 'sleeping', 'archived']);
  if (
    state !== 'active' &&
    (await db
      .prepare(
        "SELECT 1 FROM turns j JOIN messages m ON m.id=j.message WHERE m.thread_id=? AND j.state='claimed'"
      )
      .bind(id)
      .first())
  )
    throw new InputError(
      'Finish this turn or revoke the machine before closing the thread.'
    );
  if (
    state === 'archived' &&
    (await db
      .prepare("SELECT 1 FROM threads WHERE parent_id=? AND state!='archived'")
      .bind(id)
      .first())
  )
    throw new InputError('Archive open children first.');
  await db.batch([
    db.prepare('UPDATE threads SET state=? WHERE id=?').bind(state, id),
    eventStmt(db, id, crypto.randomUUID(), 'thread.' + state),
  ]);
  return id;
}
