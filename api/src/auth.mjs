import crypto from 'node:crypto';
import { Router } from 'express';

import { config, useDatabase } from './config.mjs';
import { currentDataMode } from './data-mode.mjs';
import { checkStoredPassword, getUserLang } from './user-store.mjs';
import { authenticate, getLang, sessionUser, usersReady } from './users.mjs';

const COOKIE_NAME = 'swh_auth';
const MAX_AGE_SECONDS = Math.round(config.auth.ttlHours * 3600);
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 20;
const SESSION_CACHE_MS = 15000;

/**
 * Tài khoản khách dùng chung: không nằm trong bảng swh.users, chỉ để xem dữ liệu.
 * Mọi thao tác ghi đều bị chặn bằng requireWrite bên dưới.
 */
const guestProfile = () => ({
  id: null,
  username: config.guest.username,
  displayName: 'Khách',
  role: 'guest',
  mustChange: false,
});

const loginAttempts = new Map();
/** Nhớ tạm trạng thái tài khoản 15 giây để mỗi request không phải hỏi DB một lần. */
const sessionCache = new Map();

/**
 * Ngôn ngữ chính của tài khoản: đọc trong swh.users.lang (đi theo tài khoản, không
 * theo trình duyệt). Chưa có cột (chưa chạy 21-user-lang.sql) hoặc tài khoản khách
 * thì đọc file JSON như trước.
 */
const langFor = async (user) => {
  if (user?.id) {
    try {
      const stored = await getLang(user.id);
      if (stored) return stored;
    } catch {
      /* cột chưa có — rơi về file JSON */
    }
  }
  return getUserLang(user?.username) || '';
};

const clientKey = (req, username) =>
  `${req.ip ?? req.socket?.remoteAddress ?? 'unknown'}|${String(username ?? '').trim().toLowerCase()}`;

const isRateLimited = (key, now) => {
  const entry = loginAttempts.get(key);
  if (!entry) return false;
  if (entry.resetAt <= now) {
    loginAttempts.delete(key);
    return false;
  }
  return entry.count >= LOGIN_MAX_ATTEMPTS;
};

const recordFailure = (key, now) => {
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return;
  }
  entry.count += 1;
};

const sign = (payload) => {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', config.auth.secret)
    .update(body)
    .digest('base64url');
  return `${body}.${signature}`;
};

const verify = (token) => {
  const [body, signature] = String(token ?? '').split('.');
  if (!body || !signature) return null;
  const expected = crypto
    .createHmac('sha256', config.auth.secret)
    .update(body)
    .digest('base64url');
  if (signature.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload?.u || !payload?.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
};

const readCookie = (req) => {
  const raw = req.headers.cookie;
  if (!raw) return '';
  for (const part of raw.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE_NAME) return decodeURIComponent(rest.join('='));
  }
  return '';
};

const equalString = (a, b) => {
  const left = Buffer.from(String(a), 'utf8');
  const right = Buffer.from(String(b), 'utf8');
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
};

/** Tài khoản còn hiệu lực không (bị chặn hoặc đã đổi vai trò thì phiên cũ mất hiệu lực). */
const currentSession = async (payload) => {
  if (payload.g) return config.guest.enabled ? guestProfile() : null;
  if (!useDatabase || !(await usersReady())) {
    return { id: null, username: payload.u, displayName: null, role: 'admin', mustChange: false };
  }
  if (!payload.uid) return null;

  const cached = sessionCache.get(payload.uid);
  const now = Date.now();
  let user;
  if (cached && cached.until > now) {
    user = cached.user;
  } else {
    user = await sessionUser(payload.uid);
    sessionCache.set(payload.uid, { user, until: now + SESSION_CACHE_MS });
  }

  if (!user || user.status !== 'active') return null;
  // token_version đổi = admin đã chặn / đổi vai trò / đặt lại mật khẩu → phiên cũ hết hiệu lực.
  if (payload.tv !== undefined && payload.tv !== user.tokenVersion) return null;
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    mustChange: user.mustChange,
  };
};

export const clearSessionCache = () => sessionCache.clear();

export const requireAuth = async (req, res, next) => {
  const payload = verify(readCookie(req));
  if (!payload) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Chưa đăng nhập' } });
    return;
  }
  try {
    const user = await currentSession(payload);
    if (!user) {
      res.clearCookie(COOKIE_NAME, { path: '/' });
      res.status(401).json({ error: { code: 'SESSION_ENDED', message: 'Phiên đăng nhập đã kết thúc' } });
      return;
    }
    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
};

/** Chỉ quản trị hệ thống mới được gọi. */
export const requireAdmin = (req, res, next) => {
  if (req.user?.role !== 'admin') {
    res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Chỉ quản trị hệ thống được làm việc này' } });
    return;
  }
  next();
};

/** Tài khoản khách chỉ được xem: chặn mọi thao tác ghi. */
export const requireWrite = (req, res, next) => {
  if (req.user?.role === 'guest') {
    res.status(403).json({
      error: { code: 'READ_ONLY', message: 'Tài khoản khách chỉ được xem dữ liệu' },
    });
    return;
  }
  next();
};

