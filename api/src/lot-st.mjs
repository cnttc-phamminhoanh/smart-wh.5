import { biQuery, query } from './db.mjs';
import { sqlData } from './data-mode.mjs';
import { demoStore } from './demo-store.mjs';

/**
 * "Hàng đã lên kệ nhưng chưa rõ kho".
 *
 * Ca thật: hàng được xếp lên kệ từ **danh sách PO** khi lô chưa có đơn nhập kho chính
 * thức, nên dòng kệ ghi `st_no` rỗng. Sau đó nhập chính thức, cùng một lô bị tách thành
 * 101 và 122 (đơn chuyển kho) → số trên kệ có rồi mà không biết ô nào của kho nào,
 * thậm chí một ô chứa cả hai kho.
 *
 * Số lượng KHÔNG hỏi lại: `bi_stock` đã nói rõ mỗi kho bao nhiêu (`end_qty`). Chỉ còn
 * thiếu vị trí, nên app đẩy một thông báo để thủ kho khai "ô × kho × số lượng".
 *
 * Luật kiểm (khớp tuyệt đối, lệch là chặn):
 *   - mỗi ô: tổng các kho khai cho ô đó = đúng số đang nằm trên ô;
 *   - mỗi kho: tổng trên mọi ô = đúng `end_qty` của kho đó trong `bi_stock`;
 *   - khai xong thì dòng kệ có `st_no` và quay lại vòng đồng bộ bình thường.
 */

/* Năm kho nằm trong phạm vi đồng bộ vị trí kệ (giống SP prod_update_stock_wh_app). */
const STOCK_WH = ['101', '102', '122', '154', '306'];
/* BI là SQL Server cũ: không có OPENJSON, phải ghép danh sách IN (...) theo lô 100 mã. */
const CHUNK = 100;
/* Dòng kệ "chưa ghi kho" — danh sách và lúc chốt phải dùng đúng một điều kiện. */
const PENDING = `w.warehouse <> 'F'
      AND RTRIM(ISNULL(w.st_no, '')) = ''
      AND ISNULL(w.qty, 0) > 0`;

const r3 = (value) => Math.round((Number(value) || 0) * 1000) / 1000;
const clip = (text, max) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const httpError = (status, code, message) => {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
};

const quote = (list) => list.map((value) => `'${String(value).replace(/'/g, "''")}'`).join(', ');
const keyOf = (mat, lot) => `${mat}|${lot}`;

/** Tồn theo từng kho của những cặp (mã, lô) đang cần khai — hỏi BI theo lô mã một. */
const biLotsOf = async (pairs) => {
  const mats = [...new Set(pairs.map((row) => row.mat))];
  const lots = [...new Set(pairs.map((row) => row.lot))];
  if (!mats.length || !lots.length) return new Map();

  const out = new Map();
  for (let i = 0; i < mats.length; i += CHUNK) {
    const matList = quote(mats.slice(i, i + CHUNK));
    const rows = await biQuery(`
      SELECT st.goods_no AS mat,
             LTRIM(RTRIM(ISNULL(st.made_lot, ''))) AS lot,
             RTRIM(st.st_no) AS st,
             SUM(st.end_qty) AS qty,
             MAX(st.unit_no) AS unit
      FROM bi_stock st WITH (NOLOCK)
      WHERE st.st_no IN (${quote(STOCK_WH)})
        AND st.end_qty > 0
        AND st.goods_no IN (${matList})
        AND LTRIM(RTRIM(ISNULL(st.made_lot, ''))) IN (${quote(lots)})
      GROUP BY st.goods_no, LTRIM(RTRIM(ISNULL(st.made_lot, ''))), RTRIM(st.st_no)
    `);
    (rows ?? []).forEach((row) => {
      const key = keyOf(String(row.mat ?? ''), String(row.lot ?? ''));
      const item = out.get(key) ?? new Map();
      item.set(String(row.st ?? ''), r3(row.qty));
      out.set(key, item);
    });
  }
  return out;
};

/**
 * Danh sách lô đang có hàng trên kệ mà chưa ghi kho, kèm các kho ứng viên + số của từng kho.
 * Lô nào BI không còn tồn (đã xuất hết) thì không đưa vào danh sách.
 */
