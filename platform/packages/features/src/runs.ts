import { OWNER_ID } from './owner';
export type JobEnvelope = {
  id: string;
  kind: 'pipeline.check' | 'cloud.review';
};
export type Run = {
  id: string;
  kind: string;
  state: string;
  created_at: number;
  finished_at: number | null;
  artifact: string | null;
};
export type Platform = {
  DB: D1Database;
  FILES: R2Bucket;
  APP_QUEUE: Queue<JobEnvelope>;
};
export async function recentRuns(db: D1Database) {
  return (
    await db
      .prepare(
        'SELECT * FROM runs WHERE owner_id=? ORDER BY created_at DESC LIMIT 20'
      )
      .bind(OWNER_ID)
      .all<Run>()
  ).results;
}
function event(db: D1Database, id: string, name: string) {
  return db
    .prepare('INSERT OR IGNORE INTO run_events(run_id,name,at) VALUES (?,?,?)')
    .bind(id, name, Date.now());
}
export async function enqueueCheck(p: Platform) {
  const job: JobEnvelope = { kind: 'pipeline.check', id: crypto.randomUUID() };
  await p.DB.batch([
    p.DB.prepare(
      "INSERT INTO runs(id,owner_id,kind,state,created_at) VALUES (?,?,?,'queued',?)"
    ).bind(job.id, OWNER_ID, job.kind, Date.now()),
    event(p.DB, job.id, 'queued'),
  ]);
  try {
    await p.APP_QUEUE.send(job);
  } catch {
    await failCheck(p.DB, job.id);
    throw new Error('Queue unavailable');
  }
  return job.id;
}
export async function failCheck(db: D1Database, id: string) {
  await db.batch([
    db
      .prepare(
        "UPDATE runs SET state='failed',finished_at=? WHERE id=? AND state IN ('queued','running')"
      )
      .bind(Date.now(), id),
    db
      .prepare(
        "INSERT OR IGNORE INTO run_events SELECT id,'failed',finished_at FROM runs WHERE id=? AND state='failed'"
      )
      .bind(id),
  ]);
}
export async function processCheck(
  p: Platform,
  job: JobEnvelope,
  release: string
) {
  if (job.kind !== 'pipeline.check') throw new Error('Unsupported job');
  const run = await p.DB.prepare(
    'SELECT * FROM runs WHERE id=? AND owner_id=? AND kind=?'
  )
    .bind(job.id, OWNER_ID, job.kind)
    .first<Run>();
  if (!run || !['queued', 'running'].includes(run.state)) return;
  await p.DB.batch([
    p.DB.prepare(
      "UPDATE runs SET state='running' WHERE id=? AND state='queued'"
    ).bind(job.id),
    event(p.DB, job.id, 'queue.received'),
  ]);
  const key = 'checks/' + job.id + '.json';
  const content = JSON.stringify(
    { runId: job.id, kind: job.kind, created: run.created_at, release },
    null,
    2
  );
  await p.FILES.put(key, content, {
    httpMetadata: { contentType: 'application/json' },
    onlyIf: { etagDoesNotMatch: '*' },
  });
  const receipt = await p.FILES.get(key);
  if (!receipt || (await receipt.json<{ runId: string }>()).runId !== job.id)
    throw new Error('Artifact verification failed');
  await p.DB.batch([
    event(p.DB, job.id, 'artifact.verified'),
    p.DB.prepare(
      "UPDATE runs SET state='completed',artifact=?,finished_at=? WHERE id=? AND state='running'"
    ).bind(key, Date.now(), job.id),
    event(p.DB, job.id, 'completed'),
  ]);
}
