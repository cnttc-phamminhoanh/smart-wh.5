import fs from 'node:fs';

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Cổng API lấy theo api/.env để khỏi phải sửa hai nơi mỗi lần đổi cổng.
 * Không đọc được (chưa có file) thì dùng 3002 như trước.
 */
const readApiPort = () => {
  try {
    const text = fs.readFileSync(new URL('../api/.env', import.meta.url), 'utf8');
    const found = text.match(/^\s*PORT\s*=\s*(\d+)\s*$/m);
    return found ? found[1] : '3002';
  } catch {
    return '3002';
  }
};

// Có thể trỏ sang API khác khi chạy thử: API_TARGET=http://127.0.0.1:3099 npm run dev
const API_TARGET = process.env.API_TARGET ?? `http://127.0.0.1:${readApiPort()}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Mốc thời gian còn coi là API sống, khỏi dò /health liên tục. */
let aliveUntil = 0;
const ALIVE_TTL_MS = 500;

/**
 * API đã nghe cổng chưa? /health trả 200 (hoặc 503 khi chưa nối được DB) là coi như sống.
 * Lúc API vừa bật — nhất là khi chạy `node --watch` — cổng có thể đã mở nhưng process còn
 * đang khởi động lại, nên request đầu dễ bị ECONNRESET. Vì vậy dò trước rồi mới chuyển tiếp.
 */
const apiAlive = async (timeoutMs = 900) => {
  if (Date.now() < aliveUntil) return true;
  try {
    const response = await fetch(`${API_TARGET}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    const ok = response.ok || response.status === 503;
    // Sống thì nhớ nửa giây, khỏi dò lại cho từng request trong cùng một lượt tải trang.
    if (ok) aliveUntil = Date.now() + ALIVE_TTL_MS;
    return ok;
  } catch {
    return false;
  }
};

const waitForApi = async (deadlineMs = 8000) => {
  const startedAt = Date.now();
  let delay = 150;
  while (Date.now() - startedAt < deadlineMs) {
    if (await apiAlive()) return true;
    await sleep(delay);
    delay = Math.min(delay * 2, 1000);
  }
  return false;
};

/** Giữ request lại chờ API sẵn sàng, thay vì để proxy trả lỗi 500 ra trình duyệt. */
const apiWarmup = () => ({
  name: 'swh-api-warmup',
  apply: 'serve',
  configureServer(server) {
    // Vite vừa bật là dò API luôn, để lúc bạn mở trang thì API đã kịp nghe cổng.
    waitForApi(30000).then((ok) => {
      if (!ok) {
        server.config.logger.warn(
          `[vite] chưa thấy API ở ${API_TARGET} — nhớ chạy "npm run dev" trong thư mục api`,
        );
      }
    });

    server.middlewares.use(async (req, res, next) => {
      if (!req.url?.startsWith('/api')) return next();
      if (await apiAlive(600)) return next();

      server.config.logger.warn('[vite] API chưa sẵn sàng, chờ thêm một chút...');
      if (await waitForApi(10000)) return next();

      // Trả 503 (không phải 500) để giao diện biết là lỗi tạm thời và tự thử lại.
      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          error: {
            code: 'API_DOWN',
            message: 'API chưa chạy. Mở terminal trong thư mục api và chạy: npm run dev',
          },
        }),
      );
    });
  },
});

export default defineConfig({
  plugins: [react(), apiWarmup()],
  server: {
    port: 5175,
    proxy: {
      '/api': {
        target: API_TARGET,
        changeOrigin: true,
        configure: (proxy) => {
          // Proxy vừa lỗi = API đang tắt hoặc vừa khởi động lại. Bỏ ghi nhớ "đang sống"
          // để request kế tiếp chờ API thay vì đâm thẳng vào cổng trống rồi trả 500.
          proxy.on('error', () => {
            aliveUntil = 0;
          });
        },
      },
      '/health': {
        target: API_TARGET,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
