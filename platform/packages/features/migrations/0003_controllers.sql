CREATE TABLE controllers (
 id TEXT PRIMARY KEY, label TEXT NOT NULL, created INTEGER NOT NULL,
 public_key TEXT NOT NULL UNIQUE, seen INTEGER, revoked INTEGER
);
CREATE TABLE request_nonces (
  controller TEXT REFERENCES controllers(id), nonce TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(controller,nonce)
);
CREATE TABLE assignments (
  thread TEXT PRIMARY KEY REFERENCES threads(id), controller TEXT NOT NULL REFERENCES controllers(id)
);
CREATE TABLE turns (
  message TEXT PRIMARY KEY REFERENCES messages(id),
  controller TEXT NOT NULL REFERENCES controllers(id), started INTEGER NOT NULL, finished INTEGER,
  state TEXT NOT NULL CHECK(state IN ('claimed','failed','completed')),
  input_tokens INTEGER, output_tokens INTEGER, cached_tokens INTEGER
);
CREATE UNIQUE INDEX one_claim_per_device ON turns(controller) WHERE state='claimed';
