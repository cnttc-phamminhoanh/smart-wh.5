import crypto from 'node:crypto';
import { Router } from 'express';

import { config, useDatabase } from './config.mjs';
import { currentDataMode } from './data-mode.mjs';
import { guestAllowed, isHttpsRequest } from './net.mjs';
import { checkStoredPassword, getUserLang } from './user-store.mjs';
import { authenticate, getLang, sessionUser, usersReady } from './users.mjs';

const COOKIE_NAME = 'swh_auth';

/**
 * Cờ "Secure" của cookie phải theo TỪNG request, không theo cấu hình chung.
 * Bật Secure mà người dùng vào bằng http nội bộ (172.18.1.5:8084) thì trình duyệt
 * vứt cookie đi: đăng nhập báo thành công rồi bị đẩy ngay ra trang đăng nhập.
 */
const secureCookieFor = (req) => config.auth.secureCookie && isHttpsRequest(req);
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
/* Đếm riêng theo IP: giới hạn cũ tính theo cặp IP + tên đăng nhập nên chỉ cần đổi
   tên là dò được vô hạn. Bộ đếm này chặn theo IP bất kể tên gì. */
const ipAttempts = new Map();
const IP_MAX_FAILS = 60;
/* Đếm riêng số lần xin phiên khách của một IP (không trộn với số lần đăng nhập sai,
   vì cả văn phòng dùng chung một IP Internet). */
const guestHits = new Map();
const GUEST_MAX_PER_WINDOW = 60;
/* Token đã đăng xuất (jti -> thời điểm hết hiệu lực). Không có danh sách này thì
   cookie cũ vẫn dùng được tới lúc hết hạn, kể cả sau khi người dùng bấm Đăng xuất. */
const revokedTokens = new Map();
/** Nhớ tạm trạng thái tài khoản 15 giây để mỗi request không phải hỏi DB một lần. */
const sessionCache = new Map();

/* Dọn rác định kỳ: trước đây các Map này chỉ được xoá khi gặp lại đúng khoá cũ,
   gửi nhiều tên đăng nhập lạ là bộ nhớ phình dần. */
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of loginAttempts) if (entry.resetAt <= now) loginAttempts.delete(key);
  for (const [key, entry] of ipAttempts) if (entry.resetAt <= now) ipAttempts.delete(key);
  for (const [key, entry] of guestHits) if (entry.resetAt <= now) guestHits.delete(key);
  for (const [key, exp] of revokedTokens) if (exp <= now) revokedTokens.delete(key);
  for (const [key, entry] of sessionCache) if (entry.until <= now) sessionCache.delete(key);
}, 5 * 60 * 1000).unref();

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

/** Giới hạn theo IP, độc lập với tên đăng nhập (chống đổi tên để dò mật khẩu). */
const ipKey = (req) => String(req.ip ?? req.socket?.remoteAddress ?? 'unknown');

const isIpRateLimited = (ip, now) => {
  const entry = ipAttempts.get(ip);
  if (!entry) return false;
  if (entry.resetAt <= now) {
    ipAttempts.delete(ip);
    return false;
  }
  return entry.count >= IP_MAX_FAILS;
};

const recordIpFailure = (ip, now) => {
  const entry = ipAttempts.get(ip);
  if (!entry || entry.resetAt <= now) {
    ipAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return;
  }
  entry.count += 1;
};

const sign = (payload) => {
  /* jti = mã phiên duy nhất, để lúc đăng xuất đưa đúng token đó vào danh sách thu hồi. */
  const withId = { ...payload, jti: payload.jti ?? crypto.randomUUID() };
  const body = Buffer.from(JSON.stringify(withId), 'utf8').toString('base64url');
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
    if (payload.jti && revokedTokens.has(payload.jti)) return null;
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
      res.clearCookie(COOKIE_NAME, { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookieFor(req) });
      res.status(401).json({ error: { code: 'SESSION_ENDED', message: 'Phiên đăng nhập đã kết thúc' } });
      return;
    }
    req.user = user;
    /* Cookie khách mang ra ngoài mạng nội bộ (chép cookie, mở bằng tên miền Internet)
       thì không dùng được: chặn ngay ở đây, không chỉ chặn lúc đăng nhập. */
    if (user.role === 'guest' && !guestAllowed(req)) {
      res.clearCookie(COOKIE_NAME, { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookieFor(req) });
      res.status(403).json({
        error: {
          code: 'GUEST_LAN_ONLY',
          message: 'Tài khoản khách chỉ dùng được trong mạng nội bộ công ty',
        },
      });
      return;
    }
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

