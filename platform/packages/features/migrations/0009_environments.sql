CREATE TABLE environments (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL,
  target TEXT NOT NULL, profile TEXT NOT NULL, isolation TEXT NOT NULL, ingress TEXT NOT NULL,
  egress TEXT NOT NULL, connectors TEXT NOT NULL, created INTEGER NOT NULL, revoked INTEGER,
  UNIQUE(name,revision)
);
ALTER TABLE threads ADD COLUMN environment_id TEXT REFERENCES environments(id);
CREATE TABLE request_log (
  id TEXT PRIMARY KEY, cause TEXT NOT NULL, environment TEXT NOT NULL REFERENCES environments(id),
  tool TEXT NOT NULL, target TEXT NOT NULL, started INTEGER NOT NULL, finished INTEGER, outcome TEXT NOT NULL
);
CREATE INDEX request_cause ON request_log(cause);
CREATE TRIGGER require_active_environment BEFORE INSERT ON turns
WHEN EXISTS(SELECT 1 FROM messages m JOIN threads t ON t.id=m.thread_id JOIN environments e ON e.id=t.environment_id WHERE m.id=NEW.message AND e.revoked IS NOT NULL)
BEGIN SELECT RAISE(IGNORE); END;
