import { requestChild } from './roles';
import { field, InputError, eventStmt } from './threads';
export type Device = {
  platform: string | null;
  capabilities: string;
  last_check: number | null;
  id: string;
  label: string;
  created: number;
  seen: number | null;
  revoked: number | null;
};
export type Work = {
  chat_tools: number;
  profile: string;
  connectors: string;
  id: string;
  thread_id: string;
  title: string;
  harness: string;
  body: string;
  budget: number;
  spent: number;
};
const bytes = new TextEncoder();
function decode(value: string) {
  return Uint8Array.from(
    atob(value.replaceAll('-', '+').replaceAll('_', '/')),
    (x) => x.charCodeAt(0)
  );
}
export async function register(db: D1Database, form: FormData) {
  const label = field(form, 'label', 60);
  const key = field(form, 'publicKey');
  if (!/^[a-zA-Z0-9_-]{43}$/.test(key))
    throw new InputError('Use the public key from the local controller.');
  const raw = decode(key);
  const hash = await crypto.subtle.digest('SHA-256', raw);
  const id = Array.from(new Uint8Array(hash), (v) =>
    v.toString(16).padStart(2, '0')
  )
    .join('')
    .slice(0, 24);
  const result = await db
    .prepare(
      'INSERT OR IGNORE INTO controllers(id,label,created,public_key) VALUES (?,?,?,?)'
    )
    .bind(id, label, Date.now(), key)
    .run();
  if (!result.meta.changes)
    throw new InputError(
      'Already registered or revoked. Revoked keys cannot be reused.'
    );
}
export async function devices(db: D1Database) {
  return (
    await db
      .prepare(
        "SELECT id,label,created,seen,revoked,capabilities,platform,last_check FROM controllers WHERE id!='cloud-review' ORDER BY created DESC"
      )
      .all<Device>()
  ).results;
}
export async function changeDevice(db: D1Database, form: FormData) {
  const action = field(form, 'action');
  if (action === 'register') return register(db, form);
  const id = field(form, 'device');
  if (action === 'revoke') {
    await db.batch([
      db
        .prepare(
          'UPDATE controllers SET revoked=? WHERE id=? AND revoked IS NULL'
        )
        .bind(Date.now(), id),
      db
        .prepare(
          "UPDATE turns SET state='failed',finished=? WHERE controller=? AND state='claimed'"
        )
        .bind(Date.now(), id),
      db.prepare('DELETE FROM assignments WHERE controller=?').bind(id),
    ]);
    return;
  }
  if (action !== 'assign') throw new InputError('Invalid action.');
  const thread = field(form, 'thread');
  const result = await db
    .prepare(
      `INSERT INTO assignments(thread,controller)
 SELECT t.id,c.id FROM threads t, controllers c
 WHERE t.id=? AND t.target IN ('Mac controller','SSH host') AND (t.target!='SSH host' OR EXISTS(SELECT 1 FROM json_each(c.capabilities) WHERE value='SSH host')) AND t.state!='archived'
 AND (t.harness IN ('Manual','Codex','Claude Code') OR EXISTS(SELECT 1 FROM json_each(c.capabilities) WHERE value=t.harness)) AND c.id=? AND c.revoked IS NULL
 AND NOT EXISTS (SELECT 1 FROM turns j JOIN messages m ON m.id=j.message WHERE m.thread_id=t.id AND j.state='claimed')
 ON CONFLICT(thread) DO UPDATE SET controller=excluded.controller`
    )
    .bind(thread, id)
    .run();
  if (!result.meta.changes)
    throw new InputError(
      'Select an open thread and a compatible device with no running turn.'
    );
  await eventStmt(db, thread, crypto.randomUUID(), 'machine.assigned').run();
}
export async function authorize(db: D1Database, raw: string, request: Request) {
  const id = request.headers.get('x-device') ?? '';
  const signature = request.headers.get('x-signature') ?? '';
  const nonce = request.headers.get('x-nonce') ?? '';
  const at = Number(request.headers.get('x-at'));
  if (
    !/^[a-f0-9]{24}$/.test(id) ||
    !/^[-a-zA-Z0-9_]{86}$/.test(signature) ||
    !/^[-a-f0-9]{36}$/.test(nonce) ||
    !Number.isSafeInteger(at) ||
    Math.abs(Date.now() - at) > 60000
  )
    return null;
  const pk = await db
    .prepare(
      'SELECT public_key FROM controllers WHERE id=? AND revoked IS NULL'
    )
    .bind(id)
    .first<string>('public_key');
  if (!pk) return null;
  const key = await crypto.subtle.importKey(
    'raw',
    decode(pk),
    { name: 'Ed25519' },
    false,
    ['verify']
  );
  const ok = await crypto.subtle.verify(
    'Ed25519',
    key,
    decode(signature),
    bytes.encode(['agent-kit-v1', id, at, nonce, raw].join('\n'))
  );
  if (!ok) return null;
  const result = await db
    .prepare('INSERT OR IGNORE INTO request_nonces VALUES(?,?,?)')
    .bind(id, nonce, at)
    .run();
  if (!result.meta.changes) return null;
  const active = await db
    .prepare('UPDATE controllers SET seen=? WHERE id=? AND revoked IS NULL')
    .bind(Date.now(), id)
    .run();
  return active.meta.changes ? id : null;
}
export async function pending(db: D1Database, id: string) {
  return (
    await db
      .prepare(
        `SELECT m.id,m.body,m.thread_id,t.title,t.harness,t.budget,
 (t.role='Chat' AND t.role_id IS NULL AND t.environment_id IS NULL AND m.actor='Owner' AND m.sender_id IS NULL) AS chat_tools,r.instructions,r.children,r.id AS revision,coalesce(e.profile,'default') AS profile,coalesce(e.connectors,'[]') AS connectors,
 (SELECT spent FROM thread_costs WHERE id=t.id) AS spent
 FROM assignments a JOIN controllers host ON host.id=a.controller JOIN threads t ON t.id=a.thread JOIN messages m ON m.thread_id=t.id LEFT JOIN environments e ON e.id=t.environment_id LEFT JOIN roles r ON r.id=t.role_id
 WHERE e.revoked IS NULL AND r.retired IS NULL AND host.revoked IS NULL
 AND (t.harness NOT IN ('Pi','Antigravity') OR EXISTS (SELECT 1 FROM json_each(host.capabilities) WHERE value=t.harness))
 AND (t.target!='SSH host' OR EXISTS (SELECT 1 FROM json_each(host.capabilities) WHERE value='SSH host'))
 AND a.controller=? AND t.state='active' AND (t.harness!='Local fixture' OR EXISTS(SELECT 1 FROM cases x WHERE x.id=m.id AND x.scenario=m.body)) AND m.received_at IS NULL AND NOT EXISTS(SELECT 1 FROM turns WHERE message=m.id)
 ORDER BY m.created_at,m.rowid LIMIT 20`
      )
      .bind(id)
      .all<Work>()
  ).results;
}
export async function dispatch(
  db: D1Database,
  id: string,
  data: Record<string, unknown>
) {
  if (data.action === 'probe') {
    const features = data.features;
    if (
      !Array.isArray(features) ||
      !features.every((f) =>
        [
          'Manual',
          'Pi',
          'Antigravity',
          'SSH host',
          'Codex',
          'Claude Code',
          'FFmpeg',
          'Browser',
          'Blender',
        ].includes(f)
      ) ||
      typeof data.platform !== 'string' ||
      !/^[a-z0-9]+\/[a-z0-9]+$/.test(data.platform)
    )
      throw new InputError('Unsupported capability');
    await db
      .prepare(
        'UPDATE controllers SET capabilities=?,platform=?,last_check=? WHERE id=? AND revoked IS NULL'
      )
      .bind(
        JSON.stringify([...new Set(features)]),
        data.platform,
        Date.now(),
        id
      )
      .run();
    return { checked: true };
  }
  if (data.action === 'list') return { jobs: await pending(db, id) };
  const key = data.message;
  if (typeof key !== 'string') throw new InputError('Missing message.');
  if (data.action === 'claim') {
    const job = (await pending(db, id)).find((x) => x.id === key);
    if (!job || job.budget <= job.spent)
      throw new InputError('Unavailable or budget exhausted.');
    const result = await db
      .prepare(
        `INSERT OR IGNORE INTO turns(message,controller,started,state)
    SELECT m.id,a.controller,?,'claimed' FROM messages m JOIN assignments a ON a.thread=m.thread_id JOIN threads t ON t.id=m.thread_id JOIN controllers c ON c.id=a.controller
    WHERE m.id=? AND a.controller=? AND t.state='active' AND c.revoked IS NULL AND m.received_at IS NULL`
      )
      .bind(Date.now(), key, id)
      .run();
    if (!result.meta.changes)
      throw new InputError('Already claimed or unavailable.');
    await eventStmt(db, job.thread_id, key, 'turn.claimed').run();
    return { job };
  }
  if (data.action === 'progress') {
    if (
      typeof data.body !== 'string' ||
      data.body.length > 8000 ||
      typeof data.sequence !== 'number' ||
      !Number.isSafeInteger(data.sequence)
    )
      throw new InputError('Invalid progress.');
    const row = await db
      .prepare(
        "UPDATE turns SET partial=?,heartbeat=?,sequence=? WHERE message=? AND controller=? AND state='claimed' AND sequence<? RETURNING stop_requested"
      )
      .bind(data.body, Date.now(), data.sequence, key, id, data.sequence)
      .first<{ stop_requested: number | null }>();
    return {
      state: row ? 'claimed' : 'closed',
      stop: !row || row.stop_requested !== null,
    };
  }
  const turn = await db
    .prepare(
      `SELECT t.id,t.harness,j.state FROM turns j JOIN messages m ON m.id=j.message JOIN threads t ON t.id=m.thread_id WHERE j.message=? AND j.controller=?`
    )
    .bind(key, id)
    .first<{ id: string; harness: string; state: string }>();
  if (!turn || !['complete', 'fail'].includes(String(data.action)))
    throw new InputError('Unknown turn.');
  if (turn.state !== 'claimed') return { state: turn.state };
  const now = Date.now();
  if (data.action === 'fail') {
    await db.batch([
      db
        .prepare(
          "UPDATE turns SET state='failed',partial=NULL,failure=CASE WHEN stop_requested IS NOT NULL THEN 'stopped' ELSE 'runner failed' END,finished=? WHERE message=? AND state='claimed'"
        )
        .bind(now, key),
      eventStmt(db, turn.id, key, 'turn.failed'),
    ]);
    return { state: 'failed' };
  }
  const body = data.body;
  if (
    typeof body !== 'string' ||
    body.length > 8000 ||
    !body.trim() ||
    ![data.input, data.output, data.cached].every(
      (n) =>
        typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 1e8
    )
  )
    throw new InputError('Invalid result.');
  await db.batch([
    db
      .prepare(
        `UPDATE turns SET partial=NULL,model=?,estimated_micros=?,finished=?,
        state=CASE WHEN stop_requested IS NULL THEN 'completed' ELSE 'failed' END,
        failure=CASE WHEN stop_requested IS NOT NULL THEN 'stopped' END,input_tokens=?,output_tokens=?,cached_tokens=? WHERE message=? AND state='claimed'`
      )
      .bind(
        typeof data.model === 'string' &&
          /^[a-zA-Z0-9._:-]{1,100}$/.test(data.model)
          ? data.model
          : null,
        typeof data.micros === 'number' &&
          Number.isSafeInteger(data.micros) &&
          data.micros >= 0
          ? data.micros
          : null,
        now,
        data.input,
        data.output,
        data.cached,
        key
      ),
    db
      .prepare(
        "UPDATE messages SET received_at=? WHERE id=? AND received_at IS NULL AND EXISTS (SELECT 1 FROM turns WHERE message=messages.id AND state='completed')"
      )
      .bind(now, key),
    db
      .prepare(
        "INSERT OR IGNORE INTO messages(id,thread_id,actor,body,created_at,received_at,reply_to) SELECT ?,?,?,?,?,?,message FROM turns WHERE message=? AND state='completed'"
      )
      .bind(crypto.randomUUID(), turn.id, turn.harness, body, now, now, key),
    db
      .prepare(
        `INSERT OR IGNORE INTO activity(thread_id,cause,event,at)
      SELECT ?,message,'turn.'||state,finished FROM turns WHERE message=? AND state IN ('completed','failed')`
      )
      .bind(turn.id, key),
  ]);
  const settled = await db
    .prepare('SELECT state FROM turns WHERE message=?')
    .bind(key)
    .first<{ state: string }>();
  if (settled?.state !== 'completed')
    return { state: settled?.state ?? 'failed' };
  if (body.trim().startsWith('{')) {
    try {
      const proposal = JSON.parse(body);
      if (
        proposal.action === 'delegate' &&
        typeof proposal.role === 'string' &&
        typeof proposal.title === 'string' &&
        typeof proposal.task === 'string'
      )
        await requestChild(
          db,
          turn.id,
          proposal.role,
          proposal.title,
          proposal.task,
          key
        );
    } catch {
      /* Unstructured replies and rejected proposals never authorize work. */
    }
  }
  return { state: 'completed' };
}
