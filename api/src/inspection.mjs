import { query } from './db.mjs';

/**
 * Trạng thái kiểm hàng của từng dòng PO, đọc từ đơn tạm nhập T8 bên ERP:
 *   pur_notice2 (chi tiết phiếu tạm nhập) nối pur_order2 qua (pur_no, pur_id).
 *
 * Cột trạng thái kiểm thật là `pur_notice2.sheet_sta1` (0 = chưa kiểm xong, 1 = đã kiểm xong);
 * `pur_notice2.sheet_sta` và `pur_notice1.sheet_sta` chỉ là trạng thái của phiếu, gần như
 * luôn bằng 1 nên không dùng để kết luận đã kiểm xong.
 *
 *  - 'none'    : chưa có đơn tạm nhập T8
 *  - 'waiting' : đã có phiếu nhưng chưa kiểm xong
 *  - 'done'    : hoàn thành kiểm
 */
const stateOf = ({ notices, waiting }) => {
  if (!notices) return 'none';
  if (waiting > 0) return 'waiting';
  return 'done';
};

const keyOf = (poNo, poId, matNo) => `${poNo}|${poId ?? ''}|${matNo}`;

/**
 * Tra trạng thái kiểm cho danh sách dòng PO.
 * `rows` chỉ cần có po_no, po_id, mat_no. Trả về Map: khoá dòng → { state, notices, at }.
 * Lỗi truy vấn thì trả `null` (không biết) để nơi gọi khỏi đoán bừa là "chưa có phiếu".
 */
export const inspectStates = async (rows) => {
  const out = new Map();
  const list = Array.isArray(rows) ? rows : [];
  const nos = [...new Set(list.map((row) => String(row?.po_no ?? '').trim()).filter(Boolean))];
  if (!nos.length) return out;

  const found = [];
  try {
    /* Chia lô 400 số PO một lượt: một kho có thể hơn 1.000 PO, cắt bớt thì
       những PO nằm sau bị coi như "chưa có đơn tạm nhập" (sai trạng thái). */
    for (let i = 0; i < nos.length; i += 1500) {
      const part = await query(`
        SELECT n.pur_no AS po_no,
               n.pur_id AS po_id,
               n.goods_no AS mat_no,
               COUNT(*) AS notices,
               /* sheet_sta1: 1 = đã kiểm xong. Thiếu/khác 1 đều tính là còn chờ kiểm. */
               SUM(CASE WHEN ISNULL(n.sheet_sta1, '') = '1' THEN 0 ELSE 1 END) AS waiting,
               MAX(COALESCE(n.qc_date, n1.check_date)) AS last_date
        FROM dbo.pur_notice2 n WITH (NOLOCK)
        LEFT JOIN dbo.pur_notice1 n1 WITH (NOLOCK) ON n1.sheet_no = n.sheet_no
        WHERE n.pur_no IN (SELECT value FROM OPENJSON(@nos))
        GROUP BY n.pur_no, n.pur_id, n.goods_no`,
      { nos: JSON.stringify(nos.slice(i, i + 1500)) });
      found.push(...part);
    }
  } catch {
    return null;
  }

  /* Một PO có thể về nhiều đợt, mỗi đợt một phiếu — gộp lại theo (PO, dòng hàng). */
  found.forEach((row) => {
    const poNo = String(row.po_no ?? '').trim();
    const matNo = String(row.mat_no ?? '').trim();
    if (!poNo || !matNo) return;
    const stat = {
      state: stateOf({
        notices: Number(row.notices) || 0,
        waiting: Number(row.waiting) || 0,
      }),
      notices: Number(row.notices) || 0,
      at: row.last_date instanceof Date ? row.last_date.toISOString() : (row.last_date ?? null),
    };
    out.set(keyOf(poNo, row.po_id, matNo), stat);
    /* Dòng PO có thể thiếu po_id: vẫn tra được theo số PO + mã hàng. */
    if (!out.has(keyOf(poNo, '*', matNo))) out.set(keyOf(poNo, '*', matNo), stat);
  });

  return out;
};

export const inspectOf = (map, row) => map.get(keyOf(row?.po_no, row?.po_id, row?.mat_no))
  ?? map.get(keyOf(row?.po_no, '*', row?.mat_no))
  ?? { state: 'none', notices: 0, at: null };

/** Chỉ dòng đã hoàn thành kiểm mới được gửi yêu cầu nhập kho chính thức. */
export const isInspectDone = (map, row) => inspectOf(map, row).state === 'done';
