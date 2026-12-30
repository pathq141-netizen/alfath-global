-- Group controls: owner/admin can close and reopen a group.
-- Apply once in the KiosPanel PostgreSQL SQL Editor after migration 003.
BEGIN;

ALTER TABLE groups
  ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS closed_by UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS groups_closed_idx
  ON groups(closed_at)
  WHERE deleted_at IS NULL AND closed_at IS NOT NULL;

COMMIT;
