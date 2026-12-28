import { query } from './db.mjs';
import { sqlData } from './data-mode.mjs';

/**
 * Thông báo nội bộ: "Yêu cầu nhập kho chính thức".
 *
 * Bảng swh.user_events đã có sẵn (nhật ký tài khoản) nên dùng luôn làm hộp thư,
 * không phải tạo bảng mới — tài khoản ứng dụng (swh_app) không có quyền tạo bảng.
 *   - action 'request_in'      : một dòng cho mỗi dòng PO gửi cho một người nhận
 *                                (username = người nhận, actor = người gửi)
 *   - action 'request_in_read' : đánh dấu đã đọc, detail = {"src": <id dòng gửi>}
 */

const SEND = 'request_in';
const READ = 'request_in_read';
const DETAIL_MAX = 800;

const clip = (text, max) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const packDetail = (item, note) => {
  const payload = {
    po: clip(item.po_no, 40),
    pid: clip(item.po_id, 20),
    mat: clip(item.mat_no, 40),
    name: clip(item.mat_name, 90),
    qty: item.qty === null || item.qty === undefined ? null : Number(item.qty),
    unit: clip(item.unit, 12),
    loc: clip(item.loc, 30),
    note: clip(note, 220),
  };
  const text = JSON.stringify(payload);
  if (text.length <= DETAIL_MAX) return text;
  payload.name = clip(payload.name, 40);
  payload.note = clip(payload.note, 80);
  return JSON.stringify(payload).slice(0, DETAIL_MAX);
};

const parseDetail = (text) => {
  try {
    const value = JSON.parse(String(text ?? ''));
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
};

const activeRecipients = async (usernames) => {
  const list = [...new Set(usernames.map((name) => String(name ?? '').trim()).filter(Boolean))];
  if (!list.length) return [];
  const rows = await query(`
    SELECT id, username, display_name FROM swh.users
    WHERE username IN (SELECT value FROM OPENJSON(@list)) AND status = 'active'`,
  { list: JSON.stringify(list) });
  return rows.map((row) => ({ id: row.id, username: row.username, displayName: row.display_name ?? null }));
};

/**
 * Gửi yêu cầu nhập kho chính thức tới các tài khoản văn thư.
 * Trả về số thông báo đã ghi (mỗi dòng PO × mỗi người nhận là một thông báo).
 */
export const sendInboundRequest = async ({ from = '', to = [], items = [], note = '' }) => {
  if (!sqlData()) {
    const error = new Error('Chế độ dữ liệu mẫu — không ghi vào dữ liệu thật');
    error.status = 503;
    error.code = 'DEMO';
    throw error;
  }
  const recipients = await activeRecipients(to);
  if (!recipients.length) {
    const error = new Error('Không tìm thấy tài khoản nhận hợp lệ');
    error.status = 400;
    error.code = 'NO_RECIPIENT';
    throw error;
  }
  const rows = Array.isArray(items) ? items.slice(0, 100) : [];
  if (!rows.length) {
    const error = new Error('Chưa chọn dòng PO nào');
    error.status = 400;
    error.code = 'NO_ITEM';
    throw error;
  }

  let sent = 0;
  for (const who of recipients) {
    for (const item of rows) {
      await query(`
        INSERT INTO swh.user_events (user_id, username, actor, action, detail)
        VALUES (@userId, @username, @actor, @action, @detail)`, {
        userId: who.id,
        username: who.username,
        actor: clip(from, 128) || null,
        action: SEND,
        detail: packDetail(item, note),
      });
      sent += 1;
    }
  }
  return { sent, recipients: recipients.map((row) => row.username) };
};

const mapNotice = (row, readIds) => {
  const detail = parseDetail(row.detail);
  return {
    id: Number(row.id),
    from: row.actor ?? '',
    at: row.at instanceof Date ? row.at.toISOString() : (row.at ?? null),
    read: readIds.has(Number(row.id)),
    po_no: detail.po ?? '',
    po_id: detail.pid ?? '',
    mat_no: detail.mat ?? '',
    mat_name: detail.name ?? '',
    qty: detail.qty ?? null,
    unit: detail.unit ?? '',
    loc: detail.loc ?? '',
    note: detail.note ?? '',
  };
};

/** Hộp thông báo của một tài khoản: danh sách mới nhất + số chưa đọc. */
export const listNotices = async (username, limit = 40) => {
  const user = String(username ?? '').trim();
  if (!user) return { items: [], unread: 0 };
  if (!sqlData()) return { items: [], unread: 0 };
  const size = Math.min(Math.max(Number(limit) || 40, 1), 100);

  const rows = await query(`
    SELECT TOP (@size) id, actor, action, detail, at
    FROM swh.user_events
    WHERE username = @user AND action IN (@send, @read)
    ORDER BY at DESC, id DESC`, { user, size, send: SEND, read: READ });

  const readIds = new Set();
  rows.forEach((row) => {
    if (row.action !== READ) return;
    const src = Number(parseDetail(row.detail).src);
    if (Number.isFinite(src) && src) readIds.add(src);
  });

  const items = rows
    .filter((row) => row.action === SEND)
    .map((row) => mapNotice(row, readIds));

  const countRows = await query(`
    SELECT COUNT(*) AS n
    FROM swh.user_events e
    WHERE e.username = @user AND e.action = @send
      AND NOT EXISTS (
        SELECT 1 FROM swh.user_events r
        WHERE r.action = @read AND r.username = @user
          AND TRY_CAST(JSON_VALUE(r.detail, '$.src') AS bigint) = e.id
      )`, { user, send: SEND, read: READ });

  return { items, unread: Number(countRows[0]?.n) || 0 };
};

/** Đánh dấu đã đọc (bấm mở xem). Gọi lại nhiều lần cũng không nhân đôi. */
export const markNoticesRead = async (username, ids = []) => {
  if (!sqlData()) return { marked: 0 };
  const user = String(username ?? '').trim();
  const list = [...new Set(ids.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0))];
  if (!user || !list.length) return { marked: 0 };

  const owned = await query(`
    SELECT e.id FROM swh.user_events e
    WHERE e.username = @user AND e.action = @send
      AND e.id IN (SELECT value FROM OPENJSON(@list))
      AND NOT EXISTS (
        SELECT 1 FROM swh.user_events r
        WHERE r.action = @read AND r.username = @user
          AND TRY_CAST(JSON_VALUE(r.detail, '$.src') AS bigint) = e.id
      )`, { user, send: SEND, read: READ, list: JSON.stringify(list) });

  for (const row of owned) {
    await query(`
      INSERT INTO swh.user_events (username, actor, action, detail)
      VALUES (@user, @user, @read, @detail)`, {
      user,
      read: READ,
      detail: JSON.stringify({ src: Number(row.id) }),
    });
  }
  return { marked: owned.length };
};
