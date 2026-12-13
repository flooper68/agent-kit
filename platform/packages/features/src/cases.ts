import { field, InputError, eventStmt } from './threads';
export const recipes = [
  {
    id: 'threads',
    label: 'Threads',
    role: 'Developer',
    summary:
      'Queue a message, reopen its local inbox and verify one receipt after duplicate delivery.',
  },
  {
    id: 'marketing',
    label: 'Marketing',
    role: 'Video Maker',
    summary:
      'Check Blender on Metal, verify the frame checkpoint, add local narration and captions and validate the private MP4.',
  },
  {
    id: 'devops',
    label: 'DevOps',
    role: 'Incident manager',
    summary:
      'Detect a missing alert with a loopback health poll, deduplicate a late event and hold the rollback.',
  },
  {
    id: 'attribution',
    label: 'Attribution',
    role: 'Reviewer',
    summary:
      'Compare local HTTP attempts with independent receipts, test a refused route and detect a missing event.',
  },
  {
    id: 'development',
    label: 'Development',
    role: 'Product manager',
    summary:
      'Reproduce a bug, reject a faulty candidate and merge a reviewed fix in a disposable Git repository.',
  },
  {
    id: 'support',
    label: 'Support',
    role: 'Support',
    summary:
      'Deduplicate a customer report, verify the local patch in Chrome and hold an unsent reply for approval.',
  },
];
export async function beginCase(db: D1Database, form: FormData) {
  const recipe = recipes.find((r) => r.id === field(form, 'scenario'));
  if (!recipe) throw new InputError('Unsupported fixture.');
  const device = field(form, 'device');
  const probe = await db
    .prepare(
      'SELECT capabilities,last_check FROM controllers WHERE id=? AND revoked IS NULL'
    )
    .bind(device)
    .first<{ capabilities: string; last_check: number | null }>();
  if (probe?.last_check) {
    const have = JSON.parse(probe.capabilities);
    const needs =
      recipe.id === 'marketing'
        ? ['Blender', 'Browser', 'FFmpeg']
        : ['support', 'development'].includes(recipe.id)
          ? ['Browser']
          : [];
    if (needs.some((f) => !have.includes(f)))
      throw new InputError(
        'This machine lacks a required tool. Recheck capabilities.'
      );
  }
  const thread = crypto.randomUUID(),
    id = crypto.randomUUID(),
    now = Date.now();
  if (
    !(await db
      .prepare('SELECT id FROM controllers WHERE id=? AND revoked IS NULL')
      .bind(device)
      .first())
  )
    throw new InputError('Pair an active controller first.');
  await db.batch([
    db
      .prepare(
        `INSERT INTO threads(id,title,role,harness,target,state,depth,budget,created_at) VALUES (?,?,?,'Local fixture','Mac controller','active',0,1,?)`
      )
      .bind(thread, recipe.label + ' · ' + id.slice(0, 8), recipe.role, now),
    db
      .prepare('INSERT INTO assignments(thread,controller) VALUES (?,?)')
      .bind(thread, device),
    db
      .prepare(
        "INSERT INTO messages(id,thread_id,actor,body,created_at) VALUES (?,?,'Owner',?,?)"
      )
      .bind(id, thread, recipe.id, now),
    db
      .prepare('INSERT INTO cases VALUES(?,?,?,?)')
      .bind(id, recipe.id, thread, now),
    eventStmt(db, thread, id, 'fixture.requested'),
  ]);
  return id;
}
export interface CaseItem {
  id: string;
  scenario: string;
  thread: string;
  created: number;
  state: string | null;
  finished: number | null;
  result: string | null;
  device: string;
}
export async function recentCases(db: D1Database) {
  return (
    await db
      .prepare(
        `SELECT c.*,j.state,j.finished,r.body AS result,d.label AS device
 FROM cases c LEFT JOIN turns j ON j.message=c.id LEFT JOIN messages r ON r.reply_to=c.id
 LEFT JOIN assignments a ON a.thread=c.thread LEFT JOIN controllers d ON d.id=coalesce(j.controller,a.controller)
 ORDER BY c.created DESC LIMIT 50`
      )
      .all<CaseItem>()
  ).results;
}
