-- Ancestor totals count each completed turn once per containing thread.
CREATE VIEW thread_costs AS
  WITH RECURSIVE tree(root,child) AS (
    SELECT id,id FROM threads
    UNION ALL SELECT tree.root,t.id FROM tree JOIN threads t ON t.parent_id=tree.child
  )
  SELECT tree.root AS id,coalesce(sum(u.input_tokens+u.output_tokens),0) AS spent
  FROM tree LEFT JOIN messages m ON m.thread_id=tree.child LEFT JOIN turns u ON u.message=m.id
  GROUP BY tree.root;

CREATE TRIGGER reserve_turn BEFORE INSERT ON turns
WHEN EXISTS (
  WITH RECURSIVE ancestors(id) AS (
    SELECT thread_id FROM messages WHERE id=NEW.message
    UNION ALL SELECT t.parent_id FROM threads t JOIN ancestors a ON t.id=a.id WHERE t.parent_id IS NOT NULL
  )
  SELECT 1 FROM ancestors a JOIN threads t ON t.id=a.id JOIN thread_costs c ON c.id=t.id
  WHERE c.spent>=t.budget OR t.state='archived'
)
BEGIN SELECT RAISE(IGNORE); END;

CREATE TRIGGER no_reply_after_failure BEFORE INSERT ON messages
WHEN NEW.reply_to IS NOT NULL AND NOT EXISTS (SELECT 1 FROM turns WHERE message=NEW.reply_to AND state='completed')
BEGIN SELECT RAISE(ABORT,'Turn closed'); END;
