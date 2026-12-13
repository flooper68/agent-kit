export async function expireStale(db: D1Database, now: number) {
  const threshold = now - 1800000;
  await db.batch([
    db
      .prepare(
        `UPDATE review_flows SET phase='blocked',reason='Workflow access expired or revoked',updated=? WHERE initiator IS NOT NULL AND phase IN ('implement','verify','review','queued') AND NOT EXISTS(SELECT 1 FROM authorized_flows a WHERE a.parent=review_flows.parent)`
      )
      .bind(now),
    db
      .prepare(
        "UPDATE turns SET stop_requested=? WHERE state='claimed' AND message IN (SELECT request FROM review_flows WHERE phase='blocked')"
      )
      .bind(now),
    db.prepare(
      "UPDATE threads SET state='active' WHERE state='sleeping' AND id IN(SELECT parent FROM review_flows WHERE phase='blocked')"
    ),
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
