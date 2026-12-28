import { query } from './db.mjs';
import { sqlData } from './data-mode.mjs';
import { demoStore } from './demo-store.mjs';

/**
 * "Chờ chọn ô kệ để trừ tồn".
 *
 * Khi tồn kho của một lô giảm mà lô đó đang nằm ở NHIỀU ô kệ, hệ thống không tự
 * đoán phải trừ ô nào (trừ đều theo tỷ lệ là đoán). Thay vào đó nó ghi một việc
 * chờ vào hộp thông báo; thủ kho mở danh sách, chọn ô + số lượng rồi mới trừ thật
 * trong `swh.wh_placements`.
 *
 * Chỗ lưu: `swh.user_events` — bảng nhật ký có sẵn, vì tài khoản ứng dụng
 * (swh_app) không có quyền CREATE TABLE. Dùng một username hệ thống riêng:
 *   - action 'deduct_open' : việc đang chờ, detail = JSON của lô + các ô đang giữ hàng
 *   - action 'deduct_done' : đã chọn xong, detail = { src: <id việc>, picks: [...], by }
 * Một lô × một kho chỉ có tối đa MỘT việc đang chờ: vòng đồng bộ sau gặp lại
 * thì cập nhật số mới vào chính dòng đó thay vì tạo thêm.
 */

const KEY_USER = '__stock__';
const OPEN = 'deduct_open';
const DONE = 'deduct_done';

/** Mệnh đề "việc còn mở" — list / tìm việc cũ / chốt / đóng việc đều dùng chung. */
const OPEN_WHERE = `e.username = @user AND e.action = @open
      AND NOT EXISTS (
        SELECT 1 FROM swh.user_events d
        WHERE d.username = @user AND d.action = @done
          AND TRY_CAST(JSON_VALUE(d.detail, '$.src') AS bigint) = e.id)`;

