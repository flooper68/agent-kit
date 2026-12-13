import { field, InputError } from './threads';
export const sources = {
  schedule: 'Schedule',
  webhook: 'Webhook',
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
    const cadence = source === 'webhook' ? 60 : Number(field(form, 'cadence'));
    if (!Object.hasOwn(sources, source) || ![5, 15, 60, 1440].includes(cadence))
      throw new InputError('Invalid source or frequency.');
    const result = await db
      .prepare(
        `INSERT INTO rules(id,title,thread,source,cadence,instruction,created) SELECT ?,?,id,?,?,?,? FROM threads WHERE id=? AND state!='archived' AND harness!='Local fixture' AND NOT EXISTS(SELECT 1 FROM review_flows WHERE parent=threads.id) AND NOT EXISTS(SELECT 1 FROM review_rounds WHERE child=threads.id)`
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
  if (action !== 'test') throw new InputError('Invalid event.');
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
export function eventKey(input: unknown, rule: Rule) {
  if (rule.source !== 'webhook' || !input || typeof input !== 'object')
    return null;
  const { trigger, event } = input as { trigger?: unknown; event?: unknown };
  return trigger === rule.id &&
    typeof event === 'string' &&
    /^[a-zA-Z0-9._:/-]{1,110}$/.test(event)
    ? 'event:' + event
    : null;
}
