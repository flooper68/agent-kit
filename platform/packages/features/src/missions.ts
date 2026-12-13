import { field, InputError, eventStmt } from './threads';
import { listRoles } from './roles';

import { businessTemplates, signalMission } from './business';
export const playbooks = Object.fromEntries(
  Object.entries(businessTemplates).map(([k, v]) => [k, v.name])
);
export interface Mission {
  id: string;
  title: string;
  kind: string;
  brief: string;
  manager: string;
  worker: string;
  reviewer: string;
  stage: string;
  current_message: string;
  round: number;
  updated: number;
}
export interface Handoff {
  message: string;
  stage: string;
  destination: string;
  body: string;
  created: number;
  result: string | null;
  finished: number | null;
  harness: string;
}

export async function plan(db: D1Database, data: FormData) {
  const title = field(data, 'title', 85),
    brief = field(data, 'brief', 2400),
    kind = field(data, 'kind');
  if (!Object.hasOwn(playbooks, kind))
    throw new InputError('Unknown playbook.');
  const roles = await listRoles(db);
  const pick = (key: string) => {
    const role = roles.find(
      (r) => r.id === data.get(key) && r.published && !r.retired
    );
    if (!role) throw new InputError('Select three published roles.');
    return role;
  };
  const pm = pick('manager'),
    dev = pick('worker'),
    review = pick('reviewer');
  if (
    new Set([pm.id, dev.id, review.id]).size !== 3 ||
    ![dev, review].every((r) => JSON.parse(pm.children).includes(r.id))
  )
    throw new InputError(
      'Select separate worker and reviewer roles allowed by this manager.'
    );
  const incoming = String(data.get('incoming') || '');
  if (
    incoming &&
    !(await db
      .prepare(
        'SELECT 1 FROM business_events WHERE event_key=? AND kind=? AND mission IS NULL'
      )
      .bind(incoming, kind)
      .first())
  )
    throw new InputError('Event already assigned or incorrect playbook.');
  const id = crypto.randomUUID(),
    manager = crypto.randomUUID(),
    worker = crypto.randomUUID(),
    reviewer = crypto.randomUUID(),
    message = crypto.randomUUID(),
    now = Date.now();
  const device = String(data.get('device') || '');
  if (
    device &&
    !(await db
      .prepare('SELECT id FROM controllers WHERE id=? AND revoked IS NULL')
      .bind(device)
      .first())
  )
    throw new InputError('Invalid controller.');
  const stmts = [];
  for (const [role, thread] of [
    [pm, manager],
    [dev, worker],
    [review, reviewer],
  ] as const) {
    if (
      role.environment &&
      !(await db
        .prepare('SELECT id FROM environments WHERE id=? AND revoked IS NULL')
        .bind(role.environment)
        .first())
    )
      throw new InputError('A role uses a revoked environment.');
    stmts.push(
      db
        .prepare(
          `INSERT INTO threads(id,parent_id,title,role,role_id,harness,target,state,depth,budget,created_at,environment_id)
    VALUES(?,?,?,?,?,?,?,'active',?,?,?,?)`
        )
        .bind(
          thread,
          thread === manager ? null : manager,
          (role.name + ' · ' + title).slice(0, 120),
          role.name,
          role.id,
          role.harness,
          role.harness === 'Manual' ? 'Owner inbox' : 'Mac controller',
          thread === manager ? 0 : 1,
          Math.min(pm.budget, role.budget),
          now,
          role.environment
        )
    );
    stmts.push(eventStmt(db, thread, id, 'mission.opened'));
    if (device && role.harness !== 'Manual')
      stmts.push(
        db
          .prepare('INSERT INTO assignments(thread,controller) VALUES (?,?)')
          .bind(thread, device)
      );
  }
  stmts.push(
    db
      .prepare(
        "INSERT INTO missions(id,title,kind,brief,manager,worker,reviewer,stage,current_message,created,updated) VALUES (?,?,?,?,?,?,?,'discovery',?,?,?)"
      )
      .bind(
        id,
        title,
        kind,
        brief,
        manager,
        worker,
        reviewer,
        message,
        now,
        now
      )
  );
  stmts.push(
    db
      .prepare(
        "INSERT INTO handoffs(message,mission,stage,destination,body,created) VALUES (?,?,'discovery',?,?,?)"
      )
      .bind(
        message,
        id,
        manager,
        businessTemplates[kind]!.start + ' ' + brief,
        now
      )
  );
  if (incoming)
    stmts.push(
      db
        .prepare(
          'UPDATE business_events SET mission=? WHERE event_key=? AND mission IS NULL'
        )
        .bind(id, incoming)
    );
  await db.batch(stmts);
  return id;
}
export async function missionAction(db: D1Database, data: FormData) {
  const action = field(data, 'action');
  if (action === 'signal') return signalMission(db, data);
  if (action === 'plan') return plan(db, data);
  const id = field(data, 'id'),
    message = field(data, 'message');
  const current = await db
    .prepare('SELECT * FROM missions WHERE id=? AND current_message=?')
    .bind(id, message)
    .first<Mission>();
  if (!current) throw new InputError('This decision is stale. Refresh first.');
  const now = Date.now();
  if (action === 'respond') {
    const output = field(data, 'result', 7000);
    const target = await db
      .prepare(
        `SELECT t.id FROM handoffs h JOIN threads t ON t.id=h.destination WHERE h.message=? AND t.harness='Manual' AND t.state!='archived' AND h.finished IS NULL`
      )
      .bind(message)
      .first<string>('id');
    if (!target)
      throw new InputError('Only a manual step can be answered here.');
    await db.batch([
      db
        .prepare(
          'UPDATE messages SET received_at=? WHERE id=? AND received_at IS NULL'
        )
        .bind(now, message),
      db
        .prepare(
          `INSERT OR IGNORE INTO messages(id,thread_id,actor,body,created_at,received_at,reply_to) SELECT ?,?,'Owner',?,?,?,? FROM missions WHERE id=? AND current_message=?`
        )
        .bind(
          crypto.randomUUID(),
          target,
          output,
          now,
          now,
          message,
          id,
          message
        ),
    ]);
  } else if (action === 'accept' && current.stage === 'owner') {
    await db.batch([
      db
        .prepare(
          "UPDATE missions SET stage='accepted',updated=? WHERE id=? AND current_message=? AND stage='owner'"
        )
        .bind(now, id, message),
      eventStmt(db, current.manager, message, 'owner.accepted'),
    ]);
  } else if (
    action === 'revision' &&
    ['owner', 'blocked'].includes(current.stage)
  ) {
    const next = crypto.randomUUID();
    await db.batch([
      db
        .prepare(
          "UPDATE missions SET current_message=?,stage='work',updated=?,round=round+1 WHERE id=? AND current_message=? AND stage IN ('owner','blocked')"
        )
        .bind(next, now, id, message),
      db
        .prepare(
          "INSERT INTO handoffs(message,mission,stage,destination,body,created) SELECT ?,id,'work',worker,?,? FROM missions WHERE id=? AND current_message=?"
        )
        .bind(next, field(data, 'result', 4000), now, id, next),
    ]);
  } else throw new InputError('Action unavailable.');
  return id;
}
