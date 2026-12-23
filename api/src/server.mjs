import cors from 'cors';
import express from 'express';

import { config, useBiDatabase, useDatabase } from './config.mjs';
import { currentDataMode } from './data-mode.mjs';
import { closeBiPool, closePool, pingBiDatabase, pingDatabase } from './db.mjs';
import { authRouter } from './auth.mjs';
import { adminRouter } from './admin.mjs';
import { apiRouter } from './routes.mjs';
import { warmStock } from './dashboard-stock.mjs';
import { demoStore } from './demo-store.mjs';

const app = express();

app.set('trust proxy', 1);
app.use(cors({ origin: config.corsOrigin, credentials: true }));
app.use(express.json({ limit: '1mb' }));

app.get('/health', async (_req, res) => {
  if (!useDatabase) {
    res.json({ ok: true, mode: 'demo' });
    return;
  }
  try {
    await pingDatabase();
    res.json({
      ok: true,
      mode: 'sql',
      dataMode: currentDataMode(),
      /* 'on' = đã khai báo máy chủ chứa bi_stock; chi tiết lỗi kết nối xem log máy chủ. */
      bi: useBiDatabase ? 'on' : 'off',
    });
  } catch (error) {
    res.status(503).json({ ok: false, mode: 'sql', message: error.message });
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
  res.status(status).json({
    error: {
      code: status < 500 && typeof error?.code === 'string' ? error.code : 'INTERNAL_ERROR',
      message: error?.message ?? 'Lỗi máy chủ',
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
