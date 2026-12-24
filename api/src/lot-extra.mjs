import { query } from './db.mjs';

/**
 * Thông tin phụ của một lô, đọc thẳng ERP T8 theo (mã hàng, số lô):
 *  - NPL  → số đơn tạm nhập (pur_notice2)
 *  - TP/BTP → lệnh sản xuất MO (scm_in2)
 * Một lô có thể về nhiều đợt → nhiều đơn.
 */
const TTL = 60 * 1000;
const tempCache = new Map();
const moCache = new Map();

const clean = (value) => String(value ?? '').trim();
const dayOf = (value) => {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return clean(value).slice(0, 10);
};
const cached = async (cache, key, loader) => {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.list;
  const list = await loader();
  if (cache.size > 400) cache.clear();
  cache.set(key, { at: Date.now(), list });
  return list;
};

/** Số đơn tạm nhập T8 — chỉ NPL mới có. */
export const tempReceiptsOf = async (rawMat, rawLot) => {
  const mat = clean(rawMat);
  const lot = clean(rawLot);
  if (!mat && !lot) return [];

  return cached(tempCache, `${mat}|${lot}`, async () => {
    const rows = await query(`
      SELECT n.sheet_no AS no,
             SUM(ISNULL(n.sheet_qty, 0)) AS qty,
             MAX(n.unit_no) AS unit,
             MAX(n.sheet_sta1) AS sta,
             MAX(n.qc_date) AS qc_date
      FROM dbo.pur_notice2 n WITH (NOLOCK)
      WHERE (@mat = '' OR n.goods_no = @mat)
        AND (@lot = '' OR n.made_lot = @lot)
      GROUP BY n.sheet_no
      ORDER BY n.sheet_no DESC`, { mat, lot });

    return (rows ?? []).map((row) => ({
      no: clean(row.no),
      qty: Number(row.qty) || 0,
      unit: clean(row.unit),
      done: clean(row.sta) === '1',
      at: dayOf(row.qc_date),
    })).filter((item) => item.no);
  });
};

/** Lệnh sản xuất (MO) của lô thành phẩm — đọc từ phiếu nhập kho thành phẩm. */
export const mosOf = async (rawMat, rawLot) => {
  const mat = clean(rawMat);
  const lot = clean(rawLot);
  if (!mat && !lot) return [];

  return cached(moCache, `${mat}|${lot}`, async () => {
    const rows = await query(`
      SELECT si.mo_no AS no,
             MAX(ISNULL(si.mo_id, 0)) AS id,
             SUM(ISNULL(si.sheet_qty, 0)) AS qty,
             MAX(si.unit_no) AS unit,
             MAX(si.made_date) AS sheet_date
      FROM dbo.scm_in2 si WITH (NOLOCK)
      WHERE (@mat = '' OR si.goods_no = @mat)
        AND (@lot = '' OR si.made_lot = @lot)
        AND ISNULL(si.mo_no, '') <> ''
        /* Lô bán thành phẩm sản xuất cho tồn kho ghi mo_no = 'COMMON' → không phải lệnh thật. */
        AND si.mo_no <> 'COMMON'
      GROUP BY si.mo_no
      ORDER BY si.mo_no DESC`, { mat, lot });

    return (rows ?? []).map((row) => ({
      no: clean(row.no),
      id: Number(row.id) || 0,
      qty: Number(row.qty) || 0,
      unit: clean(row.unit),
      at: dayOf(row.sheet_date),
    })).filter((item) => item.no);
  });
};
