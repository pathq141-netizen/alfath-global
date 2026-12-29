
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
  methods: ['GET', 'POST'],
  allowedHeaders: ['Content-Type', 'Authorization']
};
app.use(cors(corsOptions));

app.use(express.json({ limit: '100kb' }));
const uploadDir = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '../uploads'));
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

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: false,
  connectionTimeoutMillis: 10000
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
    try {
      const conversationId = req.params.id;

      if (!validUUID(conversationId)) {
        return res.status(400).json({
          error: 'ID percakapan tidak valid.'
        });
      }

      const membership = await pool.query(
        `SELECT 1
         FROM conversation_members
         WHERE conversation_id = $1
           AND user_id = $2`,
        [conversationId, req.user.id]
      );

      if (!membership.rows.length) {
        return res.status(403).json({
          error: 'Kamu bukan anggota percakapan ini.'
        });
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
      next(error);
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

      const membership = await pool.query(
        `SELECT 1
         FROM conversation_members
         WHERE conversation_id = $1
           AND user_id = $2`,
        [conversationId, req.user.id]
      );

      if (!membership.rows.length) {
        return res.status(403).json({
          error: 'Kamu bukan anggota percakapan ini.'
        });
      }

      const messageId = crypto.randomUUID();

      const result = await pool.query(
        `INSERT INTO messages
         (id, conversation_id, sender_id, body, message_type)
         VALUES ($1, $2, $3, $4, 'text')
         RETURNING
           id,
           conversation_id,
           sender_id,
           body,
           message_type,
           created_at`,
        [
          messageId,
          conversationId,
          req.user.id,
          body
        ]
      );

      res.status(201).json({
        message: result.rows[0]
      });

    } catch (error) {
      next(error);
    }
  }
);

// SEND ONE MEDIA FILE OR ONE VOICE NOTE PER MESSAGE
app.post('/api/conversations/:id/attachments', authenticate, chatLimiter, upload.single('file'), async (req, res, next) => {
  try {
    const conversationId = req.params.id;
    if (!validUUID(conversationId)) return res.status(400).json({ error: 'ID percakapan tidak valid.' });
    if (!req.file) return res.status(400).json({ error: 'Pilih satu file terlebih dahulu.' });
    const membership = await pool.query('SELECT 1 FROM conversation_members WHERE conversation_id=$1 AND user_id=$2', [conversationId, req.user.id]);
    if (!membership.rows.length) return res.status(403).json({ error: 'Kamu bukan anggota percakapan ini.' });
    const isVoice = String(req.body.kind || '') === 'voice';
    const baseMime = String(req.file.mimetype || '').split(';')[0].toLowerCase();
    const type = isVoice ? 'audio' : baseMime.startsWith('image/') ? 'image' : baseMime.startsWith('video/') ? 'video' : null;
    if (!type || (isVoice && !baseMime.startsWith('audio/'))) return res.status(400).json({ error: 'Jenis media tidak sesuai.' });
    if (!matchesMediaSignature(req.file.buffer, baseMime)) return res.status(415).json({ error: 'Isi file tidak cocok dengan MIME type yang dikirim.' });
    const ext = ({'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp','image/gif':'.gif','video/mp4':'.mp4','video/webm':'.webm','video/quicktime':'.mov','audio/webm':'.webm','audio/ogg':'.ogg','audio/mpeg':'.mp3','audio/mp4':'.m4a','audio/wav':'.wav'})[baseMime];
    if (!ext) return res.status(400).json({ error: 'Ekstensi file tidak didukung.' });
    const filename = `${crypto.randomUUID()}${ext}`;
    await fs.promises.writeFile(path.join(uploadDir, filename), req.file.buffer, { flag: 'wx' });
    const mediaUrl = `${(process.env.PUBLIC_API_URL || 'https://alfath-global.kiospanel.my.id').replace(/\/+$/, '')}/uploads/${filename}`;
    const result = await pool.query(
      `INSERT INTO messages (id, conversation_id, sender_id, body, message_type, attachment_url, attachment_type)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING id, conversation_id, sender_id, body, message_type, attachment_url, attachment_type, created_at`,
      [crypto.randomUUID(), conversationId, req.user.id, isVoice ? 'Pesan suara' : '', type, mediaUrl, req.file.mimetype]
    );
    res.status(201).json({ message: result.rows[0] });
  } catch (error) { next(error); }
});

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

io.on('connection', socket => {
  const uid = socket.user.id;

  socketUsers.set(socket.id, uid);

  if (!onlineUsers.has(uid)) {
    onlineUsers.set(uid, new Set());
  }

  onlineUsers.get(uid).add(socket.id);
  socket.join(`user:${uid}`);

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
