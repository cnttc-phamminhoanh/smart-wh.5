import { query } from './db.mjs';
import { sqlData } from './data-mode.mjs';

/**
 * Trạng thái "tài khoản này đã xem thông báo nào" — bảng swh.notice_reads.
 *
 * Mục đích: mọi máy / mọi trình duyệt của CÙNG một tài khoản thấy cùng số báo đỏ.
 * Trước đây trạng thái này nằm trong localStorage của trình duyệt nên đổi máy là
 * bị nhắc lại. Giờ ghi một dòng (user_id, kind, item_key) khi người dùng bấm xem.
 *
 * Chưa chạy script tạo bảng (api/sql/setup/41-notice-reads.sql) thì mọi hàm
 * không làm gì: thông báo vẫn hiện đủ, chỉ là chưa nhớ "đã xem" (như trước).
 */

const KINDS = new Set(['inbound_moved']);
const TTL = 5 * 60 * 1000;
let ready = null;
let checkedAt = 0;
let warned = false;

/** Bảng đã được tạo chưa (nhớ 5 phút; chưa có thì hỏi lại sau 30 giây). */
export const noticeReadsReady = async () => {
  const ttl = ready ? TTL : 30 * 1000;
  if (ready !== null && Date.now() - checkedAt < ttl) return ready;
  try {
    const rows = await query(
      `SELECT CASE WHEN OBJECT_ID(N'swh.notice_reads', N'U') IS NULL THEN 0 ELSE 1 END AS ok`,
    );
    ready = Number(rows?.[0]?.ok) === 1;
  } catch {
    ready = false;
  }
  checkedAt = Date.now();
  if (!ready && !warned) {
    warned = true;
    console.info('[notice] chưa có bảng swh.notice_reads — chạy api/sql/setup/41-notice-reads.sql để nhớ "đã xem" theo tài khoản');
  }
  return ready;
};

const validKind = (kind) => (KINDS.has(String(kind ?? '')) ? String(kind) : '');

/** Danh sách khoá mục tài khoản này đã xem của một loại thông báo. */
export const readKeys = async (userId, kind) => {
  const type = validKind(kind);
  const id = Number(userId);
  if (!type || !Number.isFinite(id) || !id || !sqlData()) return new Set();
  if (!(await noticeReadsReady())) return new Set();
  try {
    const rows = await query(
      `SELECT item_key FROM swh.notice_reads WHERE user_id = @id AND kind = @kind`,
      { id, kind: type },
    );
    return new Set(rows.map((row) => String(row.item_key)));
  } catch {
    return new Set();
  }
};

/**
 * Ghi "đã xem" cho một danh sách khoá. Gọi lại nhiều lần cũng không nhân đôi
 * (khoá chính user_id + kind + item_key). Trả về số dòng mới ghi.
 */
export const markRead = async (userId, kind, keys = []) => {
  const type = validKind(kind);
  const id = Number(userId);
  const list = [...new Set((Array.isArray(keys) ? keys : [])
    .map((key) => String(key ?? '').trim().slice(0, 120))
    .filter(Boolean))].slice(0, 500);
  if (!type || !Number.isFinite(id) || !id || !list.length || !sqlData()) return 0;
  if (!(await noticeReadsReady())) return 0;
  try {
    const rows = await query(`
      INSERT INTO swh.notice_reads (user_id, kind, item_key)
      SELECT @id, @kind, j.k
      FROM OPENJSON(@keys) WITH (k varchar(120) '$') j
      WHERE NOT EXISTS (
        SELECT 1 FROM swh.notice_reads r
        WHERE r.user_id = @id AND r.kind = @kind AND r.item_key = j.k
      )
      OUTPUT INSERTED.item_key`,
    { id, kind: type, keys: JSON.stringify(list) });
    return rows.length;
  } catch (error) {
    console.warn(`[notice] không ghi được trạng thái đã xem: ${error?.message ?? error}`);
    return 0;
  }
};

/* Dọn hàng quá 60 ngày (không còn tác dụng) — mỗi ngày tối đa một lần. */
let cleanedAt = 0;
export const sweepReads = async () => {
  if (!sqlData() || Date.now() - cleanedAt < 24 * 60 * 60 * 1000) return;
  cleanedAt = Date.now();
  try {
    await query(`DELETE FROM swh.notice_reads WHERE read_at < DATEADD(day, -60, SYSUTCDATETIME())`);
  } catch { /* chưa có bảng / lỗi thì thôi, lần sau dọn tiếp */ }
};
