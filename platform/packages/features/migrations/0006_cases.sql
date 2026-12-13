CREATE TABLE cases (
  id TEXT PRIMARY KEY REFERENCES messages(id),
  scenario TEXT NOT NULL,
  thread TEXT NOT NULL REFERENCES threads(id),
  created INTEGER NOT NULL
);
CREATE INDEX cases_thread ON cases(thread);
