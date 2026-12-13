-- Turn ownership and recovery stay separate from the lifecycle of the thread.
CREATE TRIGGER closed_turns BEFORE UPDATE OF state ON threads
WHEN NEW.state!='active' AND EXISTS (SELECT 1 FROM turns u JOIN messages m ON m.id=u.message WHERE m.thread_id=NEW.id AND u.state='claimed')
BEGIN SELECT RAISE(ABORT,'Active turn'); END;
