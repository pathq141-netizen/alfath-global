-- Alfath Global: persistent groups, shared conversations and message quota.
-- Run after 001 and 002. Back up the PostgreSQL database first.

BEGIN;

-- Group lifecycle and persistent quota state.
ALTER TABLE groups
  ADD COLUMN IF NOT EXISTS avatar_url TEXT,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS message_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cooldown_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS conversation_id UUID;

-- groups_owner_id_key already enforces one group per owner.

-- Give every existing group its own group conversation.
UPDATE groups
SET conversation_id = gen_random_uuid()
WHERE conversation_id IS NULL;

INSERT INTO conversations (id, kind)
SELECT conversation_id, 'group'
FROM groups
WHERE conversation_id IS NOT NULL
ON CONFLICT (id) DO NOTHING;

ALTER TABLE groups
  ALTER COLUMN conversation_id SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'groups_conversation_id_fkey'
      AND conrelid = 'groups'::regclass
  ) THEN
    ALTER TABLE groups
      ADD CONSTRAINT groups_conversation_id_fkey
      FOREIGN KEY (conversation_id)
      REFERENCES conversations(id)
      ON DELETE CASCADE;
  END IF;
END $$;

-- groups_conversation_id_key already enforces unique conversations.

-- Ensure every existing owner is also a group member.
INSERT INTO group_members (group_id, user_id, member_role)
SELECT id, owner_id, 'owner'
FROM groups
ON CONFLICT (group_id, user_id)
DO UPDATE SET member_role = 'owner';

-- Mirror existing group members into the shared conversation membership.
INSERT INTO conversation_members
  (conversation_id, user_id, member_role)
SELECT
  g.conversation_id,
  gm.user_id,
  CASE
    WHEN gm.user_id = g.owner_id THEN 'owner'
    WHEN gm.member_role = 'admin' THEN 'admin'
    ELSE 'member'
  END
FROM groups g
JOIN group_members gm ON gm.group_id = g.id
ON CONFLICT (conversation_id, user_id)
DO UPDATE SET member_role = EXCLUDED.member_role;

-- Quota is bounded at 100 accepted messages.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'groups_message_count_check'
      AND conrelid = 'groups'::regclass
  ) THEN
    ALTER TABLE groups
      ADD CONSTRAINT groups_message_count_check
      CHECK (message_count BETWEEN 0 AND 100);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS groups_active_created_idx
  ON groups(created_at)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS group_members_user_idx
  ON group_members(user_id);

-- Durable queue: media cleanup can be retried on a later request.
CREATE TABLE IF NOT EXISTS group_media_cleanup (
  id BIGSERIAL PRIMARY KEY,
  group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  attachment_url TEXT NOT NULL,
  queued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (group_id, attachment_url)
);

COMMIT;