export const listStTasks = async () => {
  /* Chế độ dữ liệu mẫu: trả danh sách trong file mẫu, không truy vấn BI/bảng thật. */
  if (!sqlData()) {
    const list = Array.isArray(demoStore.allStockTasks()?.st)
      ? demoStore.allStockTasks().st
      : [];
    return { items: list, total: list.length };
  }
  const rows = await query(`
    SELECT w.mat_no, w.mat_name, w.made_lot, w.unit, w.warehouse, w.loc, w.qty
    FROM swh.wh_placements w
    WHERE ${PENDING}
    ORDER BY w.mat_no, w.made_lot, w.qty DESC, w.loc`);

  if (!rows?.length) return { items: [], total: 0 };

  const lots = new Map();
  rows.forEach((row) => {
    const mat = String(row.mat_no ?? '').trim();
    const lot = String(row.made_lot ?? '').trim();
    if (!mat) return;
    const key = keyOf(mat, lot);
    const item = lots.get(key) ?? {
      mat,
      lot,
      matName: String(row.mat_name ?? ''),
      unit: String(row.unit ?? ''),
      cells: [],
    };
    item.cells.push({
      loc: String(row.loc ?? ''),
      wh: String(row.warehouse ?? ''),
      qty: r3(row.qty),
    });
    lots.set(key, item);
  });

  const pairs = [...lots.values()].map((item) => ({ mat: item.mat, lot: item.lot }));
  const bi = await biLotsOf(pairs);

  const items = [];
  lots.forEach((item, key) => {
    const khos = [...(bi.get(key) ?? new Map()).entries()]
      .map(([st, qty]) => ({ st, qty }))
      .sort((a, b) => (a.st < b.st ? -1 : 1));
    if (!khos.length) return;
    const shelf = r3(item.cells.reduce((sum, cell) => sum + cell.qty, 0));
    items.push({
      mat: item.mat,
      lot: item.lot,
      matName: item.matName,
      unit: item.unit,
      cells: item.cells,
      khos,
      shelf,
      total: r3(khos.reduce((sum, kho) => sum + kho.qty, 0)),
    });
  });

  return { items, total: items.length };
};

/**
 * Chốt việc: ghi kho cho từng ô theo đúng số thủ kho khai.
 * `picks` = [{ loc, st, qty }] — một ô có thể có nhiều dòng kho.
 */
