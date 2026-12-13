import { field, InputError } from './threads';
export async function saveLimits(db: D1Database, data: FormData) {
  const concurrency = Number(field(data, 'concurrency', 2));
  const daily = data.get('daily') ? Number(data.get('daily')) : null;
  if (
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 16 ||
    (daily !== null && (!Number.isInteger(daily) || daily < 1 || daily > 1e8))
  )
    throw new InputError('Invalid daily or concurrency limit.');
  await db
    .prepare('UPDATE limits SET daily=?, concurrency=?, updated=? WHERE id=1')
    .bind(daily, concurrency, Date.now())
    .run();
}
export async function expireStale(db: D1Database, now: number) {
  const threshold = now - 1800000;
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO activity(thread_id,cause,event,at)
   SELECT m.thread_id,t.message,'turn.expired',? FROM turns t JOIN messages m ON m.id=t.message
   WHERE t.state='claimed' AND coalesce(t.heartbeat,t.started)<?`
      )
      .bind(now, threshold),
    db
      .prepare(
        "UPDATE turns SET state='failed',finished=?,failure='stale lease',partial=NULL WHERE state='claimed' AND coalesce(heartbeat,started)<?"
      )
      .bind(now, threshold),
    db
      .prepare(
        "UPDATE runs SET state='failed',finished_at=? WHERE state='running' AND kind='cloud.check' AND created_at<?"
      )
      .bind(now, threshold),
    db
      .prepare(
        "UPDATE request_log SET outcome='incomplete',finished=? WHERE outcome='started' AND started<?"
      )
      .bind(now, threshold),
  ]);
}
