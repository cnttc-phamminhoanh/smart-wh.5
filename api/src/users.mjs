import crypto from 'node:crypto';

import { query } from './db.mjs';
import { findEmployee } from './employees.mjs';
import { sanitizeGroups, sanitizeRacks, MIN_PASSWORD_LENGTH } from './user-store.mjs';

/**
 * Tài khoản + cấu hình nhóm mã / dãy kệ lưu trong SQL Server (schema swh).
 * Bảng do api/sql/setup/10-app-login.sql và 11-users-tables.sql tạo ra.
 */
export { MIN_PASSWORD_LENGTH };

const KEY_LEN = 32;
const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,32}$/;
const ROLES = new Set(['admin', 'user']);
const STATUSES = new Set(['active', 'blocked']);
/* Muối giả dùng khi không tìm thấy tài khoản: vẫn chạy scrypt để thời gian phản hồi
   giống hệt trường hợp có thật, tránh dò ra tên đăng nhập nào tồn tại. */
const DUMMY_SALT = 'f0e1d2c3b4a5968778695a4b3c2d1e0f';
/* Sai liên tiếp chừng này lần thì tự chặn tài khoản (trước đây chỉ đếm, không chặn). */
const MAX_FAILED_BEFORE_BLOCK = 10;

export const httpError = (status, code, message) => {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
};

/**
 * Bảng swh.users đã được tạo chưa (chạy api/sql/setup/11-users-tables.sql).
 * Chưa có thì ứng dụng tạm dùng tài khoản trong .env như trước, không chết login.
 */
let readyPromise = null;
export const usersReady = () => {
  if (!readyPromise) {
    readyPromise = query("SELECT OBJECT_ID(N'swh.users', N'U') AS id")
      .then((rows) => Boolean(rows[0]?.id))
      .catch(() => false);
  }
  return readyPromise;
};

const derive = (password, salt) => crypto.scryptSync(String(password), salt, KEY_LEN).toString('hex');

const sameHash = (a, b) => {
  const left = Buffer.from(String(a), 'hex');
  const right = Buffer.from(String(b), 'hex');
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
};

const newPasswordRecord = (password) => {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: derive(password, salt) };
};

const mapUser = (row) => ({
  id: row.id,
  username: row.username,
  displayName: row.display_name ?? null,
  role: row.role,
  status: row.status,
  mustChange: Boolean(row.must_change),
  tokenVersion: row.token_version,
  lastLoginAt: row.last_login_at ?? null,
  createdAt: row.created_at ?? null,
  /* Thông tin nhân sự lấy từ "Danh sách kho.xlsx": tổ, bộ phận, vị trí, xưởng, loại hàng. */
  teamNo: row.team_no ?? null,
  deptParent: row.dept_parent ?? null,
  dept: row.dept ?? null,
  jobTitle: row.job_title ?? null,
  workshop: row.workshop ?? null,
  materialType: row.material_type ?? null,
  ...(row.group_count === undefined ? {} : { groupCount: row.group_count }),
  ...(row.rack_count === undefined ? {} : { rackCount: row.rack_count }),
});

/**
 * Các ô thông tin nhân sự: tên gửi lên → tên cột trong bảng + số ký tự tối đa.
 * Đặt một chỗ để lúc đọc, lúc tạo và lúc sửa đều dùng chung, không lệch nhau.
 */
const PROFILE_FIELDS = {
  teamNo: { col: 'team_no', max: 10 },
  deptParent: { col: 'dept_parent', max: 120 },
  dept: { col: 'dept', max: 200 },
  jobTitle: { col: 'job_title', max: 200 },
  workshop: { col: 'workshop', max: 40 },
  materialType: { col: 'material_type', max: 120 },
};

