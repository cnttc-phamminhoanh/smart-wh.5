/**
 * Từ điển cho thông tin nhân sự (bộ phận, chức danh, loại hàng).
 *
 * Vì sao có file này: trong bảng chỉ có 10 chữ khác nhau nhưng trước đây mỗi người
 * bị lưu kèm cả tiếng Việt lẫn tiếng Anh ("Thủ kho/Warehouse-keeper") — rất dư thừa.
 * Giờ cột chỉ lưu tiếng Việt, còn bản dịch nằm ở đây, đổi ngôn ngữ là chữ tự đổi.
 *
 * Gặp chữ chưa có trong từ điển thì hiện nguyên văn tiếng Việt, không bao giờ để trống.
 * Muốn thêm chức danh mới: thêm một dòng vào đây là đủ.
 */
const TERMS = {
  /* Bộ phận */
  Kho: { en: 'Warehouse', zh: '仓库' },
  'Kho - Phụ liệu': { en: 'Warehouse - Accessories', zh: '辅料仓' },
  'Kho - Thành phẩm': { en: 'Warehouse - Finished product', zh: '成品仓' },

  /* Chức danh — phần tiếng Anh lấy đúng theo file nhân sự gốc */
  'Thủ kho': { en: 'Warehouse-keeper', zh: '仓管员' },
  'Tổ trưởng': { en: 'Leader', zh: '组长' },
  'Nhân viên nhập liệu ERP': { en: 'ERP data staff', zh: 'ERP录入员' },
  'Phó chủ quản': { en: 'Assistant Supervisor', zh: '副主管' },
  'Chủ quản kho': { en: 'Warehouse Supervisor', zh: '仓库主管' },
  'Văn thư': { en: 'Clerk', zh: '文书' },

  /* Loại hàng */
  'Phụ liệu': { en: 'Accessories', zh: '辅料' },
  Vải: { en: 'Fabric', zh: '布料' },
  'Thành phẩm': { en: 'Finished product', zh: '成品' },
  'Bán thành phẩm': { en: 'Semi-finished product', zh: '半成品' },
};

/**
 * Dịch một giá trị nhân sự sang ngôn ngữ đang chọn.
 * Dữ liệu cũ còn sót dạng "Việt/Anh" cũng được cắt lấy nửa tiếng Việt trước khi dịch.
 * KHÔNG dùng cho cột xưởng: "F7/F10" ở đó nghĩa là hai xưởng, không phải hai thứ tiếng.
 */
export const orgLabel = (value, lang = 'vi') => {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const vi = raw.split('/')[0].trim();
  if (lang === 'vi') return vi;
  const hit = TERMS[vi];
  return hit?.[lang] || vi;
};

/** Dịch nhiều giá trị rồi nối lại — dùng cho dòng ghi chú nhỏ dưới tên. */
export const orgLabels = (values, lang = 'vi', sep = ' · ') =>
  (values ?? []).map((v) => orgLabel(v, lang)).filter(Boolean).join(sep);

/**
 * Cấp bậc để sắp xếp bảng tài khoản:
 *   quản trị → chủ quản kho → phó chủ quản → văn thư → thủ kho → tổ trưởng → còn lại
 * Số nhỏ đứng trước. Xếp theo chức danh chứ không theo vai trò đăng nhập, vì
 * hầu hết mọi người đều có vai trò "user" như nhau.
 */
const RANKS = {
  'Chủ quản kho': 1,
  'Phó chủ quản': 2,
  'Văn thư': 3,
  'Thủ kho': 4,
  'Tổ trưởng': 5,
};

/** Mã màu theo chức danh — dùng cho nhãn và vạch màu bên trái mỗi dòng. */
const TONES = {
  'Chủ quản kho': 'sup',
  'Phó chủ quản': 'vsup',
  'Văn thư': 'clerk',
  'Thủ kho': 'keeper',
  'Tổ trưởng': 'leader',
};

/** Lấy phần tiếng Việt của một giá trị (dữ liệu cũ có thể còn dạng "Việt/Anh"). */
const viOf = (value) => String(value ?? '').split('/')[0].trim();

export const jobRank = (jobTitle, isAdmin = false) => {
  if (isAdmin) return 0;
  const vi = viOf(jobTitle);
  return RANKS[vi] ?? 9;
};

export const jobTone = (jobTitle, isAdmin = false) => {
  if (isAdmin) return 'root';
  return TONES[viOf(jobTitle)] ?? 'other';
};

/** Danh sách chức danh theo đúng thứ tự cấp bậc — dùng để vẽ chú giải màu. */
export const JOB_TIERS = [
  'Chủ quản kho',
  'Phó chủ quản',
  'Văn thư',
  'Thủ kho',
  'Tổ trưởng',
];

export default orgLabel;