export const authRouter = Router();

authRouter.post('/login', async (req, res, next) => {
  const username = String(req.body?.username ?? '').trim();
  const password = String(req.body?.password ?? '');
  const now = Date.now();
  const key = clientKey(req, username);

  if (!config.auth.secret) {
    res.status(503).json({ error: { code: 'AUTH_DISABLED', message: 'Chưa cấu hình AUTH_SECRET' } });
    return;
  }

  if (isRateLimited(key, now)) {
    res.status(429).json({
      error: { code: 'TOO_MANY_ATTEMPTS', message: 'Sai quá nhiều lần, thử lại sau 15 phút' },
    });
    return;
  }

  /* Tài khoản khách: kiểm tra trước DB, không phụ thuộc bảng swh.users. */
  if (config.guest.enabled
    && username === config.guest.username
    && equalString(password, config.guest.password)) {
    loginAttempts.delete(key);
    const token = sign({ u: username, r: 'guest', g: 1, exp: now + MAX_AGE_SECONDS * 1000 });
    res.cookie(COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.auth.secureCookie,
      maxAge: MAX_AGE_SECONDS * 1000,
      path: '/',
    });
    res.json({
      user: guestProfile(),
      mode: currentDataMode() === 'demo' ? 'demo' : 'sql',
      lang: getUserLang(username) || '',
    });
    return;
  }

  try {
    if (useDatabase && (await usersReady())) {
      const result = await authenticate(username, password);
      if (!result.ok) {
        recordFailure(key, now);
        if (result.reason === 'BLOCKED') {
          res.status(403).json({
            error: { code: 'ACCOUNT_BLOCKED', message: 'Tài khoản đã bị chặn. Liên hệ quản trị hệ thống.' },
          });
          return;
        }
        res.status(401).json({
          error: { code: 'INVALID_CREDENTIALS', message: 'Tài khoản hoặc mật khẩu không đúng' },
        });
        return;
      }

      const user = result.user;
      loginAttempts.delete(key);
      sessionCache.delete(user.id);
      const token = sign({ u: user.username, uid: user.id, r: user.role, tv: user.tokenVersion, exp: now + MAX_AGE_SECONDS * 1000 });
      res.cookie(COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: config.auth.secureCookie,
        maxAge: MAX_AGE_SECONDS * 1000,
        path: '/',
      });
      res.json({
        user: {
          id: user.id,
          username: user.username,
          displayName: user.displayName,
          role: user.role,
          mustChange: user.mustChange,
        },
        mode: currentDataMode() === 'demo' ? 'demo' : 'sql',
        lang: await langFor(user),
      });
      return;
    }

    // Chế độ chưa nối SQL Server: một tài khoản trong .env như trước.
    const stored = checkStoredPassword(username, password);
    const valid = equalString(username, config.auth.username)
      && (stored === null ? equalString(password, config.auth.password) : stored);

    if (!valid) {
      recordFailure(key, now);
      res.status(401).json({
        error: { code: 'INVALID_CREDENTIALS', message: 'Tài khoản hoặc mật khẩu không đúng' },
      });
      return;
    }

    loginAttempts.delete(key);
    const token = sign({ u: username, r: 'admin', exp: now + MAX_AGE_SECONDS * 1000 });
    res.cookie(COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.auth.secureCookie,
      maxAge: MAX_AGE_SECONDS * 1000,
      path: '/',
    });
    res.json({
      user: { id: null, username, displayName: null, role: 'admin', mustChange: false },
      mode: 'demo',
      lang: getUserLang(username) || '',
    });
  } catch (error) {
    next(error);
  }
});

authRouter.post('/logout', (req, res) => {
  const payload = verify(readCookie(req));
  if (payload?.uid) sessionCache.delete(payload.uid);
  res.clearCookie(COOKIE_NAME, { path: '/' });
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, async (req, res, next) => {
  try {
    res.json({
      user: req.user,
      mode: currentDataMode() === 'demo' ? 'demo' : 'sql',
      lang: await langFor(req.user),
    });
  } catch (error) {
    next(error);
  }
});

/** Trang login hỏi xem có bật tài khoản khách không (không trả tài khoản/mật khẩu).
    Tắt bằng GUEST_ENABLED=false. */
authRouter.get('/guest', (req, res) => {
  res.json({ enabled: config.guest.enabled });
});

/** Đăng nhập khách một chạm: server tự cấp phiên, trình duyệt không cần biết mật khẩu. */
authRouter.post('/guest-login', (req, res) => {
  if (!config.guest.enabled) {
    res.status(403).json({ error: { code: 'GUEST_DISABLED', message: 'Tài khoản khách đang tắt' } });
    return;
  }
  const token = sign({ u: config.guest.username, r: 'guest', g: 1, exp: Date.now() + MAX_AGE_SECONDS * 1000 });
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.auth.secureCookie,
    maxAge: MAX_AGE_SECONDS * 1000,
    path: '/',
  });
  res.json({
    user: guestProfile(),
    mode: currentDataMode() === 'demo' ? 'demo' : 'sql',
    lang: '',
  });
});
