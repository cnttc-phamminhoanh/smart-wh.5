import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { useDatabase } from './config.mjs';
import { currentDataMode } from './data-mode.mjs';
import { query, biQuery } from './db.mjs';
import { inspectStates, inspectOf } from './inspection.mjs';
import { placementLogReady, writePlacementLog } from './placement-log.mjs';
import { closeStaleDeductTasks, saveDeductTask } from './deduct.mjs';

/**
 * Kho F3 — sơ đồ kệ + hàng đang nằm trên từng ô kệ.
 *
 * Sơ đồ (dãy nào, mấy tầng, mỗi tầng mấy ô, dãy đó để nhóm hàng gì) sinh từ file
 * Excel "货架编码及分类摆放.xlsx" bằng `python tools/build-warehouse-f3.py`
 * → `api/data/warehouse-f3.json`. File đó chỉ đọc, vì đây là cấu trúc kho thật.
 *
 * Hàng đang nằm trên kệ và mức đầy từng ô lưu trong SQL Server (bảng
 * `swh.wh_placements` và `swh.wh_slot_fill`, tạo bằng `api/sql/setup/13-warehouse-tables.sql`).
 * Chưa tạo bảng (hoặc chạy không có DB) thì tạm ghi ra `api/data/warehouse-placements.json`
 * để app vẫn dùng được ngay.
 *
 * Mỗi ô kệ là một mã, ví dụ `GIF3-A1-1-05` = kho F3, dãy A1, tầng 1, ô 5.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const LAYOUT_FILES = {
  F3: path.join(here, '..', 'data', 'warehouse-f3.json'),
  F7: path.join(here, '..', 'data', 'warehouse-f7.json'),
  F10: path.join(here, '..', 'data', 'warehouse-f10.json'),
};
const PLACE_FILE = path.join(here, '..', 'data', 'warehouse-placements.json');

/** Kho mặc định khi client không nói rõ. */
export const WAREHOUSE = 'F3';
/** Các kho đang có sơ đồ. Thêm kho mới = thêm 1 file json + 1 dòng ở đây. */
export const WAREHOUSES = Object.keys(LAYOUT_FILES);

export const normalizeWarehouse = (raw) => {
  const code = String(raw ?? '').trim().toUpperCase();
  return WAREHOUSES.includes(code) ? code : WAREHOUSE;
};

/**
 * Mã ô kệ hợp lệ: kho F3/F10 có tầng (`GIF3-A1-1-05`), kho F7 một tầng nên mã chỉ
 * còn 3 phần (`F7-1-1` = kho, dãy, ô) đúng như nhãn dán trên kệ.
 */
export const LOC_PATTERN = /^(?:GIF(?:3|10)-[A-G]\d{1,2}-\d{1,2}-\d{1,3}|F7-\d{1,2}-\d{1,3})$/;
const MAX_ENTRIES_PER_SLOT = 40;
const MAX_KEYS_PER_CALL = 300;

const layoutCache = new Map();

/** Sơ đồ một kho (đọc lại khi file cấu hình đổi). */
export const getLayout = (rawWh) => {
  const wh = normalizeWarehouse(rawWh);
  const file = LAYOUT_FILES[wh];
  const stat = fs.statSync(file);
  const cached = layoutCache.get(wh);
  if (cached && cached.at === stat.mtimeMs) return cached.data;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  layoutCache.set(wh, { at: stat.mtimeMs, data });
  return data;
};

const codeCache = new Map();

/** Tập hợp mọi mã ô kệ hợp lệ của một kho, dùng để chặn mã bịa. */
export const allLocCodes = (rawWh) => {
  const wh = normalizeWarehouse(rawWh);
  if (codeCache.has(wh)) return codeCache.get(wh);
  const layout = getLayout(wh);
  const codes = new Set();
  // Sơ đồ vẽ theo toạ độ (map.cells) là nguồn đúng: vài dãy khuyết ô so với số tầng × số ô.
  if (Array.isArray(layout?.map?.cells) && layout.map.cells.length) {
    layout.map.cells.forEach((cell) => {
      if (cell?.loc) codes.add(String(cell.loc).toUpperCase());
    });
    codeCache.set(wh, codes);
    return codes;
  }
  const prefix = layout.codePrefix || (wh === 'F10' ? 'GIF10' : 'GIF3');
  layout.zones.forEach((zone) => {
    zone.racks.forEach((rack) => {
      for (let layer = 1; layer <= (rack.layers ?? 1); layer += 1) {
        for (let slot = 1; slot <= rack.slots; slot += 1) {
          codes.add(`${prefix}-${rack.code}-${layer}-${slot}`);
        }
      }
    });
  });
  codeCache.set(wh, codes);
  return codes;
};

/**
 * Danh sách ô kệ để IN NHÃN QR (trang "Mã QR ô kệ" của quản trị).
 *
 * Chỉ đọc file sơ đồ, không hỏi SQL Server, nên trả về gần như tức thì: 5.000 ô của ba kho
 * gom theo từng dãy, mỗi ô kèm tầng + số ô để in được nhãn "KHO F3 · DÃY A1 · T2 · Ô 5".
 * Mã trong QR là chính mã ô (thêm tiền tố `SWH:` để máy quét phân biệt với mã vạch khác).
 */
export const getQrSheet = (rawWh) => {
  const wh = normalizeWarehouse(rawWh);
  const layout = getLayout(wh);
  const cells = Array.isArray(layout?.map?.cells) ? layout.map.cells : [];
  const byRack = new Map();
  cells.forEach((cell) => {
    const code = String(cell?.rack ?? '').trim();
    if (!code || !cell?.loc) return;
    if (!byRack.has(code)) byRack.set(code, []);
    byRack.get(code).push({
      loc: String(cell.loc).toUpperCase(),
      layer: Number(cell.layer) || 1,
      slot: Number(cell.slot) || 0,
    });
  });
  const order = (a, b) => (a.layer - b.layer) || (a.slot - b.slot);
  const racks = [];
  /* Đi theo thứ tự dãy khai trong sơ đồ (A1, A2, … ) để tem in ra xếp đúng thứ tự đi dán. */
  (layout.zones ?? []).forEach((zone) => {
    (zone.racks ?? []).forEach((rack) => {
      const code = String(rack.code);
      const list = byRack.get(code);
      if (!list?.length) return;
      byRack.delete(code);
      racks.push({
        code,
        zone: String(zone.code ?? ''),
        zoneName: zone.name ?? '',
        layers: Number(rack.layers) || 1,
        slots: Number(rack.slots) || list.length,
        cells: list.sort(order),
      });
    });
  });
  /* Dãy có ô nhưng chưa khai trong zones (dữ liệu cũ) vẫn phải in được, không được bỏ sót. */
  [...byRack.entries()].forEach(([code, list]) => {
    racks.push({
      code,
      zone: '',
      zoneName: '',
      layers: list.reduce((max, cell) => Math.max(max, cell.layer), 1),
      slots: list.length,
      cells: list.sort(order),
    });
  });
  return {
    wh,
    name: layout.name || `Kho ${wh}`,
    total: cells.length,
    racks,
  };
};

/** Kho của một mã ô kệ, suy ra từ tiền tố in trên tem: `GIF3-` = F3, `GIF10-` = F10, `F7-` = F7. */
export const warehouseOfCode = (raw) => {
  const code = String(raw ?? '').trim().toUpperCase();
  if (code.startsWith('GIF10-')) return 'F10';
  if (code.startsWith('GIF3-')) return 'F3';
  if (code.startsWith('F7-')) return 'F7';
  return '';
};

/**
 * Tra thông tin một ô kệ từ mã vừa quét được (nút "Quét mã" ở danh sách PO).
 *
 * Trả về đủ thứ để người dùng nhìn là biết mình vừa quét đúng ô nào trước khi xếp hàng:
 * kho / khu / dãy / tầng / số ô, đang có bao nhiêu PO, tổng số lượng và mức đầy đã đánh dấu.
 * Mã không có trong sơ đồ thì báo lỗi ngay, không để giao diện chọn một ô không tồn tại.
 */
export const getLocInfo = async (rawLoc) => {
  const code = String(rawLoc ?? '').trim().toUpperCase();
  if (!LOC_PATTERN.test(code)) {
    const error = new Error('Chuỗi quét được không phải mã ô kệ');
    error.code = 'BAD_CODE';
    throw error;
  }
  const wh = warehouseOfCode(code);
  const safe = assertLoc(wh, code);
  const layout = getLayout(wh);
  const cell = (layout?.map?.cells ?? []).find((item) => String(item.loc).toUpperCase() === safe) ?? {};
  const zone = (layout?.zones ?? []).find(
    (item) => (item.racks ?? []).some((rack) => String(rack.code) === String(cell.rack)),
  );

  let poCount = 0;
  let qty = 0;
  let fill = 0;
  if (await tablesReady()) {
    const rows = await query(
      `SELECT COUNT(*) AS n, ISNULL(SUM(qty), 0) AS q
         FROM swh.wh_placements WHERE warehouse = @w AND loc = @loc`,
      { w: wh, loc: safe },
    );
    poCount = Number(rows?.[0]?.n) || 0;
    qty = Number(rows?.[0]?.q) || 0;
    const marks = await query(
      'SELECT TOP 1 pct FROM swh.wh_slot_fill WHERE warehouse = @w AND loc = @loc',
      { w: wh, loc: safe },
    );
    fill = Number(marks?.[0]?.pct) || 0;
  } else {
    const store = readStore(wh);
    const list = Array.isArray(store.slots[safe]) ? store.slots[safe] : [];
    poCount = list.length;
    qty = list.reduce((sum, entry) => sum + (Number(entry?.qty) || 0), 0);
    fill = Number(store.fill[safe]) || 0;
  }

  return {
    loc: safe,
    wh,
    name: layout?.name || `Kho ${wh}`,
    rack: String(cell.rack ?? ''),
    layer: Number(cell.layer) || 1,
    slot: Number(cell.slot) || 0,
    zone: String(zone?.code ?? ''),
    zoneName: zone?.name ?? '',
    poCount,
    qty: Math.round(qty * 1000) / 1000,
    fill,
  };
};

/* --------------------------- Lưu bằng SQL Server --------------------------- */

/** Bảng đã được tạo chưa. Chưa có thì dùng file JSON; mỗi phút kiểm tra lại. */
let sqlReady = false;
let checkedAt = 0;

/** Hỏi SQL Server xem hai bảng vị trí kệ đã tồn tại chưa. Lỗi mạng thì ném ra ngoài. */
const checkTables = async () => {
  const rows = await query(`
    SELECT OBJECT_ID(N'swh.wh_placements', N'U') AS placements,
           OBJECT_ID(N'swh.wh_slot_fill', N'U') AS fill`);
  return Boolean(rows[0]?.placements && rows[0]?.fill);
};

const tablesReady = async () => {
  /* Chế độ dữ liệu mẫu: luôn đọc file mẫu, không đọc bảng thật. */
  if (currentDataMode() !== 'db') return false;
  if (!useDatabase) return false;
  if (sqlReady) return true;
  if (Date.now() - checkedAt < 60000) return false;
  checkedAt = Date.now();
  try {
    sqlReady = await checkTables();
  } catch {
    sqlReady = false;
  }
  return sqlReady;
};

/** Lỗi "chưa nối được máy chủ dữ liệu" — dùng khi thao tác ghi không thể vào bảng thật. */
const dbOffError = () => {
  const error = new Error('Chưa kết nối được máy chủ dữ liệu nên thao tác chưa được lưu. Vui lòng thử lại.');
  error.code = 'DB_BUSY';
  return error;
};

/**
 * Chọn nơi GHI cho các thao tác lên kệ / dời ô / bỏ khỏi kệ / đặt mức đầy.
 *
 * Vì sao không dùng chung `tablesReady()`: bản đó khi câu kiểm tra bảng bị lỗi (mạng chập,
 * SQL Server quá tải) thì trả `false` và nhớ 60 giây. Hệ quả kín đáo: trong 60 giây đó mọi
 * thao tác ghi rơi vào file dữ liệu mẫu — người dùng thấy báo "đã xếp lên kệ" nhưng bảng
 * thật không có gì, dòng PO vẫn nằm trong danh sách. Nay gặp trường hợp đó thì báo lỗi rõ
 * để người dùng bấm lại, tuyệt đối không ghi nhầm chỗ.
 * Chỉ khi đang chạy đúng chế độ dữ liệu mẫu mới ghi ra file.
 */
