
require('dotenv').config({
  path: require('path').resolve(__dirname, '../.env')
});

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { Pool } = require('pg');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');

const app = express();
const httpServer = http.createServer(app);

app.set('trust proxy', 1);
app.use(helmet());

const allowedOrigins = new Set(
  (process.env.CLIENT_ORIGIN || 'https://alfath-global.vercel.app')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
);
if (process.env.NODE_ENV !== 'production') {
  allowedOrigins.add('http://localhost:5173');
  allowedOrigins.add('http://127.0.0.1:5173');
}
const corsOptions = {
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) return callback(null, true);
    return callback(new Error('Origin tidak diizinkan oleh kebijakan CORS.'));
  },
  methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization']
};
app.use(cors(corsOptions));

app.use(express.json({ limit: '100kb' }));
const uploadDir = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '../uploads'));
const MAX_ACTIVE_GROUPS = Math.max(1, Number.parseInt(process.env.MAX_ACTIVE_GROUPS || '10', 10) || 10);
fs.mkdirSync(uploadDir, { recursive: true });
// Legacy media URLs may contain pipe-delimited metadata after the real filename
// (for example: photo.png|image/png|2026-12-29). Filenames created by the
// current uploader never contain '|', so normalize those old requests before
// Express static resolves them.
app.use('/uploads', (req, res, next) => {
  // Izinkan website Vercel memuat media dari domain API KiosPanel.
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

  const queryIndex = req.url.indexOf('?');
  const pathname = queryIndex === -1 ? req.url : req.url.slice(0, queryIndex);
  const query = queryIndex === -1 ? '' : req.url.slice(queryIndex);
  const cleanPath = pathname.split('|', 1)[0];
  if (cleanPath && cleanPath !== pathname) req.url = `${cleanPath}${query}`;
  next();
});
app.use('/uploads', express.static(uploadDir, { fallthrough: false, maxAge: '1d' }));
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: Number(process.env.MAX_UPLOAD_BYTES || 100 * 1024 * 1024), files: 1 },
  fileFilter: (req, file, cb) => {
    const baseMime = String(file.mimetype || '').split(';')[0].toLowerCase();
    const allowed = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime)|audio\/(webm|ogg|mpeg|mp4|wav))$/i;
    cb(allowed.test(baseMime) ? null : new Error('Format file tidak didukung.'), allowed.test(baseMime));
  }
});


// UPLOAD AVATAR GRUP: gambar maksimal 5 MB.
const groupAvatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const mime = String(file.mimetype || '').split(';')[0].toLowerCase();
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    cb(allowed.includes(mime) ? null : new Error('Foto grup harus JPEG, PNG, WebP, atau GIF.'), allowed.includes(mime));
  }
});

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: false,
  connectionTimeoutMillis: 10000
});

// FOTO GRUP: disimpan di PostgreSQL agar tidak bergantung pada folder uploads.
pool.query(
  `CREATE TABLE IF NOT EXISTS group_avatars (
     group_id UUID PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
     filename TEXT NOT NULL UNIQUE,
     mime_type TEXT NOT NULL,
     data BYTEA NOT NULL
   )`
).catch(error => console.error('Gagal menyiapkan tabel group_avatars:', error.message));

app.get('/group-avatars/:filename', async (req, res, next) => {
  try {
    const result = await pool.query(
      'SELECT mime_type, data FROM group_avatars WHERE filename = $1',
      [req.params.filename]
    );
    if (!result.rows.length) {
      return res.status(404).json({ error: 'Foto grup tidak ditemukan.' });
    }
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.type(result.rows[0].mime_type).send(result.rows[0].data);
  } catch (error) {
    next(error);
  }
});

// RATE LIMITERS

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({
      code: 'AUTH_RATE_LIMITED',
      error: 'Terlalu banyak percobaan login dari jaringan ini. Tunggu 15 menit sebelum mencoba lagi.'
    });
  }
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({
      code: 'AUTH_RATE_LIMITED',
      error: 'Batas pendaftaran dari jaringan ini sudah tercapai. Coba lagi setelah beberapa saat.'
    });
  }
});

const userSearchLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false
});

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false
});

// HELPERS

function createToken() {
  return crypto.randomBytes(32).toString('hex');
}

function hashToken(token) {
  return crypto.createHash('sha256')
    .update(token)
    .digest('hex');
}

function validUsername(username) {
  return /^[a-zA-Z0-9_]{3,24}$/.test(username);
}

function validUUID(value) {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function matchesMediaSignature(buffer, mime) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return false;
  const starts = (...bytes) => bytes.every((value, index) => buffer[index] === value);
  if (mime === 'image/jpeg') return starts(0xff, 0xd8, 0xff);
  if (mime === 'image/png') return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  if (mime === 'image/gif') return buffer.subarray(0, 6).toString('ascii').match(/^GIF8[79]a$/) !== null;
  if (mime === 'image/webp') return buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
  if (mime === 'video/mp4' || mime === 'audio/mp4' || mime === 'video/quicktime') return buffer.subarray(4, 8).toString('ascii') === 'ftyp';
  if (mime === 'video/webm' || mime === 'audio/webm') return starts(0x1a, 0x45, 0xdf, 0xa3);
  if (mime === 'audio/ogg') return buffer.subarray(0, 4).toString('ascii') === 'OggS';
  if (mime === 'audio/mpeg') return buffer.subarray(0, 3).toString('ascii') === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0);
  if (mime === 'audio/wav') return buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WAVE';
  return false;
}

// AUTHENTICATION

async function authenticate(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const [scheme, token] = header.split(' ');

    if (scheme !== 'Bearer' || !token) {
      return res.status(401).json({
        error: 'Silakan login terlebih dahulu.'
      });
    }

    const result = await pool.query(
      `SELECT
         s.id AS session_id,
         u.id,
         u.username,
         u.role,
         u.status
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.expires_at > NOW()
         AND s.revoked_at IS NULL`,
      [hashToken(token)]
    );

    if (!result.rows.length) {
      return res.status(401).json({
        error: 'Sesi tidak valid atau sudah kedaluwarsa.'
      });
    }

    const user = result.rows[0];

    if (user.status !== 'active') {
      return res.status(403).json({
        error: 'Akun tidak aktif.'
      });
    }

    req.user = user;
    next();

  } catch (error) {
    next(error);
  }
}


// GROUP HELPERS
// Panggil di dalam transaksi. Baris grup dikunci sampai transaksi selesai.
async function lockAndRefreshGroup(client, groupId) {
  const result = await client.query(
    `SELECT id, owner_id, conversation_id, name, description,
            avatar_url, message_count, cooldown_until, deleted_at, closed_at, closed_by
     FROM groups
     WHERE id = $1 AND deleted_at IS NULL
     FOR UPDATE`,
    [groupId]
  );

  if (!result.rows.length) return null;

  const group = result.rows[0];

  // Jika cooldown sudah habis, antrekan media sebelum menghapus riwayat.
  const expired = await client.query(
    `UPDATE groups
     SET message_count = 0, cooldown_until = NULL
     WHERE id = $1
       AND cooldown_until IS NOT NULL
       AND cooldown_until <= NOW()
     RETURNING id`,
    [groupId]
  );

  if (expired.rows.length) {
    await client.query(
      `INSERT INTO group_media_cleanup (group_id, attachment_url)
       SELECT $1, attachment_url
       FROM messages
       WHERE conversation_id = $2
         AND attachment_url IS NOT NULL
       ON CONFLICT (group_id, attachment_url) DO NOTHING`,
      [groupId, group.conversation_id]
    );

    await client.query(
      `DELETE FROM messages WHERE conversation_id = $1`,
      [group.conversation_id]
    );

    group.message_count = 0;
    group.cooldown_until = null;
  }

  return group;
}

