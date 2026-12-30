import { query } from './db.mjs';

/**
 * Lịch sử lên kệ (bảng swh.wh_placement_log — xem api/sql/setup/16-placement-log.sql).
 *
 * Bảng `swh.wh_placements` chỉ là ảnh chụp HIỆN TẠI: mỗi (kho, ô, dòng PO) đúng một dòng,
 * cột qty là tổng đang nằm trong ô. Còn số lượng của từng đợt, ngày lên kệ của từng đợt thì
 * phải ghi thêm vào bảng này, vì `wh_placements` còn bị job đồng bộ tồn kho ghi đè.
 *
 * Toàn bộ module này "chịu lỗi mềm": chưa tạo bảng thì chỉ ghi 1 dòng cảnh báo vào log và
 * bỏ qua, không làm hỏng thao tác lên kệ.
 */

const TTL = 5 * 60 * 1000;
let ready = null;
let checkedAt = 0;
let warned = false;

export const placementLogReady = async () => {
  if (ready !== null && Date.now() - checkedAt < TTL) return ready;
  try {
    const rows = await query(
      `SELECT CASE WHEN OBJECT_ID(N'swh.wh_placement_log', N'U') IS NULL THEN 0 ELSE 1 END AS ok`,
    );
    ready = Number(rows?.[0]?.ok) === 1;
  } catch {
    ready = false;
  }
  checkedAt = Date.now();
  if (!ready && !warned) {
    warned = true;
    console.info('[log] chưa có bảng swh.wh_placement_log — chạy api/sql/setup/16-placement-log.sql để bật lịch sử lên kệ');
  }
  return ready;
};

/** Tách "số PO | id | mã hàng" từ entry_key để bảng lịch sử đọc được cả khi thiếu cột. */
const splitKey = (key) => {
  const [poNo = '', poId = '', matNo = ''] = String(key ?? '').split('|');
  return {
    po_no: poNo || null,
    po_id: Number(poId) || null,
    mat_no: matNo || null,
  };
};

/**
 * Ghi một loạt thao tác vào lịch sử. `rows` nhận:
 * { warehouse, loc, entry_key, kind: 'place'|'move'|'remove', qty, moved_to, placed_on, placed_by,
 *   po_no, po_id, mat_no, made_lot, st_no } — các trường PO bỏ trống thì lấy từ entry_key.
 * Trả về số dòng đã ghi (0 = bảng chưa có hoặc không có gì để ghi).
 */
export const writePlacementLog = async (rows = []) => {
  const items = (Array.isArray(rows) ? rows : [])
    .map((row) => {
      const qty = Number(row?.qty) || 0;
      const loc = String(row?.loc ?? '').trim().toUpperCase();
      const key = String(row?.entry_key ?? '').trim();
      const kind = ['place', 'move', 'remove'].includes(row?.kind) ? row.kind : 'place';
      if (!loc || !key || qty <= 0.0005) return null;
      const fromKey = splitKey(key);
      return {
        w: String(row?.warehouse ?? '').trim().toUpperCase() || null,
        loc,
        key,
        po_no: row?.po_no ?? fromKey.po_no,
        po_id: row?.po_id ?? fromKey.po_id,
        mat_no: row?.mat_no ?? fromKey.mat_no,
        lot: row?.made_lot ?? null,
        st: row?.st_no ?? null,
        kind,
        qty: Math.round(qty * 1000) / 1000,
        to: row?.moved_to ? String(row.moved_to).trim().toUpperCase() : null,
        on: /^\d{4}-\d{2}-\d{2}$/.test(String(row?.placed_on ?? '')) ? row.placed_on : null,
        by: row?.placed_by ? String(row.placed_by).slice(0, 60) : null,
      };
    })
    .filter(Boolean)
    .slice(0, 300);

  if (!items.length) return 0;
  if (!(await placementLogReady())) return 0;
  try {
    await query(
      `INSERT INTO swh.wh_placement_log
         (warehouse, loc, entry_key, po_no, po_id, mat_no, made_lot, st_no, kind, qty, moved_to, placed_on, placed_by)
       SELECT ISNULL(j.warehouse, ''), j.loc, j.entry_key, j.po_no, j.po_id, j.mat_no, j.made_lot,
              j.st_no, j.kind, j.qty, j.moved_to, j.placed_on, j.placed_by
       FROM OPENJSON(@rows) WITH (
         warehouse varchar(10)   '$.w',
         loc       varchar(40)   '$.loc',
         entry_key varchar(200)  '$.key',
         po_no     varchar(80)   '$.po_no',
         po_id     int           '$.po_id',
         mat_no    varchar(120)  '$.mat_no',
         made_lot  varchar(100)  '$.lot',
         st_no     varchar(10)   '$.st',
         kind      varchar(10)   '$.kind',
         qty       decimal(18,3) '$.qty',
         moved_to  varchar(40)   '$.to',
         placed_on date          '$.on',
         placed_by varchar(60)   '$.by'
       ) j`,
      { rows: JSON.stringify(items) },
    );
    return items.length;
  } catch (error) {
    console.warn(`[log] không ghi được lịch sử lên kệ: ${error?.message ?? error}`);
    return 0;
  }
};

/** Lịch sử của MỘT dòng PO (mọi ô), mới nhất trước. */
export const readPlacementLog = async (entryKey, limit = 60) => {
  const key = String(entryKey ?? '').trim();
  if (!key) return [];
  if (!(await placementLogReady())) return [];
  const top = Math.min(Math.max(Number(limit) || 60, 1), 200);
  const rows = await query(
    `SELECT TOP (@n) warehouse, loc, po_no, po_id, mat_no, made_lot, st_no, kind, qty,
            moved_to, placed_on, placed_by, placed_at
     FROM swh.wh_placement_log
     WHERE entry_key = @k
     ORDER BY placed_at DESC, id DESC`,
    { k: key, n: top },
  );
  const iso = (value) => (value instanceof Date ? value.toISOString() : value ?? null);
  return rows.map((row) => ({
    warehouse: row.warehouse,
    loc: row.loc,
    po_no: row.po_no,
    po_id: row.po_id,
    mat_no: row.mat_no,
    made_lot: row.made_lot,
    st_no: row.st_no,
    kind: row.kind,
    qty: Number(row.qty) || 0,
    moved_to: row.moved_to,
    placed_on: iso(row.placed_on)?.slice(0, 10) ?? null,
    placed_by: row.placed_by,
    at: iso(row.placed_at),
  }));
};