const sqlWritable = async () => {
  if (currentDataMode() !== 'db' || !useDatabase) return false;
  if (sqlReady) return true;
  sqlReady = await checkTables();
  checkedAt = Date.now();
  if (!sqlReady) throw dbOffError();
  return true;
};

/**
 * Cot "placed_on" (ngay len ke thuc te) moi duoc them bang sql/setup/14-placement-date.sql.
 * Chua chay script thi app van chay binh thuong, chi la khong ghi/khong doc duoc ngay nay.
 */
let dateCol = null;
let dateCheckedAt = 0;
const dateColReady = async () => {
  /* Có cột rồi thì nhớ luôn; chưa có thì mỗi phút hỏi lại — chạy script 14 xong
     không phải khởi động lại máy chủ. */
  if (dateCol === true) return true;
  if (dateCol === false && Date.now() - dateCheckedAt < 60000) return false;
  dateCheckedAt = Date.now();
  try {
    const rows = await query(`SELECT COL_LENGTH(N'swh.wh_placements', N'placed_on') AS len`);
    dateCol = Number(rows[0]?.len ?? 0) > 0;
  } catch {
    dateCol = false;
  }
  return dateCol;
};

/**
 * 4 cột chi tiết (số cuộn, số thùng, màu sắc, ghi chú) được thêm bằng
 * api/sql/setup/16-placement-details.sql. Chưa chạy script thì app vẫn chạy,
 * chỉ là không lưu / không đọc được mấy trường này.
 */
let detailCols = null;
let detailCheckedAt = 0;
const detailColsReady = async () => {
  if (detailCols === true) return true;
  if (detailCols === false && Date.now() - detailCheckedAt < 60000) return false;
  detailCheckedAt = Date.now();
  try {
    const rows = await query(`SELECT COL_LENGTH(N'swh.wh_placements', N'roll_qty') AS len`);
    detailCols = Number(rows[0]?.len ?? 0) > 0;
  } catch {
    detailCols = false;
  }
  return detailCols;
};

const DETAIL_COLS = 'roll_qty, box_qty, color, note';

/**
 * Cột `made_lot` (số lô của PO) do bên ERP thêm vào bảng, KHÔNG cho phép NULL và
 * không có giá trị mặc định. Vì vậy khi ghi phải luôn truyền một chuỗi — không có
 * số lô thì ghi chuỗi rỗng, nếu không câu INSERT sẽ bị từ chối.
 * Chưa có cột thì bỏ qua, app vẫn chạy như trước.
 */
let lotCol = null;
let lotCheckedAt = 0;
const lotColReady = async () => {
  if (lotCol === true) return true;
  if (lotCol === false && Date.now() - lotCheckedAt < 60000) return false;
  lotCheckedAt = Date.now();
  try {
    const rows = await query(`SELECT COL_LENGTH(N'swh.wh_placements', N'made_lot') AS len`);
    lotCol = Number(rows[0]?.len ?? 0) > 0;
  } catch {
    lotCol = false;
  }
  return lotCol;
};

/**
 * Cột `usd_amt` (giá trị tiền của dòng hàng, USD) do bên ERP ghi vào.
 * Chưa có cột thì bỏ qua — ngăn kéo ô kệ chỉ không hiện phần giá trị.
 */
let amtCol = null;
let amtCheckedAt = 0;
const usdColReady = async () => {
  if (amtCol === true) return true;
  if (amtCol === false && Date.now() - amtCheckedAt < 60000) return false;
  amtCheckedAt = Date.now();
  try {
    const rows = await query(`SELECT COL_LENGTH(N'swh.wh_placements', N'usd_amt') AS len`);
    amtCol = Number(rows[0]?.len ?? 0) > 0;
  } catch {
    amtCol = false;
  }
  return amtCol;
};

/**
 * Cột `st_no` cũng do bên ERP thêm sau, varchar(10) NOT NULL, cũng không có mặc định.
 * Chưa rõ nghiệp vụ nên ghi chuỗi rỗng cho đủ cột; có cột thì mới ghi.
 */
let stCol = null;
let stCheckedAt = 0;
const stNoColReady = async () => {
  if (stCol === true) return true;
  if (stCol === false && Date.now() - stCheckedAt < 60000) return false;
  stCheckedAt = Date.now();
  try {
    const rows = await query(`SELECT COL_LENGTH(N'swh.wh_placements', N'st_no') AS len`);
    stCol = Number(rows[0]?.len ?? 0) > 0;
  } catch {
    stCol = false;
  }
  return stCol;
};

/**
 * 4 cột chứng từ / giá trị (pn_no, pn_id, usd_pri, usd_amt) do bên ERP thêm vào bảng.
 * Có cột thì ghi, chưa có thì bỏ qua để app vẫn chạy được trên bảng cũ.
 */let extraCols = null;
let extraCheckedAt = 0;
const docColsReady = async () => {
  if (extraCols === true) return true;
  if (extraCols === false && Date.now() - extraCheckedAt < 60000) return false;
  extraCheckedAt = Date.now();
  try {
    const rows = await query(`SELECT COL_LENGTH(N'swh.wh_placements', N'pn_no') AS len,
                                     COL_LENGTH(N'swh.wh_placements', N'usd_pri') AS pri`);
    extraCols = Number(rows[0]?.len ?? 0) > 0 && Number(rows[0]?.pri ?? 0) > 0;
  } catch {
    extraCols = false;
  }
  return extraCols;
};

const isoDay = (value) => {
  if (!value) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const text = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : '';
};

/** Ngay len ke: client gui 'yyyy-mm-dd'; bo trong thi lay hom nay (gio may chu). */
const normalizeDay = (value) => {
  const text = String(value ?? '').trim();
  if (!text) {
    const now = new Date();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 10);
  }
  const bad = () => {
    const error = new Error('Ngay len ke khong hop le (dinh dang yyyy-mm-dd)');
    error.code = 'BAD_DATE';
    return error;
  };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw bad();
  const date = new Date(text + 'T00:00:00');
  if (Number.isNaN(date.getTime())) throw bad();
  const year = Number(text.slice(0, 4));
  if (year < 2000 || year > 2100) throw bad();
  return text;
};

const rowToEntry = (row) => ({
  key: row.entry_key,
  po_no: row.po_no ?? '',
  po_id: row.po_id ?? null,
  mat_no: row.mat_no ?? '',
  mat_name: row.mat_name ?? '',
  qty: row.qty === null || row.qty === undefined ? null : Number(row.qty),
  unit: row.unit ?? '',
  /* Giá trị tiền (USD) của dòng hàng — ERP ghi, dòng cũ có thể chưa có. */
  usd_amt: row.usd_amt === null || row.usd_amt === undefined ? null : Number(row.usd_amt),
  /* Số lượng đặt của cả PO — getWarehouse gắn thêm sau khi tra đơn mua. */
  po_qty: null,
  po_unit: '',
  /* Trạng thái kiểm hàng bên ERP — getWarehouse gắn thêm sau khi tra đơn tạm nhập T8. */
  inspect_state: null,
  inspect_at: null,
  rolls: row.roll_qty === null || row.roll_qty === undefined ? null : Number(row.roll_qty),
  boxes: row.box_qty === null || row.box_qty === undefined ? null : Number(row.box_qty),
  color: row.color ?? '',
  note: row.note ?? '',
  /* Số lô của dòng hàng — cột mới bên ERP, dòng cũ có thể chưa có. */
  lot: row.made_lot ?? '',
  /* Kho ERP thật của dòng hàng (101/102/122/154/306) — hiện kèm từng PO trong ô kệ. */
  st_no: row.st_no ?? '',
  /* Số phiếu nhập kho: có số = hàng đã nhập kho chính thức (dòng lên kệ từ danh sách tồn kho)
     nên không cần gửi yêu cầu nhập kho nữa, trạng thái hiển thị là "Tồn kho". */
  pn_no: row.pn_no ?? '',
  /* Dòng đi lên kệ TỪ DANH SÁCH TỒN KHO (khoá add_flag = 3 khi ghi, hoặc có số phiếu nhập kho).
     Hàng đã nằm trong kho thì không bao giờ được gửi yêu cầu nhập kho chính thức nữa —
     kể cả sau này mở lại nút, các dòng này vẫn khoá. */
  stock: Number(row.add_flag) === 3 || !!(row.pn_no ?? ''),
  /* Số tồn hiện tại của mã + lô (bi_stock) — chỉ dòng tồn kho mới có, attachStockQty gắn sau. */
  stock_qty: null,
  at: row.placed_at instanceof Date ? row.placed_at.toISOString() : row.placed_at,
  on: isoDay(row.placed_on) || isoDay(row.placed_at),
  by: row.placed_by ?? '',
});

const sqlSlots = async (rawWh) => {
  const wh = normalizeWarehouse(rawWh);
  const onCol = (await dateColReady()) ? 'placed_on' : 'CAST(NULL AS date)';
  const detail = (await detailColsReady()) ? `, ${DETAIL_COLS}` : '';
  const lot = (await lotColReady()) ? ', made_lot' : '';
  const amt = (await usdColReady()) ? ', usd_amt' : '';
  const rows = await query(`
    SELECT loc, entry_key, po_no, po_id, mat_no, mat_name, qty, unit, placed_at, ${onCol} AS placed_on, placed_by,
           st_no, pn_no${detail}${lot}${amt}, CASE WHEN ISNULL(add_flag, 0) = 3 THEN 3 ELSE 2 END AS add_flag
    FROM swh.wh_placements
    WHERE warehouse = @w
    ORDER BY loc, placed_at DESC`, { w: wh });
  const slots = {};
  rows.forEach((row) => {
    if (!slots[row.loc]) slots[row.loc] = [];
    slots[row.loc].push(rowToEntry(row));
  });
  return slots;
};

const sqlFill = async (rawWh) => {
  const wh = normalizeWarehouse(rawWh);
  const rows = await query(
    'SELECT loc, pct FROM swh.wh_slot_fill WHERE warehouse = @w AND pct > 0',
    { w: wh },
  );
  return Object.fromEntries(rows.map((row) => [row.loc, Number(row.pct)]));
};

/**
 * Bỏ mức đầy của những ô không còn hàng (tránh hiện "ô đầy" mà trống).
 * Không truyền kho = dọn cho mọi kho (dùng sau khi xoá hàng ở nhiều kho một lượt).
 *
 * Vì sao phải dọn: ô không còn dòng PO nào mà vẫn giữ 100% thì bị khoá vĩnh viễn —
 * trên sơ đồ nhìn như ô trống, nhưng hộp thoại "Lên kệ" lại làm mờ và nhảy sang ô khác.
 */
const sqlDropEmptyFill = (rawWh) => {
  const wh = rawWh ? normalizeWarehouse(rawWh) : '';
  return query(`
  DELETE f FROM swh.wh_slot_fill f
  WHERE (@w = '' OR f.warehouse = @w)
    AND NOT EXISTS (
      SELECT 1 FROM swh.wh_placements p
      WHERE p.warehouse = f.warehouse AND p.loc = f.loc)`, { w: wh });
};

/* ------------------------------ Lưu bằng file ------------------------------ */

/**
 * Đọc file dự phòng: `{ F3: { <mã ô>: [hàng…] }, F10: {…}, fill: { F3: {…}, F10: {…} } }`.
 */
const readStore = (rawWh) => {
  const wh = normalizeWarehouse(rawWh);
  try {
    const parsed = JSON.parse(fs.readFileSync(PLACE_FILE, 'utf8'));
    const store = parsed && typeof parsed === 'object' ? parsed : {};
    const bins = store[wh];
    const fillAll = store.fill && typeof store.fill === 'object' ? store.fill : {};
    const fill = fillAll[wh] && typeof fillAll[wh] === 'object' ? fillAll[wh] : {};
    return {
      slots: bins && typeof bins === 'object' && !Array.isArray(bins) ? bins : {},
      fill,
    };
  } catch {
    return { slots: {}, fill: {} };
  }
};

