import { query } from './db.mjs';

/**
 * Danh sách nhân viên lấy từ bảng nhân sự của ERP: dbo.bas_emp (emp_no, emp_name).
 * Tài khoản ứng dụng dùng emp_no làm tên đăng nhập và emp_name làm tên hiển thị.
 */
const mapRow = (row) => ({
  empNo: String(row.emp_no ?? '').trim(),
  empName: String(row.emp_name ?? '').trim(),
});

/** Tìm theo mã hoặc tên. q rỗng thì trả về vài người đầu tiên để gợi ý. */
export const searchEmployees = async (keyword, limit = 12) => {
  const q = String(keyword ?? '').trim();
  const rows = await query(`
    SELECT TOP (@limit) emp_no, emp_name
    FROM dbo.bas_emp
    WHERE @q = N''
       OR emp_no LIKE @like
       OR emp_name LIKE @like
    ORDER BY emp_no`,
  { limit, q, like: `%${q}%` });
  return rows.map(mapRow);
};

/** Một nhân viên theo đúng mã. Không có thì trả về null. */
export const findEmployee = async (empNo) => {
  const code = String(empNo ?? '').trim();
  if (!code) return null;
  const rows = await query(`
    SELECT TOP 1 emp_no, emp_name
    FROM dbo.bas_emp
    WHERE emp_no = @code`,
  { code });
  return rows.length ? mapRow(rows[0]) : null;
};

/** Lỗi 229 = chưa được cấp quyền đọc bảng nhân sự. */
export const isPermissionError = (error) => error?.number === 229 || /permission was denied/i.test(String(error?.message));