// Hanya menghapus file UUID yang memang dibuat oleh uploader aplikasi.
async function processGroupMediaCleanup(groupId) {
  let queued;

  try {
    queued = await pool.query(
      `SELECT id, attachment_url
       FROM group_media_cleanup
       WHERE group_id = $1
       ORDER BY id ASC
       LIMIT 100`,
      [groupId]
    );
  } catch (error) {
    console.error('Antrean cleanup media grup gagal dibaca:', error.message);
    return;
  }

  for (const item of queued.rows) {
    let filename = null;

    try {
      const parsed = new URL(
        item.attachment_url,
        'https://alfath-invalid.local'
      );
      const match = parsed.pathname.match(
        /^\/uploads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|mp4|webm|mov|ogg|mp3|m4a|wav))$/i
      );

      if (match) filename = match[1];

      if (filename) {
        const filePath = path.resolve(uploadDir, filename);

        if (path.dirname(filePath) !== path.resolve(uploadDir)) {
          continue;
        }

        try {
          await fs.promises.unlink(filePath);
        } catch (error) {
          if (error.code !== 'ENOENT') continue;
        }
      }

      // URL lama/tidak valid tidak boleh digunakan untuk menghapus file.
      // Hapus antreannya agar tidak menghambat antrean berikutnya.
      await pool.query(
        `DELETE FROM group_media_cleanup WHERE id = $1`,
        [item.id]
      );
    } catch (error) {
      console.error('Pembersihan media grup gagal:', error.message);
    }
  }
}


// INSERT PESAN DENGAN KUOTA GRUP ATOMIK.
// Direct chat tetap memakai jalur membership yang sama tanpa kuota grup.
async function insertConversationMessage({
  conversationId,
  userId,
  body,
  messageType,
  attachmentUrl = null,
  attachmentType = null
}) {
  const client = await pool.connect();
  let groupId = null;

  try {
    await client.query('BEGIN');

    const groupLookup = await client.query(
      `SELECT id, deleted_at
       FROM groups
       WHERE conversation_id = $1
       FOR UPDATE`,
      [conversationId]
    );

    if (groupLookup.rows.length) {
      const foundGroup = groupLookup.rows[0];

      if (foundGroup.deleted_at) {
        await client.query('ROLLBACK');
        return { error: 'Grup sudah tidak aktif.', status: 404 };
      }

      groupId = foundGroup.id;
      const group = await lockAndRefreshGroup(client, groupId);

      if (!group) {
        await client.query('ROLLBACK');
        return { error: 'Grup tidak ditemukan.', status: 404 };
      }

      const member = await client.query(
        `SELECT 1
         FROM group_members
         WHERE group_id = $1 AND user_id = $2`,
        [groupId, userId]
      );

      if (!member.rows.length) {
        await client.query('ROLLBACK');
        return { error: 'Kamu bukan anggota grup ini.', status: 403 };
      }

      if (group.cooldown_until &&
          new Date(group.cooldown_until).getTime() > Date.now()) {
        await client.query('ROLLBACK');
        return {
          error: 'Grup sedang cooldown. Chat akan terbuka kembali setelah 48 jam.',
          status: 423,
          cooldown_until: group.cooldown_until
        };
      }

      if (group.closed_at) {
        await client.query('ROLLBACK');
        return {
          error: 'Grup sedang ditutup oleh owner atau admin.',
          status: 423
        };
      }

      if (group.message_count >= 100) {
        await client.query('ROLLBACK');
        return {
          error: 'Kuota 100 pesan grup sudah habis.',
          status: 423
        };
      }
    } else {
      const membership = await client.query(
        `SELECT 1
         FROM conversation_members
         WHERE conversation_id = $1 AND user_id = $2`,
        [conversationId, userId]
      );

      if (!membership.rows.length) {
        await client.query('ROLLBACK');
        return {
          error: 'Kamu bukan anggota percakapan ini.',
          status: 403
        };
      }
    }

    const result = await client.query(
      `INSERT INTO messages
         (id, conversation_id, sender_id, body, message_type,
          attachment_url, attachment_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, conversation_id, sender_id, body, message_type,
                 attachment_url, attachment_type, created_at`,
      [
        crypto.randomUUID(),
        conversationId,
        userId,
        body,
        messageType,
        attachmentUrl,
        attachmentType
      ]
    );

    let quota = null;

    if (groupId) {
      const updated = await client.query(
        `UPDATE groups
         SET message_count = message_count + 1,
             cooldown_until = CASE
               WHEN message_count + 1 >= 100
               THEN NOW() + INTERVAL '48 hours'
               ELSE cooldown_until
             END
         WHERE id = $1
         RETURNING message_count, cooldown_until`,
        [groupId]
      );

      quota = updated.rows[0];
    }

    await client.query('COMMIT');

    if (groupId) {
      await processGroupMediaCleanup(groupId);
    }

    return {
      message: result.rows[0],
      quota
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// HEALTH CHECK

app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');

    res.json({
      ok: true,
      service: 'alfath-global-api',
      database: 'connected'
    });

  } catch (error) {
    res.status(503).json({
      ok: false,
      database: 'disconnected'
    });
  }
});

// REGISTER

app.post('/api/auth/register', registerLimiter, async (req, res, next) => {
  let client;

  try {
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');

    if (!validUsername(username)) {
      return res.status(400).json({
        error: 'Username harus 3-24 karakter, hanya huruf, angka, dan underscore.'
      });
    }

    if (password.length < 10 || password.length > 72) {
      return res.status(400).json({
        error: 'Password harus 10-72 karakter.'
      });
    }

    client = await pool.connect();

    const passwordHash = await bcrypt.hash(password, 12);
    const userId = crypto.randomUUID();

    await client.query('BEGIN');

    const created = await client.query(
      `INSERT INTO users (id, username, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, username, role, status, created_at`,
      [userId, username, passwordHash]
    );

    await client.query(
      `INSERT INTO user_profiles (user_id, display_name)
       VALUES ($1, $2)`,
      [userId, username]
    );

    await client.query('COMMIT');

    res.status(201).json({
      message: 'Registrasi berhasil.',
      user: created.rows[0]
    });

  } catch (error) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }

    if (error.code === '23505') {
      return res.status(409).json({
        error: 'Username sudah digunakan.'
      });
    }

    next(error);

  } finally {
    if (client) client.release();
  }
});

// LOGIN

app.post('/api/auth/login', loginLimiter, async (req, res, next) => {
  try {
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');

    if (!username || !password || password.length > 72) {
      return res.status(400).json({
        error: 'Username atau password tidak valid.'
      });
    }

    const result = await pool.query(
      `SELECT id, username, password_hash, role, status
       FROM users
       WHERE LOWER(username) = LOWER($1)`,
      [username]
    );

    if (!result.rows.length) {
      return res.status(401).json({
        error: 'Username atau password salah.'
      });
    }

    const user = result.rows[0];

    const valid = await bcrypt.compare(
      password,
      user.password_hash
    );

    if (!valid || user.status !== 'active') {
      return res.status(401).json({
        error: 'Username atau password salah.'
      });
    }

    const token = createToken();
    const tokenHash = hashToken(token);
    const sessionId = crypto.randomUUID();

    await pool.query(
      `INSERT INTO sessions
       (id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '7 days')`,
      [sessionId, user.id, tokenHash]
    );

    res.json({
      message: 'Login berhasil.',
      token,
      user: {
        id: user.id,
        username: user.username,
        role: user.role
      }
    });

  } catch (error) {
    next(error);
  }
});

// CURRENT USER

