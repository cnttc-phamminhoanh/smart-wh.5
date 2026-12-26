import 'dotenv/config';

const env = process.env;

const asBool = (value, fallback) =>
  value === undefined || value === '' ? fallback : String(value).toLowerCase() === 'true';

const asNumber = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const config = {
  host: env.API_HOST || '127.0.0.1',
  port: asNumber(env.PORT, 3002),
  /* Chạy trên máy chủ thật (pm2 đặt NODE_ENV=production). Dùng để ẩn chi tiết lỗi
     và bật các header chỉ có nghĩa khi đã có HTTPS. */
  production: String(env.NODE_ENV ?? '').toLowerCase() === 'production',
  corsOrigin: env.CORS_ORIGIN || 'http://localhost:5175',
  auth: {
    username: String(env.AUTH_USER ?? '').trim(),
    password: env.AUTH_PASSWORD ?? '',
    secret: env.AUTH_SECRET || '',
    ttlHours: asNumber(env.AUTH_TTL_HOURS, 24),
    secureCookie: asBool(env.COOKIE_SECURE, false),
  },
  /* Tài khoản khách dùng chung, chỉ xem dữ liệu — để cấp quản lý vẫn vào được
     khi tài khoản riêng gặp sự cố. Tắt bằng GUEST_ENABLED=false. */
  guest: {
    enabled: asBool(env.GUEST_ENABLED, true),
    username: String(env.GUEST_USER ?? 'guest').trim() || 'guest',
    password: env.GUEST_PASSWORD ?? 'Guest@2026',
    /* Chỉ cho dùng tài khoản khách khi máy người dùng ở trong mạng nội bộ công ty.
       Người vào bằng tên miền Internet (qua Cloudflare) không dùng được tài khoản này.
       Muốn mở lại cho cả bên ngoài: GUEST_LAN_ONLY=false. */
    lanOnly: asBool(env.GUEST_LAN_ONLY, true),
    /* Dải mạng nội bộ được phép, cách nhau bằng dấu phẩy. Để trống = mọi dải riêng
       (10.x, 172.16–31.x, 192.168.x) và chính máy chủ. Ví dụ: 172.18.0.0/16,192.168.1.0/24 */
    lanNets: String(env.GUEST_LAN_NETS ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean),
  },
  db: {
    server: env.DB_SERVER || '',
    port: asNumber(env.DB_PORT, 1433),
    database: env.DB_NAME ?? '',
    user: env.DB_USER || undefined,
    password: env.DB_PASSWORD || undefined,
    domain: env.DB_DOMAIN || undefined,
    encrypt: asBool(env.DB_ENCRYPT, false),
    trustServerCertificate: asBool(env.DB_TRUST_CERT, true),
    options: {
      requestTimeout: 60000,
      ...(env.DB_INSTANCE ? { instanceName: env.DB_INSTANCE } : {}),
    },
  },
  /* Máy chủ SQL thứ hai — nơi đặt bảng tồn kho bi_stock (khác máy chủ ERP).
     Để trống BI_DB_SERVER thì phần tồn kho coi như chưa nối và dashboard giữ số mẫu.
     Tài khoản: để trống BI_DB_USER / BI_DB_PASSWORD thì dùng luôn tài khoản của ERP
     (cùng một login + mật khẩu trên cả hai máy chủ, cho dễ quản lý). */
  biDb: {
    server: env.BI_DB_SERVER || '',
    port: asNumber(env.BI_DB_PORT, 1433),
    database: env.BI_DB_NAME ?? '',
    user: env.BI_DB_USER || env.DB_USER || undefined,
    password: env.BI_DB_PASSWORD || env.DB_PASSWORD || undefined,
    domain: env.BI_DB_DOMAIN || env.DB_DOMAIN || undefined,
    encrypt: asBool(env.BI_DB_ENCRYPT, false),
    trustServerCertificate: asBool(env.BI_DB_TRUST_CERT, true),
    options: {
      requestTimeout: 60000,
      ...(env.BI_DB_INSTANCE ? { instanceName: env.BI_DB_INSTANCE } : {}),
    },
  },
  /* Đồng bộ số lượng tồn kho (bi_stock) vào bảng vị trí kệ mỗi N phút.
     STOCK_SYNC_MINUTES=0 để tắt (khi đó chỉ đồng bộ lúc bấm tay trên giao diện). */
  stockSync: {
    minutes: asNumber(env.STOCK_SYNC_MINUTES ?? env.STOCK_SYNC_MIN, 10),
    enabled: env.STOCK_SYNC_MINUTES === undefined && env.STOCK_SYNC_MIN === undefined
      ? true
      : asNumber(env.STOCK_SYNC_MINUTES ?? env.STOCK_SYNC_MIN, 10) > 0,
  },
};


/** Có cấu hình SQL Server hay chưa. Chưa có thì chạy bằng dữ liệu demo. */
export const useDatabase = Boolean(config.db.server);

/** Máy chủ tồn kho (bi_stock) đã khai báo chưa. */
export const useBiDatabase = Boolean(config.biDb.server && config.biDb.database);
