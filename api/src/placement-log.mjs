import { query } from './db.mjs';

/**
 * Lịch sử lên kệ / dời ô / bỏ khỏi kệ — bảng RIÊNG `swh.wh_placement_log`.
 *
 * Vì sao không ghi thẳng vào `swh.wh_placements`: bảng đó là bảng TỔNG (mỗi kho + ô + dòng PO
 * đúng một dòng, cột qty là số đang nằm trong ô), lại bị job đồng bộ tồn kho ghi đè mỗi 10 phút.
 * Muốn biết "đợt này lên bao nhiêu, ngày nào, ai làm, từ ô nào sang ô nào" thì phải có chỗ ghi
 * thêm từng lần.
 *
 * Vì sao KHÔNG dùng `swh.user_events` nữa: bảng đó là nhật ký dùng chung cho nhiều việc (hộp thư,
 * bù trừ, sửa số lô…). Ghi lịch sử lên kệ vào đó làm bảng phình nhanh, câu đọc phải dò chuỗi JSON
 * trong cột detail nên chậm dần và tra cứu bị lẫn. Bảng riêng ghi thẳng theo cột, tra theo
 * entry_key / actor đều có index.
 *
 * Script tạo bảng: api/sql/setup/40-placement-log.sql (chạy một lần bằng tài khoản có quyền DDL).
 * Chưa tạo bảng thì mọi hàm ở đây "im lặng": không ghi, không đọc, không làm hỏng thao tác lên kệ.
 */

const KINDS = ['place', 'move', 'remove'];

const TTL = 5 * 60 * 1000;
let ready = null;
let checkedAt = 0;
let warned = false;

/** Bảng lịch sử đã được tạo chưa (nhớ 5 phút; khi CHƯA có thì chỉ nhớ 30 giây để vừa chạy
 *  script tạo bảng xong là dùng được ngay, không phải chờ hết 5 phút hay khởi động lại API). */
export const placementLogReady = async () => {
  const ttl = ready ? TTL : 30 * 1000;
  if (ready !== null && Date.now() - checkedAt < ttl) return ready;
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
    console.info('[log] chưa có bảng swh.wh_placement_log — chạy api/sql/setup/40-placement-log.sql để bật lịch sử lên kệ');
  }
  return ready;
};

/** Tách "số PO | id | mã hàng" từ entry_key, phòng khi bên gọi không truyền sẵn. */
const splitKey = (key) => {
  const [poNo = '', poId = '', matNo = ''] = String(key ?? '').split('|');
  return { po_no: poNo || null, po_id: Number(poId) || null, mat_no: matNo || null };
};

const iso = (value) => {
  if (value instanceof Date) return value.toISOString();
  return value ?? null;
};

const dayOf = (value) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const text = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null;
};

/** Một dòng trong bảng → dòng lịch sử cho giao diện (giữ đúng tên trường cũ). */
const toItem = (row) => {
  if (!row) return null;
  const key = String(row.entry_key ?? '');
  if (!key && !row.loc) return null;
  const fromKey = splitKey(key);
  const kind = String(row.kind ?? '').toLowerCase();
  return {
    id: Number(row.id) || null,
    warehouse: row.warehouse ? String(row.warehouse).trim() : null,
    loc: row.loc ? String(row.loc).trim() : null,
    entry_key: key,
    po_no: row.po_no ?? fromKey.po_no,
    po_id: row.po_id ?? fromKey.po_id,
    mat_no: row.mat_no ?? fromKey.mat_no,
    made_lot: row.made_lot ? String(row.made_lot) : null,
    st_no: row.st_no ? String(row.st_no).trim() : null,
    kind: KINDS.includes(kind) ? kind : 'place',
    qty: Number(row.qty) || 0,
    moved_to: row.moved_to ? String(row.moved_to).trim() : null,
    placed_on: dayOf(row.placed_on),
    placed_by: row.actor ? String(row.actor).trim() : null,
    at: iso(row.at),
  };
};

/**
 * Ghi một loạt thao tác vào lịch sử. `rows` nhận:
 * { warehouse, loc, entry_key, kind: 'place'|'move'|'remove', qty, moved_to, placed_on, placed_by,
 *   po_no, po_id, mat_no, made_lot, st_no } — các trường PO bỏ trống thì lấy từ entry_key.
 * Trả về số dòng đã ghi (0 = chưa có bảng hoặc không có gì để ghi).
 *
 * Chạy nền được: bên gọi nên gọi `void writePlacementLog(...)` để thao tác lên kệ của người dùng
 * không phải chờ thêm một lượt ghi database.
 */
