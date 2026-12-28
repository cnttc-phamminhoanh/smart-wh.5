import { config } from './config.mjs';

/**
 * Nhận biết request đến từ mạng nội bộ hay từ Internet.
 *
 * Sơ đồ chạy thật: trình duyệt → nginx (cổng 8084) → API (127.0.0.1:4005).
 * Người ngoài thì đi thêm Cloudflare Tunnel: Cloudflare → cloudflared trên máy chủ → nginx.
 * Vì cloudflared nằm ngay trên máy chủ nên mọi request đều "trông như" từ 127.0.0.1 —
 * phải nhìn header mới phân biệt được:
 *   - có `cf-connecting-ip` / `cf-ray`  → đi qua Cloudflare, tức từ Internet;
 *   - không có, và IP khách là dải riêng (10.x / 172.16–31.x / 192.168.x) → mạng nội bộ.
 */

/** IP thật của người gọi (ưu tiên header do Cloudflare / nginx gắn). */
export const clientIp = (req) => {
  const cf = String(req.headers['cf-connecting-ip'] ?? '').trim();
  if (cf) return cf;
  const real = String(req.headers['x-real-ip'] ?? '').trim();
  if (real) return real;
  const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
  if (forwarded) return forwarded;
  return String(req.socket?.remoteAddress ?? '');
};

/* IPv4 viết trong IPv6 (::ffff:172.18.1.9) phải cắt đuôi trước khi so. */
const clean = (value) => String(value ?? '').trim().replace(/^::ffff:/i, '').toLowerCase();

const isPrivateIp = (value) => {
  const ip = clean(value);
  if (!ip) return false;
  if (ip === '::1' || ip.startsWith('127.')) return true;
  if (ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) return true;
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!parts) return false;
  const a = Number(parts[1]);
  const b = Number(parts[2]);
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
};

const ipToInt = (ip) => {
  const parts = clean(ip).split('.');
  if (parts.length !== 4) return null;
  let out = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    out = out * 256 + n;
  }
  return out;
};

/** Khớp dải khai báo kiểu `172.18.0.0/16`, hoặc một IP đơn `172.18.1.9`. */
const inNet = (ip, net) => {
  const [base, bitsRaw] = String(net).split('/');
  const target = ipToInt(ip);
  const start = ipToInt(base);
  if (target === null || start === null) return clean(ip) === clean(net);
  const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return ((target & mask) >>> 0) === ((start & mask) >>> 0);
};

/** Request này có đến từ mạng nội bộ không. */
export const isLanRequest = (req) => {
  if (req.headers['cf-connecting-ip'] || req.headers['cf-ray']) return false;
  const ip = clientIp(req);
  const nets = config.guest.lanNets ?? [];
  if (nets.length) return nets.some((net) => inNet(ip, net));
  return isPrivateIp(ip);
};

/** Có được dùng tài khoản khách ở request này không. */
export const guestAllowed = (req) => config.guest.enabled
  && (!config.guest.lanOnly || isLanRequest(req));

/**
 * Request này có đến từ HTTPS không.
 *
 * Hai lối vào cùng một máy chủ:
 *   - công khai: trình duyệt → Cloudflare (HTTPS) → cloudflared → nginx (http) → API;
 *   - nội bộ:    trình duyệt → http://172.18.1.5:8084 → nginx → API.
 * nginx luôn ghi X-Forwarded-Proto = http (nó chỉ thấy http), nên phải đọc thêm
 * CF-Visitor do Cloudflare gắn mới biết người dùng thật sự đang dùng HTTPS.
 */
export const isHttpsRequest = (req) => {
  const visitor = String(req.headers['cf-visitor'] ?? '');
  if (visitor) return /"scheme"\s*:\s*"https"/i.test(visitor);
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
  if (proto) return proto === 'https';
  return Boolean(req.secure);
};
