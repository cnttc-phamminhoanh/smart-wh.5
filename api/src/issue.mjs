import { query } from './db.mjs';
import { sqlData } from './data-mode.mjs';
import { demoStore } from './demo-store.mjs';

/**
 * Phiếu phát liệu (issue order) do PMC tạo bên ERP: bảng dbo.scm_out1 (đầu phiếu)
 * + dbo.scm_out2 (dòng hàng).
 *
 * Dấu hiệu "PMC đã ra lệnh phát" nằm ở cột rem của đầu phiếu: bắt đầu bằng 已下达
 * (kèm thời điểm), còn 未下达 là chưa ra lệnh.
 *
 * Điều kiện lấy phiếu (đúng câu SQL khách đưa, giống bảng Danh sách PO nên danh sách dài hơn
 * trước — không còn đòi mọi dòng chi tiết đã 已下达):
 *   s1.sheet_no LIKE 'WLAGI%' AND s1.rem LIKE '已下达%'
 *   AND s1.def03 = 已打印 AND s1.sheet_sta = 0
 *
 * Ứng dụng KHÔNG ghi vào bảng ERP. Trạng thái thông báo/duyệt lưu ở swh.issue_notice.
 */
const PREFIX = 'WLAGI';
const RELEASED = '已下达';
/*
 * Danh sách chỉ lấy phiếu ĐÃ IN mà CHƯA DUYỆT:
 * - `def03` = 已打印 (đã in) — phiếu còn 未打印 là PMC chưa in, chưa đưa xuống kho;
 * - `sheet_sta` = '0' — chưa duyệt, kho còn phải xử lý.
 * Không chặn theo số ngày nữa: điều kiện chưa duyệt đã đủ hẹp (phiếu cũ đều đã duyệt).
 */
/* def03 của đầu phiếu: 未打印 = chưa in, 已打印 = đã in. */
const PRINTED = '已打印';
/* sheet_sta của đầu phiếu: '0' = chưa duyệt, '1' = đã duyệt. */
const NOT_APPROVED = '0';
const SYNC_LIMIT = 800;
const SYNC_GAP_MS = 45_000;

let lastSync = 0;

const keyOf = (sheetNo) => String(sheetNo ?? '').trim();

/**
 * Đồng bộ phiếu mới: lấy các phiếu đã ra lệnh, đã in nhưng chưa duyệt mà ứng dụng chưa biết.
 */
export const syncIssueNotices = async ({ force = false } = {}) => {
  if (!sqlData()) return { skipped: true, added: 0 };
  const now = Date.now();
  if (!force && now - lastSync < SYNC_GAP_MS) return { skipped: true, added: 0 };
  lastSync = now;
  try {
    /* Dọn thông báo đã hết việc, để bảng swh.issue_notice chỉ còn phiếu đang chờ:
       - phiếu chưa in (def03 <> 已打印) — chưa tới lượt kho xử lý
       - phiếu đã duyệt (sheet_sta <> '0') — kho đã duyệt xong
       - phiếu không còn tồn tại bên ERP (bị xoá hoặc đổi số)
       Chỉ dọn 'new' và 'seen'; dòng 'approved' giữ lại làm lịch sử duyệt của app. */
    await query(`
      DELETE n
      FROM swh.issue_notice n
      WHERE n.status IN ('new', 'seen')
        AND (
          NOT EXISTS (
            SELECT 1 FROM dbo.scm_out1 h WITH (NOLOCK)
            WHERE h.sheet_no = n.sheet_no
          )
          OR EXISTS (
            SELECT 1 FROM dbo.scm_out1 h WITH (NOLOCK)
            WHERE h.sheet_no = n.sheet_no
              AND (
                ISNULL(h.def03, '') <> @printed
                OR ISNULL(h.sheet_sta, '') <> @open
              )
          )
        )`, { printed: PRINTED, open: NOT_APPROVED });

    const rows = await query(`
      INSERT INTO swh.issue_notice (sheet_no, sheet_type, status, notified_at)
      OUTPUT INSERTED.sheet_no
      SELECT TOP (@limit) h.sheet_no, h.sheet_type, 'new', SYSUTCDATETIME()
      FROM dbo.scm_out1 h WITH (NOLOCK)
      WHERE LEFT(h.sheet_no, 5) = @prefix
        AND h.rem LIKE @released
        AND ISNULL(h.def03, '') = @printed
        AND ISNULL(h.sheet_sta, '') = @open
        AND NOT EXISTS (SELECT 1 FROM swh.issue_notice n WHERE n.sheet_no = h.sheet_no)
      ORDER BY h.sheet_date DESC`,
    {
      limit: SYNC_LIMIT,
      prefix: PREFIX,
      released: `${RELEASED}%`,
      printed: PRINTED,
      open: NOT_APPROVED,
    });
    return { skipped: false, added: rows.length };
  } catch (error) {
    /* Thiếu quyền / ERP bận thì thôi, lần sau đồng bộ tiếp — không chặn màn hình */
    return { skipped: false, added: 0, error: error?.message ?? 'sync failed' };
  }
};

