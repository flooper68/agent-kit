CREATE TABLE rules (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, thread TEXT NOT NULL REFERENCES threads(id),
 source TEXT NOT NULL CHECK(source IN ('schedule','incident','pipeline','github')),
 cadence INTEGER NOT NULL, instruction TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
 created INTEGER NOT NULL, cursor INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE deliveries (
 id TEXT PRIMARY KEY, rule TEXT NOT NULL REFERENCES rules(id), event_key TEXT NOT NULL,
 origin TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(rule,event_key)
);
CREATE TRIGGER deliver_to_thread AFTER INSERT ON deliveries BEGIN
  INSERT INTO messages(id,thread_id,actor,body,created_at)
  SELECT NEW.id,thread,'Trigger · '||NEW.origin,instruction||char(10)||'Event '||NEW.event_key,NEW.created
  FROM rules WHERE id=NEW.rule;
END;
