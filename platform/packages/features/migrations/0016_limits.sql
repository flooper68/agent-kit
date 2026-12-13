ALTER TABLE turns ADD COLUMN model TEXT;
ALTER TABLE turns ADD COLUMN estimated_micros INTEGER;
ALTER TABLE turns ADD COLUMN failure TEXT;
CREATE TABLE limits(id INTEGER PRIMARY KEY CHECK(id=1),daily INTEGER,concurrency INTEGER NOT NULL,updated INTEGER NOT NULL);
INSERT INTO limits VALUES(1,NULL,4,0);
CREATE TABLE limit_history(id INTEGER PRIMARY KEY, daily INTEGER,concurrency INTEGER NOT NULL,changed INTEGER NOT NULL);
CREATE TRIGGER record_limits AFTER UPDATE ON limits BEGIN
 INSERT INTO limit_history(daily,concurrency,changed) VALUES(NEW.daily,NEW.concurrency,NEW.updated);
END;
CREATE INDEX turns_state_started ON turns(state,started);
CREATE TRIGGER enforce_limits BEFORE INSERT ON turns
WHEN NEW.state='claimed' AND (
 (SELECT count(*) FROM turns WHERE state='claimed') >= (SELECT concurrency FROM limits WHERE id=1) OR
 (SELECT coalesce(sum(input_tokens+output_tokens),0) FROM turns WHERE finished>=NEW.started-NEW.started%86400000) >= (SELECT daily FROM limits WHERE id=1)
 OR EXISTS (SELECT 1 FROM messages m JOIN threads t ON t.id=m.thread_id JOIN roles r ON t.role_id=r.id WHERE m.id=NEW.message AND r.retired IS NOT NULL)
)
BEGIN SELECT RAISE(IGNORE); END;
CREATE INDEX activity_cause ON activity(cause);
CREATE TABLE audit_log(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL,actor TEXT NOT NULL,action TEXT NOT NULL,resource TEXT NOT NULL);
CREATE TRIGGER audit_role AFTER UPDATE ON roles BEGIN
 INSERT INTO audit_log(at,actor,action,resource) VALUES(coalesce(NEW.retired,NEW.published),'owner',CASE WHEN NEW.retired IS NULL THEN 'role.published' ELSE 'role.retired' END,NEW.id);
END;
CREATE TRIGGER audit_decision AFTER UPDATE ON decisions BEGIN
 INSERT INTO audit_log(at,actor,action,resource) VALUES(NEW.decided,'owner','proposal.'||NEW.state,NEW.id);
END;
CREATE TRIGGER audit_environment AFTER INSERT ON environments BEGIN
 INSERT INTO audit_log(at,actor,action,resource) VALUES(NEW.created,'owner','environment.published',NEW.id);
END;
CREATE TRIGGER audit_env_revoke AFTER UPDATE OF revoked ON environments BEGIN
 INSERT INTO audit_log(at,actor,action,resource) VALUES(NEW.revoked,'owner','environment.revoked',NEW.id);
END;
CREATE TRIGGER audit_machine AFTER INSERT ON controllers BEGIN
 INSERT INTO audit_log(at,actor,action,resource) VALUES(NEW.created,'owner','controller.paired',NEW.id);
END;
CREATE TRIGGER audit_revoke AFTER UPDATE OF revoked ON controllers BEGIN
 INSERT INTO audit_log(at,actor,action,resource) VALUES(NEW.revoked,'owner','controller.revoked',NEW.id);
END;
CREATE TRIGGER audit_limit AFTER UPDATE ON limits BEGIN
 INSERT INTO audit_log(at,actor,action,resource) VALUES(NEW.updated,'owner','limits.updated','workspace');
END;
CREATE TRIGGER audit_assignment AFTER INSERT ON assignments BEGIN
 INSERT INTO audit_log(at,actor,action,resource) VALUES(unixepoch()*1000,'owner','controller.assigned',NEW.thread);
END;