/** Đếm nhanh cho huy hiệu trên tab (chỉ phiếu đã in + chưa duyệt, giống danh sách). */
const withPending = (counts) => ({ ...counts, pending: (counts.new || 0) + (counts.seen || 0) });

export const issueSummary = async () => {
  /* Chế độ dữ liệu mẫu: đếm theo trạng thái trong file mẫu, không truy vấn ERP. */
  if (!sqlData()) {
    const sheets = Array.isArray(demoStore.allIssues()?.sheets) ? demoStore.allIssues().sheets : [];
    return withPending({
      new: sheets.filter((item) => item.status === 'new').length,
      seen: sheets.filter((item) => item.status === 'seen').length,
      approved: sheets.filter((item) => item.status === 'approved').length,
      rejected: sheets.filter((item) => item.status === 'rejected').length,
    });
  }
  const rows = await query(`
    SELECT
      SUM(CASE WHEN n.status = 'new' THEN 1 ELSE 0 END) AS fresh,
      SUM(CASE WHEN n.status = 'seen' THEN 1 ELSE 0 END) AS seen,
      SUM(CASE WHEN n.status = 'approved' THEN 1 ELSE 0 END) AS approved,
      SUM(CASE WHEN n.status = 'rejected' THEN 1 ELSE 0 END) AS rejected
    FROM swh.issue_notice n
    WHERE EXISTS (
      SELECT 1 FROM dbo.scm_out1 h WITH (NOLOCK)
      WHERE h.sheet_no = n.sheet_no
        AND ISNULL(h.def03, '') = @printed
        AND ISNULL(h.sheet_sta, '') = @open
    )`, { printed: PRINTED, open: NOT_APPROVED });
  const row = rows[0] ?? {};
  /* pending = đã mở xem hay chưa đều tính: những phiếu này VẪN chờ kho duyệt. */
  return withPending({
    new: Number(row.fresh) || 0,
    seen: Number(row.seen) || 0,
    approved: Number(row.approved) || 0,
    rejected: Number(row.rejected) || 0,
  });
};

