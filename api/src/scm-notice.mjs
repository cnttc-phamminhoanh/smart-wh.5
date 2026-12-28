import { query } from './db.mjs';
import { useDatabase } from './config.mjs';

/**
 * Bảng "Luồng nhập kho" — hai danh sách phiếu đang nằm ở kho 102:
 *
 *   1. IQC : phiếu tạm nhập đã tạo nhưng CHƯA KIỂM (adj_result = 0, sheet_sta1 = 0).
 *   2. Kho : phiếu ĐÃ KIỂM ĐẠT / MIỄN KIỂM nhưng CHƯA NHẬP KHO chính thức
 *            (chưa có phiếu nhập scm_in2 nào).
 *
 * Dữ liệu đọc từ 3 bảng ERP: dbo.scm_notice1, dbo.scm_notice2, dbo.scm_in2 (+ tên hàng
 * bas_goods, tên kho bas_st). Tài khoản ứng dụng [swh_app] phải được cấp SELECT trên
 * các bảng đó — script: api/sql/setup/32-grant-scm-notice.sql.
 *
 * Chưa cấp quyền thì mỗi bảng trả `{ ok: false, code: 'PERMISSION' }` để giao diện báo
 * đúng lý do, không hiện bảng rỗng gây hiểu nhầm là "không có phiếu nào".
 */

/** Số dòng tối đa trả về cho một bảng (còn lại xem qua số tổng ở chân bảng). */
const ROWS_MAX = 600;

const IQC_WHERE = `
WHERE a.sheet_sta <> 0
  AND a.sheet_sta1 = 0
  AND a.adj_result = 0
  AND a.st_no IN ('102')`;

const IQC_JOIN = `
FROM dbo.scm_notice2 a WITH (NOLOCK)
INNER JOIN dbo.scm_notice1 a1 WITH (NOLOCK) ON a1.sheet_no = a.sheet_no
LEFT JOIN dbo.bas_goods g WITH (NOLOCK) ON g.goods_no = a.goods_no
LEFT JOIN dbo.bas_st s WITH (NOLOCK) ON s.st_no = a.st_no`;

const KHO_WHERE = `
WHERE a.sheet_sta <> 0
  AND a.adj_result <> 0
  AND a.adj_result <> 2
  AND a.st_no IN ('102')
  AND NOT EXISTS (
    SELECT 1 FROM dbo.scm_in2 i WITH (NOLOCK)
    WHERE i.notice_no = a.sheet_no AND i.sheet_sta <> 0
  )`;

const KHO_JOIN = `
FROM dbo.scm_notice2 a WITH (NOLOCK)
LEFT JOIN dbo.bas_goods g WITH (NOLOCK) ON g.goods_no = a.goods_no
LEFT JOIN dbo.bas_st s WITH (NOLOCK) ON s.st_no = a.st_no`;

const IQC_ROWS_SQL = `
SELECT TOP (@top)
  a.sheet_no, a.sheet_id, a.mo_no, a.mo_id, a.goods_no, g.goods_name,
  a.st_no, s.st_name, a.sheet_qty, a.unit_no, a.adj_result, a.made_lot,
  a1.sheet_date
${IQC_JOIN}
${IQC_WHERE}
ORDER BY a1.sheet_date DESC, a.sheet_no DESC`;

const IQC_COUNT_SQL = `
SELECT COUNT(*) AS rows_count, COUNT(DISTINCT a.sheet_no) AS sheets
${IQC_JOIN}
${IQC_WHERE}`;

const KHO_ROWS_SQL = `
SELECT TOP (@top)
  a.sheet_no, a.sheet_id, a.mo_no, a.mo_id, a.goods_no, g.goods_name,
  a.st_no, s.st_name, a.sheet_qty, a.return_qty, a.unit_no, a.adj_result,
  a.made_lot, a.rem, a.check_date
${KHO_JOIN}
${KHO_WHERE}
ORDER BY a.check_date DESC, a.sheet_no DESC`;

const KHO_COUNT_SQL = `
SELECT COUNT(*) AS rows_count, COUNT(DISTINCT a.sheet_no) AS sheets
${KHO_JOIN}
${KHO_WHERE}`;

const toIso = (value) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value);
  return text;
};

const num = (value) => (value === null || value === undefined ? null : Number(value));

const mapRow = (row) => ({
  sheetNo: String(row.sheet_no ?? '').trim(),
  sheetId: row.sheet_id ?? null,
  moNo: String(row.mo_no ?? '').trim(),
  moId: row.mo_id ?? null,
  matNo: String(row.goods_no ?? '').trim(),
  matName: String(row.goods_name ?? '').trim(),
  stNo: String(row.st_no ?? '').trim(),
  stName: String(row.st_name ?? '').trim(),
  qty: num(row.sheet_qty),
  returnQty: num(row.return_qty),
  unit: String(row.unit_no ?? '').trim(),
  /* 0 chưa kiểm · 1 đạt · 2 không đạt · 3 miễn kiểm — nhãn dịch ở giao diện. */
  qc: String(row.adj_result ?? '').trim(),
  lot: String(row.made_lot ?? '').trim(),
  note: String(row.rem ?? '').trim(),
  date: toIso(row.sheet_date ?? row.check_date ?? null),
});

