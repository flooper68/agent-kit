-- Provider accounts belong to the owner. Existing GitHub links need an explicit revision.
-- A copy gets a new revision ID, so a matching alias/name cannot inherit access.
CREATE TABLE environment_credentials (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
 provider TEXT NOT NULL CHECK(provider IN ('claude','github')),
 alias TEXT NOT NULL,
 slot TEXT NOT NULL,
 expires_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 version INTEGER NOT NULL DEFAULT 1,
 environment TEXT REFERENCES environments(id) CHECK(environment IS NULL OR provider='github'),
 UNIQUE(user_id,environment,provider,alias),
 UNIQUE(user_id,provider,slot)
);
INSERT INTO environment_credentials(id,user_id,provider,alias,slot,expires_at,updated_at,version)
 SELECT id,user_id,provider,alias,slot,expires_at,updated_at,version FROM user_credentials;
DROP TABLE user_credentials;
ALTER TABLE environment_credentials RENAME TO user_credentials;
CREATE UNIQUE INDEX provider_account ON user_credentials(user_id,alias) WHERE provider='claude';
-- Preserve the chosen account on old threads without reading an environment profile in future.
UPDATE threads SET account=(SELECT profile FROM environments WHERE id=threads.environment_id)
WHERE target='Cloud sandbox' AND account IS NULL AND environment_id IS NOT NULL;
CREATE INDEX credential_expiry ON user_credentials(user_id,expires_at);
CREATE TRIGGER credential_link AFTER INSERT ON user_credentials BEGIN
 INSERT INTO audit_log(at,actor,action,resource) VALUES(NEW.updated_at,NEW.user_id,'credential.linked',coalesce(NEW.environment,NEW.provider)||'/'||NEW.provider||'/'||NEW.alias);
END;
CREATE TRIGGER credential_change AFTER UPDATE ON user_credentials BEGIN
 INSERT INTO audit_log(at,actor,action,resource) VALUES(NEW.updated_at,NEW.user_id,CASE WHEN OLD.environment IS NULL AND NEW.environment IS NOT NULL THEN 'credential.assigned' WHEN OLD.slot=NEW.slot THEN 'credential.expiry' ELSE 'credential.rotated' END,coalesce(NEW.environment,NEW.provider)||'/'||NEW.provider||'/'||NEW.alias);
END;
CREATE TRIGGER credential_remove AFTER DELETE ON user_credentials BEGIN
 INSERT INTO audit_log(at,actor,action,resource) VALUES(unixepoch()*1000,OLD.user_id,'credential.removed',coalesce(OLD.environment,OLD.provider)||'/'||OLD.provider||'/'||OLD.alias);
END;

-- Remember binding ownership even after rotation/removal. A binding cannot be
-- reassigned to a different revision by unlinking and relinking the same slot.
CREATE TABLE binding_scopes (
 user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
 slot TEXT NOT NULL,
 environment TEXT NOT NULL,
 PRIMARY KEY(user_id,slot)
);
CREATE TRIGGER scope_insert AFTER INSERT ON user_credentials WHEN NEW.environment IS NOT NULL BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM binding_scopes WHERE user_id=NEW.user_id AND slot=NEW.slot AND environment!=NEW.environment)
 THEN RAISE(ABORT,'Binding belongs to another environment') END;
 INSERT INTO binding_scopes(user_id,slot,environment) VALUES(NEW.user_id,NEW.slot,NEW.environment) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER scope_update AFTER UPDATE ON user_credentials WHEN NEW.environment IS NOT NULL BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM binding_scopes WHERE user_id=NEW.user_id AND slot=NEW.slot AND environment!=NEW.environment)
 THEN RAISE(ABORT,'Binding belongs to another environment') END;
 INSERT INTO binding_scopes(user_id,slot,environment) VALUES(NEW.user_id,NEW.slot,NEW.environment) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER keep_credential_scope BEFORE UPDATE OF environment ON user_credentials
WHEN OLD.environment IS NOT NULL AND NEW.environment IS NOT OLD.environment
BEGIN SELECT RAISE(ABORT,'Cannot move credential'); END;

-- Pre-existing grants retain their management permissions but cannot spend.
ALTER TABLE cli_keys ADD COLUMN permissions TEXT NOT NULL DEFAULT '["read","threads","setup","credentials"]' CHECK(json_valid(permissions));
ALTER TABLE oauth_consent ADD COLUMN owner_runs INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN cloud_error TEXT;
ALTER TABLE turns ADD COLUMN run_grant TEXT;
