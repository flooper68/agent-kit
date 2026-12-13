CREATE TABLE missions (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, brief TEXT NOT NULL,
 manager TEXT NOT NULL REFERENCES threads(id), worker TEXT NOT NULL REFERENCES threads(id),
 reviewer TEXT NOT NULL REFERENCES threads(id), stage TEXT NOT NULL, current_message TEXT NOT NULL UNIQUE,
 round INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL, updated INTEGER NOT NULL
);
CREATE TABLE handoffs(
 message TEXT PRIMARY KEY, mission TEXT NOT NULL REFERENCES missions(id), stage TEXT NOT NULL,
 destination TEXT NOT NULL REFERENCES threads(id), body TEXT NOT NULL, created INTEGER NOT NULL,
 result TEXT, finished INTEGER
);
CREATE INDEX handoffs_mission ON handoffs(mission,created);

CREATE TRIGGER handoff_message AFTER INSERT ON handoffs BEGIN
 INSERT INTO messages(id,thread_id,actor,body,created_at)
 SELECT NEW.message,NEW.destination,'Workflow · '||NEW.stage,NEW.body,NEW.created;
 INSERT INTO activity(thread_id,cause,event,at) VALUES (NEW.destination,NEW.message,'workflow.'||NEW.stage,NEW.created);
END;

-- Each accepted result consumes exactly one current assignment. Late or
-- duplicate messages cannot advance a different round.
CREATE TRIGGER advance_mission AFTER INSERT ON messages
WHEN NEW.reply_to IS NOT NULL AND EXISTS (SELECT 1 FROM missions WHERE current_message=NEW.reply_to AND stage IN ('discovery','work','review'))
BEGIN
 UPDATE handoffs SET result=NEW.body,finished=NEW.created_at WHERE message=NEW.reply_to;
 UPDATE threads SET state='sleeping' WHERE id=NEW.thread_id AND id IN (
    SELECT worker FROM missions WHERE current_message=NEW.reply_to AND stage='work'
 ) AND state='active';
 UPDATE missions SET
  stage=CASE
    WHEN stage='discovery' THEN 'work'
    WHEN stage='work' THEN 'review'
    WHEN stage='review' AND substr(upper(trim(NEW.body)),1,8)='APPROVE:' THEN 'owner'
    WHEN stage='review' AND substr(upper(trim(NEW.body)),1,8)='CHANGES:' AND round<3 THEN 'work'
    ELSE 'blocked' END,
  round=round+CASE WHEN stage='review' AND substr(upper(trim(NEW.body)),1,8)='CHANGES:' AND round<3 THEN 1 ELSE 0 END,
  updated=NEW.created_at, current_message=lower(hex(randomblob(16)))
 WHERE current_message=NEW.reply_to;
 INSERT INTO handoffs(message,mission,stage,destination,body,created)
 SELECT current_message,id,stage,CASE WHEN stage='work' THEN worker ELSE reviewer END,
   substr(CASE WHEN stage='work' THEN 'Work on the approved task. Include evidence in the result.'
   ELSE 'Review the submitted result. Start with APPROVE: or CHANGES: followed by the reason.' END
   ||char(10)||'Task: '||brief||char(10)||'Previous result: '||NEW.body,1,8000),updated
 FROM missions WHERE id=(SELECT mission FROM handoffs WHERE message=NEW.reply_to) AND stage IN ('work','review');
 INSERT INTO activity(thread_id,cause,event,at)
 SELECT manager,NEW.reply_to,'workflow.'||stage,updated FROM missions
 WHERE id=(SELECT mission FROM handoffs WHERE message=NEW.reply_to);
END;
