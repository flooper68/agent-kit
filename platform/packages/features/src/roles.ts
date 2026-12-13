import { field, InputError, eventStmt, type Thread } from './threads';
export type Role = {
  id: string;
  name: string;
  revision: number;
  instructions: string;
  harness: string;
  environment: string | null;
  budget: number;
  children: string;
  created: number;
  published: number | null;
  retired: number | null;
};
export type Decision = {
  id: string;
  role: string;
  source: string;
  title: string;
  task: string;
  requested: number;
  state: string;
  child: string | null;
};
export async function listRoles(db: D1Database) {
  return (
    await db
      .prepare('SELECT * FROM roles ORDER BY name,revision DESC')
      .all<Role>()
  ).results;
}
export async function draftRole(db: D1Database, form: FormData) {
  const name = field(form, 'name', 60),
    instructions = field(form, 'instructions', 3000);
  const harness = field(form, 'harness'),
    budget = Number(field(form, 'budget'));
  if (
    !['Claude Code', 'Codex', 'Manual', 'Pi', 'Antigravity'].includes(
      harness
    ) ||
    !Number.isSafeInteger(budget) ||
    budget < 1 ||
    budget > 1000000
  )
    throw new InputError('Unsupported harness or budget');
  const environment = String(form.get('environment') || '') || null;
  if (
    environment &&
    !(await db
      .prepare(
        "SELECT id FROM environments WHERE id=? AND target='Mac controller' AND revoked IS NULL AND profile!='gateway'"
      )
      .bind(environment)
      .first())
  )
    throw new InputError('Select an active Mac environment.');
  const children = form.getAll('child').map(String);
  const roles = await listRoles(db);
  if (
    children.some(
      (id) => !roles.some((r) => r.id === id && r.published && !r.retired)
    )
  )
    throw new InputError('Select published child roles.');
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO roles(id,name,revision,instructions,harness,environment,budget,children,created)
 SELECT ?,?,coalesce(max(revision),0)+1,?,?,?,?,?,? FROM roles WHERE name=?`
    )
    .bind(
      id,
      name,
      instructions,
      harness,
      environment,
      budget,
      JSON.stringify(children),
      Date.now(),
      name
    )
    .run();
  return id;
}
export async function requestChild(
  db: D1Database,
  source: string,
  role: string,
  title: string,
  task: string,
  request: string
) {
  const parent = await db
    .prepare(
      "SELECT t.*,r.children FROM threads t JOIN roles r ON r.id=t.role_id WHERE t.id=? AND t.state!='archived' AND r.retired IS NULL AND t.depth<3"
    )
    .bind(source)
    .first<Thread & { children: string }>();
  if (!parent || !JSON.parse(parent.children).includes(role))
    throw new InputError('Delegation is outside this role.');
  if (!title.trim() || title.length > 120 || !task.trim() || task.length > 4000)
    throw new InputError('Invalid task');
  const id = crypto.randomUUID();
  const result = await db
    .prepare(
      'INSERT OR IGNORE INTO decisions(id,source,role,title,task,requested,request) SELECT ?,?,?,?,?,?,? FROM roles WHERE id=? AND published IS NOT NULL AND retired IS NULL'
    )
    .bind(id, source, role, title, task, Date.now(), request, role)
    .run();
  if (result.meta.changes)
    await eventStmt(db, source, id, 'child.requested').run();
  return (
    (await db
      .prepare('SELECT id FROM decisions WHERE request=?')
      .bind(request)
      .first<string>('id')) ?? id
  );
}
export async function roleAction(db: D1Database, form: FormData) {
  const action = field(form, 'action');
  if (action === 'draft') return draftRole(db, form);
  const id = field(form, 'id');
  if (action === 'publish' || action === 'retire') {
    await db
      .prepare(
        action === 'publish'
          ? 'UPDATE roles SET published=? WHERE id=? AND published IS NULL AND retired IS NULL'
          : 'UPDATE roles SET retired=? WHERE id=? AND retired IS NULL'
      )
      .bind(Date.now(), id)
      .run();
  } else if (action === 'request') {
    await requestChild(
      db,
      id,
      field(form, 'role'),
      field(form, 'title'),
      field(form, 'task', 4000),
      field(form, 'key')
    );
  } else if (action === 'reject' || action === 'approve') {
    const approved = action === 'approve';
    const next = await db
      .prepare(
        `UPDATE decisions SET state=?,child=?,decided=? WHERE id=? AND state='pending' AND (?=0 OR EXISTS(
    SELECT 1 FROM threads p JOIN roles parent ON p.role_id=parent.id JOIN roles r ON r.id=decisions.role LEFT JOIN environments e ON r.environment=e.id
    WHERE p.id=decisions.source AND p.state!='archived' AND p.depth<3 AND parent.retired IS NULL AND r.retired IS NULL AND r.published IS NOT NULL AND e.revoked IS NULL))`
      )
      .bind(
        approved ? 'approved' : 'rejected',
        approved ? crypto.randomUUID() : null,
        Date.now(),
        id,
        approved ? 1 : 0
      )
      .run();
    if (!next.meta.changes)
      throw new InputError('Request already resolved or role unavailable.');
  } else throw new InputError('Unknown action');
}
