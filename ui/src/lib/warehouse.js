/**
 * Nhãn đa ngữ cho sơ đồ kho. Dữ liệu lưu 2 kiểu:
 *  - khu: { name, nameEn, nameZh }
 *  - nhóm hàng: { vi, en, zh }
 * Hàm này đọc đúng theo ngôn ngữ đang chọn, thiếu thì lùi về tiếng Việt.
 */
const pick = (item, lang) => {
  if (lang === 'en') return item.en ?? item.nameEn;
  if (lang === 'zh') return item.zh ?? item.nameZh;
  return item.vi ?? item.name;
};

export const warehouseLabel = (item, lang) => {
  if (!item) return '';
  if (typeof item === 'string') return item;
  return pick(item, lang) || item.vi || item.name || item.en || item.nameEn || '';
};

/** "Vải thường · Vải bo" theo ngôn ngữ đang chọn. */
export const materialsText = (rack, lang) =>
  (rack?.materials ?? []).map((item) => warehouseLabel(item, lang)).join(' · ');

/**
 * Mã kho ERP kèm tên: "101 · NPL", "306 · Bán thành phẩm" (theo ngôn ngữ đang chọn).
 * Mã chưa có tên trong từ điển thì chỉ hiện mã.
 */
export const whLabel = (code, t) => {
  const raw = String(code ?? '').trim();
  if (!raw) return '';
  const key = `wh.whName.${raw}`;
  const name = t(key);
  return name === key ? raw : `${raw} · ${name}`;
};

/** Các kho đang có sơ đồ. Thêm kho mới thì thêm mã ở đây và tạo file dữ liệu bên máy chủ. */
export const WAREHOUSES = ['F3', 'F7', 'F10'];

/**
 * Mã kho của một mã ô kệ:
 *  - GIF10-A1-1-1 → F10, GIF3-B1-1-1 → F3 (mã có tiền tố GIF + số kho)
 *  - F7-1-1 → F7 (kho F7 một tầng, mã chỉ còn 3 phần)
 */
export const warehouseOfLoc = (loc) => {
  const text = String(loc ?? '');
  const gif = /^GIF(3|10)-/i.exec(text);
  if (gif) return `F${gif[1]}`;
  const flat = /^F(\d{1,2})-/i.exec(text);
  return flat ? `F${flat[1]}` : '';
};

/** Bảng màu hay dùng khi xếp hàng lên kệ — chỉ lưu mã màu, hiển thị đổi theo ngôn ngữ. */
export const SLOT_COLORS = [
  { key: 'white', hex: '#ffffff' },
  { key: 'cream', hex: '#f2e7d0' },
  { key: 'gray', hex: '#b9bec6' },
  { key: 'black', hex: '#33343a' },
  { key: 'red', hex: '#d9534f' },
  { key: 'pink', hex: '#ec7fa9' },
  { key: 'orange', hex: '#ef8f3c' },
  { key: 'yellow', hex: '#e5c02f' },
  { key: 'green', hex: '#48a96a' },
  { key: 'blue', hex: '#4a86d8' },
  { key: 'purple', hex: '#9a6ce0' },
  { key: 'brown', hex: '#8a5a3b' },
];

/** Một PO có thể mang nhiều màu, lưu dạng "red,blue" — tách ra danh sách mã màu. */
export const colorKeys = (value) => String(value ?? '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

/**
 * Mã màu → mã hex; nhiều màu thì lấy màu đầu để tô vạch nhận diện.
 * Màu lạ hoặc để trống thì trả về rỗng để bên gọi tự chọn màu xoay vòng.
 */
export const colorHex = (value) => SLOT_COLORS.find((item) => item.key === colorKeys(value)[0])?.hex ?? '';

/**
 * Màu lưu dưới dạng mã (white, red...) để đổi ngôn ngữ vẫn đúng.
 * Nhiều màu thì nối bằng dấu chấm giữa; dữ liệu cũ có thể là chữ tự do → hiện nguyên văn.
 */
export const colorLabel = (value, t) => colorKeys(value)
  .map((key) => {
    const text = t(`wh.colorName.${key}`);
    return text.startsWith('wh.colorName.') ? key : text;
  })
  .join(' · ');
