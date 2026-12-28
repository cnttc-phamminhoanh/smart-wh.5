import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Giữ bản dữ liệu nặng đã tính ra ổ đĩa, để máy chủ khởi động lại là có số dùng ngay.
 *
 * Vì sao cần:
 * - Bảng "Cập nhật vị trí tồn kho" và "Chi tiết tồn kho" phải hỏi ERP qua linked server,
 *   mỗi lượt 20–30 giây. Trước đây chỉ giữ trong bộ nhớ, nên mỗi lần máy chủ chạy lại
 *   (sửa code, deploy, pm2 reload) là người mở đầu tiên phải chờ trọn lượt đó.
 * - Nay lưu xuống api/data/cache/<tên>.json. Vừa bật lên là đọc bản cũ ra dùng ngay,
 *   rồi tự nạp bản mới phía sau — người dùng không bao giờ ngồi chờ 20–30 giây nữa.
 *
 * Bản cũ vẫn là số ERP thật, chỉ chậm hơn một nhịp; thời điểm tính được ghi kèm (`at`)
 * để giao diện biết số liệu cập nhật lúc nào.
 */
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'cache');

/** Đọc bản đã lưu. Hỏng file / chưa có thì trả null, tuyệt đối không làm máy chủ dừng. */
export const readCache = (name) => {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(DIR, `${name}.json`), 'utf8'));
    if (!parsed || typeof parsed.at !== 'number' || !parsed.payload) return null;
    return { at: parsed.at, payload: parsed.payload };
  } catch {
    return null;
  }
};

/** Ghi bản mới: ghi ra file tạm rồi đổi tên, đang ghi giữa chừng mất điện cũng không hỏng bản cũ. */
export const writeCache = async (name, payload) => {
  const tmp = path.join(DIR, `${name}.${process.pid}.tmp`);
  try {
    await fsp.mkdir(DIR, { recursive: true });
    await fsp.writeFile(tmp, JSON.stringify({ at: Date.now(), payload }), 'utf8');
    await fsp.rename(tmp, path.join(DIR, `${name}.json`));
  } catch {
    /* Ổ đĩa đầy hoặc không có quyền ghi: bỏ qua, bộ nhớ vẫn chạy bình thường. */
    try { await fsp.unlink(tmp); } catch { /* không có file tạm thì thôi */ }
  }
};