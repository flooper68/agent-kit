ALTER TABLE turns ADD COLUMN heartbeat INTEGER;
ALTER TABLE turns ADD COLUMN sequence INTEGER NOT NULL DEFAULT 0;
ALTER TABLE turns ADD COLUMN partial TEXT;
ALTER TABLE turns ADD COLUMN stop_requested INTEGER;
CREATE INDEX turns_active ON turns(state,heartbeat);
CREATE UNIQUE INDEX one_native_turn ON turns(message,controller);