export const resolveStTask = async ({ mat = '', lot = '', picks = [], by = '' } = {}) => {
  if (!sqlData()) throw httpError(503, 'DEMO', 'Chế độ dữ liệu mẫu — không ghi vào dữ liệu thật');
  const matNo = clip(mat, 120);
  const madeLot = clip(lot, 100);
  if (!matNo || !madeLot) throw httpError(400, 'BAD_KEY', 'Thiếu mã hàng hoặc lô');

  const cells = await query(`
    SELECT w.warehouse, w.loc, w.qty
    FROM swh.wh_placements w
    WHERE w.mat_no = @mat AND w.made_lot = @lot AND ${PENDING}`,
  { mat: matNo, lot: madeLot });
  if (!cells?.length) throw httpError(404, 'NO_CELL', 'Lô này không còn ô nào chờ khai kho');

  const bi = await biLotsOf([{ mat: matNo, lot: madeLot }]);
  const khos = bi.get(keyOf(matNo, madeLot)) ?? new Map();
  if (!khos.size) throw httpError(409, 'NO_STOCK', 'BI không còn tồn của lô này — không cần khai kho');

  const list = (Array.isArray(picks) ? picks : [])
    .map((pick) => ({
      loc: clip(pick?.loc, 40).toUpperCase(),
      st: clip(pick?.st, 10),
      qty: r3(pick?.qty),
    }))
    .filter((pick) => pick.loc && pick.qty > 0);
  if (!list.length) throw httpError(400, 'NO_PICK', 'Chưa khai kho cho ô nào');

  /* 1) Mỗi ô: tổng khai phải đúng bằng số đang nằm trên ô. */
  const perCell = new Map();
  list.forEach((pick) => {
    const cell = cells.find((row) => String(row.loc ?? '').toUpperCase() === pick.loc);
    if (!cell) throw httpError(400, 'BAD_LOC', `Ô ${pick.loc} không còn giữ lô này`);
    if (!khos.has(pick.st)) throw httpError(400, 'BAD_ST', `Kho ${pick.st} không có tồn của lô này`);
    perCell.set(pick.loc, r3((perCell.get(pick.loc) ?? 0) + pick.qty));
  });
  cells.forEach((row) => {
    const loc = String(row.loc ?? '').toUpperCase();
    const got = r3(perCell.get(loc) ?? 0);
    const want = r3(row.qty);
    if (Math.abs(got - want) > 0.001) {
      throw httpError(400, 'CELL_MISMATCH', `Ô ${loc}: khai ${got} nhưng trên ô có ${want}`);
    }
  });

  /* 2) Mỗi kho: tổng khai phải đúng bằng end_qty của kho đó trong BI. */
  const perSt = new Map();
  list.forEach((pick) => perSt.set(pick.st, r3((perSt.get(pick.st) ?? 0) + pick.qty)));
  const left = [];
  khos.forEach((qty, st) => {
    const got = r3(perSt.get(st) ?? 0);
    if (Math.abs(got - r3(qty)) > 0.001) left.push(`kho ${st} khai ${got}/${r3(qty)}`);
  });
  if (left.length) {
    throw httpError(400, 'ST_MISMATCH', `Chưa khớp tồn BI — ${left.join(', ')}`);
  }

  /* 3) Ghi: ô một kho thì cập nhật dòng cũ; ô nhiều kho thì tách thêm dòng cùng ô. */
  const byLoc = new Map();
  list.forEach((pick) => {
    const rows = byLoc.get(pick.loc) ?? [];
    rows.push(pick);
    byLoc.set(pick.loc, rows);
  });

  let written = 0;
  for (const [loc, rows] of byLoc) {
    const cell = cells.find((row) => String(row.loc ?? '').toUpperCase() === loc);
    const warehouse = String(cell?.warehouse ?? '');
    const sorted = [...rows].sort((a, b) => b.qty - a.qty);
    const [first, ...rest] = sorted;

    for (const pick of rest) {
      /* Khoá thêm |st để hai kho cùng ô + cùng phiếu không trùng khoá.
         Chèn TRƯỚC khi đổi kho dòng gốc, vì nguồn chép là chính dòng đang trống kho. */
      await query(`
        INSERT INTO swh.wh_placements
          (st_no, warehouse, loc, entry_key, po_no, po_id, mat_no, mat_name, qty, unit,
           placed_by, placed_at, placed_on, pn_no, pn_id, made_lot, add_flag, usd_pri, usd_amt)
        SELECT @st, r.warehouse, r.loc, LEFT(CONCAT(r.entry_key, '|', @st), 200),
               r.po_no, r.po_id, r.mat_no, r.mat_name, @qty, r.unit,
               r.placed_by, r.placed_at, r.placed_on, r.pn_no, r.pn_id, r.made_lot, r.add_flag,
               r.usd_pri,
               CASE WHEN r.usd_pri IS NULL THEN NULL
                    ELSE CAST(ROUND(r.usd_pri * @qty, 4) AS numeric(18,4)) END
        FROM swh.wh_placements r
        WHERE r.mat_no = @mat AND r.made_lot = @lot AND r.warehouse = @wh AND r.loc = @loc
          AND RTRIM(ISNULL(r.st_no, '')) = ''`,
      { st: pick.st, qty: pick.qty, mat: matNo, lot: madeLot, wh: warehouse, loc });
      written += 1;
    }

    await query(`
      UPDATE swh.wh_placements
      SET st_no = @st,
          qty = @qty,
          usd_amt = CASE WHEN usd_pri IS NULL THEN usd_amt
                         ELSE CAST(ROUND(usd_pri * @qty, 4) AS numeric(18,4)) END
      WHERE mat_no = @mat AND made_lot = @lot AND warehouse = @wh AND loc = @loc
        AND RTRIM(ISNULL(st_no, '')) = ''`,
    { st: first.st, qty: first.qty, mat: matNo, lot: madeLot, wh: warehouse, loc });
    written += 1;
  }

  /* Nhật ký để biết ai khai, khai gì (bảng có sẵn, không cần tạo bảng mới). */
  await query(`
    INSERT INTO swh.user_events (username, actor, action, detail)
    VALUES ('__stock__', @actor, 'st_fix', @detail)`, {
    actor: clip(by, 128) || null,
    detail: JSON.stringify({ mat: matNo, lot: madeLot, picks: list }),
  });

  return { ok: true, cells: byLoc.size, rows: written };
};
