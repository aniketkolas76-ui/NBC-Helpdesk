// PIN sign-in, cookie sessions, roles and rate limiting.
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { HttpError, bad } = require('./util');

const scrypt = promisify(crypto.scrypt);
const SESSION_DAYS = 30;
const COOKIE = 'km_session';

const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

function checkPinFormat(pin, { strict = true } = {}) {
  if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) throw bad('PIN must be 6 digits');
  if (strict && (/^(\d)\1{5}$/.test(pin) || '0123456789012345'.includes(pin) || '9876543210987654'.includes(pin))) {
    throw bad('That PIN is too easy to guess');
  }
  return pin;
}

async function hashPin(pin, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: (await scrypt(pin, salt, 32)).toString('hex') };
}

async function findUserByPin(q, pin) {
  const users = await q('SELECT * FROM users WHERE active ORDER BY id');
  for (const user of users) {
    const { hash } = await hashPin(pin, user.pin_salt);
    if (crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(user.pin_hash, 'hex'))) return user;
  }
  return null;
}

async function createUser(q, { name, role, pin }) {
  const { salt, hash } = await hashPin(pin);
  const [row] = await q(
    'INSERT INTO users (name, role, pin_salt, pin_hash) VALUES ($1, $2, $3, $4) RETURNING id, name, role, active',
    [name, role, salt, hash]
  );
  return row;
}

async function startSession(q, req, res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await q('DELETE FROM sessions WHERE expires_at < now()');
  await q(
    `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '${SESSION_DAYS} days')`,
    [sha256(token), userId]
  );
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: req.secure,
    maxAge: SESSION_DAYS * 86400e3,
    path: '/',
  });
}

function readToken(req) {
  const match = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return match ? match[1] : null;
}

async function endSession(q, req, res) {
  const token = readToken(req);
  if (token) await q('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
  res.clearCookie(COOKIE, { path: '/' });
}

// Usage: allow('owner', 'counter'). With no arguments any signed-in user passes.
function makeAllow(db) {
  return (...roles) =>
    async (req, res, next) => {
      const token = readToken(req);
      const [user] = token
        ? await db.query(
            `SELECT u.id, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id
             WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active`,
            [sha256(token)]
          )
        : [];
      if (!user) throw new HttpError(401, 'Please sign in');
      if (roles.length && !roles.includes(user.role)) throw new HttpError(403, 'Your role cannot do this');
      req.user = user;
      next();
    };
}

// Fixed-window counter kept in memory (fine for a single server process).
function limiter(max, windowMs) {
  const hits = new Map();
  const get = (key) => {
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      if (hits.size > 5000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    return entry;
  };
  return {
    check(key, message) {
      if (get(key).count >= max) throw new HttpError(429, message);
    },
    hit(key) {
      get(key).count += 1;
    },
    undo(key) {
      const entry = get(key);
      if (entry.count > 0) entry.count -= 1;
    },
  };
}

module.exports = {
  checkPinFormat,
  hashPin,
  findUserByPin,
  createUser,
  startSession,
  endSession,
  makeAllow,
  limiter,
};
