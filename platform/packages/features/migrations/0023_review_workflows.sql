-- Only a paired controller can register an execution workspace. No host paths,
-- login material or executable commands are accepted by the web control plane.
CREATE TABLE mac_workspaces (
  environment TEXT PRIMARY KEY REFERENCES environments(id),
  controller TEXT NOT NULL REFERENCES controllers(id),
  repository TEXT NOT NULL,
  model TEXT NOT NULL,
  effort TEXT NOT NULL
);
CREATE TABLE review_flows (
  parent TEXT PRIMARY KEY REFERENCES threads(id),
  controller TEXT NOT NULL REFERENCES controllers(id),
  review_environment TEXT NOT NULL REFERENCES environments(id),
  review_account TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  github_id TEXT,
  phase TEXT NOT NULL CHECK(phase IN ('implement','queued','review','verify','approved','blocked','cancelled')),
  round INTEGER NOT NULL CHECK(round BETWEEN 1 AND 5),
  max_rounds INTEGER NOT NULL CHECK(max_rounds BETWEEN 1 AND 5 AND round<=max_rounds),
  request TEXT NOT NULL UNIQUE,
  original TEXT NOT NULL,
  base TEXT, head TEXT, pr TEXT, reason TEXT,
  updated INTEGER NOT NULL
);
CREATE TABLE review_rounds (
  parent TEXT NOT NULL REFERENCES review_flows(parent),
  round INTEGER NOT NULL,
  child TEXT UNIQUE NOT NULL REFERENCES threads(id),
  message TEXT UNIQUE NOT NULL,
  head TEXT NOT NULL,
  checks TEXT NOT NULL,
  verdict TEXT CHECK(verdict IN ('approved','changes_requested')),
  findings TEXT,
  PRIMARY KEY(parent,round),
  UNIQUE(parent,head)
);
CREATE INDEX queued_reviews ON review_flows(phase,updated);
-- A failed or expired lease can never become a verdict. Wake the parent
-- for inspection without queuing a fresh paid turn.
CREATE TRIGGER review_failed AFTER UPDATE OF state ON turns
WHEN NEW.state='failed' AND OLD.state='claimed'
BEGIN
  UPDATE review_flows SET phase='blocked',reason=coalesce(NEW.failure,'Turn interrupted'),updated=unixepoch()*1000
    WHERE request=NEW.message AND phase IN ('implement','review','verify');
  UPDATE threads SET state='active' WHERE state='sleeping' AND id IN (
    SELECT parent FROM review_flows WHERE request=NEW.message AND phase='blocked'
  );
  INSERT OR IGNORE INTO activity(thread_id,cause,event,at)
    SELECT parent,NEW.message,'review.blocked',updated FROM review_flows WHERE request=NEW.message AND phase='blocked';
END;

ALTER TABLE threads ADD COLUMN cloud_checkpoint TEXT;

ALTER TABLE oauth_consent ADD COLUMN workflow_runs INTEGER NOT NULL DEFAULT 0;
-- Clients cannot initiate Mac edits under consent issued before this capability.
CREATE TRIGGER review_revoked AFTER UPDATE OF revoked ON environments WHEN NEW.revoked IS NOT NULL BEGIN
 UPDATE review_flows SET phase='blocked',reason='Environment revoked',updated=unixepoch()*1000
 WHERE phase NOT IN ('approved','blocked','cancelled') AND
 (review_environment=NEW.id OR parent IN (SELECT id FROM threads WHERE environment_id=NEW.id));
 UPDATE turns SET stop_requested=unixepoch()*1000 WHERE state='claimed' AND message IN (SELECT request FROM review_flows WHERE phase='blocked' AND reason='Environment revoked');
 UPDATE threads SET state='active' WHERE state='sleeping' AND id IN (SELECT parent FROM review_flows WHERE phase='blocked' AND reason='Environment revoked');
END;
CREATE TRIGGER review_device_revoked AFTER UPDATE OF revoked ON controllers WHEN NEW.revoked IS NOT NULL BEGIN
 UPDATE review_flows SET phase='blocked',reason='Machine disconnected',updated=unixepoch()*1000
 WHERE phase NOT IN ('approved','blocked','cancelled') AND controller=NEW.id;
 UPDATE turns SET stop_requested=unixepoch()*1000 WHERE state='claimed' AND message IN (SELECT request FROM review_flows WHERE phase='blocked' AND controller=NEW.id);
 UPDATE threads SET state='active' WHERE state='sleeping' AND id IN (SELECT parent FROM review_flows WHERE phase='blocked' AND controller=NEW.id);
END;

ALTER TABLE review_flows ADD COLUMN initiator TEXT;
CREATE VIEW authorized_flows AS
 SELECT f.* FROM review_flows f
 WHERE f.initiator IS NULL OR EXISTS(
   SELECT 1 FROM cli_keys k JOIN user u ON u.id=k.user_id
   WHERE k.user_id='owner' AND coalesce(u.banned,0)=0 AND u.email_verified=1
   AND k.id=json_extract(f.initiator,'$.key') AND k.expires_at>unixepoch('subsec')*1000
   AND EXISTS(SELECT 1 FROM json_each(k.permissions) WHERE value='workflows')
 ) OR EXISTS(
   SELECT 1 FROM oauth_consent c JOIN oauth_client a ON a.client_id=c.client_id
   JOIN session s ON s.user_id=c.user_id JOIN user u ON u.id=c.user_id
   WHERE c.user_id='owner' AND coalesce(u.banned,0)=0 AND u.email_verified=1 AND coalesce(a.disabled,0)=0
   AND c.id=json_extract(f.initiator,'$.consent') AND s.id=json_extract(f.initiator,'$.session')
   AND min(s.expires_at,json_extract(f.initiator,'$.expiry'))>unixepoch('subsec')*1000 AND c.workflow_runs>0
 );
CREATE TRIGGER review_grant_claim BEFORE INSERT ON turns
WHEN EXISTS(SELECT 1 FROM review_flows WHERE request=NEW.message)
 AND NOT EXISTS(SELECT 1 FROM authorized_flows WHERE request=NEW.message AND phase IN ('implement','verify','queued'))
BEGIN SELECT RAISE(IGNORE); END;
