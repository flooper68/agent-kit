CREATE TABLE attachments(
 id TEXT PRIMARY KEY,mission TEXT NOT NULL REFERENCES missions(id),name TEXT NOT NULL,
 bytes INTEGER NOT NULL,digest TEXT NOT NULL,created INTEGER NOT NULL,
 UNIQUE(mission,digest)
);
CREATE TABLE mission_signals(
 mission TEXT NOT NULL REFERENCES missions(id), event_key TEXT NOT NULL,created INTEGER NOT NULL,
 PRIMARY KEY(mission,event_key)
);
CREATE TABLE business_events(
 event_key TEXT PRIMARY KEY,kind TEXT NOT NULL,received INTEGER NOT NULL, mission TEXT UNIQUE REFERENCES missions(id)
);
CREATE TRIGGER business_signal AFTER INSERT ON mission_signals BEGIN
 INSERT INTO messages(id,thread_id,actor,body,created_at)
 SELECT lower(hex(randomblob(16))),manager,'Owner event','New verification evidence: '||NEW.event_key,NEW.created FROM missions WHERE id=NEW.mission;
END;
