import { config, useBiDatabase } from './config.mjs';
import { refreshPositions } from './stock-pos.mjs';
import { syncPlacements } from './warehouse.mjs';
import { sqlData } from './data-mode.mjs';

/**
 * Đồng bộ số lượng tồn kho (bi_stock) vào bảng vị trí kệ `swh.wh_placements`.
 *
 * Vì sao chạy theo chu kỳ ở máy chủ: bi_stock đổi liên tục (nhập, xuất, chuyển kho),
 * bảng vị trí kệ phải giữ đúng số lượng như bi_stock thì thủ kho mới tin được sơ đồ.
 * Mỗi vòng: hỏi lại bi_stock → lô mới thêm dòng, lô đã có cập nhật số lượng,
 * lô hết tồn xoá dòng. Bật/tắt bằng STOCK_SYNC_MINUTES (0 = tắt).
 */

/* Dưới ngưỡng này coi như câu SQL trả thiếu dữ liệu → không đồng bộ, tránh xoá oan. */
const MIN_LOTS = 500;
/* Số lô tụt quá nửa so với vòng trước cũng coi là bất thường. */
const DROP_RATIO = 0.5;

let running = false;
let lastGoodLots = 0;
let lastRun = {
  at: '', ok: false, lots: 0, total: 0, pending: 0, note: 'chưa chạy', ms: 0,
};

export const stockSyncStatus = () => ({
  ...lastRun,
  minutes: config.stockSync.minutes,
  enabled: config.stockSync.enabled && useBiDatabase,
});

/** Một vòng đồng bộ. `force` = người dùng bấm tay, bỏ qua ngưỡng chống dữ liệu thiếu. */
export const runStockSync = async (note = 'auto', { force = false } = {}) => {
  if (!sqlData()) return { ...lastRun, note: 'chế độ dữ liệu mẫu — không đồng bộ vào dữ liệu thật' };
  if (!useBiDatabase) return { ...lastRun, note: 'chưa khai báo máy chủ tồn kho' };
  if (running) return { ...lastRun, note: 'đang chạy' };
  running = true;
  const started = Date.now();
  try {
    const rows = await refreshPositions();
    if (!force) {
      if (!rows || rows.length < MIN_LOTS) {
        lastRun = { ...lastRun, at: new Date().toISOString(), ok: false, note: 'dữ liệu tồn kho quá ít — bỏ qua' };
        return lastRun;
      }
      if (lastGoodLots && rows.length < lastGoodLots * DROP_RATIO) {
        lastRun = {
          ...lastRun,
          at: new Date().toISOString(),
          ok: false,
          note: `số lô tụt bất thường (${rows.length}/${lastGoodLots}) — bỏ qua`,
        };
        return lastRun;
      }
    }
    const out = await syncPlacements(rows);
    lastGoodLots = rows.length;
    lastRun = {
      at: new Date().toISOString(),
      ok: true,
      note,
      lots: rows.length,
      total: out.total ?? 0,
      pending: out.pending ?? 0,
      ms: Date.now() - started,
    };
    console.info('[stock-sync]', JSON.stringify(lastRun));
    return lastRun;
  } catch (error) {
    lastRun = {
      ...lastRun,
      at: new Date().toISOString(),
      ok: false,
      note: `lỗi: ${error.message}`,
      ms: Date.now() - started,
    };
    console.warn('[stock-sync]', lastRun.note);
    return lastRun;
  } finally {
    running = false;
  }
};

/** Bật vòng chạy nền: lần đầu sau khi máy chủ ổn định, sau đó mỗi N phút. */
export const startStockSync = () => {
  if (!config.stockSync.enabled || !useBiDatabase) {
    console.info('[stock-sync] tắt (STOCK_SYNC_MINUTES=0 hoặc chưa có máy chủ tồn kho)');
    return;
  }
  const every = Math.max(1, config.stockSync.minutes) * 60 * 1000;
  setTimeout(() => runStockSync('khởi động'), 25000);
  const timer = setInterval(() => runStockSync('định kỳ'), every);
  timer.unref?.();
  console.info(`[stock-sync] bật: đồng bộ mỗi ${config.stockSync.minutes} phút`);
};