app.get('/api/auth/me', authenticate, async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT
         u.id,
         u.username,
         u.role,
         u.status,
         p.display_name,
         p.bio,
         p.avatar_url,
         p.theme
       FROM users u
       LEFT JOIN user_profiles p ON p.user_id = u.id
       WHERE u.id = $1`,
      [req.user.id]
    );

    res.json({
      user: result.rows[0]
    });

  } catch (error) {
    next(error);
  }
});

// USER LIST AND SEARCH

app.get(
  '/api/users',
  authenticate,
  userSearchLimiter,
  async (req, res, next) => {
    try {
      const search = String(req.query.search || '')
        .trim()
        .slice(0, 30);

      const result = await pool.query(
        `SELECT
           u.id,
           u.username,
           p.display_name,
           p.bio,
           p.avatar_url
         FROM users u
         LEFT JOIN user_profiles p
           ON p.user_id = u.id
         WHERE u.status = 'active'
           AND u.id <> $1
           AND (
             $2 = ''
             OR u.username ILIKE '%' || $2 || '%'
             OR COALESCE(p.display_name, '') ILIKE '%' || $2 || '%'
           )
         ORDER BY u.username ASC
         LIMIT 30`,
        [req.user.id, search]
      );

      res.json({
        users: result.rows
      });

    } catch (error) {
      next(error);
    }
  }
);

// CREATE OR OPEN DIRECT CONVERSATION

app.post(
  '/api/conversations/direct',
  authenticate,
  chatLimiter,
  async (req, res, next) => {
    const targetUserId = req.body.userId;

    if (!validUUID(targetUserId)) {
      return res.status(400).json({
        error: 'ID pengguna tidak valid.'
      });
    }

    if (targetUserId === req.user.id) {
      return res.status(400).json({
        error: 'Kamu tidak bisa memulai chat dengan akun sendiri.'
      });
    }

    let client;

    try {
      client = await pool.connect();
      await client.query('BEGIN');

      const target = await client.query(
        `SELECT id, username
         FROM users
         WHERE id = $1 AND status = 'active'`,
        [targetUserId]
      );

      if (!target.rows.length) {
        await client.query('ROLLBACK');

        return res.status(404).json({
          error: 'Pengguna tidak ditemukan.'
        });
      }

      // Lock berdasarkan pasangan pengguna agar
      // permintaan bersamaan tidak membuat chat ganda.

      const pairKey = [req.user.id, targetUserId]
        .sort()
        .join(':');

      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext($1))`,
        [pairKey]
      );

      // Cari percakapan direct yang sudah ada.

      const existing = await client.query(
        `SELECT c.id
         FROM conversations c
         JOIN conversation_members mine
           ON mine.conversation_id = c.id
          AND mine.user_id = $1
         JOIN conversation_members other
           ON other.conversation_id = c.id
          AND other.user_id = $2
         WHERE c.kind = 'direct'
           AND (
             SELECT COUNT(*)
             FROM conversation_members cm
             WHERE cm.conversation_id = c.id
           ) = 2
         LIMIT 1`,
        [req.user.id, targetUserId]
      );

      let conversationId;

      if (existing.rows.length) {
        conversationId = existing.rows[0].id;

      } else {
        conversationId = crypto.randomUUID();

        await client.query(
          `INSERT INTO conversations (id, kind)
           VALUES ($1, 'direct')`,
          [conversationId]
        );

        await client.query(
          `INSERT INTO conversation_members
           (conversation_id, user_id, member_role)
           VALUES
           ($1, $2, 'member'),
           ($1, $3, 'member')`,
          [conversationId, req.user.id, targetUserId]
        );
      }

      await client.query('COMMIT');

      res.status(existing.rows.length ? 200 : 201).json({
        conversation: {
          id: conversationId,
          kind: 'direct'
        },
        partner: target.rows[0]
      });

    } catch (error) {
      if (client) {
        await client.query('ROLLBACK').catch(() => {});
      }

      next(error);

    } finally {
      if (client) client.release();
    }
  }
);

// LIST MY CONVERSATIONS

app.get(
  '/api/conversations',
  authenticate,
  chatLimiter,
  async (req, res, next) => {
    try {
      const result = await pool.query(
        `SELECT
           c.id,
           c.kind,
           c.created_at,
           other.id AS partner_id,
           other.username AS partner_username,
           p.display_name AS partner_display_name,
           p.avatar_url AS partner_avatar_url,
           latest.body AS last_message,
           latest.created_at AS last_message_at
         FROM conversations c
         JOIN conversation_members mine
           ON mine.conversation_id = c.id
          AND mine.user_id = $1
         JOIN conversation_members theirs
           ON theirs.conversation_id = c.id
          AND theirs.user_id <> $1
         JOIN users other
           ON other.id = theirs.user_id
         LEFT JOIN user_profiles p
           ON p.user_id = other.id
         LEFT JOIN LATERAL (
           SELECT body, created_at
           FROM messages
           WHERE conversation_id = c.id
           ORDER BY created_at DESC
           LIMIT 1
         ) latest ON TRUE
         WHERE c.kind = 'direct'
         ORDER BY COALESCE(latest.created_at, c.created_at) DESC
         LIMIT 100`,
        [req.user.id]
      );

      res.json({
        conversations: result.rows
      });

    } catch (error) {
      next(error);
    }
  }
);

// GET CONVERSATION MESSAGES
app.get(
  '/api/conversations/:id/messages',
  authenticate,
  chatLimiter,
  async (req, res, next) => {
    let client = null;
    let groupId = null;
    let transactionOpen = false;

    try {
      const conversationId = req.params.id;

      if (!validUUID(conversationId)) {
        return res.status(400).json({
          error: 'ID percakapan tidak valid.'
        });
      }

      client = await pool.connect();
      await client.query('BEGIN');
      transactionOpen = true;

      const groupLookup = await client.query(
        `SELECT id, deleted_at
         FROM groups
         WHERE conversation_id = $1
         FOR UPDATE`,
        [conversationId]
      );

      if (groupLookup.rows.length) {
        const foundGroup = groupLookup.rows[0];

        if (foundGroup.deleted_at) {
          await client.query('ROLLBACK');
          transactionOpen = false;

          return res.status(404).json({
            error: 'Grup sudah tidak aktif.'
          });
        }

        groupId = foundGroup.id;

        const group = await lockAndRefreshGroup(client, groupId);

        if (!group) {
          await client.query('ROLLBACK');
          transactionOpen = false;

          return res.status(404).json({
            error: 'Grup tidak ditemukan.'
          });
        }

        const membership = await client.query(
          `SELECT 1
           FROM group_members
           WHERE group_id = $1 AND user_id = $2`,
          [groupId, req.user.id]
        );

        if (!membership.rows.length) {
          await client.query('ROLLBACK');
          transactionOpen = false;

          return res.status(403).json({
            error: 'Kamu bukan anggota grup ini.'
          });
        }
      } else {
        const membership = await client.query(
          `SELECT 1
           FROM conversation_members
           WHERE conversation_id = $1 AND user_id = $2`,
          [conversationId, req.user.id]
        );

        if (!membership.rows.length) {
          await client.query('ROLLBACK');
          transactionOpen = false;

          return res.status(403).json({
            error: 'Kamu bukan anggota percakapan ini.'
          });
        }
      }

      await client.query('COMMIT');
      transactionOpen = false;
      client.release();
      client = null;

      if (groupId) {
        await processGroupMediaCleanup(groupId);
      }

      const result = await pool.query(
        `SELECT *
         FROM (
           SELECT
             m.id,
             m.conversation_id,
             m.sender_id,
             m.body,
             m.message_type,
             m.attachment_url,
             m.attachment_type,
             m.created_at,
             m.edited_at,
             u.username AS sender_username,
             p.display_name AS sender_display_name,
             p.avatar_url AS sender_avatar_url
           FROM messages m
           JOIN users u ON u.id = m.sender_id
           LEFT JOIN user_profiles p ON p.user_id = u.id
           WHERE m.conversation_id = $1
             AND m.deleted_at IS NULL
           ORDER BY m.created_at DESC
           LIMIT 50
         ) recent
         ORDER BY created_at ASC`,
        [conversationId]
      );

      res.json({
        messages: result.rows
      });
    } catch (error) {
      if (client && transactionOpen) {
        await client.query('ROLLBACK').catch(() => {});
      }
      next(error);
    } finally {
      if (client) client.release();
    }
  }
);

// SEND TEXT MESSAGE
app.post(
  '/api/conversations/:id/messages',
  authenticate,
  chatLimiter,
  async (req, res, next) => {
    try {
      const conversationId = req.params.id;
      const body = typeof req.body.body === 'string'
        ? req.body.body.trim()
        : '';

      if (!validUUID(conversationId)) {
        return res.status(400).json({
          error: 'ID percakapan tidak valid.'
        });
      }

      if (!body || body.length > 5000) {
        return res.status(400).json({
          error: 'Pesan harus berisi 1-5000 karakter.'
        });
      }

      const saved = await insertConversationMessage({
        conversationId,
        userId: req.user.id,
        body,
        messageType: 'text'
      });

      if (saved.error) {
        return res.status(saved.status).json(saved);
      }

      await publishConversationMessage(
        saved.message.id,
        conversationId
      );

      res.status(201).json({
        message: saved.message,
        quota: saved.quota
      });
    } catch (error) {
      next(error);
    }
  }
);

