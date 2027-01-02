import { query } from './db.mjs';
import { sqlData } from './data-mode.mjs';
import { readKeys as readNoticeKeys, sweepReads } from './notice-reads.mjs';

/**
 * Bảng "Luồng nhập kho" — hai danh sách phiếu đang nằm ở kho 102.
 *
 * Ý nghĩa hai cột trạng thái của dbo.scm_notice2 (theo nghiệp vụ kho xác nhận):
 *   `adj_result` : kết quả kiểm — 0 chưa kiểm · 1 đạt · 2 không đạt · 3 miễn kiểm
 *   `sheet_sta1` : 0 QC CHƯA chấp nhận đơn · 1 QC ĐÃ chấp nhận đơn
 *
 * Một phiếu đi qua đúng hai trạng thái sau, không có trạng thái thứ ba:
 *   - CA / IQC : adj_result = 0    và sheet_sta1 = 0   (chưa kiểm, chưa chấp nhận)
 *   - Kho      : adj_result <> 0, <> 2 (đạt hoặc miễn kiểm) và sheet_sta1 = 1,
 *                đồng thời CHƯA có phiếu nhập kho chính thức (scm_in2)
 *
 * Thông báo cho kho chính là lúc phiếu nhảy từ trạng thái thứ nhất sang trạng thái
 * thứ hai: nó xuất hiện trong danh sách Kho, mang ngày xác nhận (check_date) và
 * được tô sáng trong FRESH_DAYS ngày đầu.
 *
 * Hai danh sách dùng CHUNG một nguồn và một bộ cột, chỉ khác nhau đúng điều kiện
 * trạng thái kiểm — trước đây mỗi bên tự nối bảng và tự lọc nên tập phiếu không
 * liền mạch (phiếu vừa kiểm xong có thể rơi khỏi cả hai danh sách).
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

/* Phiếu được QC chấp nhận (check_date) trong khoảng này thì tô sáng + báo cho kho. */
const FRESH_DAYS = 7;

/* Nguồn chung của hai danh sách: chi tiết phiếu + đầu phiếu (ngày phiếu) + tên hàng, tên kho.
   scm_notice2 không có cột ngày, nên ngày phiếu lấy từ scm_notice1. */
const BASE_FROM = `
FROM dbo.scm_notice2 a WITH (NOLOCK)
LEFT JOIN dbo.scm_notice1 a1 WITH (NOLOCK) ON a1.sheet_no = a.sheet_no
LEFT JOIN dbo.bas_goods g WITH (NOLOCK) ON g.goods_no = a.goods_no
LEFT JOIN dbo.bas_st s WITH (NOLOCK) ON s.st_no = a.st_no`;

/* Điều kiện chung: phiếu đã xác nhận và đang nằm ở kho 102. */
const BASE_WHERE = `
WHERE a.sheet_sta <> 0
  AND a.st_no IN ('102')`;

/* Khác biệt duy nhất giữa hai tab: trạng thái kiểm.
   - CA / IQC: đơn QC CHƯA chấp nhận (sheet_sta1 = 0) và không phải đơn kiểm KHÔNG đạt.
     Gồm cả đơn đã kiểm đạt nhưng QC chưa chấp nhận (adj_result = 1, sheet_sta1 = 0) —
     đơn này phải hiện ở tab CA/IQC để QC vào duyệt, nếu không nó biến mất khỏi cả hai tab.
   - Kho: đã kiểm đạt hoặc miễn kiểm (adj_result <> 0, <> 2) và QC đã chấp nhận (sheet_sta1 = 1). */
const IQC_WHERE = `
${BASE_WHERE}
  AND a.sheet_sta1 = 0
  AND (a.adj_result = 0 OR a.adj_result = 1 OR a.adj_result = 3)`;

const KHO_WHERE = `
${BASE_WHERE}
  AND a.adj_result <> 0
  AND a.adj_result <> 2
  AND a.sheet_sta1 = 1
  AND NOT EXISTS (
    SELECT 1 FROM dbo.scm_in2 i WITH (NOLOCK)
    WHERE i.notice_no = a.sheet_no AND i.sheet_sta <> 0
  )`;

/* Một bộ cột cho cả hai bảng để chuyển tab không lệch cột, không lệch cách sắp xếp. */
const ROWS_COLUMNS = `
  a.sheet_no, a.sheet_id, a.mo_no, a.mo_id, a.goods_no, g.goods_name,
  a.st_no, s.st_name, a.sheet_qty, a.return_qty, a.unit_no, a.adj_result,
  a.made_lot, a.rem,
  COALESCE(a.check_date, a1.sheet_date) AS row_date,
  CASE WHEN a.check_date >= DATEADD(day, -${FRESH_DAYS}, GETDATE()) THEN 1 ELSE 0 END AS is_fresh`;