const writeStore = (rawWh, slots, fill) => {
  const wh = normalizeWarehouse(rawWh);
  fs.mkdirSync(path.dirname(PLACE_FILE), { recursive: true });
  const tmp = `${PLACE_FILE}.tmp`;
  let store = {};
  try {
    store = JSON.parse(fs.readFileSync(PLACE_FILE, 'utf8')) ?? {};
  } catch {
    store = {};
  }
  const fillAll = store.fill && typeof store.fill === 'object' ? store.fill : {};
  const payload = {
    ...store,
    [wh]: slots ?? {},
    fill: { ...fillAll, [wh]: fill ?? {} },
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, PLACE_FILE);
};

/* --------------------------------- Dùng chung -------------------------------- */

const cleanText = (value, max = 160) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Số lượng nhập tay (cuộn / thùng): bỏ trống thì null, có nhập thì phải là số không âm. */
const asQty = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

const assertLoc = (rawWh, rawLoc) => {
  const wh = normalizeWarehouse(rawWh);
  const code = cleanText(rawLoc, 40).toUpperCase();
  if (!allLocCodes(wh).has(code)) {
    const error = new Error(`Mã ô kệ không có trong sơ đồ kho ${wh}`);
    error.code = 'BAD_LOCATION';
    throw error;
  }
  return code;
};

const asKeys = (rawKeys) => (Array.isArray(rawKeys) ? rawKeys : [])
  .slice(0, MAX_KEYS_PER_CALL)
  .map((key) => cleanText(key, 200))
  .filter(Boolean);

/** Số từ client: rỗng / không phải số thì trả null (để cột nhận NULL, không ghi 0 oan). */
const numOrNull = (value) => {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const num = Number(text);
  return Number.isFinite(num) ? num : null;
};

/** Một dòng hàng nằm trong ô kệ. */
const sanitizeEntry = (raw, username, placedOn = '') => {
  const entry = raw && typeof raw === 'object' ? raw : {};
  const key = cleanText(entry.key, 200);
  const poNo = cleanText(entry.po_no, 80);
  if (!key || !poNo) return null;
  return {
    key,
    po_no: poNo,
    po_id: Number.isFinite(Number(entry.po_id)) ? Number(entry.po_id) : null,
    mat_no: cleanText(entry.mat_no, 120),
    mat_name: cleanText(entry.mat_name, 300),
    /* Số lô (made_lot): client có gửi thì lưu, không thì để chuỗi rỗng — cột không nhận NULL.
       Cột bên ERP là varchar(100); trước đây cắt 20 ký tự nên lô dài (BTP kho 306) bị cắt,
       sync không khớp lại và sinh thêm dòng "chưa gán kệ" cho cùng một lô. */
    lot: cleanText(entry.lot ?? entry.made_lot, 100),
    /* st_no: cột bên ERP thêm sau, không cho NULL — không có thì ghi chuỗi rỗng. */
    st_no: cleanText(entry.st_no, 10),
    qty: Number.isFinite(Number(entry.qty)) ? Number(entry.qty) : null,
    unit: cleanText(entry.unit, 20),
    /* Chứng từ nhập kho + giá trị tiền của dòng hàng: bảng bên ERP có sẵn 4 cột này
       (pn_no/pn_id/usd_pri/usd_amt). Trước đây app không ghi nên các dòng do thủ kho
       xếp lên kệ luôn trống, còn dòng do SQL nạp sẵn thì có — nay ghi đủ cho đồng nhất. */
    pn_no: cleanText(entry.pn_no, 20),
    pn_id: numOrNull(entry.pn_id),
    /* Nguồn dòng hàng: 'stock' = lấy từ danh sách tồn kho → ghi add_flag = 3 (khoá vĩnh viễn
       nút yêu cầu nhập kho). Màn "Lên kệ" từ danh sách PO không gửi cờ này. */
    src: entry.src === 'stock' ? 'stock' : '',
    usd_pri: numOrNull(entry.usd_pri),
    usd_amt: numOrNull(entry.usd_amt),
    rolls: asQty(entry.rolls),
    boxes: asQty(entry.boxes),
    color: cleanText(entry.color, 50),
    note: cleanText(entry.note, 200),
    at: new Date().toISOString(),
    on: placedOn || '',
    by: cleanText(username, 60),
  };
};

/**
 * Số lượng đặt của từng PO (lấy từ đơn mua pur_order2) để người xem biết
 * "ô này đang giữ 285 PCS của một PO đặt 6.030 PCS".
 * Lỗi truy vấn thì bỏ qua, sơ đồ vẫn mở bình thường.
 */
const sqlPoQty = async (list) => {
  const nos = [...new Set(list.map((entry) => String(entry.po_no ?? '').trim()).filter(Boolean))];
  if (!nos.length) return new Map();
  const out = new Map();
  const add = (row) => {
    const no = String(row.po_no ?? '').trim();
    if (!no || row.qty === null || row.qty === undefined) return;
    const mat = String(row.mat_no ?? '').trim().toUpperCase();
    const hit = { qty: Number(row.qty), unit: row.unit ?? '' };
    out.set(`${no}|${row.po_id ?? ''}`, hit);
    /* Dòng hàng trên kệ ghi số PO + mã vật tư: đối chiếu theo vật tư để đúng dòng đơn,
       kể cả khi số thứ tự dòng (po_id) bị lệch. */
    if (mat) out.set(`${no}|#${mat}`, hit);
    /* Dòng cũ có thể thiếu po_id: vẫn tra được theo số PO. */
    if (!out.has(`${no}|*`)) out.set(`${no}|*`, hit);
  };
  /* Một kho có hơn 1.000 PO: phải chia lô để tra, không được cắt bớt —
     cắt là những PO nằm sau bị mất số lượng đặt (lỗi từng gặp). */
  for (let i = 0; i < nos.length; i += 1500) {
    const rows = await query(`
      SELECT o.sheet_no AS po_no, o.sheet_id AS po_id, o.goods_no AS mat_no,
             o.sheet_qty AS qty, o.unit_no AS unit
      FROM pur_order2 o WITH (NOLOCK)
      WHERE o.sheet_no IN (SELECT value FROM OPENJSON(@nos))`,
    { nos: JSON.stringify(nos.slice(i, i + 1500)) });
    rows.forEach(add);
  }
  return out;
};

/** Gắn số lượng đặt của PO vào từng dòng hàng trong ô. */
const attachPoQty = async (slots) => {
  const list = Object.values(slots).flat();
  if (!list.length) return;
  let byPo;
  try {
    byPo = await sqlPoQty(list);
  } catch {
    return;
  }
  if (!byPo.size) return;
  list.forEach((entry) => {
    const mat = String(entry.mat_no ?? '').trim().toUpperCase();
    const hit = byPo.get(`${entry.po_no}|${entry.po_id ?? ''}`)
      ?? (mat ? byPo.get(`${entry.po_no}|#${mat}`) : undefined)
      ?? byPo.get(`${entry.po_no}|*`);
    if (!hit) return;
    entry.po_qty = hit.qty;
    entry.po_unit = hit.unit || entry.unit || '';
  });
};

/**
 * Dòng lên kệ TỪ DANH SÁCH TỒN KHO: gắn số lượng tồn hiện tại của mã + lô (sổ tồn
 * bi_stock, cộng mọi kho) để thẻ hàng trong ô hiện "Số lượng tồn" thay cho "số lượng
 * đặt" — dòng tồn kho không có số đặt, trước đây ô đó chỉ hiện "–".
 */
const attachStockQty = async (slots) => {
  const list = Object.values(slots).flat().filter((entry) => entry.stock && entry.mat_no);
  if (!list.length) return;
  const mats = [...new Set(list.map((entry) => String(entry.mat_no).trim()))];
  let rows;
  try {
    rows = await biQuery(`
      SELECT LTRIM(RTRIM(goods_no)) AS mat,
             LTRIM(RTRIM(ISNULL(made_lot, ''))) AS lot,
             SUM(end_qty) AS qty
      FROM dbo.bi_stock WITH (NOLOCK)
      WHERE end_qty > 0 AND goods_no IN (${mats.map((m) => `'${m.replace(/'/g, "''")}'`).join(',')})
      GROUP BY LTRIM(RTRIM(goods_no)), LTRIM(RTRIM(ISNULL(made_lot, '')))`);
  } catch {
    return;
  }
  const byLot = new Map();
  rows.forEach((row) => {
    const key = `${String(row.mat).trim().toUpperCase()}|${String(row.lot).trim()}`;
    byLot.set(key, (Number(byLot.get(key)) || 0) + (Number(row.qty) || 0));
  });
  list.forEach((entry) => {
    const key = `${String(entry.mat_no).trim().toUpperCase()}|${String(entry.lot ?? '').trim()}`;
    if (byLot.has(key)) entry.stock_qty = byLot.get(key);
  });
};

/* Quy tắc TIÊN QUYẾT (chủ kho chốt): chỉ "Tồn kho" khi lô đã có ĐƠN NHẬP KHO CHÍNH THỨC
   bên ERP — phiếu nhận mua pur_in2 (hàng mua) hoặc phiếu nhập kho scm_in2 (TP/BTP) đã ghi sổ
   (sheet_sta = '1'). Không có chứng từ nhập kho thì dù đang nằm trên kệ vẫn KHÔNG phải Tồn kho
   (vẫn hiện trạng thái kiểm). Dòng lên kệ từ bảng "Cập nhật vị trí tồn kho" (add_flag = 3 /
   có số phiếu) cũng tính là Tồn kho.
   Tác dụng phụ có ích: dòng cũ thiếu số lô / st_no (lên kệ từ danh sách PO) được điền lại từ
   chứng từ nhập kho + bi_stock nên khung chi tiết luôn hiện được "Kho …". */
const INBOUND_TTL = 5 * 60 * 1000;
let inboundAt = 0;
const inboundLots = new Set();   // "mã hàng|số lô" đã có chứng từ nhập kho
const inboundPos = new Map();    // "po_no|po_id" -> số lô trên chứng từ
const stockLots = new Map();     // "mã hàng|số lô" -> st_no (lấy từ bi_stock, để điền st_no thiếu)
/* Đã tra những mã hàng / số PO nào trong chu kỳ này. Mỗi lần mở sơ đồ chỉ hỏi ERP
   những mã CHƯA tra, nên mở lại sơ đồ là gần như tức thì thay vì quét lại cả kho. */
const askedMats = new Set();
const askedPos = new Set();

const escSql = (value) => `'${String(value).replace(/'/g, "''")}'`;

