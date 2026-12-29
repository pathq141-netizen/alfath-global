-- Alfath Global compatibility hardening (safe, additive migration).
-- Back up the database before applying. Run after 001-beranda-chat-media.sql.
BEGIN;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';

-- Preserve existing status values; normalize only the legacy inactive marker if present.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'status'
  ) THEN
    UPDATE users SET status = 'active' WHERE status IS NULL OR status = '';
  END IF;
END $$;

-- Existing voice rows must use the canonical database message type "audio".
-- Rebuild the named check constraint only after normalizing the known legacy value.
DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  UPDATE messages SET message_type = 'audio' WHERE message_type = 'voice';

  SELECT c.conname INTO constraint_name
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = current_schema()
    AND t.relname = 'messages'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%message_type%';

  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE messages DROP CONSTRAINT %I', constraint_name);
  END IF;

  ALTER TABLE messages
    ADD CONSTRAINT messages_message_type_check
    CHECK (message_type IN ('text', 'image', 'video', 'audio', 'file', 'system'));
END $$;

CREATE INDEX IF NOT EXISTS messages_conversation_created_idx
  ON messages (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sessions_active_token_idx
  ON sessions (token_hash, expires_at)
  WHERE revoked_at IS NULL;

COMMIT;
