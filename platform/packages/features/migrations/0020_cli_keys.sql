-- Store only the digest of each randomly generated Agent Kit API key.
CREATE TABLE cli_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  digest TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at > created_at),
  UNIQUE(user_id,name)
);
CREATE TRIGGER cli_key_issue AFTER INSERT ON cli_keys BEGIN
  INSERT INTO audit_log(at,actor,action,resource) VALUES(NEW.created_at,NEW.user_id,'cli.issued',NEW.id);
END;
CREATE TRIGGER cli_key_revoke AFTER DELETE ON cli_keys BEGIN
  INSERT INTO audit_log(at,actor,action,resource) VALUES(unixepoch()*1000,OLD.user_id,'cli.revoked',OLD.id);
END;