/**
 * Tài khoản còn mật khẩu tạm (vừa được quản trị tạo / đặt lại) thì chỉ được đổi
 * mật khẩu, chưa được dùng phần còn lại. Trước đây cờ must_change chỉ hiện ở giao
 * diện, máy chủ vẫn cho dùng đầy đủ — nghĩa là tài khoản mật khẩu mặc định vẫn
 * làm được mọi thứ.
 */
export const requirePasswordChanged = (req, res, next) => {
  if (req.user?.mustChange && req.user.role !== 'guest') {
    res.status(428).json({
      error: {
        code: 'MUST_CHANGE_PASSWORD',
        message: 'Tài khoản đang dùng mật khẩu tạm, cần đổi mật khẩu trước khi tiếp tục',
      },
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
  const ip = ipKey(req);

  if (!config.auth.secret) {
    res.status(503).json({ error: { code: 'AUTH_DISABLED', message: 'Chưa cấu hình AUTH_SECRET' } });
    return;
  }

  /* Hai lớp: theo IP (không đổi tên được) và theo IP + tên (chặn dò một tài khoản). */
  if (isIpRateLimited(ip, now) || isRateLimited(key, now)) {
    res.status(429).json({
      error: { code: 'TOO_MANY_ATTEMPTS', message: 'Sai quá nhiều lần, thử lại sau 15 phút' },
    });
    return;
  }

  /* Tài khoản khách: kiểm tra trước DB, không phụ thuộc bảng swh.users. */
  if (config.guest.enabled
    && username === config.guest.username
    && equalString(password, config.guest.password)) {
    if (!guestAllowed(req)) {
      res.status(403).json({
        error: {
          code: 'GUEST_LAN_ONLY',
          message: 'Tài khoản khách chỉ dùng được trong mạng nội bộ công ty',
        },
      });
      return;
    }
    loginAttempts.delete(key);
    const token = sign({ u: username, r: 'guest', g: 1, exp: now + MAX_AGE_SECONDS * 1000 });
    res.cookie(COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureCookieFor(req),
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
        recordIpFailure(ip, now);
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
      ipAttempts.delete(ip);
      sessionCache.delete(user.id);
      const token = sign({ u: user.username, uid: user.id, r: user.role, tv: user.tokenVersion, exp: now + MAX_AGE_SECONDS * 1000 });
      res.cookie(COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: secureCookieFor(req),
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
      secure: secureCookieFor(req),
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
  /* Đưa token vừa dùng vào danh sách thu hồi: từ đây cookie cũ (nếu bị sao chép)
     không còn giá trị, thay vì sống tiếp tới lúc hết hạn. */
  if (payload?.jti) revokedTokens.set(payload.jti, payload.exp);
  if (payload?.uid) sessionCache.delete(payload.uid);
  res.clearCookie(COOKIE_NAME, { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookieFor(req) });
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
    Tắt bằng GUEST_ENABLED=false. Ngoài mạng nội bộ thì cũng trả "không có" để trang
    login ẩn nút khách (GUEST_LAN_ONLY). */
authRouter.get('/guest', (req, res) => {
  res.json({ enabled: guestAllowed(req) });
});

/** Đăng nhập khách một chạm: server tự cấp phiên, trình duyệt không cần biết mật khẩu. */
authRouter.post('/guest-login', (req, res) => {
  if (!config.guest.enabled) {
    res.status(403).json({ error: { code: 'GUEST_DISABLED', message: 'Tài khoản khách đang tắt' } });
    return;
  }
  if (!guestAllowed(req)) {
    res.status(403).json({
      error: {
        code: 'GUEST_LAN_ONLY',
        message: 'Tài khoản khách chỉ dùng được trong mạng nội bộ công ty',
      },
    });
    return;
  }
  /* Endpoint này không cần mật khẩu nên cũng phải có giới hạn, nếu không một máy
     có thể xin hàng nghìn phiên khách liên tục. */
  const ip = ipKey(req);
  const now = Date.now();
  const hit = guestHits.get(ip);
  if (hit && hit.resetAt > now && hit.count >= GUEST_MAX_PER_WINDOW) {
    res.status(429).json({
      error: { code: 'TOO_MANY_ATTEMPTS', message: 'Thử quá nhiều lần, quay lại sau 15 phút' },
    });
    return;
  }
  if (!hit || hit.resetAt <= now) guestHits.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  else hit.count += 1;
  const token = sign({ u: config.guest.username, r: 'guest', g: 1, exp: now + MAX_AGE_SECONDS * 1000 });
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookieFor(req),
    maxAge: MAX_AGE_SECONDS * 1000,
    path: '/',
  });
  res.json({
    user: guestProfile(),
    mode: currentDataMode() === 'demo' ? 'demo' : 'sql',
    lang: '',
  });
});