const loadInboundDocs = async (mats, pos) => {
  if (Date.now() - inboundAt > INBOUND_TTL) {
    inboundAt = Date.now();
    inboundLots.clear();
    inboundPos.clear();
    stockLots.clear();
    askedMats.clear();
    askedPos.clear();
  }
  const freshMats = [...mats].filter((mat) => !askedMats.has(mat));
  const freshPos = [...pos].filter((po) => !askedPos.has(po));
  if (!freshMats.length && !freshPos.length) return;
  freshMats.forEach((mat) => askedMats.add(mat));
  freshPos.forEach((po) => askedPos.add(po));
  const matList = freshMats.map(escSql).join(',');
  const poList = freshPos.map(escSql).join(',');
  const pick = (rows) => {
    (rows || []).forEach((row) => {
      const mat = String(row.mat ?? '').trim();
      const lot = String(row.lot ?? '').trim();
      if (mat && lot) inboundLots.add(`${mat}|${lot}`);
      const po = String(row.po_no ?? '').trim();
      if (po && lot) inboundPos.set(`${po}|${String(row.po_id ?? '').trim()}`, lot);
      const st = String(row.st_no ?? '').trim();
      if (mat && lot && st) stockLots.set(`${mat}|${lot}`, st);
    });
  };

  /* Ba câu dưới đây độc lập nhau (2 câu ERP + 1 câu BI) nên chạy song song:
     trước đây chạy lần lượt nên mở sơ đồ phải chờ cộng dồn ~4 giây. */
  const jobs = [];

  /* 1) Phiếu nhận mua (pur_in2) — chứng từ nhập kho chính thức của hàng mua.
        Tách 2 câu thay vì 1 câu JOIN + LTRIM: bọc LTRIM(RTRIM(goods_no)) làm SQL Server
        không dùng được index nên mỗi lần mở sơ đồ phải quét cả bảng pur_in2 (~4 giây).
        - theo mã hàng: lọc thẳng goods_no (dùng index) — đủ để biết lô đã có chứng từ.
        - theo số PO trên kệ: đi từ pur_order2 (index theo sheet_no) sang pur_in2,
          lấy thêm số lô của đúng PO đó cho các dòng cũ thiếu lô. */
  if (matList) {
    jobs.push((async () => {
      try {
        const rows = await query(`
          SELECT LTRIM(RTRIM(goods_no)) AS mat,
                 LTRIM(RTRIM(ISNULL(made_lot,''))) AS lot,
                 CAST(NULL AS varchar(50)) AS po_no,
                 CAST(NULL AS varchar(10)) AS po_id,
                 CAST(NULL AS varchar(10)) AS st_no
          FROM pur_in2 WITH (NOLOCK)
          WHERE RTRIM(sheet_sta) = '1' AND goods_no IN (${matList})`);
        pick(rows);
      } catch {
        /* ERP chậm/lỗi: bỏ qua, giữ trạng thái cũ. */
      }
    })());
  }
  if (poList) {
    jobs.push((async () => {
      try {
        const rows = await query(`
          SELECT LTRIM(RTRIM(b.goods_no)) AS mat,
                 LTRIM(RTRIM(ISNULL(b.made_lot,''))) AS lot,
                 o.sheet_no AS po_no,
                 CAST(o.sheet_id AS varchar(10)) AS po_id,
                 CAST(NULL AS varchar(10)) AS st_no
          FROM pur_order2 o WITH (NOLOCK)
          JOIN pur_in2 b WITH (NOLOCK) ON b.pur_no = o.sheet_no AND b.pur_id = o.sheet_id
          WHERE o.sheet_no IN (${poList}) AND RTRIM(b.sheet_sta) = '1'`);
        pick(rows);
      } catch {
        /* ERP chậm/lỗi: bỏ qua. */
      }
    })());
  }

  /* 2) Phiếu nhập kho (scm_in2) — chứng từ nhập kho chính thức của TP/BTP. */
  if (matList) {
    jobs.push((async () => {
      try {
        const rows = await query(`
          SELECT LTRIM(RTRIM(goods_no)) AS mat,
                 LTRIM(RTRIM(ISNULL(made_lot,''))) AS lot,
                 CAST(NULL AS varchar(50)) AS po_no,
                 CAST(NULL AS varchar(10)) AS po_id,
                 CAST(NULL AS varchar(10)) AS st_no
          FROM scm_in2 WITH (NOLOCK)
          WHERE RTRIM(sheet_sta) = '1' AND LTRIM(RTRIM(goods_no)) IN (${matList})`);
        pick(rows);
      } catch {
        /* Không đủ quyền/chậm: bỏ qua. */
      }
    })());
  }

  /* 3) bi_stock — chỉ dùng để biết st_no (kho) của lô, phục vụ điền st_no còn thiếu. */
  if (matList) {
    jobs.push((async () => {
      try {
        const rows = await biQuery(`
          SELECT LTRIM(RTRIM(goods_no)) AS mat,
                 LTRIM(RTRIM(ISNULL(made_lot,''))) AS lot,
                 CAST(NULL AS varchar(50)) AS po_no,
                 CAST(NULL AS varchar(10)) AS po_id,
                 LTRIM(RTRIM(st_no)) AS st_no
          FROM dbo.bi_stock WITH (NOLOCK)
          WHERE end_qty > 0 AND goods_no IN (${matList})
          GROUP BY LTRIM(RTRIM(goods_no)), LTRIM(RTRIM(ISNULL(made_lot,''))), LTRIM(RTRIM(st_no))`);
        pick(rows);
      } catch {
        /* BI cũ không hỗ trợ OPENJSON hay lỗi mạng: bỏ qua. */
      }
    })());
  }

  await Promise.all(jobs);
};

const attachInbound = async (slots) => {
  const list = Object.values(slots).flat();
  if (!list.length) return;
  const mats = new Set();
  const pos = new Set();
  list.forEach((entry) => {
    const mat = String(entry.mat_no ?? '').trim();
    if (mat) mats.add(mat);
    const po = String(entry.po_no ?? '').trim();
    if (po) pos.add(po);
  });
  await loadInboundDocs(mats, pos);

  list.forEach((entry) => {
    const mat = String(entry.mat_no ?? '').trim();
    const po = String(entry.po_no ?? '').trim();
    const key = `${po}|${String(entry.po_id ?? '').trim()}`;
    let lot = String(entry.lot ?? '').trim();
    /* Dòng cũ thiếu số lô: lấy lại đúng số lô trên chứng từ nhập kho của PO đó. */
    if (!lot && inboundPos.has(key)) {
      lot = inboundPos.get(key);
      entry.lot = lot;
    }
    const own = Number(entry.add_flag) === 3 || Boolean(entry.pn_no);
    if (own || (mat && lot && inboundLots.has(`${mat}|${lot}`))) {
      entry.stock = true;
    }
    if (!entry.st_no) {
      const st = stockLots.get(`${mat}|${lot}`);
      if (st) entry.st_no = st;
    }
  });
};

/** Gắn trạng thái kiểm hàng (đơn tạm nhập T8) vào từng dòng hàng trong ô. */
const attachInspect = async (slots) => {
  const list = Object.values(slots).flat();
  if (!list.length) return;
  const states = await inspectStates(list);
  if (!states) return;
  list.forEach((entry) => {
    const hit = inspectOf(states, entry);
    entry.inspect_state = hit.state;
    entry.inspect_at = hit.at ?? null;
  });
};

/**
 * Đếm số lần đã lên kệ của mỗi dòng (đọc bảng nhật ký wh_placement_log).
 * Một dòng PO có thể được xếp lên ô nhiều đợt: bảng wh_placements chỉ giữ MỘT dòng
 * với tổng số lượng và ngày của lần ghi cuối, nên số lần phải lấy từ nhật ký.
 * Bảng nhật ký chưa tạo thì bỏ qua (giao diện tự quay về hiện ngày).
 */
const attachTimes = async (slots) => {
  const list = Object.values(slots).flat();
  if (!list.length) return;
  if (!(await placementLogReady())) return;
  const rows = await query(
    `SELECT entry_key, COUNT(*) AS n FROM swh.wh_placement_log
      WHERE kind = 'place' GROUP BY entry_key`,
  ).catch(() => []);
  const counts = new Map(rows.map((row) => [row.entry_key, Number(row.n) || 0]));
  list.forEach((entry) => {
    entry.times = counts.get(entry.key) ?? 0;
  });
};

/**
 * Gắn đủ thông tin tra cứu (số lượng đặt của PO, trạng thái kiểm) cho một danh sách
 * dòng hàng vừa đọc từ DB. Dùng chung cho mọi chỗ trả danh sách dòng hàng về giao diện
 * (mở ô kệ, lên kệ, bỏ khỏi kệ, chuyển ô) để chỗ nào cũng hiện đủ như nhau.
 */
const enrichItems = async (items) => {
  if (!Array.isArray(items) || !items.length) return items;
  const bag = { '': items };
  await Promise.all([attachPoQty(bag), attachStockQty(bag)]);
  await attachInspect(bag);
  return items;
};

/** Toàn bộ hàng đang nằm trên kệ của một kho, kèm thống kê nhanh cho đầu trang. */
export const getWarehouse = async (rawWh) => {
  const wh = normalizeWarehouse(rawWh);
  const layout = getLayout(wh);
  const useSql = await tablesReady();

  let slots;
  let fill;
  if (useSql) {
    /* Dọn dấu % còn sót ở ô trống trước khi đọc: ô trống thì mức đầy phải là 0.
       Nếu để nguyên, dấu 100% cũ sẽ "sống lại" ngay khi ô có hàng trở lại. */
    await sqlDropEmptyFill(wh);
    /* Hai bảng khác nhau, đọc song song cho đỡ phải chờ hai lượt. */
    [slots, fill] = await Promise.all([sqlSlots(wh), sqlFill(wh)]);
    /* Lô đã có phiếu nhập kho chính thức trong ERP → trạng thái "Tồn kho" trên sơ đồ.
       Chạy trước để điền số lô / số kho còn thiếu cho các dòng cũ. */
    await attachInbound(slots);
    /* Các phần chú thích độc lập nhau: số lượng đặt của PO, số tồn của dòng tồn kho,
       trạng thái kiểm và số lần lên kệ. */
    await Promise.all([attachPoQty(slots), attachStockQty(slots), attachInspect(slots), attachTimes(slots)]);
  } else {
    const store = readStore(wh);
    slots = {};
    Object.entries(store.slots).forEach(([loc, list]) => {
      if (Array.isArray(list) && list.length) slots[loc] = list;
    });
    fill = store.fill;
  }

  let used = 0;
  let entries = 0;
  /* Tổng giá trị hàng đang nằm trên kệ = cộng cột usd_amt của mọi dòng PO trên mọi ô.
     Dòng chưa có giá trị (ERP chưa ghi) tính là 0, không làm hỏng tổng. */
  let value = 0;
  Object.values(slots).forEach((list) => {
    used += 1;
    entries += list.length;
    list.forEach((entry) => {
      value += Number(entry?.usd_amt) || 0;
    });
  });

  const totalSlots = Array.isArray(layout?.map?.cells) && layout.map.cells.length
    ? layout.map.cells.length
    : layout.slots;

  return {
    warehouse: wh,
    layout,
    slots,
    // Bật được ô "ngày lên kệ" chưa: bản SQL cần chạy sql/setup/14-placement-date.sql trước.
    dateReady: useSql ? await dateColReady() : true,
    // Chỉ trả về ô đang có phần trăm > 0 cho nhẹ payload.
    // Ô không còn dòng PO nào thì mức đầy luôn coi là 0: dữ liệu còn sót từ lần xoá hàng
    // không được phép khoá ô (nếu không, sơ đồ hiện ô trống mà "Lên kệ" lại làm mờ ô đó).
    fill: Object.fromEntries(Object.entries(fill)
      .filter(([loc, pct]) => Number(pct) > 0 && (slots[loc] ?? []).length > 0)),
    stats: {
      slots: totalSlots,
      used,
      free: totalSlots - used,
      entries,
      /* Giá trị (USD) của toàn bộ hàng đang nằm trên kệ kho này. */
      value: Math.round(value * 100) / 100,
    },
  };
};

/** Ô kệ đang có ít nhất một dòng PO (chế độ SQL). */
const slotHasGoodsSql = async (wh, code) => {
  const rows = await query(
    'SELECT TOP 1 1 AS has FROM swh.wh_placements WHERE warehouse = @w AND loc = @loc',
    { w: wh, loc: code },
  );
  return rows.length > 0;
};

/** Đặt mức độ đầy (%) cho một ô kệ. 0 = xoá đánh dấu. */
export const setSlotFill = async (rawWh, rawLoc, rawPct, username = '') => {
  const wh = normalizeWarehouse(rawWh);
  const code = assertLoc(wh, rawLoc);
  const pct = Math.round(Number(rawPct));
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
    const error = new Error('Phần trăm phải trong khoảng 0–100');
    error.code = 'BAD_PCT';
    throw error;
  }

  let saved = 0;
  if (await sqlWritable()) {
    await query(
      'DELETE FROM swh.wh_slot_fill WHERE warehouse = @w AND loc = @loc',
      { w: wh, loc: code },
    );
    /* Ô trống thì không có "mức độ đầy" — chặn luôn từ máy chủ để không sinh ra
       ô bị khoá 100% mà chẳng có hàng nào (nhìn sơ đồ tưởng trống, vào "Lên kệ" lại bị mờ). */
    if (pct > 0 && (await slotHasGoodsSql(wh, code))) {
      await query(`
        INSERT INTO swh.wh_slot_fill (warehouse, loc, pct, updated_by, updated_at)
        VALUES (@w, @loc, @pct, @by, sysutcdatetime())`,
      { w: wh, loc: code, pct, by: cleanText(username, 60) });
      saved = pct;
    }
  } else {
    const store = readStore(wh);
    const fill = { ...store.fill };
    /* Cùng quy tắc với chế độ SQL: ô không có hàng thì không giữ phần trăm. */
    if (pct > 0 && (store.slots[code] ?? []).length) {
      fill[code] = pct;
      saved = pct;
    } else {
      delete fill[code];
    }
    writeStore(wh, store.slots, fill);
  }

  return { loc: code, pct: saved };
};