// SEND ONE MEDIA FILE OR ONE VOICE NOTE PER MESSAGE
app.post(
  '/api/conversations/:id/attachments',
  authenticate,
  chatLimiter,
  upload.single('file'),
  async (req, res, next) => {
    let uploadedPath = null;

    try {
      const conversationId = req.params.id;

      if (!validUUID(conversationId)) {
        return res.status(400).json({
          error: 'ID percakapan tidak valid.'
        });
      }

      if (!req.file) {
        return res.status(400).json({
          error: 'Pilih satu file terlebih dahulu.'
        });
      }

      const isVoice = String(req.body.kind || '') === 'voice';
      const baseMime = String(req.file.mimetype || '')
        .split(';')[0]
        .toLowerCase();

      const type = isVoice
        ? 'audio'
        : baseMime.startsWith('image/')
          ? 'image'
          : baseMime.startsWith('video/')
            ? 'video'
            : null;

      if (!type || (isVoice && !baseMime.startsWith('audio/'))) {
        return res.status(400).json({
          error: 'Jenis media tidak sesuai.'
        });
      }

      if (!matchesMediaSignature(req.file.buffer, baseMime)) {
        return res.status(415).json({
          error: 'Isi file tidak cocok dengan MIME type yang dikirim.'
        });
      }

      const ext = ({
        'image/jpeg': '.jpg',
        'image/png': '.png',
        'image/webp': '.webp',
        'image/gif': '.gif',
        'video/mp4': '.mp4',
        'video/webm': '.webm',
        'video/quicktime': '.mov',
        'audio/webm': '.webm',
        'audio/ogg': '.ogg',
        'audio/mpeg': '.mp3',
        'audio/mp4': '.m4a',
        'audio/wav': '.wav'
      })[baseMime];

      if (!ext) {
        return res.status(400).json({
          error: 'Ekstensi file tidak didukung.'
        });
      }

      const filename = `${crypto.randomUUID()}${ext}`;
      uploadedPath = path.join(uploadDir, filename);

      await fs.promises.writeFile(
        uploadedPath,
        req.file.buffer,
        { flag: 'wx' }
      );

      const mediaUrl =
        `${(process.env.PUBLIC_API_URL || 'https://alfath-global.kiospanel.my.id').replace(/\/+$/, '')}/uploads/${filename}`;

      const saved = await insertConversationMessage({
        conversationId,
        userId: req.user.id,
        body: isVoice ? 'Pesan suara' : '',
        messageType: type,
        attachmentUrl: mediaUrl,
        attachmentType: req.file.mimetype
      });

      if (saved.error) {
        await fs.promises.unlink(uploadedPath).catch(() => {});
        uploadedPath = null;

        return res.status(saved.status).json(saved);
      }

      await publishConversationMessage(
        saved.message.id,
        conversationId
      );

      res.status(201).json({
        message: saved.message,
        quota: saved.quota
      });
    } catch (error) {
      if (uploadedPath) {
        await fs.promises.unlink(uploadedPath).catch(() => {});
      }
      next(error);
    }
  }
);