const r3 = (value) => Math.round((Number(value) || 0) * 1000) / 1000;
const clip = (text, max) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const parseDetail = (text) => {
  try {
    const value = JSON.parse(String(text ?? ''));
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
};

const httpError = (status, code, message) => {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
};

const mapTask = (row) => {
  const detail = parseDetail(row.detail);
  const cells = (Array.isArray(detail.cells) ? detail.cells : []).map((cell) => ({
    loc: String(cell.loc ?? ''),
    qty: r3(cell.qty),
  }));
  return {
    id: Number(row.id),
    at: row.at instanceof Date ? row.at.toISOString() : (row.at ?? null),
    st: String(detail.st ?? ''),
    matNo: String(detail.mat ?? ''),
    matName: String(detail.name ?? ''),
    lot: String(detail.lot ?? ''),
    unit: String(detail.unit ?? ''),
    sum: r3(detail.sum),
    qty: r3(detail.qty),
    need: r3(detail.need),
    cells,
    note: String(detail.note ?? ''),
  };
};

/** Các việc còn mở (mới nhất trước) — danh sách và vòng dọn việc cũ dùng chung. */
const selectOpenTasks = () => query(`
    SELECT e.id, e.detail, e.at
    FROM swh.user_events e
    WHERE ${OPEN_WHERE}
    ORDER BY e.id DESC`, { user: KEY_USER, open: OPEN, done: DONE });

/** Danh sách việc đang chờ (mới nhất trước) + số ô phải chọn. */
export const listDeductTasks = async () => {
  /* Chế độ dữ liệu mẫu: trả danh sách trong file mẫu, không truy vấn bảng thật. */
  if (!sqlData()) {
    const list = Array.isArray(demoStore.allStockTasks()?.deduct)
      ? demoStore.allStockTasks().deduct
      : [];
    return { items: list, total: list.length };
  }
  const rows = await selectOpenTasks();
  const items = rows.map(mapTask);
  return { items, total: items.length };
};

/**
 * Ghi (hoặc cập nhật) một việc chờ cho lô. Trả về null nếu không cần trừ gì.
 * `cells` là ảnh chụp các ô đang giữ hàng tại thời điểm phát hiện.
 */
export const saveDeductTask = async ({
  st = '', mat = '', name = '', lot = '', unit = '',
  qty = 0, sum = 0, cells = [], note = '',
} = {}) => {
  const matNo = clip(mat, 120);
  const madeLot = clip(lot, 100);
  const stNo = clip(st, 10);
  if (!matNo || !madeLot || !stNo) return null;

  const sumQty = r3(sum);
  const newQty = r3(qty);
  const need = r3(sumQty - newQty);
  if (need <= 0) return null;

  const payload = {
    st: stNo,
    mat: matNo,
    name: clip(name, 300),
    lot: madeLot,
    unit: clip(unit, 20),
    sum: sumQty,
    qty: newQty,
    need,
    cells: (Array.isArray(cells) ? cells : [])
      .filter((cell) => cell?.loc)
      .map((cell) => ({ loc: clip(cell.loc, 40).toUpperCase(), qty: r3(cell.qty) })),
    note: clip(note, 200),
  };
  const detail = JSON.stringify(payload);

  const existed = await query(`
    SELECT TOP 1 e.id
    FROM swh.user_events e
    WHERE e.username = @user AND e.action = @open
      AND JSON_VALUE(e.detail, '$.mat') = @mat
      AND JSON_VALUE(e.detail, '$.lot') = @lot
      AND JSON_VALUE(e.detail, '$.st') = @st
      AND NOT EXISTS (
        SELECT 1 FROM swh.user_events d
        WHERE d.username = @user AND d.action = @done
          AND TRY_CAST(JSON_VALUE(d.detail, '$.src') AS bigint) = e.id)
    ORDER BY e.id DESC`,
  { user: KEY_USER, open: OPEN, done: DONE, mat: matNo, lot: madeLot, st: stNo });

  if (existed?.[0]?.id) {
    await query(`
      UPDATE swh.user_events SET detail = @detail, at = sysutcdatetime() WHERE id = @id`,
    { detail, id: Number(existed[0].id) });
    return { id: Number(existed[0].id), updated: true };
  }

  const inserted = await query(`
    INSERT INTO swh.user_events (username, actor, action, detail)
    OUTPUT INSERTED.id
    VALUES (@user, @actor, @open, @detail)`,
  { user: KEY_USER, actor: 'stock-sync', open: OPEN, detail });
  return { id: Number(inserted?.[0]?.id ?? 0), updated: false };
};

/**
 * Chốt việc: trừ đúng các ô người dùng chọn rồi đóng việc lại.
 * `picks` = [{ loc, qty }]; tổng phải bằng `need` của việc.
 */
export const resolveDeductTask = async ({ id, picks = [], by = '' } = {}) => {
  if (!sqlData()) throw httpError(503, 'DEMO', 'Chế độ dữ liệu mẫu — không ghi vào dữ liệu thật');
  const taskId = Number(id);
  if (!Number.isFinite(taskId) || taskId <= 0) throw httpError(400, 'BAD_ID', 'Thiếu mã việc');

  const rows = await query(`
    SELECT e.id, e.detail
    FROM swh.user_events e
    WHERE e.id = @id AND ${OPEN_WHERE}`,
  { id: taskId, user: KEY_USER, open: OPEN, done: DONE });
  if (!rows.length) throw httpError(404, 'NOT_FOUND', 'Việc này đã xử lý hoặc không còn');

  const task = parseDetail(rows[0].detail);
  const list = (Array.isArray(picks) ? picks : [])
    .map((pick) => ({ loc: clip(pick?.loc, 40).toUpperCase(), qty: r3(pick?.qty) }))
    .filter((pick) => pick.loc && pick.qty > 0);
  if (!list.length) throw httpError(400, 'NO_PICK', 'Chưa chọn ô nào');

  const total = r3(list.reduce((sum, pick) => sum + pick.qty, 0));
  const need = r3(task.need);
  if (Math.abs(total - need) > 0.001) {
    throw httpError(400, 'QTY_MISMATCH', `Tổng trừ ${total} chưa khớp số cần trừ ${need}`);
  }

  const cells = Array.isArray(task.cells) ? task.cells : [];
  list.forEach((pick) => {
    const cell = cells.find((item) => String(item.loc).toUpperCase() === pick.loc);
    if (!cell) throw httpError(400, 'BAD_LOC', `Ô ${pick.loc} không còn giữ lô này`);
    if (pick.qty > r3(cell.qty) + 0.001) {
      throw httpError(400, 'OVER_QTY', `Ô ${pick.loc} chỉ còn ${r3(cell.qty)}`);
    }
  });

  for (const pick of list) {
    /* Trừ đúng ô đã chọn; tiền cập nhật theo đơn giá còn lại của dòng. */
    await query(`
      UPDATE swh.wh_placements
      SET qty = qty - @qty,
          usd_amt = CASE WHEN usd_pri IS NULL THEN usd_amt
                         ELSE CAST(ROUND(usd_pri * (qty - @qty), 4) AS numeric(18,4)) END
      WHERE mat_no = @mat AND made_lot = @lot AND RTRIM(st_no) = @st
        AND loc = @loc AND warehouse <> 'F'`,
    { qty: pick.qty, mat: task.mat, lot: task.lot, st: task.st, loc: pick.loc });
  }
  await query(`
    DELETE p FROM swh.wh_placements p
    WHERE p.mat_no = @mat AND p.made_lot = @lot AND RTRIM(p.st_no) = @st
      AND p.warehouse <> 'F' AND p.qty <= 0.0005`,
  { mat: task.mat, lot: task.lot, st: task.st });
  await query(`
    INSERT INTO swh.user_events (username, actor, action, detail)
    VALUES (@user, @actor, @done, @detail)`, {
    user: KEY_USER,
    actor: clip(by, 128) || null,
    done: DONE,
    detail: JSON.stringify({ src: taskId, picks: list, by: clip(by, 128) }),
  });

  return { ok: true, deducted: total, cells: list.length };
};

/**
 * Đóng những việc không còn đúng nữa: lô đã hết, đã về 1 ô kệ, hoặc tồn kho đã khớp
 * lại số đang xếp. Chạy mỗi vòng đồng bộ để danh sách chờ không giữ con số cũ.
 */
export const closeStaleDeductTasks = async (keep = []) => {
  const keys = new Set((keep ?? []).map((row) => `${row.mat}|${row.lot}|${row.st}`));
  const rows = await selectOpenTasks();
  const stale = rows
    .filter((row) => {
      const detail = parseDetail(row.detail);
      return !keys.has(`${detail.mat}|${detail.lot}|${detail.st}`);
    })
    .map((row) => Number(row.id));

  for (const id of stale) {
    await query(`
      INSERT INTO swh.user_events (username, actor, action, detail)
      VALUES (@user, @actor, @done, @detail)`, {
      user: KEY_USER,
      actor: 'stock-sync',
      done: DONE,
      detail: JSON.stringify({ src: id, picks: [], by: 'stock-sync', reason: 'không còn cần chọn ô' }),
    });
  }
  return stale.length;
};