const cleanProfileValue = (value, max) => {
  if (value === undefined || value === null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
};

const USER_COLUMNS = `
  u.id, u.username, u.display_name, u.role, u.status, u.must_change,
  u.token_version, u.last_login_at, u.created_at,
  u.team_no, u.dept_parent, u.dept, u.job_title, u.workshop, u.material_type,
  (SELECT COUNT(*) FROM swh.user_groups g WHERE g.user_id = u.id) AS group_count,
  (SELECT COUNT(*) FROM swh.user_racks r WHERE r.user_id = u.id) AS rack_count`;

export const listUsers = async () => {
  const rows = await query(`
    SELECT ${USER_COLUMNS}
    FROM swh.users u
    ORDER BY CASE WHEN u.role = 'admin' THEN 0 ELSE 1 END, u.username`);
  return rows.map(mapUser);
};

export const findById = async (id) => {
  const rows = await query(`SELECT ${USER_COLUMNS} FROM swh.users u WHERE u.id = @id`, { id });
  return rows.length ? mapUser(rows[0]) : null;
};

export const countActiveAdmins = async () => {
  const rows = await query(
    "SELECT COUNT(*) AS n FROM swh.users WHERE role = 'admin' AND status = 'active'",
  );
  return rows[0]?.n ?? 0;
};

/** Kiểm tra đăng nhập. Trả về { ok, user } hoặc { ok:false, reason }. */
export const authenticate = async (username, password) => {
  const rows = await query(`
    SELECT id, username, display_name, role, status, must_change, token_version, failed_count,
           password_salt, password_hash
    FROM swh.users WHERE username = @u`, { u: username });

  if (!rows.length) {
    /* Không có tài khoản: vẫn băm mật khẩu bằng scrypt (khoảng 100ms) cho giống hệt
       trường hợp có thật; nếu bỏ qua bước này thì kẻ dò biết ngay tên nào tồn tại. */
    derive(password, DUMMY_SALT);
    return { ok: false, reason: 'INVALID' };
  }
  const row = rows[0];

  const hash = row.password_salt ? derive(password, row.password_salt) : '';
  if (!row.password_hash || !sameHash(hash, row.password_hash)) {
    /* Sai mật khẩu: đếm lại; chạm ngưỡng thì tự chặn và huỷ mọi phiên đang mở. */
    await query(`
      UPDATE swh.users
      SET failed_count = failed_count + 1,
          status = CASE WHEN failed_count + 1 >= @max THEN 'blocked' ELSE status END,
          token_version = CASE WHEN failed_count + 1 >= @max AND status = 'active'
                               THEN token_version + 1 ELSE token_version END
      WHERE id = @id`, { id: row.id, max: MAX_FAILED_BEFORE_BLOCK });

    if (Number(row.failed_count ?? 0) + 1 >= MAX_FAILED_BEFORE_BLOCK && row.status === 'active') {
      await logEvent({
        userId: row.id, username: row.username, actor: 'system', action: 'auto-block',
        detail: `sai mật khẩu ${MAX_FAILED_BEFORE_BLOCK} lần`,
      });
    }
    return { ok: false, reason: 'INVALID' };
  }

  if (row.status !== 'active') return { ok: false, reason: 'BLOCKED' };

  await query(
    'UPDATE swh.users SET last_login_at = sysutcdatetime(), failed_count = 0 WHERE id = @id',
    { id: row.id },
  );

  return { ok: true, user: mapUser({ ...row, last_login_at: new Date() }) };
};

/** Thông tin tối thiểu để dựng phiên đăng nhập ở mỗi request. */
export const sessionUser = async (id) => {
  const rows = await query(`
    SELECT id, username, display_name, role, status, token_version, must_change
    FROM swh.users WHERE id = @id`, { id });
  if (!rows.length) return null;
  const row = rows[0];
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name ?? null,
    role: row.role,
    status: row.status,
    mustChange: Boolean(row.must_change),
    tokenVersion: row.token_version,
  };
};

export const logEvent = async ({ userId = null, username = null, actor = null, action, detail = null }) => {
  try {
    await query(`
      INSERT INTO swh.user_events (user_id, username, actor, action, detail)
      VALUES (@userId, @username, @actor, @action, @detail)`,
    { userId, username, actor, action, detail });
  } catch {
    /* nhật ký lỗi không được làm hỏng thao tác chính */
  }
};

const assertPassword = (password) => {
  const value = String(password ?? '');
  if (value.length < MIN_PASSWORD_LENGTH) {
    throw httpError(400, 'PASSWORD_TOO_SHORT', `Mật khẩu cần ít nhất ${MIN_PASSWORD_LENGTH} ký tự`);
  }
  return value;
};

