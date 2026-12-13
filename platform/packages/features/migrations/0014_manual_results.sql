DROP TRIGGER no_reply_after_failure;
CREATE TRIGGER no_reply_after_failure BEFORE INSERT ON messages
WHEN NEW.reply_to IS NOT NULL AND NOT EXISTS (SELECT 1 FROM turns WHERE message=NEW.reply_to AND state='completed')
 AND NOT EXISTS (SELECT 1 FROM handoffs h JOIN threads t ON t.id=h.destination WHERE h.message=NEW.reply_to AND h.destination=NEW.thread_id AND t.harness='Manual' AND NEW.actor='Owner')
BEGIN SELECT RAISE(ABORT,'Turn closed'); END;