// GROUPS: CREATE
app.post('/api/groups', authenticate, chatLimiter, async (req, res, next) => {
  let client;
  try {
    const name = String(req.body.name || '').trim();
    const description = String(req.body.description || '').trim();

    if (!name || name.length > 60) {
      return res.status(400).json({ error: 'Nama grup harus 1-60 karakter.' });
    }
    if (description.length > 200) {
      return res.status(400).json({ error: 'Deskripsi maksimal 200 karakter.' });
    }

    client = await pool.connect();
    await client.query('BEGIN');

    // Serialisasi pembuatan grup agar batas global tidak bisa dilewati bersamaan.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext('alfath-global-active-groups'))`
    );

    // Sinkronkan create dengan transfer owner untuk akun yang sama.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext('alfath-global-owner:' || $1))`,
      [req.user.id]
    );

    const owned = await client.query(
      `SELECT id FROM groups WHERE owner_id = $1 LIMIT 1`,
      [req.user.id]
    );
    if (owned.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'Setiap akun hanya boleh membuat satu grup.'
      });
    }

    const active = await client.query(
      `SELECT COUNT(*)::int AS total FROM groups WHERE deleted_at IS NULL`
    );
    if (active.rows[0].total >= MAX_ACTIVE_GROUPS) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: `Kuota ${MAX_ACTIVE_GROUPS} grup aktif secara global sudah penuh.`
      });
    }

    const groupId = crypto.randomUUID();
    const conversationId = crypto.randomUUID();

    await client.query(
      `INSERT INTO conversations (id, kind) VALUES ($1, 'group')`,
      [conversationId]
    );

    await client.query(
      `INSERT INTO groups
       (id, name, description, owner_id, conversation_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [groupId, name, description, req.user.id, conversationId]
    );

    await client.query(
      `INSERT INTO group_members (group_id, user_id, member_role)
       VALUES ($1, $2, 'owner')`,
      [groupId, req.user.id]
    );

    await client.query(
      `INSERT INTO conversation_members
       (conversation_id, user_id, member_role)
       VALUES ($1, $2, 'owner')`,
      [conversationId, req.user.id]
    );

    await client.query('COMMIT');

    res.status(201).json({
      group: {
        id: groupId,
        conversation_id: conversationId,
        name,
        description,
        owner_id: req.user.id,
        member_count: 1,
        message_count: 0,
        cooldown_until: null
      }
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') {
      return res.status(409).json({
        error: 'Akun ini sudah pernah membuat grup.'
      });
    }
    next(error);
  } finally {
    if (client) client.release();
  }
});

// GROUPS: LIST MY GROUPS
app.get('/api/groups', authenticate, chatLimiter, async (req, res, next) => {
  try {
    const found = await pool.query(
      `SELECT g.id
       FROM groups g
       JOIN group_members gm ON gm.group_id = g.id
       WHERE gm.user_id = $1
         AND g.deleted_at IS NULL
       ORDER BY g.created_at DESC`,
      [req.user.id]
    );

    // Refresh cooldown secara lazy, tanpa timer atau polling.
    for (const row of found.rows) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await lockAndRefreshGroup(client, row.id);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      await processGroupMediaCleanup(row.id);
    }

    const result = await pool.query(
      `SELECT
         g.id,
         g.name,
         g.description,
         g.avatar_url,
         g.owner_id,
         g.conversation_id,
         g.created_at,
         g.message_count,
         g.cooldown_until,
         g.closed_at,
         COUNT(gm.user_id)::int AS member_count,
         mine.member_role AS my_role,
         latest.body AS last_message,
         latest.message_type AS last_message_type,
         latest.created_at AS last_message_at
       FROM groups g
       JOIN group_members mine
         ON mine.group_id = g.id AND mine.user_id = $1
       JOIN group_members gm ON gm.group_id = g.id
       LEFT JOIN LATERAL (
         SELECT body, message_type, created_at
         FROM messages
         WHERE conversation_id = g.conversation_id
           AND deleted_at IS NULL
         ORDER BY created_at DESC
         LIMIT 1
       ) latest ON TRUE
       WHERE g.deleted_at IS NULL
       GROUP BY g.id, mine.member_role, latest.body,
                latest.message_type, latest.created_at
       ORDER BY g.created_at DESC`,
      [req.user.id]
    );

    res.json({ groups: result.rows, max_active_groups: MAX_ACTIVE_GROUPS });
  } catch (error) {
    next(error);
  }
});


// GROUPS: DETAIL DAN DAFTAR ANGGOTA
app.get('/api/groups/:id', authenticate, chatLimiter, async (req, res, next) => {
  const groupId = req.params.id;

  if (!validUUID(groupId)) {
    return res.status(400).json({ error: 'ID grup tidak valid.' });
  }

  let client;

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const group = await lockAndRefreshGroup(client, groupId);

    if (!group) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Grup tidak ditemukan.' });
    }

    const membership = await client.query(
      `SELECT member_role AS role
       FROM group_members
       WHERE group_id = $1 AND user_id = $2`,
      [groupId, req.user.id]
    );

    if (!membership.rows.length) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Kamu bukan anggota grup ini.' });
    }

    const members = await client.query(
      `SELECT
         u.id,
         u.username,
         p.display_name,
         p.avatar_url,
         gm.member_role AS role,
         gm.joined_at
       FROM group_members gm
       JOIN users u ON u.id = gm.user_id
       LEFT JOIN user_profiles p ON p.user_id = u.id
       WHERE gm.group_id = $1
       ORDER BY
         CASE gm.member_role
           WHEN 'owner' THEN 0
           WHEN 'admin' THEN 1
           ELSE 2
         END,
         gm.joined_at ASC`,
      [groupId]
    );

    await client.query('COMMIT');
    client.release();
    client = null;

    await processGroupMediaCleanup(groupId);

    res.json({
      group: {
        id: group.id,
        name: group.name,
        description: group.description,
        avatar_url: group.avatar_url,
        owner_id: group.owner_id,
        conversation_id: group.conversation_id,
        message_count: group.message_count,
        remaining_messages: Math.max(0, 100 - group.message_count),
        cooldown_until: group.cooldown_until,
        closed_at: group.closed_at,
        closed_by: group.closed_by,
        member_count: members.rows.length,
        my_role: membership.rows[0].role
      },
      members: members.rows
    });
  } catch (error) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    next(error);
  } finally {
    if (client) client.release();
  }
});


// GROUPS: ADD MEMBER
app.post('/api/groups/:id/members', authenticate, chatLimiter, async (req, res, next) => {
  const groupId = req.params.id;
  const userId = req.body.userId;

  if (!validUUID(groupId) || !validUUID(userId)) {
    return res.status(400).json({ error: 'ID grup atau pengguna tidak valid.' });
  }

  let client;

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const group = await lockAndRefreshGroup(client, groupId);

    if (!group) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Grup tidak ditemukan.' });
    }

    const actor = await client.query(
      `SELECT member_role AS role FROM group_members
       WHERE group_id = $1 AND user_id = $2`,
      [groupId, req.user.id]
    );

    if (!actor.rows.length ||
        !['owner', 'admin'].includes(actor.rows[0].role)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Hanya owner atau admin yang dapat menambahkan anggota.' });
    }

    const target = await client.query(
      `SELECT id FROM users
       WHERE id = $1 AND status = 'active'`,
      [userId]
    );

    if (!target.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Pengguna tidak ditemukan atau tidak aktif.' });
    }

    const existing = await client.query(
      `SELECT 1 FROM group_members
       WHERE group_id = $1 AND user_id = $2`,
      [groupId, userId]
    );

    if (existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Pengguna sudah menjadi anggota grup.' });
    }

    const count = await client.query(
      `SELECT COUNT(*)::int AS total
       FROM group_members
       WHERE group_id = $1`,
      [groupId]
    );

    if (count.rows[0].total >= 20) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Maksimal 20 anggota dalam satu grup.' });
    }

    await client.query(
      `INSERT INTO group_members (group_id, user_id, member_role)
       VALUES ($1, $2, 'member')`,
      [groupId, userId]
    );

    await client.query(
      `INSERT INTO conversation_members
       (conversation_id, user_id, member_role)
       VALUES ($1, $2, 'member')
       ON CONFLICT (conversation_id, user_id)
       DO UPDATE SET member_role = 'member'`,
      [group.conversation_id, userId]
    );

    const updatedMembers = await client.query(
      `SELECT user_id FROM group_members WHERE group_id = $1`,
      [groupId]
    );

    const groupUpdateTargets = updatedMembers.rows.map(
      member => `user:${member.user_id}`
    );

    await client.query('COMMIT');

    io.to(groupUpdateTargets).emit('group:updated', {
      id: groupId,
      action: 'member_added'
    });

    res.status(201).json({
      success: true,
      message: 'Anggota berhasil ditambahkan.',
      userId
    });
  } catch (error) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    next(error);
  } finally {
    if (client) client.release();
  }
});


// GROUPS: REMOVE MEMBER
app.delete('/api/groups/:id/members/:userId', authenticate, chatLimiter, async (req, res, next) => {
  const groupId = req.params.id;
  const userId = req.params.userId;

  if (!validUUID(groupId) || !validUUID(userId)) {
    return res.status(400).json({ error: 'ID grup atau pengguna tidak valid.' });
  }

  if (userId === req.user.id) {
    return res.status(400).json({ error: 'Gunakan fitur keluar grup untuk meninggalkan grup.' });
  }

  let client;
  let conversationId = null;

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const group = await lockAndRefreshGroup(client, groupId);

    if (!group) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Grup tidak ditemukan.' });
    }

    const actor = await client.query(
      `SELECT member_role AS role FROM group_members
       WHERE group_id = $1 AND user_id = $2`,
      [groupId, req.user.id]
    );

    if (!actor.rows.length ||
        !['owner', 'admin'].includes(actor.rows[0].role)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Tidak memiliki izin mengeluarkan anggota.' });
    }

    const target = await client.query(
      `SELECT member_role AS role FROM group_members
       WHERE group_id = $1 AND user_id = $2`,
      [groupId, userId]
    );

    if (!target.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Anggota tidak ditemukan.' });
    }

    if (target.rows[0].role === 'owner') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Owner grup tidak dapat dikeluarkan.' });
    }

    if (actor.rows[0].role === 'admin' &&
        target.rows[0].role !== 'member') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Admin hanya dapat mengeluarkan anggota biasa.' });
    }

    conversationId = group.conversation_id;

    await client.query(
      `DELETE FROM group_members
       WHERE group_id = $1 AND user_id = $2`,
      [groupId, userId]
    );

    await client.query(
      `DELETE FROM conversation_members
       WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, userId]
    );

    const updatedMembers = await client.query(
      `SELECT user_id FROM group_members WHERE group_id = $1`,
      [groupId]
    );

    const groupUpdateTargets = updatedMembers.rows.map(
      member => `user:${member.user_id}`
    );

    await client.query('COMMIT');

    // Cabut akses room dari seluruh perangkat anggota setelah DB berhasil.
    io.in(`user:${userId}`).socketsLeave(`conversation:${conversationId}`);

    io.to(`user:${userId}`).emit('group:removed', {
      id: groupId,
      conversationId,
      reason: 'removed'
    });

    io.to(groupUpdateTargets).emit('group:updated', {
      id: groupId,
      action: 'member_removed'
    });

    res.json({
      success: true,
      message: 'Anggota berhasil dikeluarkan.'
    });
  } catch (error) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    next(error);
  } finally {
    if (client) client.release();
  }
});


// GROUPS: UPDATE MEMBER ROLE
app.patch('/api/groups/:id/members/:userId/role', authenticate, chatLimiter, async (req, res, next) => {
  const groupId = req.params.id;
  const userId = req.params.userId;
  const newRole = String(req.body.role || '');

  if (!validUUID(groupId) || !validUUID(userId)) {
    return res.status(400).json({ error: 'ID grup atau pengguna tidak valid.' });
  }

  if (!['admin', 'member'].includes(newRole)) {
    return res.status(400).json({ error: 'Role hanya boleh admin atau member.' });
  }

  let client;

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const group = await lockAndRefreshGroup(client, groupId);

    if (!group) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Grup tidak ditemukan.' });
    }

    const actor = await client.query(
      `SELECT member_role AS role FROM group_members
       WHERE group_id = $1 AND user_id = $2`,
      [groupId, req.user.id]
    );

    if (!actor.rows.length || actor.rows[0].role !== 'owner') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Hanya owner yang dapat mengatur admin.' });
    }

    const target = await client.query(
      `SELECT member_role AS role FROM group_members
       WHERE group_id = $1 AND user_id = $2`,
      [groupId, userId]
    );

    if (!target.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Anggota tidak ditemukan.' });
    }

    if (target.rows[0].role === 'owner') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Role owner tidak dapat diubah.' });
    }

    await client.query(
      `UPDATE group_members
       SET member_role = $1
       WHERE group_id = $2 AND user_id = $3`,
      [newRole, groupId, userId]
    );

    await client.query(
      `UPDATE conversation_members
       SET member_role = $1
       WHERE conversation_id = $2 AND user_id = $3`,
      [newRole, group.conversation_id, userId]
    );

    const updatedMembers = await client.query(
      `SELECT user_id FROM group_members WHERE group_id = $1`,
      [groupId]
    );

    const groupUpdateTargets = updatedMembers.rows.map(
      member => `user:${member.user_id}`
    );

    await client.query('COMMIT');

    io.to(groupUpdateTargets).emit('group:updated', {
      id: groupId,
      action: 'role_updated'
    });

    res.json({
      success: true,
      message: newRole === 'admin'
        ? 'Anggota berhasil dijadikan admin.'
        : 'Admin berhasil diturunkan menjadi anggota.',
      userId,
      role: newRole
    });
  } catch (error) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    next(error);
  } finally {
    if (client) client.release();
  }
});