/** Ô đã kín 100% thì không nhận thêm hàng mới (lỗi dùng chung cho cả chế độ SQL và file). */
const slotFullError = () => {
  const error = new Error('Ô kệ này đã đầy 100%: hãy giảm mức đầy của ô trước khi xếp thêm hàng');
  error.code = 'SLOT_FULL';
  return error;
};

/** Xếp một nhóm PO vào một ô kệ. Trả về ô kệ sau khi xếp. */
export const placeEntries = async (rawWh, rawLoc, rawEntries, username = '', placedOn = '') => {
  const wh = normalizeWarehouse(rawWh);
  const code = assertLoc(wh, rawLoc);
  const on = normalizeDay(placedOn);
  const incoming = (Array.isArray(rawEntries) ? rawEntries : [])
    .slice(0, MAX_KEYS_PER_CALL)
    .map((entry) => sanitizeEntry(entry, username, on))
    .filter(Boolean);
  if (!incoming.length) {
    const error = new Error('Chưa chọn PO nào để lên kệ');
    error.code = 'EMPTY';
    throw error;
  }

  if (await sqlWritable()) {
    const onCol = (await dateColReady()) ? 'placed_on' : 'CAST(NULL AS date)';
    const before = await query(
      'SELECT entry_key, ISNULL(qty, 0) AS qty FROM swh.wh_placements WHERE warehouse = @w AND loc = @loc',
      { w: wh, loc: code },
    );
    const known = new Set(before.map((row) => row.entry_key));
    /* Số đang có sẵn trong ô, để biết lần xếp này thêm bao nhiêu (ô giữ 1 dòng/dòng PO, qty = tổng). */
    const beforeQty = new Map(before.map((row) => [row.entry_key, Number(row.qty) || 0]));
    const added = incoming.filter((entry) => !known.has(entry.key)).length;

    /* Ô đã đánh dấu đầy 100% thì không xếp thêm PO mới;
       PO đang nằm sẵn trong ô đó vẫn ghi đè / cập nhật được.
       Dấu % của một ô đang trống bị xoá trước, để nó không khoá ô và không
       "sống lại" sau khi ô vừa có hàng. */
    await query(`
      DELETE FROM swh.wh_slot_fill
      WHERE warehouse = @w AND loc = @loc
        AND NOT EXISTS (
          SELECT 1 FROM swh.wh_placements p
          WHERE p.warehouse = @w AND p.loc = @loc)`,
    { w: wh, loc: code });
    const fillRows = await query(
      `SELECT pct FROM swh.wh_slot_fill f
       WHERE f.warehouse = @w AND f.loc = @loc
         AND EXISTS (
           SELECT 1 FROM swh.wh_placements p
           WHERE p.warehouse = f.warehouse AND p.loc = f.loc)`,
      { w: wh, loc: code },
    );
    if (Number(fillRows?.[0]?.pct ?? 0) >= 100 && added > 0) throw slotFullError();

    const keysJson = JSON.stringify(incoming.map((entry) => entry.key));
    const rowsJson = JSON.stringify(incoming);
    // Chỉ dọn đúng ô đang xếp: một PO có thể nằm nhiều ô (hàng về nhiều đợt).
    // Việc rút khỏi ô cũ do màn hình "Lên kệ" tự gọi /remove trước khi xếp ô mới.
    await query(`
      DELETE FROM swh.wh_placements
      WHERE warehouse = @w AND loc = @loc
        AND entry_key IN (SELECT value FROM OPENJSON(@keys))`,
    { w: wh, loc: code, keys: keysJson });

    /* Dòng "chưa xếp kệ" (warehouse 'F', loc 'L') của đúng lô này: TRỪ đúng phần vừa xếp
       thay vì xoá cả dòng — vì một lô có thể chỉ được xếp một phần, phần còn lại vẫn
       phải nằm trong danh sách "chưa xếp". Hết (<= 0) thì mới xoá. */
    if ((await lotColReady()) && (await stNoColReady())) {
      await query(`
        ;WITH j AS (
          SELECT mat_no, made_lot, st_no, SUM(ISNULL(qty, 0)) AS qty
          FROM OPENJSON(@rows) WITH (
            mat_no   varchar(120) '$.mat_no',
            made_lot varchar(100) '$.lot',
            st_no    varchar(10)  '$.st_no',
            qty      decimal(18,3) '$.qty'
          )
          GROUP BY mat_no, made_lot, st_no
        )
        UPDATE p SET
          p.qty = CAST(ROUND(p.qty - j.qty, 3) AS decimal(18,3)),
          p.usd_amt = CASE WHEN p.usd_pri IS NULL THEN p.usd_amt
                           ELSE CAST(ROUND(p.usd_pri * (p.qty - j.qty), 4) AS numeric(18,4)) END
        FROM swh.wh_placements p
        INNER JOIN j ON j.mat_no = p.mat_no AND j.made_lot = p.made_lot
                    AND j.st_no = RTRIM(p.st_no)
        WHERE p.warehouse = 'F' AND p.loc = 'L'
          AND ISNULL(j.st_no, '') <> '';
        DELETE FROM swh.wh_placements
        WHERE warehouse = 'F' AND loc = 'L' AND ISNULL(qty, 0) <= 0.0005;`,
      { rows: rowsJson });
    }

    const hasDate = await dateColReady();
    const hasDetail = await detailColsReady();
    const hasLot = await lotColReady();
    const hasSt = await stNoColReady();
    const hasAmt = await usdColReady();
    const detailInsert = hasDetail ? `, ${DETAIL_COLS}` : '';
    const detailSelect = hasDetail ? ', j.roll_qty, j.box_qty, j.color, j.note' : '';
    const lotInsert = hasLot ? ', made_lot' : '';
    /* Cột made_lot không cho NULL: luôn ghi chuỗi, không có số lô thì ghi ''. */
    const lotSelect = hasLot ? ", ISNULL(j.made_lot, '')" : '';
    /* st_no: cột mới bên ERP, cũng không cho NULL và không có giá trị mặc định. */
    const stInsert = hasSt ? ', st_no' : '';
    const stSelect = hasSt ? ", ISNULL(j.st_no, '')" : '';
    const detailJson = hasDetail
      ? `,
        roll_qty  decimal(18,3) '$.rolls',
        box_qty   decimal(18,3) '$.boxes',
        color     varchar(50)  '$.color',
        note      nvarchar(200) '$.note'`
      : '';
    const lotJson = hasLot ? `,
        made_lot  varchar(100) '$.lot'` : '';
    const stJson = hasSt ? `,
        st_no     varchar(10) '$.st_no'` : '';
    /* Chứng từ nhập + giá trị tiền: chỉ ghi khi bảng đã có cột (pn_no / pn_id / usd_pri / usd_amt). */
    const hasDoc = await docColsReady();
    const docInsert = hasDoc ? ', pn_no, pn_id, usd_pri, usd_amt' : '';
    const docSelect = hasDoc ? ', j.pn_no, j.pn_id, j.usd_pri, j.usd_amt' : '';
    const docJson = hasDoc ? `,
        pn_no   varchar(20)  '$.pn_no',
        pn_id   int          '$.pn_id',
        usd_pri numeric(18,6) '$.usd_pri',
        usd_amt numeric(18,4) '$.usd_amt'` : '';
    try {
      await query(`
      INSERT INTO swh.wh_placements
        (warehouse, loc, entry_key, po_no, po_id, mat_no, mat_name, qty, unit, placed_by, placed_at${hasDate ? ', placed_on' : ''}${detailInsert}${lotInsert}${stInsert}, add_flag${docInsert})
      SELECT @w, @loc, j.entry_key, j.po_no, j.po_id, j.mat_no, j.mat_name, j.qty, j.unit, @by, sysutcdatetime()${hasDate ? ', j.placed_on' : ''}${detailSelect}${lotSelect}${stSelect},
             /* add_flag = 3: dòng đi từ danh sách tồn kho (hoặc đã có phiếu nhập kho) — khoá vĩnh viễn
                nút "Yêu cầu nhập kho chính thức" cho dòng này. */
             CASE WHEN ISNULL(j.pn_no, '') <> '' OR j.src = 'stock' THEN 3 ELSE 2 END${docSelect}
      FROM OPENJSON(@rows) WITH (
        entry_key varchar(200) '$.key',
        po_no     varchar(80)  '$.po_no',
        po_id     int          '$.po_id',
        mat_no    varchar(120) '$.mat_no',
        mat_name  nvarchar(300) '$.mat_name',
        qty       decimal(18,3) '$.qty',
        unit      varchar(20)  '$.unit',
        placed_on date         '$.on',
        /* 'stock' = dòng lấy từ danh sách tồn kho (xem add_flag = 3). */
        src       varchar(10)  '$.src'${detailJson}${lotJson}${stJson}${docJson}
      ) j`,
      { w: wh, loc: code, rows: rowsJson, by: cleanText(username, 60) });
    } catch (error) {
      /* 2601/2627 = trùng khoá: chỉ mục ux_wh_placements_key vẫn còn, mỗi PO chỉ 1 ô. */
      if (error?.number === 2601 || error?.number === 2627) {
        const conflict = new Error('PO này đang nằm ở ô khác. Chạy api/sql/setup/15-multi-slot.sql để cho phép một PO nằm nhiều ô.');
        conflict.code = 'ONE_SLOT_ONLY';
        throw conflict;
      }
      throw error;
    }

    /* Lịch sử: ghi số lượng của RIÊNG lần xếp này = tổng gửi lên − phần ô đã có sẵn.
       Ô kệ chỉ giữ 1 dòng/dòng PO (qty = tổng đang nằm trong ô) nên nhìn bảng đó không biết
       mỗi đợt xếp bao nhiêu, ngày nào — bảng nhật ký swh.wh_placement_log (xem placement-log.mjs)
       mới giữ được điều đó. Ghi nền, KHÔNG await: lên kệ không phải chờ thêm một lượt database. */
    const perKey = new Map();
    incoming.forEach((entry) => {
      const current = perKey.get(entry.key);
      if (current) current.qty += Number(entry.qty) || 0;
      else perKey.set(entry.key, { ...entry, qty: Number(entry.qty) || 0 });
    });
    void writePlacementLog([...perKey.values()].map((entry) => ({
      warehouse: wh,
      loc: code,
      entry_key: entry.key,
      po_no: entry.po_no,
      po_id: entry.po_id,
      mat_no: entry.mat_no,
      made_lot: entry.lot,
      st_no: entry.st_no,
      kind: 'place',
      qty: entry.qty - (beforeQty.get(entry.key) ?? 0),
      placed_on: on,
      placed_by: cleanText(username, 60),
    }))).catch(() => {});

    // Giữ tối đa 40 dòng mới nhất mỗi ô.
    await query(`
      ;WITH extra AS (
        SELECT warehouse, loc, entry_key
        FROM swh.wh_placements
        WHERE warehouse = @w AND loc = @loc
        ORDER BY placed_at DESC
        OFFSET @max ROWS
      )
      DELETE p FROM swh.wh_placements p
      INNER JOIN extra e
        ON e.warehouse = p.warehouse AND e.loc = p.loc AND e.entry_key = p.entry_key`,
    { w: wh, loc: code, max: MAX_ENTRIES_PER_SLOT });

    const rows = await query(`
      SELECT loc, entry_key, po_no, po_id, mat_no, mat_name, qty, unit, placed_at, ${onCol} AS placed_on, placed_by${hasDetail ? `, ${DETAIL_COLS}` : ''}${hasLot ? ', made_lot' : ''}${hasAmt ? ', usd_amt' : ''}
      FROM swh.wh_placements
      WHERE warehouse = @w AND loc = @loc
      ORDER BY placed_at DESC`, { w: wh, loc: code });
    return {
      loc: code,
      /* Gắn số lượng đặt + trạng thái kiểm ngay tại đây: giao diện dùng luôn danh sách
         này để vẽ lại ô, không gọi lại API nên thiếu bước này là các ô đó bị trống. */
      items: await enrichItems(rows.map(rowToEntry)),
      added,
      skipped: incoming.length - added,
    };
  }

  const store = readStore(wh);
  const slots = store.slots;
  const current = Array.isArray(slots[code]) ? slots[code] : [];
  const known = new Set(current.map((entry) => entry.key));
  const added = incoming.filter((entry) => !known.has(entry.key));
  if (Number(store.fill?.[code] ?? 0) >= 100 && added.length) throw slotFullError();
  const next = [...added, ...current].slice(0, MAX_ENTRIES_PER_SLOT);
  slots[code] = next;
  writeStore(wh, slots, store.fill);
  return {
    loc: code,
    items: await enrichItems(next),
    added: added.length,
    skipped: incoming.length - added.length,
  };
};

