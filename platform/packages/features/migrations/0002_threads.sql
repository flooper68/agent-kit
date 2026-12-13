CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES threads(id),
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
  role TEXT NOT NULL,
  harness TEXT NOT NULL,
  target TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('active','sleeping','archived')),
  depth INTEGER NOT NULL CHECK(depth BETWEEN 0 AND 3),
  budget INTEGER NOT NULL CHECK(budget BETWEEN 1 AND 1000000),
  created_at INTEGER NOT NULL
);
CREATE INDEX threads_parent ON threads(parent_id);
CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id),
  sender_id TEXT REFERENCES threads(id),
  actor TEXT NOT NULL,
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 8000),
  created_at INTEGER NOT NULL,
  received_at INTEGER,
  reply_to TEXT REFERENCES messages(id),
  UNIQUE(reply_to)
);
CREATE INDEX inbox ON messages(thread_id,created_at);
CREATE TABLE activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT NOT NULL REFERENCES threads(id),
  cause TEXT NOT NULL,
  event TEXT NOT NULL,
  at INTEGER NOT NULL,
  UNIQUE(thread_id,cause,event)
);
CREATE INDEX activity_thread ON activity(thread_id,id);
CREATE TRIGGER message_accepted AFTER INSERT ON messages BEGIN
  INSERT INTO activity(thread_id,cause,event,at) VALUES (NEW.thread_id,NEW.id,'message.saved',NEW.created_at);
  INSERT INTO activity(thread_id,cause,event,at)
    SELECT id,NEW.id,'thread.woken',NEW.created_at FROM threads WHERE id=NEW.thread_id AND state='sleeping';
  UPDATE threads SET state='active' WHERE id=NEW.thread_id AND state='sleeping';
END;
CREATE TRIGGER message_acked AFTER UPDATE OF received_at ON messages WHEN OLD.received_at IS NULL AND NEW.received_at IS NOT NULL BEGIN
  INSERT INTO activity(thread_id,cause,event,at) VALUES (NEW.thread_id,NEW.id,'message.acknowledged',NEW.received_at);
END;