// GROUPS: TRANSFER OWNER
app.patch('/api/groups/:id/owner', authenticate, chatLimiter, async (req, res, next) => {
  const groupId = req.params.id;
  const newOwnerId = req.body.userId;

  if (!validUUID(groupId) || !validUUID(newOwnerId)) {
    return res.status(400).json({ error: 'ID grup atau calon owner tidak valid.' });
  }

  if (newOwnerId === req.user.id) {
    return res.status(400).json({ error: 'Kamu sudah menjadi owner grup ini.' });
  }

  let client;

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const group = await lockAndRefreshGroup(client, groupId);

    if (!group) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Grup tidak ditemukan.' });
    }

    if (group.owner_id !== req.user.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Hanya owner saat ini yang dapat mentransfer kepemilikan.' });
    }

    // Satu akun hanya boleh memiliki satu grup,
    // termasuk grup yang sudah soft-deleted.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext('alfath-global-owner:' || $1))`,
      [newOwnerId]
    );

    const existingOwnership = await client.query(
      `SELECT id
       FROM groups
       WHERE owner_id = $1 AND id <> $2
       LIMIT 1`,
      [newOwnerId, groupId]
    );

    if (existingOwnership.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'Calon owner sudah memiliki grup lain dan tidak dapat menerima kepemilikan.'
      });
    }

    const target = await client.query(
      `SELECT member_role AS role
       FROM group_members
       WHERE group_id = $1 AND user_id = $2
       FOR UPDATE`,
      [groupId, newOwnerId]
    );

    if (!target.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Calon owner harus menjadi anggota aktif grup.' });
    }

    if (target.rows[0].role === 'owner') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Pengguna tersebut sudah menjadi owner.' });
    }

    // Owner lama menjadi admin.
    await client.query(
      `UPDATE group_members
       SET member_role = 'admin'
       WHERE group_id = $1 AND user_id = $2`,
      [groupId, req.user.id]
    );

    // Calon owner menjadi owner.
    await client.query(
      `UPDATE group_members
       SET member_role = 'owner'
       WHERE group_id = $1 AND user_id = $2`,
      [groupId, newOwnerId]
    );

    await client.query(
      `UPDATE conversation_members
       SET member_role = 'admin'
       WHERE conversation_id = $1 AND user_id = $2`,
      [group.conversation_id, req.user.id]
    );

    await client.query(
      `UPDATE conversation_members
       SET member_role = 'owner'
       WHERE conversation_id = $1 AND user_id = $2`,
      [group.conversation_id, newOwnerId]
    );

    await client.query(
      `UPDATE groups
       SET owner_id = $1
       WHERE id = $2`,
      [newOwnerId, groupId]
    );

    const updatedMembers = await client.query(
      `SELECT user_id FROM group_members WHERE group_id = $1`,
      [groupId]
    );

    const groupUpdateTargets = updatedMembers.rows.map(
      member => `user:${member.user_id}`
    );

    await client.query('COMMIT');

    io.to(groupUpdateTargets).emit('group:updated', {
      id: groupId,
      action: 'owner_transferred'
    });

    return res.json({
      success: true,
      message: 'Kepemilikan grup berhasil ditransfer.',
      previousOwnerId: req.user.id,
      ownerId: newOwnerId
    });
  } catch (error) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    next(error);
  } finally {
    if (client) client.release();
  }
});


// GROUPS: CLOSE / REOPEN
app.patch('/api/groups/:id/status', authenticate, chatLimiter, async (req, res, next) => {
  const groupId = req.params.id;
  const closed = req.body?.closed;
  if (!validUUID(groupId) || typeof closed !== 'boolean') {
    return res.status(400).json({ error: 'Status grup tidak valid.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const group = await lockAndRefreshGroup(client, groupId);
    if (!group) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Grup tidak ditemukan.' });
    }

    const actor = await client.query(
      `SELECT member_role AS role FROM group_members
       WHERE group_id = $1 AND user_id = $2`,
      [groupId, req.user.id]
    );
    if (!actor.rows.length || !['owner', 'admin'].includes(actor.rows[0].role)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Hanya owner atau admin yang dapat menutup atau membuka grup.' });
    }

    const updated = await client.query(
      `UPDATE groups
       SET closed_at = CASE WHEN $1 THEN COALESCE(closed_at, NOW()) ELSE NULL END,
           closed_by = CASE WHEN $1 THEN $2::uuid ELSE NULL::uuid END
       WHERE id = $3
       RETURNING closed_at, closed_by`,
      [closed, req.user.id, groupId]
    );
    const members = await client.query(
      `SELECT user_id FROM group_members WHERE group_id = $1`,
      [groupId]
    );
    await client.query('COMMIT');

    const targets = members.rows.map(member => `user:${member.user_id}`);
    io.to(targets).emit('group:updated', {
      id: groupId,
      action: closed ? 'closed' : 'reopened',
      closed_at: updated.rows[0].closed_at
    });
    return res.json({
      success: true,
      closed_at: updated.rows[0].closed_at,
      message: closed ? 'Grup berhasil ditutup.' : 'Grup berhasil dibuka kembali.'
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    next(error);
  } finally {
    if (client) client.release();
  }
});

// GROUPS: PERMANENT DELETE (OWNER ONLY). Frees the global active slot atomically.
app.delete('/api/groups/:id', authenticate, chatLimiter, async (req, res, next) => {
  const groupId = req.params.id;
  if (!validUUID(groupId)) return res.status(400).json({ error: 'ID grup tidak valid.' });

  let client;
  let conversationId = null;
  let filesToDelete = [];
  let memberIds = [];

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    // Same global lock as creation: deletion and creation cannot race the 10-group cap.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext('alfath-global-active-groups'))`
    );

    const group = await lockAndRefreshGroup(client, groupId);
    if (!group) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Grup tidak ditemukan.' });
    }
    if (group.owner_id !== req.user.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Hanya owner yang dapat menghapus grup.' });
    }

    conversationId = group.conversation_id;
    if (group.avatar_url) filesToDelete.push(group.avatar_url);

    const attachments = await client.query(
      `SELECT attachment_url FROM messages
       WHERE conversation_id = $1 AND attachment_url IS NOT NULL
       UNION
       SELECT attachment_url FROM group_media_cleanup
       WHERE group_id = $2`,
      [conversationId, groupId]
    );
    filesToDelete.push(...attachments.rows.map(row => row.attachment_url));

    const members = await client.query(
      `SELECT user_id FROM group_members WHERE group_id = $1`,
      [groupId]
    );
    memberIds = members.rows.map(row => row.user_id);

    await client.query(`DELETE FROM groups WHERE id = $1`, [groupId]);
    // groups references conversations; delete the conversation explicitly.
    // Messages and conversation_members cascade from conversations.
    await client.query(`DELETE FROM conversations WHERE id = $1`, [conversationId]);

    await client.query('COMMIT');

    io.in(`conversation:${conversationId}`).socketsLeave(`conversation:${conversationId}`);
    for (const userId of memberIds) {
      io.in(`user:${userId}`).socketsLeave(`conversation:${conversationId}`);
      io.to(`user:${userId}`).emit('group:removed', {
        id: groupId,
        conversationId,
        reason: 'deleted'
      });
    }

    // Remove only UUID-named files from this application's uploads directory.
    for (const url of filesToDelete) {
      try {
        const parsed = new URL(url, 'https://alfath-invalid.local');
        const match = parsed.pathname.match(
          /^\/uploads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp|gif|mp4|webm|mov|ogg|mp3|m4a|wav))$/i
        );
        if (!match) continue;
        await fs.promises.unlink(path.join(uploadDir, match[1])).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
      } catch (error) {
        console.error('Gagal membersihkan file grup yang dihapus:', error.message);
      }
    }

    return res.json({
      success: true,
      message: 'Grup dan seluruh data percakapannya berhasil dihapus. Slot grup global tersedia kembali.'
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    next(error);
  } finally {
    if (client) client.release();
  }
});

