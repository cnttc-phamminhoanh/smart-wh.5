import cors from 'cors';
import express from 'express';

import { config, useBiDatabase, useDatabase } from './config.mjs';
import { currentDataMode } from './data-mode.mjs';
import { closeBiPool, closePool, pingBiDatabase, pingDatabase } from './db.mjs';
import { authRouter } from './auth.mjs';
import { adminRouter } from './admin.mjs';
import { apiRouter } from './routes.mjs';
import { warmStock } from './dashboard-stock.mjs';
import { startStockSync } from './stock-sync.mjs';
import { demoStore } from './demo-store.mjs';
import { installLifecycle, slowRequestLogger } from './lifecycle.mjs';
import { isHttpsRequest } from './net.mjs';

/* Bật "hộp đen" trước mọi thứ khác: từ đây về sau, mọi lỗi không ai bắt đều để lại dấu
   trong log (kèm RAM), thay vì chỉ một dòng "Failed running" không rõ nguyên nhân. */
installLifecycle();

const app = express();

/* Không gửi header "X-Powered-By: Express" — bớt manh mối cho người dò quét. */
app.disable('x-powered-by');

app.set('trust proxy', 1);
app.use(slowRequestLogger);

app.use(cors({ origin: config.corsOrigin, credentials: true }));
app.use(express.json({ limit: '1mb' }));

/**
 * Header bảo vệ tối thiểu cho các response của API.
 * Giao diện tĩnh do nginx phục vụ nên phần header đầy đủ (CSP, HSTS…) nằm trong
 * deploy/nginx-smart-wh.conf; ở đây chỉ cần chống đoán kiểu file và chống nhúng.
 */
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  /* HSTS chỉ có nghĩa với HTTPS; gửi cho lối http nội bộ là thừa. */
  if (config.production && config.auth.secureCookie && isHttpsRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

/** Request đến từ chính máy chủ (workflow deploy, script kiểm tra) hay từ ngoài. */
const isLocalRequest = (req) => {
  /* nginx đứng trước API nên mọi request đều "trông như" đến từ 127.0.0.1.
     Có header do proxy/Cloudflare gắn vào nghĩa là request đi qua internet. */
  const forwarded = req.headers['cf-connecting-ip'] || req.headers['x-real-ip'] || req.headers['x-forwarded-for'];
  if (forwarded) return false;
  const ip = String(req.socket?.remoteAddress ?? '');
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
};

app.get('/health', async (req, res) => {
  const local = isLocalRequest(req);
  if (!useDatabase) {
    res.json({ ok: true, mode: 'demo' });
    return;
  }
  try {
    await pingDatabase();
    /* Người ngoài chỉ nhận đúng một chữ "ok": không lộ đang nối ERP hay BI,
       không lộ chế độ dữ liệu, không lộ thông báo lỗi của driver SQL. */
    if (!local) {
      res.json({ ok: true });
      return;
    }
    res.json({
      ok: true,
      mode: 'sql',
      dataMode: currentDataMode(),
      /* 'on' = đã khai báo máy chủ chứa bi_stock; chi tiết lỗi kết nối xem log máy chủ. */
      bi: useBiDatabase ? 'on' : 'off',
    });
  } catch (error) {
    if (local) {
      res.status(503).json({ ok: false, mode: 'sql', message: error.message });
      return;
    }
    res.status(503).json({ ok: false });
  }
});

app.use('/api/auth', authRouter);
app.use('/api/admin', adminRouter);
app.use('/api', apiRouter);

app.use((_req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route không tồn tại' } });
});

app.use((error, _req, res, _next) => {
  const status = Number(error?.status) >= 400 ? Number(error.status) : 500;
  if (status >= 500) console.error('[api]', error);
  /* Lỗi 4xx là lỗi do người dùng nhập sai — giữ câu giải thích cho dễ dùng.
     Lỗi 5xx có thể chứa tên máy chủ SQL / câu truy vấn / đường dẫn nội bộ, nên khi
     chạy production chỉ trả một câu chung; chi tiết đã ghi vào log ở trên. */
  const hideDetail = status >= 500 && config.production;
  res.status(status).json({
    error: {
      code: status < 500 && typeof error?.code === 'string' ? error.code : 'INTERNAL_ERROR',
      message: hideDetail ? 'Lỗi máy chủ, vui lòng thử lại sau' : (error?.message ?? 'Lỗi máy chủ'),
    },
  });
});

const server = app.listen(config.port, config.host, () => {
  console.info(`[api] nghe tại http://${config.host}:${config.port}`);

  if (useDatabase) {
    console.info('[api] chế độ SQL Server:', config.db.server, config.db.database);
    // Mở sẵn kết nối ngay khi khởi động: request đầu tiên của người dùng không phải
    // chờ bắt tay với SQL Server (và không bị timeout/reset giữa đường).
    pingDatabase()
      .then(() => console.info('[api] đã kết nối SQL Server'))
      .catch((error) => console.warn('[api] chưa kết nối được SQL Server:', error.message));

    if (useBiDatabase) {
      console.info('[api] máy chủ tồn kho bi_stock:', config.biDb.server, config.biDb.database);
      pingBiDatabase()
        .then(() => {
          console.info('[api] đã kết nối máy chủ tồn kho');
          /* Nạp sẵn bảng tồn kho (~10 giây) ngay sau khi khởi động: người mở dashboard đầu tiên
             không phải chờ, và không bị rơi về số mẫu khi câu SQL chạy quá lâu. */
          warmStock();
        })
        .catch((error) => console.warn('[api] chưa kết nối được máy chủ tồn kho:', error.message));
    } else {
      console.info('[api] chưa khai báo máy chủ tồn kho (BI_DB_SERVER) — khối tồn kho dùng số mẫu');
    }

    /* Giữ số lượng trong bảng vị trí kệ luôn khớp bi_stock (mặc định 10 phút/lần). */
    startStockSync();
  } else if (demoStore.isReady()) {
    console.info('[api] chế độ DỮ LIỆU DEMO (chưa cấu hình DB_SERVER)');
  } else {
    console.warn('[api] thiếu api/data/po-list.demo.json — hãy chạy tools/build-demo-data.py');
  }
});

const shutdown = async () => {
  server.close();
  await Promise.all([
    closePool().catch(() => undefined),
    closeBiPool().catch(() => undefined),
  ]);
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