/** Danh sách phiếu phát liệu kèm số dòng, số mã NPL. */
export const listIssues = async ({
  q = '', status = '', page = 1, pageSize = 20,
} = {}) => {
  const term = String(q ?? '').trim();
  /* 'pending' = trạng thái ghép: chưa xem + đã xem nhưng chưa duyệt (chờ duyệt). */
  const wantStatus = ['new', 'seen', 'approved', 'rejected', 'pending'].includes(status) ? status : '';
  const take = Math.min(Math.max(Number(pageSize) || 20, 1), 200);
  const current = Math.max(Number(page) || 1, 1);
  const skip = (current - 1) * take;

  if (!sqlData()) {
    let sheets = Array.isArray(demoStore.allIssues()?.sheets) ? demoStore.allIssues().sheets : [];
    if (wantStatus === 'pending') sheets = sheets.filter((item) => item.status === 'new' || item.status === 'seen');
    else if (wantStatus) sheets = sheets.filter((item) => item.status === wantStatus);
    if (term) {
      const needle = term.toLowerCase();
      sheets = sheets.filter((item) => [item.sheet_no, item.mat_first, item.lot_first]
        .some((field) => String(field ?? '').toLowerCase().includes(needle)));
    }
    return {
      rows: sheets.slice(skip, skip + take),
      total: sheets.length,
      page: current,
      pageSize: take,
    };
  }

  const params = {
    q: term ? `%${term}%` : '',
    status: wantStatus === 'pending' ? '' : wantStatus,
    pending: wantStatus === 'pending' ? 1 : 0,
    skip,
    take,
    printed: PRINTED,
    open: NOT_APPROVED,
  };

  const where = `
    WHERE (@status = '' OR n.status = @status)
      AND (@pending = 0 OR n.status IN ('new', 'seen'))
      AND EXISTS (
        SELECT 1 FROM dbo.scm_out1 h1 WITH (NOLOCK)
        WHERE h1.sheet_no = n.sheet_no
          AND ISNULL(h1.def03, '') = @printed
          AND ISNULL(h1.sheet_sta, '') = @open
      )
      AND (
        @q = ''
        OR n.sheet_no LIKE @q
        OR EXISTS (
          SELECT 1 FROM dbo.scm_out2 d2 WITH (NOLOCK)
          WHERE d2.sheet_no = n.sheet_no AND (d2.goods_no LIKE @q OR d2.made_lot LIKE @q)
        )
      )`;

  const rows = await query(`
    SELECT n.sheet_no, n.status, n.notified_at, n.seen_at, n.acted_by, n.acted_at, n.note,
           h.sheet_date, h.rem, h.create_user, h.def04 AS mo_no, e.emp_name AS created_by_name,
           l.line_count, l.mat_count, l.mat_first, l.lot_count, l.lot_first,
           l.qty_sum, l.unit_first, l.unit_count
    FROM swh.issue_notice n
    LEFT JOIN dbo.scm_out1 h WITH (NOLOCK) ON h.sheet_no = n.sheet_no
    LEFT JOIN dbo.bas_emp e WITH (NOLOCK) ON e.emp_no = h.create_user
    CROSS APPLY (
      SELECT COUNT(*) AS line_count,
             COUNT(DISTINCT d.goods_no) AS mat_count,
             MIN(d.goods_no) AS mat_first,
             COUNT(DISTINCT d.made_lot) AS lot_count,
             MIN(d.made_lot) AS lot_first,
             SUM(CAST(d.sheet_qty AS decimal(18, 4))) AS qty_sum,
             MIN(d.unit_no) AS unit_first,
             COUNT(DISTINCT d.unit_no) AS unit_count
      FROM dbo.scm_out2 d WITH (NOLOCK)
      WHERE d.sheet_no = n.sheet_no
    ) l
    ${where}
    ORDER BY h.sheet_date DESC, n.sheet_no DESC
    OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY`, params);

  const totalRows = await query(`
    SELECT COUNT(*) AS total FROM swh.issue_notice n ${where}`, params);

  return {
    rows: rows.map((row) => ({
      sheet_no: row.sheet_no,
      status: row.status,
      notified_at: row.notified_at,
      seen_at: row.seen_at,
      acted_by: row.acted_by,
      acted_at: row.acted_at,
      note: row.note,
      sheet_date: row.sheet_date,
      rem: row.rem,
      mo_no: row.mo_no ?? '',
      create_user: row.create_user,
      created_by_name: row.created_by_name ?? '',
      line_count: Number(row.line_count) || 0,
      mat_count: Number(row.mat_count) || 0,
      mat_first: row.mat_first ?? '',
      lot_count: Number(row.lot_count) || 0,
      lot_first: row.lot_first ?? '',
      qty_sum: row.qty_sum === null ? null : Number(row.qty_sum),
      unit_first: row.unit_first ?? '',
      unit_count: Number(row.unit_count) || 1,
    })),
    total: Number(totalRows[0]?.total) || 0,
    page: current,
    pageSize: take,
  };
};

