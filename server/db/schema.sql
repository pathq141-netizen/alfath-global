-- Alfath Global database foundation (PostgreSQL)
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE IF NOT EXISTS users (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 username VARCHAR(24) UNIQUE NOT NULL,
 display_name VARCHAR(60) NOT NULL,
 password_hash TEXT NOT NULL,
 email TEXT,
 phone TEXT,
 bio VARCHAR(160) DEFAULT '',
 avatar_url TEXT,
 role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','developer','admin')),
 status TEXT NOT NULL DEFAULT 'active',\n banned_at TIMESTAMPTZ,
 ban_reason TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK (username ~ '^[a-zA-Z0-9_]{3,24}$')
);
CREATE TABLE IF NOT EXISTS groups (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 name VARCHAR(60) NOT NULL,
 description VARCHAR(200) DEFAULT '',
 owner_id UUID NOT NULL REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS group_members (
 group_id UUID REFERENCES groups(id) ON DELETE CASCADE,
 user_id UUID REFERENCES users(id) ON DELETE CASCADE,
 role TEXT NOT NULL DEFAULT 'member',
 joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(group_id,user_id)
);
CREATE TABLE IF NOT EXISTS rooms (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 name VARCHAR(60) NOT NULL,
 password_hash TEXT,
 owner_id UUID NOT NULL REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 closed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS messages (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 conversation_key TEXT NOT NULL,
 sender_id UUID NOT NULL REFERENCES users(id),
 body TEXT,
 attachment_url TEXT,
 attachment_type TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS user_statuses (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK (kind IN ('text','image','video')),
 body TEXT,
 media_url TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '24 hours'
);
CREATE TABLE IF NOT EXISTS status_views (
 status_id UUID REFERENCES user_statuses(id) ON DELETE CASCADE,
 viewer_id UUID REFERENCES users(id) ON DELETE CASCADE,
 viewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(status_id,viewer_id)
);
CREATE TABLE IF NOT EXISTS audit_logs (
 id BIGSERIAL PRIMARY KEY,
 actor_id UUID REFERENCES users(id),
 action TEXT NOT NULL,
 target_user_id UUID REFERENCES users(id),
 metadata JSONB NOT NULL DEFAULT '{}',
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Enforce one created group per account at database level.
CREATE UNIQUE INDEX IF NOT EXISTS one_owned_group_per_user ON groups(owner_id);
-- Active global room/group limits must be enforced transactionally by backend services,
-- not by client-side checks. The initial schema intentionally does not fake that guarantee.