/**
 * Đồng bộ tồn kho → swh.wh_placements, đúng cách SP `prod_update_stock_wh_app` đang làm:
 *   1. Dòng "chưa xếp kệ" (F/L)  → UPDATE qty / usd_pri / usd_amt = tồn mới của lô
 *   2. Lô đã xếp kệ (ô thật)      → chia lại số lượng theo tỷ lệ các ô, tổng vẫn = tồn
 *   3. Lô chưa có dòng nào        → INSERT (warehouse 'F', loc 'L' = chưa xếp kệ)
 *   4. Lô không còn tồn (qty = 0) → DELETE (kể cả dòng đã xếp kệ)
 * Khoá so khớp là (mat_no, made_lot, st_no) — giống SP, không phải entry_key.
 * `rows` là kết quả bảng "Cập nhật vị trí tồn kho" (1 dòng = 1 lô × 1 kho).
 */
const SYNC_WH = ['101', '102', '122', '154', '306'];

export const syncPlacements = async (rows = []) => {
  const empty = { inserted: 0, updated: 0, deleted: 0, lots: 0 };
  if (!(await sqlWritable())) return { ...empty, skipped: true };
  const payload = (Array.isArray(rows) ? rows : [])
    .map((row) => {
      const matNo = cleanText(row?.matNo, 120);
      const lot = cleanText(row?.matLot, 100);
      const stNo = cleanText(row?.wh, 10);
      if (!matNo || !SYNC_WH.includes(stNo)) return null;
      const qty = Number(row?.qty) || 0;
      if (qty <= 0) return null;
      const usd = Number(row?.usd) || 0;
      const [docNo] = String(row?.doc || '').split('/');
      const kind = String(row?.docKind || '');
      return {
        mat_no: matNo,
        made_lot: lot,
        st_no: stNo,
        mat_name: cleanText(row?.matName, 300),
        qty,
        unit: cleanText(row?.unit, 20),
        usd_pri: qty ? Math.round((usd / qty) * 1e6) / 1e6 : null,
        usd_amt: Math.round(usd * 1e4) / 1e4,
        po_no: cleanText(docNo, 80),
        pn_no: kind && kind !== 'PO' ? cleanText(docNo, 20) : '',
        /* Khoá dòng nạp sẵn: số phiếu | mã hàng | lô (đủ duy nhất; khác entry_key của
           màn "Lên kệ" vì ở đó có po_id). */
        entry_key: `${cleanText(docNo, 80)}|${matNo}|${lot}`.slice(0, 200),
      };
    })
    .filter(Boolean);
  if (!payload.length) return empty;

  const json = JSON.stringify(payload);
  const cols = `
    mat_no    varchar(120) '$.mat_no',
    made_lot  varchar(100) '$.made_lot',
    st_no     varchar(10)  '$.st_no'`;
  const docCols = (await docColsReady()) ? ', usd_pri, usd_amt' : '';

  /* 1) Dòng seed (chưa xếp kệ): số lượng = đúng tồn hiện tại của lô. */
  await query(`
    UPDATE w SET
      w.qty = j.qty,
      w.mat_name = j.mat_name,
      w.unit = j.unit
      ${docCols ? ', w.usd_pri = j.usd_pri, w.usd_amt = j.usd_amt' : ''}
    FROM swh.wh_placements w
    INNER JOIN OPENJSON(@rows) WITH (
      ${cols},
      mat_name  nvarchar(300) '$.mat_name',
      qty       decimal(18,3) '$.qty',
      unit      varchar(20)   '$.unit',
      usd_pri   numeric(18,6) '$.usd_pri',
      usd_amt   numeric(18,4) '$.usd_amt'
    ) j ON j.mat_no = w.mat_no AND j.made_lot = w.made_lot AND j.st_no = RTRIM(w.st_no)
    WHERE w.warehouse = 'F' AND w.loc = 'L'
      /* Lô đã nằm trên kệ thì dòng "chưa xếp" KHÔNG được gán = end_qty nữa:
         phần còn lại do bước 3 tính (end_qty − tổng đang trên kệ). */
      AND NOT EXISTS (
        SELECT 1 FROM swh.wh_placements c
        WHERE c.warehouse <> 'F'
          AND c.mat_no = w.mat_no AND c.made_lot = w.made_lot AND RTRIM(c.st_no) = RTRIM(w.st_no))`,
  { rows: json });

  /*
   * 2) Lô đang nằm ở NHIỀU ô kệ mà tồn mới ÍT hơn tổng đang xếp: không tự đoán phải
   * trừ ô nào (chia lại theo tỷ lệ là đoán). Giữ nguyên số trên kệ và ghi một việc
   * chờ để thủ kho chọn ô — xem `deduct.mjs`.
   */
  const held = await query(`
    SELECT p.mat_no AS mat, p.made_lot AS lot, RTRIM(p.st_no) AS st,
           SUM(p.qty) AS sum_qty, MAX(j.qty) AS new_qty
    FROM swh.wh_placements p
    INNER JOIN OPENJSON(@rows) WITH (
      mat_no    varchar(120) '$.mat_no',
      made_lot  varchar(100) '$.made_lot',
      st_no     varchar(10)  '$.st_no',
      qty       decimal(18,3) '$.qty'
    ) j ON j.mat_no = p.mat_no AND j.made_lot = p.made_lot AND j.st_no = RTRIM(p.st_no)
    WHERE p.warehouse <> 'F'
    GROUP BY p.mat_no, p.made_lot, RTRIM(p.st_no)
    HAVING COUNT(*) > 1 AND SUM(p.qty) > MAX(j.qty) + 0.0005`,
  { rows: json });

  /* Lô nào đang chờ chọn ô thì bỏ qua bước chia lại bên dưới. */
  const hold = [];
  for (const lot of held) {
    const cells = await query(`
      SELECT loc, qty FROM swh.wh_placements
      WHERE mat_no = @mat AND made_lot = @lot AND RTRIM(st_no) = @st AND warehouse <> 'F'
      ORDER BY qty DESC, loc`,
    { mat: lot.mat, lot: lot.lot, st: lot.st });
    const meta = payload.find((row) => row.mat_no === lot.mat && row.made_lot === lot.lot && row.st_no === lot.st);
    hold.push({ mat: lot.mat, lot: lot.lot, st: lot.st });
    await saveDeductTask({
      st: lot.st,
      mat: lot.mat,
      name: meta?.mat_name ?? '',
      lot: lot.lot,
      unit: meta?.unit ?? '',
      qty: Number(lot.new_qty) || 0,
      sum: Number(lot.sum_qty) || 0,
      cells: cells.map((cell) => ({ loc: cell.loc, qty: Number(cell.qty) || 0 })),
    });
  }
  const holdJson = JSON.stringify(hold);
  /* Việc nào không còn đúng nữa (tồn khớp lại, lô đã về 1 ô, lô hết) thì đóng luôn. */
  await closeStaleDeductTasks(hold);

  /* 3) Lô đã xếp kệ: giữ tỷ lệ chia giữa các ô, tổng luôn bằng tồn mới (không nhân đôi).
     Lô đang có việc chờ chọn ô thì không chia lại. */
  if (await docColsReady()) {
    await query(`
      ;WITH t AS (
        SELECT p.warehouse, p.loc, p.entry_key, p.made_lot, p.st_no,
               p.qty AS old_qty,
               SUM(p.qty) OVER (PARTITION BY p.mat_no, p.made_lot, p.st_no) AS sum_qty,
               j.qty AS lot_qty, j.usd_pri AS lot_pri
        FROM swh.wh_placements p
        INNER JOIN OPENJSON(@rows) WITH (
          mat_no    varchar(120) '$.mat_no',
          made_lot  varchar(100) '$.made_lot',
          st_no     varchar(10)  '$.st_no',
          qty       decimal(18,3) '$.qty',
          usd_pri   numeric(18,6) '$.usd_pri'
        ) j ON j.mat_no = p.mat_no AND j.made_lot = p.made_lot AND j.st_no = RTRIM(p.st_no)
        WHERE p.warehouse <> 'F'
          AND NOT EXISTS (
            SELECT 1 FROM OPENJSON(@hold) WITH (
              mat_no    varchar(120) '$.mat',
              made_lot  varchar(100) '$.lot',
              st_no     varchar(10)  '$.st'
            ) h
            WHERE h.mat_no = p.mat_no AND h.made_lot = p.made_lot AND h.st_no = RTRIM(p.st_no))
      )
      UPDATE p SET
        p.qty = CAST(ROUND(t.lot_qty * t.old_qty / NULLIF(t.sum_qty, 0), 3) AS decimal(18,3)),
        p.usd_pri = t.lot_pri,
        p.usd_amt = CAST(ROUND(t.lot_pri * (t.lot_qty * t.old_qty / NULLIF(t.sum_qty, 0)), 4) AS decimal(18,4))
      FROM swh.wh_placements p
      INNER JOIN t ON t.warehouse = p.warehouse AND t.loc = p.loc
                  AND t.entry_key = p.entry_key AND t.made_lot = p.made_lot AND t.st_no = p.st_no
      /* Lô lệch tồn (tăng hay giảm) thì chia lại theo tỷ lệ đang xếp, tổng luôn = tồn mới. */
      WHERE ABS(t.sum_qty - t.lot_qty) > 0.0005`,
    { rows: json, hold: holdJson });
  }

  /* Dòng "chưa xếp" còn 0 thì bỏ (đã gán đủ lên kệ). */
  await query(`
    DELETE w FROM swh.wh_placements w
    WHERE w.warehouse = 'F' AND w.loc = 'L' AND ISNULL(w.qty, 0) <= 0.0005`);

  const hasAmt = await docColsReady();
  await query(`
    INSERT INTO swh.wh_placements
      (warehouse, loc, entry_key, po_no, po_id, mat_no, mat_name, qty, unit,
       placed_by, placed_at, placed_on, pn_no, made_lot, st_no, add_flag${hasAmt ? ', usd_pri, usd_amt' : ''})
    SELECT 'F', 'L', j.entry_key, j.po_no, NULL, j.mat_no, j.mat_name, j.qty, j.unit,
           'STOCK', sysutcdatetime(), CAST(GETDATE() AS date), j.pn_no, j.made_lot, j.st_no, 2
           ${hasAmt ? ', j.usd_pri, j.usd_amt' : ''}
    FROM OPENJSON(@rows) WITH (
      ${cols},
      entry_key varchar(200)  '$.entry_key',
      po_no     varchar(80)   '$.po_no',
      pn_no     varchar(20)   '$.pn_no',
      mat_name  nvarchar(300) '$.mat_name',
      qty       decimal(18,3) '$.qty',
      unit      varchar(20)   '$.unit',
      usd_pri   numeric(18,6) '$.usd_pri',
      usd_amt   numeric(18,4) '$.usd_amt'
    ) j
    WHERE NOT EXISTS (
      SELECT 1 FROM swh.wh_placements p
      WHERE p.mat_no = j.mat_no AND p.made_lot = j.made_lot AND RTRIM(p.st_no) = j.st_no)`,
  { rows: json });

  /* Dòng của lô đã hết tồn (không còn trong snapshot) thì bỏ — kể cả dòng đã xếp kệ. */
  await query(`
    DELETE p FROM swh.wh_placements p
    WHERE RTRIM(p.st_no) IN ('101','102','122','154','306')
      AND NOT EXISTS (
        SELECT 1 FROM OPENJSON(@rows) WITH (
          mat_no   varchar(120) '$.mat_no',
          made_lot varchar(100) '$.made_lot',
          st_no    varchar(10)  '$.st_no'
        ) j
        WHERE j.mat_no = p.mat_no AND j.made_lot = p.made_lot AND j.st_no = RTRIM(p.st_no))`,
  { rows: json });

  const counts = await query(`
    SELECT
      SUM(CASE WHEN warehouse = 'F' AND loc = 'L' THEN 1 ELSE 0 END) AS pending,
      COUNT(*) AS total
    FROM swh.wh_placements
    WHERE RTRIM(st_no) IN ('101','102','122','154','306')`);
  await sqlDropEmptyFill?.();
  return {
    lots: payload.length,
    total: Number(counts?.[0]?.total ?? 0),
    pending: Number(counts?.[0]?.pending ?? 0),
  };
};

