import { field, InputError } from './threads';
export const sources = {
  schedule: 'Scheduled message',
  incident: 'Incident webhook or poll',
  pipeline: 'Failed pipeline checks',
  github: 'GitHub workflow failure',
};
export type Rule = {
  id: string;
  title: string;
  thread: string;
  source: keyof typeof sources;
  cadence: number;
  instruction: string;
  enabled: number;
  created: number;
  cursor: number;
};
export async function activeRules(db: D1Database) {
  return (
    await db
      .prepare('SELECT * FROM rules WHERE enabled=1 ORDER BY created')
      .all<Rule>()
  ).results;
}
export async function route(
  db: D1Database,
  rule: string,
  key: string,
  origin: string
) {
  if (!/^[a-zA-Z0-9._:/-]{1,140}$/.test(key))
    throw new InputError('Use a short event reference with no spaces.');
  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO deliveries(id,rule,event_key,origin,created) SELECT ?,r.id,?,?,? FROM rules r JOIN threads t ON t.id=r.thread WHERE r.id=? AND r.enabled=1 AND t.state!='archived'`
    )
    .bind(crypto.randomUUID(), key, origin, Date.now(), rule)
    .run();
  return result.meta.changes > 0;
}
export async function applyRule(db: D1Database, form: FormData) {
  const action = field(form, 'action');
  if (action === 'create') {
    const source = field(form, 'source');
    const cadence = Number(field(form, 'cadence'));
    if (!Object.hasOwn(sources, source) || ![5, 15, 60, 1440].includes(cadence))
      throw new InputError('Invalid source or frequency.');
    const result = await db
      .prepare(
        `INSERT INTO rules(id,title,thread,source,cadence,instruction,created) SELECT ?,?,id,?,?,?,? FROM threads WHERE id=? AND state!='archived' AND harness!='Local fixture'`
      )
      .bind(
        crypto.randomUUID(),
        field(form, 'title'),
        source,
        cadence,
        field(form, 'instruction', 2000),
        Date.now(),
        field(form, 'thread')
      )
      .run();
    if (!result.meta.changes) throw new InputError('Select an open thread.');
    return 'Rule created';
  }
  const id = field(form, 'rule');
  if (action === 'toggle') {
    await db
      .prepare('UPDATE rules SET enabled=1-enabled WHERE id=?')
      .bind(id)
      .run();
    return 'Rule updated';
  }
  if (!['poll', 'webhook'].includes(action))
    throw new InputError('Invalid event.');
  return (await route(db, id, 'test:' + field(form, 'event', 110), action))
    ? 'Test message queued'
    : 'Duplicate or inactive target · no message sent';
}

export async function tick(db: D1Database, now: number) {
  for (const rule of await activeRules(db)) {
    if (rule.source === 'schedule') {
      const interval = rule.cadence * 60000;
      const slot = Math.floor(now / interval) * interval;
      if (slot >= rule.created)
        await route(db, rule.id, 'schedule:' + slot, 'cron');
    }
    if (rule.source === 'pipeline') {
      const rows = (
        await db
          .prepare(
            "SELECT rowid AS checkpoint,id FROM runs WHERE state='failed' AND NOT EXISTS (SELECT 1 FROM deliveries WHERE rule=? AND event_key='failure:'||runs.id) AND finished_at>=? ORDER BY rowid LIMIT 20"
          )
          .bind(rule.id, rule.created)
          .all<{ checkpoint: number; id: string }>()
      ).results;
      for (const row of rows) {
        await route(db, rule.id, 'failure:' + row.id, 'poll');
        await db
          .prepare(
            'UPDATE rules SET cursor=max(cursor,?) WHERE id=? AND EXISTS(SELECT 1 FROM deliveries WHERE rule=? AND event_key=?)'
          )
          .bind(row.checkpoint, rule.id, rule.id, 'failure:' + row.id)
          .run();
      }
    }
  }
}
export async function verifyHook(
  secret: string,
  raw: Uint8Array,
  signature: string
) {
  if (!/^sha256=[0-9a-f]{64}$/.test(signature)) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );
  const bytes = Uint8Array.from(signature.slice(7).match(/../g)!, (x) =>
    parseInt(x, 16)
  );
  return crypto.subtle.verify('HMAC', key, bytes, new Uint8Array(raw));
}
export function eventKey(input: unknown, source: Rule['source']) {
  if (!input || typeof input !== 'object') return null;
  const obj = input as {
    incident?: unknown;
    repository?: { id: number };
    workflow_run?: { id: number; run_attempt: number; conclusion: string };
    action?: unknown;
  };
  if (
    source === 'incident' &&
    typeof obj.incident === 'string' &&
    /^[a-zA-Z0-9_-]{1,70}$/.test(obj.incident)
  )
    return 'incident:' + obj.incident;
  const run = obj.workflow_run;
  if (
    source === 'github' &&
    obj.action === 'completed' &&
    run?.conclusion === 'failure' &&
    [obj.repository?.id, run.id, run.run_attempt].every((n) =>
      Number.isSafeInteger(n)
    )
  )
    return (
      'github:' + obj.repository!.id + ':' + run.id + ':' + run.run_attempt
    );
  return null;
}