export const createUser = async ({ username, password, role = 'user', actor = null, profile = {} }) => {
  const name = String(username ?? '').trim();
  if (!USERNAME_PATTERN.test(name)) {
    throw httpError(400, 'BAD_USERNAME', 'Tên đăng nhập 3–32 ký tự, chỉ chữ, số và . _ -');
  }
  if (!ROLES.has(role)) throw httpError(400, 'BAD_ROLE', 'Vai trò không hợp lệ');
  const secret = assertPassword(password);

  // Tên đăng nhập chính là mã nhân viên (emp_no) — phải có trong bảng nhân sự ERP.
  const employee = await findEmployee(name);
  if (!employee) {
    throw httpError(400, 'EMP_NOT_FOUND', `Mã nhân viên "${name}" không có trong bảng nhân sự (bas_emp)`);
  }

  const exists = await query('SELECT 1 AS x FROM swh.users WHERE username = @name', { name });
  if (exists.length) throw httpError(409, 'USERNAME_TAKEN', 'Tên đăng nhập đã có người dùng');

  const { salt, hash } = newPasswordRecord(secret);
  /* Thông tin nhân sự (tổ / bộ phận / vị trí / xưởng / loại hàng) — không bắt buộc. */
  const cols = ['username', 'display_name', 'role', 'status', 'password_salt', 'password_hash',
    'must_change', 'created_by', 'created_at'];
  const vals = ['@name', '@displayName', '@role', "'active'", '@salt', '@hash', '1', '@actor', 'sysutcdatetime()'];
  const params = { name, displayName: employee.empName.slice(0, 120) || null, role, salt, hash, actor };
  Object.entries(PROFILE_FIELDS).forEach(([key, { col, max }]) => {
    cols.push(col);
    vals.push(`@${col}`);
    params[col] = cleanProfileValue(profile?.[key], max);
  });
  await query(`INSERT INTO swh.users (${cols.join(', ')}) VALUES (${vals.join(', ')})`, params);

  const rows = await query(`SELECT ${USER_COLUMNS} FROM swh.users u WHERE u.username = @name`, { name });
  const user = mapUser(rows[0]);
  await logEvent({ userId: user.id, username: user.username, actor, action: 'create', detail: `role=${role}` });
  return user;
};

