-- Keep old missions, case runs, receipts and audit history. Stop automatic handoffs.
DROP TRIGGER advance_mission;
DROP TRIGGER handoff_message;
DROP TRIGGER business_signal;
DROP TRIGGER no_reply_after_failure;
CREATE TRIGGER no_reply_after_failure BEFORE INSERT ON messages
WHEN NEW.reply_to IS NOT NULL AND NOT EXISTS (SELECT 1 FROM turns WHERE message=NEW.reply_to AND state='completed')
BEGIN SELECT RAISE(ABORT,'Turn closed'); END;

-- Preserve archived ancestor and retired role checks, plus one_claim_per_device.
DROP TRIGGER enforce_limits;
DROP TRIGGER reserve_turn;
DROP TRIGGER record_limits;
DROP TRIGGER audit_limit;
CREATE TRIGGER guard_turn BEFORE INSERT ON turns
WHEN EXISTS (
  WITH RECURSIVE ancestors(id) AS (
    SELECT thread_id FROM messages WHERE id=NEW.message
    UNION ALL SELECT t.parent_id FROM threads t JOIN ancestors a ON t.id=a.id WHERE t.parent_id IS NOT NULL
  )
  SELECT 1 FROM ancestors a JOIN threads t ON t.id=a.id WHERE t.state='archived'
) OR (NEW.state='claimed' AND EXISTS (
  SELECT 1 FROM messages m JOIN threads t ON t.id=m.thread_id JOIN roles r ON r.id=t.role_id
  WHERE m.id=NEW.message AND r.retired IS NOT NULL
))
BEGIN SELECT RAISE(IGNORE); END;

-- Move schedules and their deduplication keys together, without redelivering messages.
-- Keep unsupported rules and deliveries as historical records only.
DROP TRIGGER deliver_to_thread;
ALTER TABLE deliveries RENAME TO historical_deliveries;
ALTER TABLE rules RENAME TO historical_rules;
UPDATE historical_rules SET enabled=0 WHERE source!='schedule';
CREATE TABLE rules (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, thread TEXT NOT NULL REFERENCES threads(id),
 source TEXT NOT NULL CHECK(source IN ('schedule','webhook')),
 cadence INTEGER NOT NULL, instruction TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
 created INTEGER NOT NULL, cursor INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE deliveries (
 id TEXT PRIMARY KEY, rule TEXT NOT NULL REFERENCES rules(id), event_key TEXT NOT NULL,
 origin TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(rule,event_key)
);
INSERT INTO rules SELECT * FROM historical_rules WHERE source='schedule';
INSERT INTO deliveries SELECT * FROM historical_deliveries WHERE rule IN (SELECT id FROM rules);
CREATE TRIGGER deliver_to_thread AFTER INSERT ON deliveries BEGIN
  INSERT INTO messages(id,thread_id,actor,body,created_at)
  SELECT NEW.id,thread,'Trigger · '||NEW.origin,instruction||char(10)||'Event '||NEW.event_key,NEW.created
  FROM rules WHERE id=NEW.rule;
END;
