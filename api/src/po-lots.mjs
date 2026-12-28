import { sqlData } from './data-mode.mjs';
import { query } from './db.mjs';

/**
 * Số lô (made_lot) và số đơn tạm nhập (sheet_no) của một dòng PO.
 *
 * Nguồn: phiếu báo nhận hàng `pur_notice2` bên ERP — mỗi lần hàng về là một dòng có
 * `pur_no` (số PO), `goods_no` (mã NPL), `sheet_no` (số đơn tạm nhập) và `made_lot` (số lô).
 * Một PO có thể về nhiều đợt, nhiều lô, nên gộp lại thành hai danh sách gọn.
 *
 * Không lọc theo `pur_id`: cột này trong phiếu không trùng với PO ID của danh sách PO,
 * lọc theo nó sẽ ra rỗng.
 */

const clean = (value) => String(value ?? '').trim();

/* Gộp các dòng phiếu thành danh sách lô và danh sách đơn tạm nhập. */
const fold = (rows) => {
  const lotMap = new Map();
  const tempMap = new Map();

  rows.forEach((row) => {
    const lot = clean(row.lot);
    const temp = clean(row.temp_no);
    const qty = Number(row.qty) || 0;
    const unit = clean(row.unit);
    const at = clean(row.at);
    const checked = Number(row.all_checked) === 1;
    const anyChecked = Number(row.any_checked) === 1;

    if (lot) {
      const hit = lotMap.get(lot);
      if (!hit) {
        lotMap.set(lot, { lot, qty, unit, at, checked });
      } else {
        hit.qty += qty;
        if (!hit.unit) hit.unit = unit;
        if (at > hit.at) hit.at = at;
        /* Cả lô chỉ tính là đã kiểm khi mọi đợt của lô đó đều kiểm xong. */
        hit.checked = hit.checked && checked;
      }
    }

    if (temp) {
      const hit = tempMap.get(temp);
      if (!hit) {
        tempMap.set(temp, { no: temp, qty, unit, at, done: anyChecked });
      } else {
        hit.qty += qty;
        if (!hit.unit) hit.unit = unit;
        if (at > hit.at) hit.at = at;
        hit.done = hit.done || anyChecked;
      }
    }
  });

  const byDate = (a, b) => (b.at || '').localeCompare(a.at || '');
  const lots = [...lotMap.values()].sort((a, b) => byDate(a, b) || b.lot.localeCompare(a.lot));
  const temps = [...tempMap.values()].sort((a, b) => byDate(a, b) || b.no.localeCompare(a.no));
  return { lots, temps };
};

const DETAIL_SQL = `
  SELECT n.sheet_no AS temp_no,
         LTRIM(RTRIM(ISNULL(n.made_lot, ''))) AS lot,
         SUM(ISNULL(n.sheet_qty, 0)) AS qty,
         MAX(n.unit_no) AS unit,
         MAX(CONVERT(varchar(10), COALESCE(n.qc_date, n.check_date), 23)) AS at,
         MIN(CASE WHEN ISNULL(n.sheet_sta1, '') = '1' THEN 1 ELSE 0 END) AS all_checked,
         MAX(CASE WHEN ISNULL(n.sheet_sta1, '') = '1' THEN 1 ELSE 0 END) AS any_checked
  FROM dbo.pur_notice2 n WITH (NOLOCK)
  WHERE n.pur_no = @no AND n.goods_no = @mat
  GROUP BY n.sheet_no, LTRIM(RTRIM(ISNULL(n.made_lot, '')))
  ORDER BY MAX(COALESCE(n.qc_date, n.check_date)) DESC, n.sheet_no DESC`;

export const lotsOfPo = async ({ poNo, matNo } = {}) => {
  const no = clean(poNo);
  const mat = clean(matNo);
  const empty = { lots: [], count: 0, qty: 0, temps: [], tempCount: 0 };
  if (!no || !mat || !sqlData()) return empty;

  let rows;
  try {
    rows = await query(DETAIL_SQL, { no, mat });
  } catch {
    /* Mất kết nối ERP thì để hộp thoại trống phần lô, không làm hỏng cả chi tiết PO. */
    return empty;
  }

  const { lots, temps } = fold(rows ?? []);
  return {
    lots,
    count: lots.length,
    qty: lots.reduce((sum, row) => sum + row.qty, 0),
    temps,
    tempCount: temps.length,
  };
};

const keyOf = (poNo, matNo) => `${clean(poNo)}|${clean(matNo)}`;

/**
 * Số đơn tạm nhập + số lô cho CẢ TRANG danh sách PO, chỉ một câu truy vấn.
 * Trả về Map: "số PO|mã NPL" → { temps: [số đơn…], lots: [số lô…] } (mới nhất trước).
 * Lỗi truy vấn thì trả Map rỗng: danh sách PO vẫn hiện, chỉ thiếu hai dòng phụ.
 */
export const noticesOfRows = async (rows) => {
  const out = new Map();
  const list = Array.isArray(rows) ? rows : [];
  const nos = [...new Set(list.map((row) => clean(row?.po_no)).filter(Boolean))];
  if (!nos.length || !sqlData()) return out;

  const found = [];
  try {
    /* Chia lô 1.500 số PO một lượt, giống phần tra trạng thái kiểm hàng. */
    for (let i = 0; i < nos.length; i += 1500) {
      const part = await query(`
        SELECT n.pur_no AS po_no,
               n.goods_no AS mat_no,
               n.sheet_no AS temp_no,
               LTRIM(RTRIM(ISNULL(n.made_lot, ''))) AS lot,
               MAX(CONVERT(varchar(10), COALESCE(n.qc_date, n.check_date), 23)) AS at
        FROM dbo.pur_notice2 n WITH (NOLOCK)
        WHERE n.pur_no IN (SELECT value FROM OPENJSON(@nos))
        GROUP BY n.pur_no, n.goods_no, n.sheet_no, LTRIM(RTRIM(ISNULL(n.made_lot, '')))`,
      { nos: JSON.stringify(nos.slice(i, i + 1500)) });
      found.push(...(part ?? []));
    }
  } catch {
    return out;
  }

  const bag = new Map();
  found.forEach((row) => {
    const key = keyOf(row.po_no, row.mat_no);
    if (!bag.has(key)) bag.set(key, { temps: new Map(), lots: new Map() });
    const hit = bag.get(key);
    const at = clean(row.at);
    const temp = clean(row.temp_no);
    const lot = clean(row.lot);
    if (temp && (!hit.temps.has(temp) || at > hit.temps.get(temp))) hit.temps.set(temp, at);
    if (lot && (!hit.lots.has(lot) || at > hit.lots.get(lot))) hit.lots.set(lot, at);
  });

  /* Mới nhất trước. */
  const newestFirst = (map) => [...map.entries()]
    .sort((a, b) => (b[1] || '').localeCompare(a[1] || '') || b[0].localeCompare(a[0]))
    .map(([value]) => value);

  bag.forEach((value, key) => out.set(key, { temps: newestFirst(value.temps), lots: newestFirst(value.lots) }));
  return out;
};

export const noticeOf = (map, row) => map.get(keyOf(row?.po_no, row?.mat_no)) ?? { temps: [], lots: [] };