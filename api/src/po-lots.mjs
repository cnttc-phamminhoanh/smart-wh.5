import { sqlData } from './data-mode.mjs';
import { query } from './db.mjs';

/**
 * Số lô (made_lot) của một dòng PO.
 *
 * Nguồn: phiếu báo nhận hàng `pur_notice2` bên ERP — mỗi lần hàng về là một dòng có
 * `pur_no` (số PO), `goods_no` (mã NPL) và `made_lot` (số lô). Một PO có thể về nhiều
 * đợt, nhiều lô, nên gộp theo lô để hiện một danh sách gọn.
 *
 * Không lọc theo `pur_id`: cột này trong phiếu không trùng với PO ID của danh sách PO,
 * lọc theo nó sẽ ra rỗng.
 */
export const lotsOfPo = async ({ poNo, matNo } = {}) => {
  const no = String(poNo ?? '').trim();
  const mat = String(matNo ?? '').trim();
  const empty = { lots: [], count: 0, qty: 0 };
  if (!no || !mat || !sqlData()) return empty;

  let rows;
  try {
    rows = await query(`
      SELECT n.made_lot AS lot,
             SUM(ISNULL(n.sheet_qty, 0)) AS qty,
             MAX(n.unit_no) AS unit,
             MAX(CONVERT(varchar(10), COALESCE(n.qc_date, n.check_date), 23)) AS at,
             MIN(CASE WHEN ISNULL(n.sheet_sta1, '') = '1' THEN 1 ELSE 0 END) AS checked
      FROM dbo.pur_notice2 n WITH (NOLOCK)
      WHERE n.pur_no = @no AND n.goods_no = @mat
        AND ISNULL(n.made_lot, '') <> ''
      GROUP BY n.made_lot
      ORDER BY MAX(COALESCE(n.qc_date, n.check_date)) DESC, n.made_lot DESC`,
    { no, mat });
  } catch {
    /* Mất kết nối ERP thì để hộp thoại trống phần lô, không làm hỏng cả chi tiết PO. */
    return empty;
  }

  const lots = rows.map((row) => ({
    lot: String(row.lot ?? '').trim(),
    qty: Number(row.qty) || 0,
    unit: row.unit ?? '',
    at: row.at ?? '',
    checked: Number(row.checked) === 1,
  })).filter((row) => row.lot);

  return {
    lots,
    count: lots.length,
    qty: lots.reduce((sum, row) => sum + row.qty, 0),
  };
};
