CREATE TABLE roles(
 id TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL,
 instructions TEXT NOT NULL, harness TEXT NOT NULL, environment TEXT REFERENCES environments(id),
 budget INTEGER NOT NULL, children TEXT NOT NULL, created INTEGER NOT NULL, published INTEGER, retired INTEGER,
 UNIQUE(name,revision)
);
ALTER TABLE threads ADD COLUMN role_id TEXT REFERENCES roles(id);
CREATE TABLE decisions(
 id TEXT PRIMARY KEY, source TEXT NOT NULL REFERENCES threads(id), role TEXT NOT NULL REFERENCES roles(id),
 title TEXT NOT NULL, task TEXT NOT NULL, requested INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
 decided INTEGER, child TEXT UNIQUE, request TEXT UNIQUE
);
CREATE INDEX decisions_pending ON decisions(state,requested);
CREATE TRIGGER delegate_on_approval AFTER UPDATE OF state ON decisions
WHEN OLD.state='pending' AND NEW.state='approved'
BEGIN
  INSERT INTO threads(id,parent_id,title,role,role_id,harness,target,state,depth,budget,created_at,environment_id)
    SELECT NEW.child,p.id,NEW.title,r.name,r.id,r.harness,coalesce(e.target,'Mac controller'),'active',p.depth+1,min(r.budget,p.budget),NEW.decided,r.environment
    FROM threads p JOIN roles r ON r.id=NEW.role LEFT JOIN environments e ON e.id=r.environment
    WHERE p.id=NEW.source AND p.state!='archived' AND p.depth<3 AND r.retired IS NULL AND r.published IS NOT NULL AND e.revoked IS NULL;
  INSERT INTO messages(id,thread_id,sender_id,actor,body,created_at) VALUES (NEW.id,NEW.child,NEW.source,'Delegation',NEW.task,NEW.decided);
  INSERT INTO activity(thread_id,cause,event,at) VALUES (NEW.source,NEW.id,'child.approved',NEW.decided);
END;
CREATE TRIGGER report_to_parent AFTER INSERT ON messages
WHEN NEW.reply_to IS NOT NULL AND EXISTS (SELECT 1 FROM threads WHERE id=NEW.thread_id AND role_id IS NOT NULL AND parent_id IS NOT NULL)
BEGIN
  INSERT INTO messages(id,thread_id,sender_id,actor,body,created_at)
  SELECT lower(hex(randomblob(16))),p.id,t.id,t.role,NEW.body,NEW.created_at FROM threads t JOIN threads p ON t.parent_id=p.id
  WHERE t.id=NEW.thread_id AND p.state!='archived';
END;