export const updateUser = async (id, patch, actor = null) => {
  const current = await findById(id);
  if (!current) throw httpError(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản');

  const sets = [];
  const params = { id, actor };

  if (patch.role !== undefined) {
    if (!ROLES.has(patch.role)) throw httpError(400, 'BAD_ROLE', 'Vai trò không hợp lệ');
    if (current.role === 'admin' && patch.role !== 'admin' && current.status === 'active') {
      const admins = await countActiveAdmins();
      if (admins <= 1) throw httpError(400, 'LAST_ADMIN', 'Phải còn ít nhất một quản trị đang hoạt động');
    }
    sets.push('role = @role');
    params.role = patch.role;
  }

  if (patch.status !== undefined) {
    if (!STATUSES.has(patch.status)) throw httpError(400, 'BAD_STATUS', 'Trạng thái không hợp lệ');
    if (current.role === 'admin' && patch.status !== 'active') {
      const admins = await countActiveAdmins();
      if (admins <= 1) throw httpError(400, 'LAST_ADMIN', 'Phải còn ít nhất một quản trị đang hoạt động');
    }
    sets.push('status = @status');
    params.status = patch.status;
  }

  if (patch.displayName !== undefined) {
    sets.push('display_name = @displayName');
    params.displayName = patch.displayName ? String(patch.displayName).trim().slice(0, 120) : null;
  }

  /* Sửa thông tin nhân sự: chỉ ghi những ô được gửi lên, ô gửi rỗng nghĩa là xoá. */
  Object.entries(PROFILE_FIELDS).forEach(([key, { col, max }]) => {
    if (patch[key] === undefined) return;
    sets.push(`${col} = @${col}`);
    params[col] = cleanProfileValue(patch[key], max);
  });

  if (!sets.length) return current;

  // Đổi vai trò / chặn truy cập thì huỷ mọi phiên đăng nhập cũ của tài khoản đó.
  if (patch.role !== undefined || patch.status !== undefined) sets.push('token_version = token_version + 1');
  sets.push('updated_at = sysutcdatetime()');

  await query(`UPDATE swh.users SET ${sets.join(', ')} WHERE id = @id`, params);

  const detail = Object.entries(patch)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${value}`)
    .join(', ');
  await logEvent({ userId: id, username: current.username, actor, action: 'update', detail });
  return findById(id);
};

/** Đặt lại mật khẩu (quên mật khẩu) — mọi phiên cũ bị đăng xuất. */
export const resetPassword = async (id, password, actor = null) => {
  const user = await findById(id);
  if (!user) throw httpError(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản');
  const secret = assertPassword(password);
  const { salt, hash } = newPasswordRecord(secret);

  await query(`
    UPDATE swh.users
    SET password_salt = @salt, password_hash = @hash, must_change = 1,
        failed_count = 0, token_version = token_version + 1, updated_at = sysutcdatetime()
    WHERE id = @id`, { id, salt, hash });

  await logEvent({ userId: id, username: user.username, actor, action: 'reset-password' });
  return { ok: true };
};

/** Tự đổi mật khẩu: phải đúng mật khẩu hiện tại. */
export const changePassword = async (id, currentPassword, nextPassword) => {
  const secret = assertPassword(nextPassword);
  const rows = await query('SELECT username, password_salt, password_hash FROM swh.users WHERE id = @id', { id });
  if (!rows.length) throw httpError(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản');

  const row = rows[0];
  const currentHash = row.password_salt ? derive(currentPassword, row.password_salt) : '';
  if (!row.password_hash || !sameHash(currentHash, row.password_hash)) {
    throw httpError(400, 'WRONG_PASSWORD', 'Mật khẩu hiện tại không đúng');
  }

  const { salt, hash } = newPasswordRecord(secret);
  await query(`
    UPDATE swh.users
    SET password_salt = @salt, password_hash = @hash, must_change = 0, updated_at = sysutcdatetime()
    WHERE id = @id`, { id, salt, hash });

  await logEvent({ userId: id, username: row.username, actor: row.username, action: 'change-password' });
  return { ok: true };
};

/* ----------------------------- Cấu hình ------------------------------ */

const readCodes = async (table, userId) => {
  const rows = await query(
    `SELECT code FROM swh.${table} WHERE user_id = @id ORDER BY code`,
    { id: userId },
  );
  return rows.map((row) => row.code);
};

/** Ghi đè danh sách mã: xoá hết rồi thêm lại trong 2 câu lệnh. */
const writeCodes = async (table, userId, codes) => {
  await query(`DELETE FROM swh.${table} WHERE user_id = @id`, { id: userId });
  if (!codes.length) return [];

  const params = { id: userId };
  const values = codes.map((code, index) => {
    params[`c${index}`] = code;
    return `(@id, @c${index})`;
  });
  await query(
    `INSERT INTO swh.${table} (user_id, code) VALUES ${values.join(', ')}`,
    params,
  );
  return codes;
};

export const getGroups = (userId) => readCodes('user_groups', userId);
export const setGroups = (userId, codes) =>
  writeCodes('user_groups', userId, sanitizeGroups(codes));

export const getRacks = (userId) => readCodes('user_racks', userId);
export const setRacks = (userId, codes) =>
  writeCodes('user_racks', userId, sanitizeRacks(codes));

/** Ai đang phụ trách dãy kệ nào — để người khác không chọn trùng. */
export const listRackOwners = async () => {
  const rows = await query(`
    SELECT r.code, u.id AS user_id, u.username
    FROM swh.user_racks r
    INNER JOIN swh.users u ON u.id = r.user_id
    ORDER BY r.code`);
  return rows.map((row) => ({
    code: String(row.code ?? '').trim().toUpperCase(),
    userId: row.user_id,
    username: row.username,
    name: String(row.username ?? ''),
  }));
};

/* ------------------------- Ngôn ngữ chính ------------------------- */
/* Lưu theo tài khoản trong swh.users.lang: đổi máy, xoá dữ liệu trình duyệt
   vẫn giữ đúng ngôn ngữ đã chọn. */
const LANGS = new Set(['vi', 'en', 'zh']);

const langOf = (value) => {
  const code = String(value ?? '').toLowerCase();
  return LANGS.has(code) ? code : '';
};

export const getLang = async (userId) => {
  if (!userId) return '';
  const rows = await query('SELECT TOP 1 lang FROM swh.users WHERE id = @id', { id: userId });
  return langOf(rows[0]?.lang);
};

export const setLang = async (userId, lang) => {
  const code = langOf(lang);
  if (!userId) throw httpError(400, 'NO_USER', 'Thiếu tài khoản');
  if (!code) throw httpError(400, 'BAD_LANG', 'Mã ngôn ngữ không hợp lệ');
  await query(
    'UPDATE swh.users SET lang = @lang, updated_at = SYSUTCDATETIME() WHERE id = @id',
    { id: userId, lang: code },
  );
  return code;
};
