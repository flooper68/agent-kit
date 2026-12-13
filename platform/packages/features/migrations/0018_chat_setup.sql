-- Only the owner can extend an existing OAuth consent to cloud setup.
CREATE TABLE environment_grants(
  consent TEXT PRIMARY KEY REFERENCES oauth_consent(id) ON DELETE CASCADE
);

-- A test is a receipt, distinct from an approval to use a model.
CREATE TABLE environment_runs(
  id TEXT PRIMARY KEY,
  message TEXT REFERENCES messages(id),
  consent TEXT,
  name TEXT NOT NULL,
  environment TEXT REFERENCES environments(id),
  created INTEGER NOT NULL,
  finished INTEGER,
  failure TEXT,
  receipt TEXT CHECK(receipt IS NULL OR json_valid(receipt)),
  CHECK((message IS NULL) != (consent IS NULL))
);
CREATE INDEX setup_message ON environment_runs(message,created);
CREATE INDEX setup_client ON environment_runs(consent,created);