/** Chi tiết một phiếu: đầu phiếu + dòng hàng + trạng thái duyệt trong ứng dụng. */
export const issueDetail = async (sheetNo) => {
  const no = keyOf(sheetNo);
  if (!no) return null;
  if (!sqlData()) {
    const detail = demoStore.allIssues()?.details?.[no];
    return detail ? { header: detail.header, lines: detail.lines, notice: detail.notice } : null;
  }
  const head = await query(`
    SELECT h.sheet_no, h.sheet_type, h.sheet_date, h.rem, h.sheet_sta, h.create_user,
           e.emp_name AS created_by_name,
           h.def01, h.def02, h.def03, h.def04, h.def05, h.st_no
    FROM dbo.scm_out1 h WITH (NOLOCK)
    LEFT JOIN dbo.bas_emp e WITH (NOLOCK) ON e.emp_no = h.create_user
    WHERE h.sheet_no = @no`, { no });
  if (!head.length) return null;

  const lines = await query(`
    SELECT d.sheet_id, d.goods_no, g.goods_name, d.unit_no, d.unit_rate, d.sheet_qty,
           d.made_lot, d.st_no, d.def01, d.def02, d.def03, d.mo_no, d.project_no
    FROM dbo.scm_out2 d WITH (NOLOCK)
    LEFT JOIN dbo.bas_goods g WITH (NOLOCK) ON g.goods_no = d.goods_no
    WHERE d.sheet_no = @no
    ORDER BY d.sheet_id`, { no });

  const notice = await query(`
    SELECT sheet_no, status, notified_at, seen_at, acted_by, acted_at, note
    FROM swh.issue_notice WHERE sheet_no = @no`, { no });

  return {
    header: head[0],
    lines: lines.map((row) => ({
      sheet_id: row.sheet_id,
      goods_no: row.goods_no,
      goods_name: row.goods_name,
      unit_no: row.unit_no,
      unit_rate: row.unit_rate === null ? null : Number(row.unit_rate),
      qty: row.sheet_qty === null ? null : Number(row.sheet_qty),
      made_lot: row.made_lot,
      st_no: row.st_no,
      def01: row.def01,
      def02: row.def02,
      def03: row.def03,
      mo_no: row.mo_no,
      project_no: row.project_no,
    })),
    notice: notice[0] ?? null,
  };
};

/** Quản kho mở phiếu: đánh dấu đã xem (chỉ đổi khi còn 'new'). */
export const markIssueSeen = async (sheetNo) => {
  if (!sqlData()) return 0;
  const no = keyOf(sheetNo);
  if (!no) return 0;
  const rows = await query(`
    UPDATE swh.issue_notice
    SET status = 'seen', seen_at = SYSUTCDATETIME()
    OUTPUT INSERTED.sheet_no
    WHERE sheet_no = @no AND status = 'new'`, { no });
  return rows.length;
};

/**
 * Duyệt phiếu phát liệu.
 * Hiện chỉ ghi nhận trong ứng dụng. Muốn ERP cũng đổi trạng thái thì đặt
 * SWH_ISSUE_ERP_WRITE=1 sau khi đã xác nhận đúng cột/giá trị nghiệp vụ.
 */
export const approveIssue = async ({ sheetNo, username, note = '' }) => {
  const no = keyOf(sheetNo);
  if (!no) {
    const error = new Error('Thiếu số phiếu.');
    error.status = 400;
    throw error;
  }
  if (!sqlData()) {
    const error = new Error('Chế độ dữ liệu mẫu — không ghi vào dữ liệu thật');
    error.status = 503;
    error.code = 'DEMO';
    throw error;
  }
  const current = await query(`
    SELECT status FROM swh.issue_notice WHERE sheet_no = @no`, { no });
  if (!current.length) {
    const error = new Error('Phiếu này không có trong danh sách thông báo.');
    error.status = 404;
    throw error;
  }
  if (current[0].status === 'approved') {
    const error = new Error('Phiếu đã được duyệt trước đó.');
    error.status = 409;
    throw error;
  }

  if (process.env.SWH_ISSUE_ERP_WRITE === '1') {
    await query(`
      UPDATE dbo.scm_out1
      SET sheet_sta = '1', check_user = @u, check_date = GETDATE()
      WHERE sheet_no = @no AND sheet_sta = '0'`, { no, u: String(username ?? '').slice(0, 20) });
  }

  const rows = await query(`
    UPDATE swh.issue_notice
    SET status = 'approved', acted_by = @u, acted_at = SYSUTCDATETIME(), note = @note
    OUTPUT INSERTED.sheet_no, INSERTED.status, INSERTED.acted_by, INSERTED.acted_at
    WHERE sheet_no = @no`, { no, u: String(username ?? '').slice(0, 60), note: String(note ?? '').slice(0, 300) });
  return rows[0] ?? null;
};