/**
 * Bỏ hàng khỏi ô kệ (theo khoá PO).
 * - Có `loc`: chỉ bỏ trong ô đó.
 * - Không có `loc`: bỏ ở mọi ô (dùng khi bấm "Bỏ khỏi kệ" trên danh sách PO
 *   mà không biết hàng đang nằm ở ô nào).
 */
export const removeEntries = async (rawWh, rawLoc, rawKeys, username = '') => {
  const wh = normalizeWarehouse(rawWh);
  const code = cleanText(rawLoc, 40).toUpperCase();
  const keys = asKeys(rawKeys);
  if (!keys.length) return { loc: code, items: [], removed: 0 };

  if (await sqlWritable()) {
    const keysJson = JSON.stringify(keys);
    /* Đọc số lượng TRƯỚC khi xoá: lịch sử cần biết đã bỏ khỏi kệ bao nhiêu. */
    const gone = await query(`
      SELECT entry_key, loc, ISNULL(qty, 0) AS qty FROM swh.wh_placements
      WHERE warehouse = @w
        AND (@loc = '' OR loc = @loc)
        AND entry_key IN (SELECT value FROM OPENJSON(@keys))`,
    { w: wh, loc: code, keys: keysJson });
    const result = await query(`
      DELETE FROM swh.wh_placements
      WHERE warehouse = @w
        AND (@loc = '' OR loc = @loc)
        AND entry_key IN (SELECT value FROM OPENJSON(@keys));
      SELECT @@ROWCOUNT AS removed;`,
    { w: wh, loc: code, keys: keysJson });
    const removed = Number(result?.[0]?.removed ?? 0);

    /* Ghi nhật ký ở nền (không await) để bỏ khỏi kệ trả về ngay. */
    void writePlacementLog(gone.map((row) => ({
      warehouse: wh,
      loc: row.loc,
      entry_key: row.entry_key,
      kind: 'remove',
      qty: row.qty,
      placed_by: username,
    }))).catch(() => {});

    await sqlDropEmptyFill();

    let items = [];
    if (code) items = await enrichItems(await slotRows(wh, code));
    return { loc: code, items, removed };
  }

  const store = readStore(wh);
  const slots = store.slots;

  if (!code) {
    let removed = 0;
    Object.entries(slots).forEach(([slotCode, list]) => {
      if (!Array.isArray(list)) return;
      const next = list.filter((entry) => !keys.includes(entry.key));
      removed += list.length - next.length;
      if (next.length) slots[slotCode] = next;
      else {
        delete slots[slotCode];
        delete store.fill[slotCode];
      }
    });
    if (removed) writeStore(wh, slots, store.fill);
    return { loc: '', items: [], removed };
  }

  const current = Array.isArray(slots[code]) ? slots[code] : [];
  const next = current.filter((entry) => !keys.includes(entry.key));
  const removed = current.length - next.length;
  if (next.length) slots[code] = next;
  else {
    delete slots[code];
    // Ô hết hàng thì mức đầy cũng về 0 cho khỏi hiểu nhầm.
    delete store.fill[code];
  }
  if (removed) writeStore(wh, slots, store.fill);
  return { loc: code, items: next, removed };
};

/**
 * Bỏ ĐÚNG MỘT lô khỏi ô kệ theo khoá thật (mã hàng + số lô + kho thực + ô kệ).
 *
 * `removeEntries` xoá theo `entry_key` — mà entry_key chỉ là "số phiếu|dòng|mã hàng",
 * không có số lô, nên một phiếu có 2 lô là xoá oan lô còn lại. Upload file và hoàn tác
 * phải xoá theo lô, đây là đường dành cho việc đó. `loc` rỗng = bỏ khỏi mọi ô.
 */
export const removeLotFromSlots = async ({ matNo, lot, stNo, loc, username = '' } = {}) => {
  if (!(await tablesReady())) return 0;
  const params = {
    m: cleanText(matNo, 120),
    l: cleanText(lot, 100),
    s: cleanText(stNo, 10),
    loc: cleanText(loc, 40).toUpperCase(),
  };
  const gone = await query(`
    SELECT entry_key, warehouse, loc, ISNULL(qty, 0) AS qty FROM swh.wh_placements
    WHERE mat_no = @m AND made_lot = @l AND RTRIM(st_no) = @s
      AND (@loc = '' OR loc = @loc);`, params);
  const result = await query(`
    DELETE FROM swh.wh_placements
    WHERE mat_no = @m AND made_lot = @l AND RTRIM(st_no) = @s
      AND (@loc = '' OR loc = @loc);
    SELECT @@ROWCOUNT AS removed;`, params);
  const removed = Number(result?.[0]?.removed ?? 0);
  if (removed) {
    void writePlacementLog(gone.map((row) => ({
      warehouse: row.warehouse,
      loc: row.loc,
      entry_key: row.entry_key,
      kind: 'remove',
      qty: row.qty,
      placed_by: username,
    }))).catch(() => {});
    await sqlDropEmptyFill();
  }
  return removed;
};

/** Các dòng hàng đang nằm trong một ô (kèm cột chi tiết + số lô nếu bảng đã có). */
const slotRows = async (wh, loc) => {
  const onCol = (await dateColReady()) ? 'placed_on' : 'CAST(NULL AS date)';
  const detail = (await detailColsReady()) ? `, ${DETAIL_COLS}` : '';
  const lot = (await lotColReady()) ? ', made_lot' : '';
  const amt = (await usdColReady()) ? ', usd_amt' : '';
  const rows = await query(`
    SELECT loc, entry_key, po_no, po_id, mat_no, mat_name, qty, unit, placed_at,
           ${onCol} AS placed_on, placed_by${detail}${lot}${amt},
           CASE WHEN ISNULL(add_flag, 0) = 3 THEN 3 ELSE 2 END AS add_flag,
           ISNULL(pn_no, '') AS pn_no, ISNULL(st_no, '') AS st_no
    FROM swh.wh_placements
    WHERE warehouse = @w AND loc = @loc
    ORDER BY placed_at DESC`, { w: wh, loc });
  return rows.map(rowToEntry);
};

/**
 * Dời MỘT dòng PO sang ô kệ khác trong cùng kho.
 *
 * Chỉ đổi chỗ ghi của dòng đang có, nên số lượng / số lô / màu / ghi chú / người xếp
 * vẫn nguyên. Không làm kiểu "xoá rồi xếp lại": lỡ bước sau lỗi là hàng biến mất khỏi
 * sơ đồ mà không ai biết đang ở đâu.
 *
 * `placed_at` (thời điểm lên kệ) cũng giữ nguyên — dời ô không phải nhập hàng mới.
 */
export const moveEntry = async (rawWh, rawFrom, rawTo, rawKey, rawQty = null, username = '') => {
  const wh = normalizeWarehouse(rawWh);
  const from = assertLoc(wh, rawFrom);
  const to = assertLoc(wh, rawTo);
  const key = cleanText(rawKey, 200);
  const asked = Number(rawQty);
  if (!key) {
    const error = new Error('Thiếu PO cần chuyển');
    error.code = 'EMPTY';
    throw error;
  }
  if (from === to) {
    const error = new Error('Ô đích trùng với ô đang chứa PO này');
    error.code = 'BAD_TARGET';
    throw error;
  }

  if (await sqlWritable()) {
    const found = await query(
      `SELECT entry_key, ISNULL(qty, 0) AS qty FROM swh.wh_placements
       WHERE warehouse = @w AND loc = @from AND entry_key = @k`,
      { w: wh, from, k: key },
    );
    if (!found.length) {
      const error = new Error('PO này không còn nằm trong ô đó — có thể người khác vừa dời đi');
      error.code = 'NOT_FOUND';
      throw error;
    }
    const sourceQty = Number(found[0].qty) || 0;
    /* Số chuyển: bỏ trống / 0 / lớn hơn số đang có = chuyển cả dòng như trước đây.
       Nhỏ hơn = chỉ chuyển một phần, phần còn lại vẫn nằm ở ô cũ. */
    const partial = Number.isFinite(asked) && asked > 0 && sourceQty > 0
      && asked < sourceQty - 0.0005;
    const moveQty = partial ? asked : sourceQty;
    /* Ô đích đã đánh dấu đầy 100% thì không nhận thêm hàng. */
    const fillRows = await query(
      'SELECT pct FROM swh.wh_slot_fill WHERE warehouse = @w AND loc = @to',
      { w: wh, to },
    );
    if (Number(fillRows?.[0]?.pct ?? 0) >= 100) throw slotFullError();

    if (!partial) {
      await query(
        `UPDATE swh.wh_placements SET loc = @to
         WHERE warehouse = @w AND loc = @from AND entry_key = @k`,
        { w: wh, from, to, k: key },
      );
    } else {
      const hasAmt = await usdColReady();
      /* 1) Trừ phần đã chuyển ở ô cũ (giữ nguyên lô, ghi chú, người xếp, ngày lên kệ). */
      await query(
        `UPDATE swh.wh_placements
            SET qty = CAST(ROUND(qty - @q, 3) AS decimal(18,3))
                ${hasAmt ? ', usd_amt = CASE WHEN usd_pri IS NULL THEN usd_amt' +
                  ' ELSE CAST(ROUND(usd_pri * (qty - @q), 4) AS numeric(18,4)) END' : ''}
          WHERE warehouse = @w AND loc = @from AND entry_key = @k`,
        { w: wh, from, q: moveQty, k: key },
      );
      /* 2) Ô đích đã có đúng PO này thì cộng dồn; chưa có thì chép nguyên dòng sang. */
      const atTarget = await query(
        `SELECT ISNULL(qty, 0) AS qty FROM swh.wh_placements
         WHERE warehouse = @w AND loc = @to AND entry_key = @k`,
        { w: wh, to, k: key },
      );
      if (atTarget.length) {
        await query(
          `UPDATE swh.wh_placements
              SET qty = CAST(ROUND(qty + @q, 3) AS decimal(18,3))
                  ${hasAmt ? ', usd_amt = CASE WHEN usd_pri IS NULL THEN usd_amt' +
                    ' ELSE CAST(ROUND(usd_pri * (qty + @q), 4) AS numeric(18,4)) END' : ''}
            WHERE warehouse = @w AND loc = @to AND entry_key = @k`,
          { w: wh, to, q: moveQty, k: key },
        );
      } else {
        const hasDate = await dateColReady();
        const hasDetail = await detailColsReady();
        const hasLot = await lotColReady();
        const hasSt = await stNoColReady();
        const hasDoc = await docColsReady();
        const cols = ['warehouse', 'loc', 'entry_key', 'po_no', 'po_id', 'mat_no', 'mat_name',
          'qty', 'unit', 'placed_by', 'placed_at'];
        const vals = ['warehouse', '@to', 'entry_key', 'po_no', 'po_id', 'mat_no', 'mat_name',
          '@q', 'unit', 'placed_by', 'sysutcdatetime()'];
        if (hasDate) { cols.push('placed_on'); vals.push('placed_on'); }
        if (hasDetail) {
          cols.push('roll_qty', 'box_qty', 'color', 'note');
          vals.push('roll_qty', 'box_qty', 'color', 'note');
        }
        if (hasLot) { cols.push('made_lot'); vals.push("ISNULL(made_lot, '')"); }
        if (hasSt) { cols.push('st_no'); vals.push("ISNULL(st_no, '')"); }
        if (hasDoc) {
          cols.push('pn_no', 'pn_id', 'usd_pri', 'usd_amt');
          vals.push('pn_no', 'pn_id', 'usd_pri',
            'CASE WHEN usd_pri IS NULL THEN NULL ELSE CAST(ROUND(usd_pri * @q, 4) AS numeric(18,4)) END');
        }
        cols.push('add_flag');
        vals.push('add_flag');
        await query(
          `INSERT INTO swh.wh_placements (${cols.join(', ')})
           SELECT ${vals.join(', ')}
             FROM swh.wh_placements
            WHERE warehouse = @w AND loc = @from AND entry_key = @k`,
          { w: wh, from, to, q: moveQty, k: key },
        );
      }
      /* Ô cũ hết hàng thì xoá dòng cho gọn. */
      await query(
        `DELETE FROM swh.wh_placements
          WHERE warehouse = @w AND loc = @from AND entry_key = @k AND ISNULL(qty, 0) <= 0.0005`,
        { w: wh, from, k: key },
      );
    }
    /* Lịch sử: dời ô cũng là một lần đổi chỗ, ghi lại để sau này biết hàng đi đâu (ghi nền). */
    void writePlacementLog([{
      warehouse: wh,
      loc: from,
      entry_key: key,
      kind: 'move',
      qty: moveQty,
      moved_to: to,
      placed_by: username,
    }]).catch(() => {});
    // Ô cũ có thể đã trống: dọn luôn mức đầy để không "khoá" một ô không còn hàng.
    await sqlDropEmptyFill(wh);
    return {
      from,
      to,
      qty: moveQty,
      fromItems: await enrichItems(await slotRows(wh, from)),
      toItems: await enrichItems(await slotRows(wh, to)),
      moved: 1,
    };
  }

  const store = readStore(wh);
  const slots = store.slots;
  const source = Array.isArray(slots[from]) ? slots[from] : [];
  const entry = source.find((item) => item.key === key);
  if (!entry) {
    const error = new Error('PO này không còn nằm trong ô đó — có thể người khác vừa dời đi');
    error.code = 'NOT_FOUND';
    throw error;
  }
  if (Number(store.fill?.[to] ?? 0) >= 100) throw slotFullError();
  const sourceQty = Number(entry.qty) || 0;
  const partial = Number.isFinite(asked) && asked > 0 && sourceQty > 0 && asked < sourceQty - 0.0005;
  const moveQty = partial ? asked : sourceQty;
  const targetList = Array.isArray(slots[to]) ? slots[to] : [];
  const atTarget = targetList.find((item) => item.key === key);
  if (partial) {
    /* Chỉ chuyển một phần: ô cũ giữ phần còn lại, ô đích cộng thêm phần vừa chuyển. */
    slots[from] = source.map((item) => (item.key === key
      ? { ...item, qty: Math.round((sourceQty - moveQty) * 1000) / 1000 }
      : item));
    slots[to] = atTarget
      ? targetList.map((item) => (item.key === key
        ? { ...item, qty: Math.round((Number(item.qty) + moveQty) * 1000) / 1000 }
        : item))
      : [{ ...entry, qty: moveQty }, ...targetList].slice(0, MAX_ENTRIES_PER_SLOT);
    writeStore(wh, slots, store.fill);
    return {
      from, to, qty: moveQty, fromItems: slots[from], toItems: slots[to], moved: 1,
    };
  }
  const left = source.filter((item) => item.key !== key);
  if (left.length) slots[from] = left;
  else {
    delete slots[from];
    delete store.fill[from];
  }
  slots[to] = [entry, ...(Array.isArray(slots[to]) ? slots[to] : [])].slice(0, MAX_ENTRIES_PER_SLOT);
  writeStore(wh, slots, store.fill);
  return { from, to, qty: moveQty, fromItems: left, toItems: slots[to], moved: 1 };
};