// GROUPS: LEAVE GROUP
app.post('/api/groups/:id/leave', authenticate, chatLimiter, async (req, res, next) => {
  const groupId = req.params.id;

  if (!validUUID(groupId)) {
    return res.status(400).json({ error: 'ID grup tidak valid.' });
  }

  let client;
  let conversationId = null;

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const group = await lockAndRefreshGroup(client, groupId);

    if (!group) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Grup tidak ditemukan.' });
    }

    const membership = await client.query(
      `SELECT member_role AS role FROM group_members
       WHERE group_id = $1 AND user_id = $2`,
      [groupId, req.user.id]
    );

    if (!membership.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Kamu bukan anggota grup ini.' });
    }

    if (membership.rows[0].role === 'owner') {
      await client.query('ROLLBACK');
      return res.status(403).json({
        error: 'Owner tidak dapat keluar sebelum kepemilikan grup ditransfer.'
      });
    }

    conversationId = group.conversation_id;

    await client.query(
      `DELETE FROM group_members
       WHERE group_id = $1 AND user_id = $2`,
      [groupId, req.user.id]
    );

    await client.query(
      `DELETE FROM conversation_members
       WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, req.user.id]
    );

    const updatedMembers = await client.query(
      `SELECT user_id FROM group_members WHERE group_id = $1`,
      [groupId]
    );

    const groupUpdateTargets = updatedMembers.rows.map(
      member => `user:${member.user_id}`
    );

    await client.query('COMMIT');

    io.in(`user:${req.user.id}`).socketsLeave(`conversation:${conversationId}`);

    io.to(groupUpdateTargets).emit('group:updated', {
      id: groupId,
      action: 'member_left'
    });

    res.json({
      success: true,
      message: 'Berhasil keluar dari grup.'
    });
  } catch (error) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    next(error);
  } finally {
    if (client) client.release();
  }
});


// GROUPS: UPDATE NAME, DESCRIPTION, AND AVATAR
app.patch(
  '/api/groups/:id',
  authenticate,
  chatLimiter,
  groupAvatarUpload.single('avatar'),
  async (req, res, next) => {
    const groupId = req.params.id;
    let client;
    let uploadedPath = null;
    let committed = false;
    let commitAttempted = false;

    if (!validUUID(groupId)) {
      return res.status(400).json({ error: 'ID grup tidak valid.' });
    }

    try {
      const body = req.body || {};
      const hasName = Object.prototype.hasOwnProperty.call(body, 'name');
      const hasDescription = Object.prototype.hasOwnProperty.call(body, 'description');

      if (!hasName && !hasDescription && !req.file) {
        return res.status(400).json({ error: 'Tidak ada perubahan yang dikirim.' });
      }

      const name = hasName ? String(body.name).trim() : null;
      const description = hasDescription ? String(body.description).trim() : null;

      if (hasName && (!name || name.length > 60)) {
        return res.status(400).json({ error: 'Nama grup harus 1-60 karakter.' });
      }

      if (hasDescription && description.length > 200) {
        return res.status(400).json({ error: 'Deskripsi maksimal 200 karakter.' });
      }

      let newAvatarUrl = null;
      let newAvatar = null;
      if (req.file) {
        const mime = String(req.file.mimetype || '').split(';')[0].toLowerCase();

        if (!matchesMediaSignature(req.file.buffer, mime)) {
          return res.status(415).json({
            error: 'Isi foto tidak cocok dengan MIME type yang dikirim.'
          });
        }

        const ext = ({
          'image/jpeg': '.jpg',
          'image/png': '.png',
          'image/webp': '.webp',
          'image/gif': '.gif'
        })[mime];

        if (!ext) {
          return res.status(400).json({ error: 'Format foto tidak didukung.' });
        }

        const filename = `${crypto.randomUUID()}${ext}`;
        newAvatar = { filename, mime, data: req.file.buffer };
        newAvatarUrl =
          `${(process.env.PUBLIC_API_URL || 'https://alfath-global.kiospanel.my.id').replace(/\/+$/, '')}/group-avatars/${filename}`;
      }

      client = await pool.connect();
      await client.query('BEGIN');

      const group = await lockAndRefreshGroup(client, groupId);

      if (!group) {
        await client.query('ROLLBACK');
        if (uploadedPath) {
          await fs.promises.unlink(uploadedPath).catch(() => {});
          uploadedPath = null;
        }
        return res.status(404).json({ error: 'Grup tidak ditemukan.' });
      }

      const actor = await client.query(
        `SELECT member_role AS role FROM group_members
         WHERE group_id = $1 AND user_id = $2`,
        [groupId, req.user.id]
      );

      if (!actor.rows.length || !['owner', 'admin'].includes(actor.rows[0].role)) {
        await client.query('ROLLBACK');
        if (uploadedPath) {
          await fs.promises.unlink(uploadedPath).catch(() => {});
          uploadedPath = null;
        }
        return res.status(403).json({
          error: 'Hanya owner atau admin yang dapat mengedit grup.'
        });
      }

      const updated = await client.query(
        `UPDATE groups
         SET name = COALESCE($1, name),
             description = COALESCE($2, description),
             avatar_url = COALESCE($3, avatar_url)
         WHERE id = $4
         RETURNING id, name, description, avatar_url, owner_id, conversation_id`,
        [name, description, newAvatarUrl, groupId]
      );

      if (newAvatar) {
        await client.query(
          `INSERT INTO group_avatars (group_id, filename, mime_type, data)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (group_id) DO UPDATE
           SET filename = EXCLUDED.filename,
               mime_type = EXCLUDED.mime_type,
               data = EXCLUDED.data`,
          [groupId, newAvatar.filename, newAvatar.mime, newAvatar.data]
        );
      }

      const members = await client.query(
        `SELECT user_id FROM group_members WHERE group_id = $1`,
        [groupId]
      );

      commitAttempted = true;
      await client.query('COMMIT');
      committed = true;

      const updatedGroup = updated.rows[0];
      const updatePayload = {
        id: updatedGroup.id,
        name: updatedGroup.name,
        description: updatedGroup.description,
        avatar_url: updatedGroup.avatar_url
      };

      const groupUpdateTargets = [
        `conversation:${group.conversation_id}`,
        ...members.rows.map(member => `user:${member.user_id}`)
      ];

      io.to(groupUpdateTargets)
        .emit('group:updated', updatePayload);

      // Hapus avatar lama hanya setelah database berhasil diperbarui.
      if (newAvatarUrl && group.avatar_url) {
        try {
          const parsed = new URL(group.avatar_url);
          const match = parsed.pathname.match(
            /^\/uploads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif))$/i
          );

          if (match) {
            console.log('[Avatar] menghapus avatar lama:', match[1], 'grup', groupId);
            await fs.promises.unlink(path.join(uploadDir, match[1])).catch(error => {
              if (error.code !== 'ENOENT') {
                console.error('Gagal menghapus avatar grup lama:', error.message);
              }
            });
          }
        } catch (error) {
          console.error('URL avatar grup lama tidak valid:', error.message);
        }
      }

      res.json({
        success: true,
        group: updatedGroup
      });
    } catch (error) {
      if (client && !committed) {
        await client.query('ROLLBACK').catch(() => {});
      }

      if (uploadedPath && !commitAttempted) {
        await fs.promises.unlink(uploadedPath).catch(() => {});
      } else if (uploadedPath && !committed) {
        console.warn('[Avatar] hasil COMMIT tidak pasti, file dipertahankan:',
          path.basename(uploadedPath), 'grup', groupId);
      }

      next(error);
    } finally {
      if (client) client.release();
    }
  }
);

// LOGOUT

app.post('/api/auth/logout', authenticate, async (req, res, next) => {
  try {
    await pool.query(
      `UPDATE sessions
       SET revoked_at = NOW()
       WHERE id = $1`,
      [req.user.session_id]
    );

    res.json({
      message: 'Logout berhasil.'
    });

  } catch (error) {
    next(error);
  }
});

// PUBLIC CONFIG

app.get('/api/public-config', (req, res) => {
  res.json({
    appName: 'Alfath Global',
    maxImageSize: 2 * 1024 * 1024,
    maxGroupMembers: 10,
    maxRoomParticipants: 30
  });
});

// ERROR HANDLER

app.use((error, req, res, next) => {
  console.error('[Alfath API]', error.message);
  if (error instanceof multer.MulterError) {
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return res.status(status).json({
      error: error.code === 'LIMIT_FILE_SIZE' ? 'Ukuran file maksimal 100 MB.' : 'Lampiran tidak valid.'
    });
  }
  if (error.message === 'Format file tidak didukung.') {
    return res.status(415).json({ error: error.message });
  }
  res.status(500).json({ error: 'Terjadi kesalahan pada server.' });
});

// START SERVER

const PORT = process.env.PORT || 3001;

const io = new Server(httpServer, { cors: { origin: [...allowedOrigins], methods: ['GET', 'POST'] }, maxHttpBufferSize: 1e6 });
const onlineUsers = new Map();
const activeCalls = new Map();
const socketUsers = new Map();

io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('UNAUTHORIZED'));
    const result = await pool.query(`SELECT u.id, u.username FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>NOW() AND s.revoked_at IS NULL`, [hashToken(token)]);
    if (!result.rows.length) return next(new Error('UNAUTHORIZED'));
    socket.user = result.rows[0];
    next();
  } catch (error) { next(new Error('AUTH_FAILED')); }
});


function clearCall(call, notifyEvent = null, extra = {}) {
  if (!call) return;

  clearTimeout(call.timeout);

  if (notifyEvent) {
    io.to(`user:${call.from}`).emit(notifyEvent, {
      callId: call.id,
      ...extra
    });

    io.to(`user:${call.to}`).emit(notifyEvent, {
      callId: call.id,
      ...extra
    });
  }

  if (activeCalls.get(call.from) === call) {
    activeCalls.delete(call.from);
  }

  if (activeCalls.get(call.to) === call) {
    activeCalls.delete(call.to);
  }
}

// Broadcast pesan baru ke anggota percakapan dan semua perangkat pengirim.
async function publishConversationMessage(messageId, conversationId) {
  try {
    const result = await pool.query(
      `SELECT
         m.id,
         m.conversation_id,
         m.sender_id,
         m.body,
         m.message_type,
         m.attachment_url,
         m.attachment_type,
         m.created_at,
         m.edited_at,
         u.username AS sender_username,
         p.display_name AS sender_display_name,
         p.avatar_url AS sender_avatar_url
       FROM messages m
       JOIN users u ON u.id = m.sender_id
       LEFT JOIN user_profiles p ON p.user_id = u.id
       WHERE m.id = $1
         AND m.conversation_id = $2
         AND m.deleted_at IS NULL`,
      [messageId, conversationId]
    );

    if (result.rows.length) {
      const message = result.rows[0];

      io.to(`conversation:${conversationId}`)
        .to(`user:${message.sender_id}`)
        .emit('message:new', message);
    }
  } catch (error) {
    console.error('Gagal broadcast pesan:', error.message);
  }
}

io.on('connection', socket => {
  const uid = socket.user.id;

  socketUsers.set(socket.id, uid);

  if (!onlineUsers.has(uid)) {
    onlineUsers.set(uid, new Set());
  }

  onlineUsers.get(uid).add(socket.id);
  socket.join(`user:${uid}`);
  // Hanya izinkan room percakapan yang terakhir diminta socket.
  let activeConversationId = null;

  socket.on('conversation:join', async conversationId => {
    if (!validUUID(conversationId)) return;

    activeConversationId = conversationId;

    try {
      const membership = await pool.query(
        `SELECT 1
         FROM conversation_members
         WHERE conversation_id = $1 AND user_id = $2`,
        [conversationId, uid]
      );

      // Abaikan hasil query lama jika pengguna sudah berpindah room.
      if (activeConversationId !== conversationId) return;

      if (membership.rows.length) {
        await socket.join(`conversation:${conversationId}`);
      }
    } catch (error) {
      console.error('Gagal join room percakapan:', error.message);
    }
  });

  socket.on('conversation:leave', conversationId => {
    if (!validUUID(conversationId)) return;

    if (activeConversationId === conversationId) {
      activeConversationId = null;
    }

    socket.leave(`conversation:${conversationId}`);
  });

  socket.on('call:invite', payload => {
    const { to, mode, callId } = payload || {};

    if (
      !validUUID(to) ||
      to === uid ||
      !['audio', 'video'].includes(mode) ||
      !validUUID(callId)
    ) return;

    if (activeCalls.has(uid)) {
      socket.emit('call:busy', {
        callId,
        message: 'Kamu sedang dalam panggilan lain.'
      });
      return;
    }

    if (activeCalls.has(to)) {
      socket.emit('call:busy', {
        callId,
        message: 'Pengguna sedang dalam panggilan lain. Silakan coba lagi nanti.'
      });
      return;
    }

    if (!onlineUsers.has(to) || onlineUsers.get(to).size === 0) {
      socket.emit('call:unavailable', {
        callId,
        message: 'Pengguna sedang tidak online.'
      });
      return;
    }

    const call = {
      id: callId,
      from: uid,
      to,
      fromSocketId: socket.id,
      toSocketId: null,
      mode,
      status: 'ringing',
      timeout: null
    };

    activeCalls.set(uid, call);
    activeCalls.set(to, call);

    call.timeout = setTimeout(() => {
      if (activeCalls.get(uid) !== call) return;

      clearCall(call, 'call:ended', {
        reason: 'timeout',
        message: 'Panggilan tidak dijawab.'
      });
    }, 45000);

    io.to(`user:${to}`).emit('call:incoming', {
      callId,
      from: uid,
      username: socket.user.username,
      mode
    });

    socket.emit('call:ringing', { callId });
  });

  socket.on('call:accept', ({ callId } = {}) => {
    const call = activeCalls.get(uid);

    if (
      !call ||
      call.id !== callId ||
      call.to !== uid ||
      call.status !== 'ringing'
    ) return;

    clearTimeout(call.timeout);
    call.timeout = null;
    call.status = 'accepted';
    call.toSocketId = socket.id;

    // Beri tahu perangkat penerima lainnya bahwa panggilan sudah diangkat.
    socket.to(`user:${uid}`).emit('call:claimed', { callId });

    // Hanya socket pemanggil yang menerima notifikasi accepted.
    io.to(call.fromSocketId).emit('call:accepted', { callId });
  });

  socket.on('call:reject', ({ callId } = {}) => {
    const call = activeCalls.get(uid);

    if (
      !call ||
      call.id !== callId ||
      call.to !== uid ||
      call.status !== 'ringing'
    ) return;

    clearCall(call, 'call:rejected');
  });

  for (const event of ['call:offer', 'call:answer', 'call:ice']) {
    socket.on(event, payload => {
      const call = activeCalls.get(uid);

      if (
        !call ||
        call.id !== payload?.callId ||
        call.status !== 'accepted'
      ) return;

      const isCaller =
        uid === call.from && socket.id === call.fromSocketId;

      const isReceiver =
        uid === call.to && socket.id === call.toSocketId;

      // Offer hanya dari pemanggil, answer hanya dari penerima.
      if (event === 'call:offer' && !isCaller) return;
      if (event === 'call:answer' && !isReceiver) return;

      // ICE boleh dikirim kedua pihak, tetapi hanya dari socket aktif.
      if (event === 'call:ice' && !isCaller && !isReceiver) return;

      const targetSocketId = isCaller
        ? call.toSocketId
        : call.fromSocketId;

      if (!targetSocketId) return;

      io.to(targetSocketId).emit(event, {
        callId: payload.callId,
        ...(event === 'call:ice'
          ? { candidate: payload.candidate }
          : event === 'call:offer'
            ? { offer: payload.offer }
            : { answer: payload.answer }),
        from: uid
      });
    });
  }

  socket.on('call:end', ({ callId } = {}) => {
    const call = activeCalls.get(uid);

    if (
      !call ||
      call.id !== callId ||
      (socket.id !== call.fromSocketId && socket.id !== call.toSocketId)
    ) return;

    clearCall(call, 'call:ended');
  });

  socket.on('disconnect', () => {
    socketUsers.delete(socket.id);

    // Akhiri panggilan jika socket yang menjalankan WebRTC terputus.
    const call = activeCalls.get(uid);

    if (
      call &&
      (
        call.fromSocketId === socket.id ||
        call.toSocketId === socket.id
      )
    ) {
      clearCall(call, 'call:ended', {
        reason: 'disconnect'
      });
    }

    // Status online akun baru dihapus jika semua socket sudah terputus.
    const set = onlineUsers.get(uid);

    if (set) {
      set.delete(socket.id);

      if (set.size === 0) {
        onlineUsers.delete(uid);
      }
    }
  });
});

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`[Alfath Global] API listening on ${PORT}`);

  console.log(
    '[Alfath Global] DATABASE_URL loaded:',
    Boolean(process.env.DATABASE_URL)
  );
});

// SHUTDOWN

async function shutdown() {
  httpServer.close(async () => {
    await pool.end();
    process.exit(0);
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
