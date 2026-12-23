import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { useDatabase } from './config.mjs';

/**
 * Nguồn dữ liệu PO đang dùng — đổi được ngay trong lúc chạy, không cần khởi động lại.
 *
 *   'db'   : đọc danh sách PO từ ERP (SQL Server) — trạng thái bình thường.
 *   'demo' : đọc từ file dữ liệu mẫu `api/data/po-list.demo.json` để xem thử giao diện.
 *
 * Lựa chọn được ghi ra `api/data/data-mode.json` nên khởi động lại vẫn giữ nguyên.
 * Chỉ đổi phần dữ liệu PO (danh sách, gợi ý mã NPL, xuất Excel); tài khoản, kho F3
 * và dashboard vẫn lấy dữ liệu thật.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const MODE_FILE = path.join(here, '..', 'data', 'data-mode.json');

const readStored = () => {
  try {
    const parsed = JSON.parse(fs.readFileSync(MODE_FILE, 'utf8'));
    return parsed?.mode === 'demo' || parsed?.mode === 'db' ? parsed.mode : null;
  } catch {
    return null;
  }
};

/** Chưa cấu hình SQL Server thì luôn là dữ liệu mẫu. */
const fallback = () => (useDatabase ? 'db' : 'demo');
let mode = readStored() ?? fallback();
if (mode === 'db' && !useDatabase) mode = 'demo';

export const currentDataMode = () => mode;

/** Có đang đọc PO từ ERP không (dùng thay cho useDatabase trong phần PO). */
export const sqlData = () => useDatabase && mode === 'db';

export const dbConfigured = () => useDatabase;

/** Đổi nguồn dữ liệu. Chuyển về 'db' khi chưa cấu hình DB thì báo lỗi rõ ràng. */
export const setDataMode = (next) => {
  if (next !== 'db' && next !== 'demo') {
    const error = new Error('Chỉ nhận "db" hoặc "demo"');
    error.code = 'BAD_MODE';
    throw error;
  }
  if (next === 'db' && !useDatabase) {
    const error = new Error('Chưa cấu hình SQL Server trong .env (DB_SERVER) — không có dữ liệu thật để dùng');
    error.code = 'DB_NOT_CONFIGURED';
    throw error;
  }
  mode = next;
  try {
    fs.mkdirSync(path.dirname(MODE_FILE), { recursive: true });
    fs.writeFileSync(MODE_FILE, `${JSON.stringify({ mode, at: new Date().toISOString() }, null, 2)}\n`, 'utf8');
  } catch {
    /* không ghi được file thì vẫn đổi trong phiên đang chạy */
  }
  return mode;
};