/**
 * MỌI ô kệ đang giữ CÙNG MỘT LÔ (mã hàng + số lô), tính cả 3 khu F3/F7/F10.
 * Dùng cho dải chip "cùng lô" trong chi tiết ô kệ: bấm một chip là mở ô đó.
 */
export const lotSlots = async ({ matNo, lot, limit = 50 } = {}) => {
  const mat = cleanText(matNo, 120);
  const madeLot = cleanText(lot, 100);
  const cap = Math.min(Math.max(Number(limit) || 50, 1), 200);
  if (!mat || !madeLot) return { total: 0, qty: 0, unit: '', items: [] };

  let rows = [];
  if (await tablesReady()) {
    rows = await query(`
      SELECT warehouse AS wh, loc,
             SUM(ISNULL(qty, 0)) AS qty,
             MAX(ISNULL(unit, '')) AS unit,
             MAX(ISNULL(st_no, '')) AS st_no,
             MAX(placed_at) AS at,
             COUNT(*) AS lines
      FROM swh.wh_placements
      WHERE warehouse IN ('F3', 'F7', 'F10')
        AND mat_no = @mat AND ISNULL(made_lot, '') = @lot
      GROUP BY warehouse, loc
      ORDER BY warehouse, loc`, { mat, lot: madeLot });
  }

  const items = rows.map((row) => ({
    wh: row.wh,
    loc: row.loc,
    qty: Number(row.qty) || 0,
    unit: row.unit || '',
    st_no: row.st_no || '',
    on: isoDay(row.at) || '',
    lines: Number(row.lines) || 0,
  }));
  return {
    total: items.length,
    qty: items.reduce((sum, item) => sum + item.qty, 0),
    unit: items.find((item) => item.unit)?.unit ?? '',
    items: items.slice(0, cap),
  };
};


/** Vị trí kệ của từng PO, dùng để hiện cạnh số PO trong bảng. */
/* key -> danh sách mọi ô kệ mà PO đang nằm (một PO có thể chia nhiều ô),
   sắp theo lần lên kệ sớm nhất. Dùng cho popup chi tiết PO. */
export const placementsByKey = async (rawWh) => {
  const wh = normalizeWarehouse(rawWh);
  const map = new Map();

  if (await tablesReady()) {
    const onCol = (await dateColReady()) ? 'placed_on' : 'CAST(NULL AS date) AS placed_on';
    const rows = await query(
      `SELECT loc, entry_key, qty, placed_at, placed_by, ${onCol}
         FROM swh.wh_placements WHERE warehouse = @w ORDER BY placed_at ASC`,
      { w: wh },
    );
    rows.forEach((row) => {
      if (!row.entry_key) return;
      const list = map.get(row.entry_key) || [];
      list.push({
        loc: row.loc,
        qty: Number(row.qty) || 0,
        on: isoDay(row.placed_on) || isoDay(row.placed_at) || '',
        by: row.placed_by || '',
      });
      map.set(row.entry_key, list);
    });
    return map;
  }

  const { slots: bins } = readStore(wh);
  Object.entries(bins).forEach(([loc, list]) => {
    if (!Array.isArray(list)) return;
    list.forEach((entry) => {
      if (!entry?.key) return;
      const items = map.get(entry.key) || [];
      items.push({ loc, qty: 0, on: entry.on || '', by: entry.by || '' });
      map.set(entry.key, items);
    });
  });
  return map;
};

/**
 * Ô kệ thật của từng lô trên cả 3 kho F3/F7/F10: entry_key → [mã ô…].
 *
 * Dùng để chia danh sách tồn kho thành "đã gán kệ" / "chưa gán kệ" trên TOÀN BỘ
 * dữ liệu (không chỉ trang đang xem). Dòng seed (warehouse='F', loc='L') không tính.
 */
export const placedCellIndex = async () => {
  const index = new Map();
  for (const wh of WAREHOUSES) {
    const map = await placementsByKey(wh);
    map.forEach((list, key) => {
      const locs = list
        .map((item) => String(item.loc ?? '').trim().toUpperCase())
        .filter((loc) => loc && loc !== 'L');
      if (!locs.length) return;
      const merged = index.get(key) ?? new Set();
      locs.forEach((loc) => merged.add(loc));
      index.set(key, merged);
    });
  }
  return index;
};

/**
 * Các PO một tài khoản đã tự xếp lên kệ — đọc thẳng cột `placed_by` trong wh_placements.
 *
 * Danh sách "PO đã lên kệ" trước đây chỉ dựa vào file user-settings.json, nên hễ file đó
 * không được ghi (đổi máy, deploy lại, hoặc lên kệ bằng tài khoản khác) là kệ hiện trống
 * dù hàng vẫn nằm trên kệ trong bảng thật. Nay lấy bảng thật làm gốc.
 */
export const placementsOfUser = async (username, rawWh) => {
  const who = cleanText(username, 60);
  const wh = normalizeWarehouse(rawWh);
  const map = new Map();
  if (!who) return map;

  if (await tablesReady()) {
    const onCol = (await dateColReady()) ? 'placed_on' : 'CAST(NULL AS date)';
    const detail = (await detailColsReady()) ? `, ${DETAIL_COLS}` : '';
    const rows = await query(`
      SELECT loc, entry_key, po_no, po_id, mat_no, mat_name, qty, unit, placed_at,
             ${onCol} AS placed_on, placed_by${detail}
      FROM swh.wh_placements
      WHERE warehouse = @w AND placed_by = @by
      ORDER BY placed_at ASC`, { w: wh, by: who });
    rows.forEach((row) => {
      if (!row.entry_key || map.has(row.entry_key)) return;
      const entry = rowToEntry(row);
      map.set(row.entry_key, { key: row.entry_key, at: entry.on || entry.at || '', row: entry });
    });
    return map;
  }

  const { slots: bins } = readStore(wh);
  Object.entries(bins).forEach(([loc, list]) => {
    if (!Array.isArray(list)) return;
    list.forEach((entry) => {
      if (!entry?.key || map.has(entry.key)) return;
      if (cleanText(entry.by, 60) !== who) return;
      map.set(entry.key, { key: entry.key, at: entry.on || entry.at || '', row: { ...entry, loc } });
    });
  });
  return map;
};

/**
 * Bỏ khỏi "kệ của tôi": xoá đúng những dòng mình đã xếp (placed_by = mình) ở mọi kho.
 * Chỉ dùng khi người dùng bấm "Bỏ khỏi kệ" trong danh sách PO.
 */
export const removeOwnPlacements = async (username, rawKeys) => {
  const who = cleanText(username, 60);
  const keys = (Array.isArray(rawKeys) ? rawKeys : [])
    .map((key) => cleanText(key, 200))
    .filter(Boolean)
    .slice(0, MAX_KEYS_PER_CALL);
  if (!who || !keys.length) return 0;
  if (!(await tablesReady())) return 0;

  const rows = await query(`
    DELETE FROM swh.wh_placements
    OUTPUT deleted.entry_key
    WHERE placed_by = @by AND entry_key IN (SELECT value FROM OPENJSON(@keys))`,
  { by: who, keys: JSON.stringify(keys) });
  /* Xoá hàng kiểu này có thể làm trống ô kệ — dọn luôn mức độ đầy còn sót,
     để ô trống không bị khoá 100% ở lần "Lên kệ" sau. */
  if (rows.length) await sqlDropEmptyFill();
  return rows.length;
};

export const locMapByKey = async (rawWh) => {
  /* key -> { loc, on }: cho danh sach PO biet ca o ke lan ngay len ke thuc te,
     khong phai mo so do kho roi bam vao tung o moi xem duoc ngay. */
  const wh = normalizeWarehouse(rawWh);
  const map = new Map();

  if (await tablesReady()) {
    const onCol = (await dateColReady()) ? 'placed_on' : 'CAST(NULL AS date) AS placed_on';
    const rows = await query(
      `SELECT loc, entry_key, placed_at, ${onCol} FROM swh.wh_placements WHERE warehouse = @w ORDER BY placed_at ASC`,
      { w: wh },
    );
    rows.forEach((row) => {
      if (!row.entry_key || map.has(row.entry_key)) return;
      map.set(row.entry_key, { loc: row.loc, on: isoDay(row.placed_on) || isoDay(row.placed_at) || '' });
    });
    return map;
  }

  const { slots: bins } = readStore(wh);
  Object.entries(bins).forEach(([loc, list]) => {
    if (!Array.isArray(list)) return;
    list.forEach((entry) => {
      if (!entry?.key || map.has(entry.key)) return;
      map.set(entry.key, { loc, on: entry.on || '' });
    });
  });
  return map;
};
