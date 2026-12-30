# Alfath Global

React + Vite frontend and Express + Socket.IO + PostgreSQL backend.

## Repository layout
- `client/` — React/Vite frontend; deploy this directory to Vercel.
- `server/` — Express/Socket.IO backend; deploy this service to KiosPanel.
- `server/db/schema.sql` — fresh-install reference schema. Do not run it over an existing production database.
- `server/db/migrations/` — additive migrations for an existing PostgreSQL database.

## Existing database migration
1. Take a verified PostgreSQL backup.
2. Confirm the KiosPanel `DATABASE_URL` points to the intended database.
3. Apply `server/db/migrations/001-beranda-chat-media.sql`.
4. Apply `server/db/migrations/002-message-type-and-user-status.sql`.
5. Check `/health` after deploying the backend.

Migration 002 adds the `users.status` field expected by the API and normalizes legacy `messages.message_type='voice'` values to `audio`. It enforces the allowed types `text`, `image`, `video`, `audio`, `file`, and `system`. If the database contains other legacy message-type values, the migration will fail and roll back; inspect those rows rather than deleting or silently remapping them.

Do not run `schema.sql` against an existing production database: it is a fresh-install reference and is not a migration.


## Group controls and global quota
- Apply `server/db/migrations/003-groups-realtime-quota.sql` once for group chat tables and quota support.
- Apply `server/db/migrations/004-group-controls.sql` once before deploying the backend build that supports closing/reopening groups.
- `MAX_ACTIVE_GROUPS=10` controls the active-group limit across the entire application. Raise it to `20` later in the KiosPanel environment; the backend reads this value on startup.
- Deleting a group is a permanent owner-only operation. It removes the group, conversation, membership, message rows, and application-owned uploaded media; the global slot is released transactionally with group creation.

## KiosPanel backend
- Root directory: repository root (workspace root).
- Install: `npm install`
- Start command: `npm start` (workspace script starts `server/src/index.js`).
- Required environment:
  - `DATABASE_URL` — KiosPanel PostgreSQL connection string.
  - `JWT_SECRET` — long random secret; the current token implementation uses random opaque tokens stored as SHA-256 hashes, so this variable is reserved for compatible future use and is not currently read.
  - `CLIENT_ORIGIN=https://alfath-global.vercel.app`
  - `PUBLIC_API_URL=https://alfath-global.kiospanel.my.id`
  - `UPLOAD_DIR` — writable persistent volume path.
  - `PORT` — supplied by the platform when available.
  - `MAX_UPLOAD_BYTES=104857600` — 100 MiB.
  - `MAX_ACTIVE_GROUPS=10` — maximum active groups globally (optional; defaults to 10).
- Ensure the selected Node.js version supports the dependencies (Node 18.18+ recommended).
- Verify `https://alfath-global.kiospanel.my.id/health` returns HTTP 200 and `database: connected`.

## Vercel frontend
- Root directory: `client`
- Build command: `npm run build`
- Output directory: `dist`
- Environment: `VITE_API_URL=https://alfath-global.kiospanel.my.id`
- Redeploy after changing environment variables.

## Media storage warning
Uploaded files are written to `UPLOAD_DIR` and the database stores absolute URLs based on `PUBLIC_API_URL`. A container-local directory may be ephemeral and can lose uploads during restart/redeploy. Configure `UPLOAD_DIR` to a KiosPanel persistent volume and verify persistence by uploading a test file, restarting/redeploying, then fetching that exact URL. Persistence cannot be guaranteed from source code alone.

## WebRTC
Signaling uses Socket.IO. STUN is configured by the client; networks with restrictive NAT/firewalls may require a TURN service. Configure `VITE_TURN_URL`, `VITE_TURN_USERNAME`, and `VITE_TURN_CREDENTIAL` in Vercel only when a TURN service is available. Signaling success does not prove media connectivity across all networks.

## Local development
Copy `.env.example` values into appropriate backend/frontend environment files (do not commit secrets), then run:
```sh
npm install
npm run dev
```

## Security notes
Use HTTPS in production. Restrict CORS to the exact frontend origin(s). Never commit `.env`, database credentials, tokens, or TURN credentials. Keep PostgreSQL backups before migrations.