const permissionError = (error) => {
  const text = String(error?.message ?? error ?? '');
  /* SQL Server 229 = SELECT permission denied. */
  return Number(error?.number) === 229 || /permission was denied/i.test(text);
};

const loadTable = async ({ rowsSql, countSql }) => {
  try {
    const [rows, counts] = await Promise.all([
      query(rowsSql, { top: ROWS_MAX }),
      query(countSql),
    ]);
    return {
      ok: true,
      rows: rows.map(mapRow),
      rowsTotal: Number(counts[0]?.rows_count) || 0,
      sheets: Number(counts[0]?.sheets) || 0,
      truncated: rows.length >= ROWS_MAX,
    };
  } catch (error) {
    return {
      ok: false,
      code: permissionError(error) ? 'PERMISSION' : 'ERROR',
      message: String(error?.message ?? '').slice(0, 220),
      rows: [],
      rowsTotal: 0,
      sheets: 0,
    };
  }
};

/** Số đơn đang chờ duyệt (phiếu phát liệu chưa duyệt) — bước 1 của luồng. */
const countPendingIssue = async () => {
  try {
    const rows = await query(`
      SELECT COUNT(DISTINCT sheet_no) AS n
      FROM swh.issue_notice
      WHERE status IN ('new', 'seen')`);
    return Number(rows[0]?.n) || 0;
  } catch {
    return null;
  }
};

/** Số yêu cầu nhập kho chính thức đã gửi trong hôm nay — bước 4 của luồng. */
const countTodayRequests = async () => {
  try {
    const rows = await query(`
      SELECT COUNT(DISTINCT JSON_VALUE(detail, '$.po')) AS n
      FROM swh.user_events
      WHERE action = 'request_in'
        AND CAST(at AS date) = CAST(GETDATE() AS date)`);
    return Number(rows[0]?.n) || 0;
  } catch {
    return null;
  }
};

/**
 * Nhớ những phiếu đã từng nằm trong danh sách "Kho" để biết phiếu nào VỪA chuyển
 * từ QA/QC sang. Lần đọc đầu tiên chỉ ghi mốc (không báo), vì khi đó chưa có gì
 * để so. Mốc giữ 15 phút để nhiều người mở cùng lúc đều thấy thông báo giống nhau,
 * và tự dọn phiếu đã rời khỏi danh sách sau 30 phút.
 */
const khoSeen = new Map();
let khoBaseline = false;
const FRESH_MS = 15 * 60 * 1000;
const KEEP_MS = 30 * 60 * 1000;

const markKhoMoves = (rows) => {
  const now = Date.now();
  const current = new Set(rows.map((row) => row.sheetNo).filter(Boolean));
  if (!khoBaseline) {
    current.forEach((sheet) => khoSeen.set(sheet, 0));
    khoBaseline = true;
  } else {
    current.forEach((sheet) => { if (!khoSeen.has(sheet)) khoSeen.set(sheet, now); });
  }
  for (const [sheet, at] of khoSeen) {
    if (!current.has(sheet) && now - at > KEEP_MS) khoSeen.delete(sheet);
  }
  return [...current].filter((sheet) => {
    const at = khoSeen.get(sheet) ?? 0;
    return at > 0 && now - at < FRESH_MS;
  });
};

/**
 * Toàn bộ số liệu cho hộp "Luồng nhập kho": 2 bảng phiếu + 4 con số ở dải bước.
 * Luôn trả về đủ khoá, bảng nào lỗi thì khoá `ok` = false kèm lý do.
 */
export const loadInboundBoard = async () => {
  if (!useDatabase) {
    return {
      at: new Date().toISOString(),
      demo: true,
      steps: { xuong: null, qc: null, kho: null, request: null },
      iqc: { ok: false, code: 'DEMO', rows: [], rowsTotal: 0, sheets: 0 },
      kho: { ok: false, code: 'DEMO', rows: [], rowsTotal: 0, sheets: 0 },
    };
  }

  const [iqc, kho, xuong, request] = await Promise.all([
    loadTable({ rowsSql: IQC_ROWS_SQL, countSql: IQC_COUNT_SQL }),
    loadTable({ rowsSql: KHO_ROWS_SQL, countSql: KHO_COUNT_SQL }),
    countPendingIssue(),
    countTodayRequests(),
  ]);

  /* Phiếu vừa rời QA/QC sang Kho: giao diện dùng danh sách này để báo và tô sáng. */
  kho.moved = kho.ok ? markKhoMoves(kho.rows) : [];

  return {
    at: new Date().toISOString(),
    steps: {
      xuong,
      qc: iqc.ok ? iqc.sheets : null,
      kho: kho.ok ? kho.sheets : null,
      request,
    },
    iqc,
    kho,
  };
};
