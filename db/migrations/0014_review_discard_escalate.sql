-- A reviewer can also discard a draft or hand the message to a person. Both are recorded like every other decision (append-only, no text attached).
-- The constraint is replaced rather than extended: existing rows already satisfy the wider list, so the check passes without rewriting the table.
ALTER TABLE review_actions DROP CONSTRAINT review_actions_action_check;
ALTER TABLE review_actions ADD CONSTRAINT review_actions_action_check CHECK (action IN ('approved','edited','regenerated','discarded','escalated'));