const COUNT_COLUMNS = 'COUNT(*) AS rows_count, COUNT(DISTINCT a.sheet_no) AS sheets';

const IQC_ROWS_SQL = `
SELECT TOP (@top) ${ROWS_COLUMNS}
${BASE_FROM}
${IQC_WHERE}
ORDER BY row_date DESC, a.sheet_no DESC`;

const IQC_COUNT_SQL = `
SELECT ${COUNT_COLUMNS}
${BASE_FROM}
${IQC_WHERE}`;

const KHO_ROWS_SQL = `
SELECT TOP (@top) ${ROWS_COLUMNS}
${BASE_FROM}
${KHO_WHERE}
ORDER BY row_date DESC, a.sheet_no DESC`;

const KHO_COUNT_SQL = `
SELECT ${COUNT_COLUMNS}
${BASE_FROM}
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
  date: toIso(row.row_date ?? null),
  /* Đã kiểm trong FRESH_DAYS ngày qua → kho cần xem ngay. */
  fresh: Number(row.is_fresh) === 1,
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
 * Phiếu kho cần kho xem ngay: đã kiểm xong trong FRESH_DAYS ngày qua và chưa có
 * phiếu nhập kho chính thức. Tính thẳng từ dữ liệu (ngày kiểm) nên:
 *   - mọi người mở cùng lúc thấy giống nhau;
 *   - khởi động lại máy chủ vẫn còn thông báo;
 *   - phiếu cũ nằm trong danh sách chờ từ lâu thì không bị báo "mới" nữa.
 */
const freshSheets = (rows) => [...new Set(
  rows.filter((row) => row.fresh && row.sheetNo).map((row) => row.sheetNo),
)];

/**
 * Danh sách phiếu mới chuyển sang Kho — câu hỏi nhẹ (chỉ số phiếu, không JOIN tên hàng)
 * dùng cho số báo đỏ trên chuông. Cùng điều kiện với tab Kho + cờ fresh.
 */
const FRESH_LIST_SQL = `
SELECT DISTINCT a.sheet_no
${BASE_FROM}
${KHO_WHERE}
  AND COALESCE(a.check_date, a1.sheet_date) >= DATEADD(day, -${FRESH_DAYS}, GETDATE())`;

export const freshSheetList = async () => {
  const rows = await query(FRESH_LIST_SQL);
  return [...new Set(rows.map((row) => String(row.sheet_no ?? '').trim()).filter(Boolean))];
};

/**
 * Số phiếu mới tài khoản này CHƯA xem (đã xem lưu theo tài khoản ở swh.notice_reads,
 * nên mọi máy của cùng tài khoản thấy cùng một số). Chưa có bảng thì coi như chưa xem ai.
 */
export const inboundUnread = async (userId) => {
  const [fresh, seen] = await Promise.all([freshSheetList(), readNoticeKeys(userId, 'inbound_moved')]);
  const unread = fresh.filter((sheet) => !seen.has(sheet));
  return { total: fresh.length, unread };
};

/**
 * Toàn bộ số liệu cho hộp "Luồng nhập kho": 2 bảng phiếu + 4 con số ở dải bước.
 * Luôn trả về đủ khoá, bảng nào lỗi thì khoá `ok` = false kèm lý do.
 */
export const loadInboundBoard = async ({ userId = null } = {}) => {
  if (!sqlData()) {
    return {
      at: new Date().toISOString(),
      demo: true,
      steps: { xuong: null, qc: null, kho: null, request: null },
      iqc: { ok: false, code: 'DEMO', rows: [], rowsTotal: 0, sheets: 0 },
      kho: { ok: false, code: 'DEMO', rows: [], rowsTotal: 0, sheets: 0, moved: [], unread: [] },
    };
  }

  const [iqc, kho, xuong, request] = await Promise.all([
    loadTable({ rowsSql: IQC_ROWS_SQL, countSql: IQC_COUNT_SQL }),
    loadTable({ rowsSql: KHO_ROWS_SQL, countSql: KHO_COUNT_SQL }),
    countPendingIssue(),
    countTodayRequests(),
  ]);

  /* Phiếu QA/QC vừa duyệt xong: giao diện dùng danh sách này để báo và tô sáng.
     Hỏi thẳng danh sách phiếu tươi (bảng chỉ hiện 600 dòng mới nhất, phiếu tươi có thể
     nằm ngoài 600 dòng đó); lỗi thì mới lấy từ các dòng đang có. */
  let moved = [];
  if (kho.ok) {
    try {
      moved = await freshSheetList();
    } catch {
      moved = freshSheets(kho.rows);
    }
  }
  kho.moved = moved;
  /* Trong số đó, phiếu tài khoản này CHƯA xem (lưu theo tài khoản, mọi máy như nhau). */
  const seen = await readNoticeKeys(userId, 'inbound_moved');
  kho.unread = moved.filter((sheet) => !seen.has(sheet));
  sweepReads();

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