export const writePlacementLog = async (rows = []) => {
  const items = (Array.isArray(rows) ? rows : [])
    .map((row) => {
      const qty = Number(row?.qty) || 0;
      const loc = String(row?.loc ?? '').trim().toUpperCase();
      const key = String(row?.entry_key ?? '').trim();
      const kind = KINDS.includes(row?.kind) ? row.kind : 'place';
      if (!loc || !key || qty <= 0.0005) return null;
      const fromKey = splitKey(key);
      return {
        warehouse: String(row?.warehouse ?? '').trim().toUpperCase().slice(0, 10),
        loc: loc.slice(0, 40),
        entry_key: key.slice(0, 200),
        po_no: String(row?.po_no ?? fromKey.po_no ?? '').trim().slice(0, 80) || null,
        po_id: Number(row?.po_id ?? fromKey.po_id) || null,
        mat_no: String(row?.mat_no ?? fromKey.mat_no ?? '').trim().slice(0, 120) || null,
        made_lot: row?.made_lot ? String(row.made_lot).trim().slice(0, 100) || null : null,
        st_no: row?.st_no ? String(row.st_no).trim().slice(0, 20) || null : null,
        kind,
        qty: Math.round(qty * 1000) / 1000,
        moved_to: row?.moved_to ? String(row.moved_to).trim().toUpperCase().slice(0, 40) || null : null,
        placed_on: /^\d{4}-\d{2}-\d{2}$/.test(String(row?.placed_on ?? '')) ? row.placed_on : null,
        actor: row?.placed_by ? String(row.placed_by).trim().slice(0, 128) : null,
      };
    })
    .filter(Boolean)
    .slice(0, 200);

  if (!items.length) return 0;
  if (!(await placementLogReady())) return 0;
  try {
    await query(
      `INSERT INTO swh.wh_placement_log
         (warehouse, loc, entry_key, po_no, po_id, mat_no, made_lot, st_no,
          kind, qty, moved_to, placed_on, actor)
       SELECT j.warehouse, j.loc, j.entry_key, j.po_no, j.po_id, j.mat_no, j.made_lot, j.st_no,
              j.kind, j.qty, j.moved_to, TRY_CONVERT(date, j.placed_on, 23), j.actor
       FROM OPENJSON(@rows) WITH (
         warehouse varchar(10)   '$.warehouse',
         loc       varchar(40)   '$.loc',
         entry_key varchar(200)  '$.entry_key',
         po_no     varchar(80)   '$.po_no',
         po_id     int           '$.po_id',
         mat_no    varchar(120)  '$.mat_no',
         made_lot  varchar(100)  '$.made_lot',
         st_no     varchar(20)   '$.st_no',
         kind      varchar(10)   '$.kind',
         qty       decimal(18,3) '$.qty',
         moved_to  varchar(40)   '$.moved_to',
         placed_on varchar(10)   '$.placed_on',
         actor     nvarchar(128) '$.actor'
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
    `SELECT TOP (@n) id, warehouse, loc, entry_key, po_no, po_id, mat_no, made_lot, st_no,
            kind, qty, moved_to, placed_on, actor, at
     FROM swh.wh_placement_log
     WHERE entry_key = @key
     ORDER BY at DESC, id DESC`,
    { n: top, key },
  );
  return rows.map(toItem).filter(Boolean);
};

/**
 * Lịch sử lên kệ của MỘT tài khoản: mọi lần xếp / chuyển ô / bỏ kệ do chính tài khoản đó làm,
 * mới nhất trước. Chỉ đọc bảng lịch sử riêng (không quét bảng ô kệ) nên không chậm đi khi kho
 * nhiều hàng và không bị job đồng bộ tồn kho ghi đè.
 */
export const logOfUser = async (username, limit = 200) => {
  const by = String(username ?? '').trim().slice(0, 128);
  if (!by) return [];
  if (!(await placementLogReady())) return [];
  const top = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const rows = await query(
    `SELECT TOP (@n) id, warehouse, loc, entry_key, po_no, po_id, mat_no, made_lot, st_no,
            kind, qty, moved_to, placed_on, actor, at
     FROM swh.wh_placement_log
     WHERE actor = @by
     ORDER BY at DESC, id DESC`,
    { by, n: top },
  );
  return rows.map(toItem).filter(Boolean);
};
