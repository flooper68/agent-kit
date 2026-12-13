-- Metadata only. Values stay in the private compute Worker's Cloudflare bindings.
CREATE TABLE user_credentials (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider IN ('claude','github')),
  alias TEXT NOT NULL,
  slot TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE(user_id,provider,alias),
  UNIQUE(user_id,provider,slot)
);
CREATE INDEX credential_expiry ON user_credentials(user_id,expires_at);
ALTER TABLE threads ADD COLUMN credential_user TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE threads ADD COLUMN account TEXT;
-- Retain the identity across rotations. Deleting and relinking the alias cannot revive a thread.
ALTER TABLE threads ADD COLUMN account_id TEXT;
ALTER TABLE threads ADD COLUMN github_account_id TEXT;
ALTER TABLE turns ADD COLUMN credential_revision TEXT;
CREATE TRIGGER credential_link AFTER INSERT ON user_credentials BEGIN
 INSERT INTO audit_log(at,actor,action,resource) VALUES(NEW.updated_at,NEW.user_id,'credential.linked',NEW.provider||'/'||NEW.alias);
END;
CREATE TRIGGER credential_change AFTER UPDATE ON user_credentials BEGIN
 INSERT INTO audit_log(at,actor,action,resource) VALUES(NEW.updated_at,NEW.user_id,CASE WHEN OLD.slot=NEW.slot THEN 'credential.expiry' ELSE 'credential.rotated' END,NEW.provider||'/'||NEW.alias);
END;
CREATE TRIGGER credential_remove AFTER DELETE ON user_credentials BEGIN
 INSERT INTO audit_log(at,actor,action,resource) VALUES(unixepoch()*1000,OLD.user_id,'credential.removed',OLD.provider||'/'||OLD.alias);
END;
