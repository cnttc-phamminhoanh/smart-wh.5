/**
 * Lớp đọc/ghi file cập nhật vị trí kệ (Excel .xlsx/.xls, .csv).
 *
 * Tách khỏi màn hình "Cập nhật vị trí tồn kho" để phần giao diện chỉ còn việc
 * hiển thị: ở đây là toàn bộ hàm thuần (không React) — chuẩn hoá tiêu đề cột,
 * đọc file, dựng file mẫu / file tải về, và các hàm đọc vị trí kệ của một lô.
 */
import { formatDate } from './format.js';

/* Nhãn loại phiếu máy chủ trả về (PO / NHẬP KHO / NHẬP KHÁC) — bảng và chi tiết dùng chung. */
export const DOC_KIND_KEY = {
  PO: 'stock.docKind.po',
  'NHẬP KHO': 'stock.docKind.in',
  'NHẬP KHÁC': 'stock.docKind.ot',
};

/* Mỗi kho thật (st_no) nằm trong (những) khu kệ nào — theo bảng danh mục kho của ERP.
   Kho 121 (印花材料仓 - Printing Materials WH) KHÔNG lấy: không khai báo ở đây nên không
   hiện trong bộ lọc, cũng không mở được sơ đồ; danh sách kho vẫn chạy theo st_no có tồn. */
const WH_FRAMES_OF = {
  101: ['F3', 'F10'],
  102: ['F10'],
  107: ['F3', 'F10'],
  108: ['F10'],
  114: ['F3'],
  117: ['F10'],
  118: ['F10'],
  122: ['F3', 'F10'],
  126: ['F3', 'F10'],
  147: ['F10'],
  153: ['F3', 'F10'],
  154: ['F3', 'F10'],
  306: ['F7', 'F10'],
};
/** Các khu kệ của một dòng (một lô có thể nằm nhiều kho → nhiều khu). */
/* ===================== 1. Vị trí kệ của một lô (đọc từ bảng swh.wh_placements) ===================== */
export const framesOfRow = (row) => {
  const set = new Set();
  whPairs(row).forEach(({ code }) => (WH_FRAMES_OF[code] ?? []).forEach((frame) => set.add(frame)));
  return set;
};

/* Cột "Kho" ghi mã và tên trong cùng một ô: máy chủ trả wh = "101,107" và whName = "tên A, tên B"
   theo đúng thứ tự, nên ghép lại theo vị trí. */
export const whPairs = (row) => {
  const codes = String(row?.wh ?? '').split(',').map((part) => part.trim()).filter(Boolean);
  const names = String(row?.whName ?? '').split(',').map((part) => part.trim());
  return codes.map((code, index) => ({ code, name: names[index] || '' }));
};
export const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;
/**
 * Khoá một dòng tồn kho theo đúng cách bảng vị trí kệ lưu: `PO|po_id|mã hàng`,
 * dòng có số lô thì máy chủ ghi thêm `|lô` — nên phải thử cả hai dạng.
 */
const entryKeysOf = (row) => {
  const [no, id] = String(row.doc || '').split('/');
  if (!no) return [];
  const base = `${no}|${id ?? ''}|${row.matNo ?? ''}`;
  const lot = String(row.matLot || '').trim();
  return lot ? [`${base}|${lot}`, base] : [base];
};

const realLocsOf = (map, row) => {
  const keys = entryKeysOf(row);
  for (let i = 0; i < keys.length; i += 1) {
    const locs = map?.[keys[i]];
    if (Array.isArray(locs) && locs.length) {
      /* API trả [{loc, qty}] (bản cũ chỉ trả chuỗi mã ô) — chuẩn hoá cả hai,
         gộp ô trùng (dữ liệu cũ có key chưa kèm lô) để không hiện 1 ô 2 lần. */
      const merged = new Map();
      locs.forEach((item) => {
        const cell = item && typeof item === 'object'
          ? { loc: String(item.loc || ''), qty: Number(item.qty) || 0 }
          : { loc: String(item || ''), qty: 0 };
        if (!cell.loc) return;
        const old = merged.get(cell.loc);
        merged.set(cell.loc, old ? { loc: cell.loc, qty: round2(old.qty + cell.qty) } : cell);
      });
      if (merged.size) return [...merged.values()];
    }
  }
  return [];
};

/** Vị trí kệ của một dòng: đọc từ bảng thật (wh_placements), không còn dữ liệu mẫu. */
export const placementsFrom = (map, row) => {
  const locs = realLocsOf(map, row);
  if (!locs.length) return [{ pid: 'p1', loc: '', wh: row.wh, qty: round2(row.qty) }];
  return locs.map((cell, index) => ({
    pid: `p${index}`,
    loc: cell.loc,
    wh: row.wh,
    qty: round2(cell.qty) || 0,
  }));
};

/* ===================== 2. Chuẩn hoá tiêu đề cột + các cột nhập liệu ===================== */
const norm = (text) => String(text || '')
  /* Đ/đ (U+0110/U+0111) không có dạng NFD nên phải đổi tay, nếu không "Độ đầy" thành "oday". */
  .replace(/[Đđ]/g, 'd')
  .toLowerCase()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]/g, '');

const FIELD_ALIASES = {
  lot: ['lot', 'matlot', 'solo', 'lo', 'batch', 'lotno', 'malo'],
  mat: ['mahang', 'matno', 'mahanghoa', 'code', 'item', 'itemcode', 'mavt'],
  /* Mã kho ERP trên file tải về (101/102/122/154/306) — chỉ để dò đúng dòng tồn. */
  st: ['makho', 'makhoerp', 'stno', 'makhohientai', 'makhoht'],
  loc: ['vitrioke', 'oke', 'ke', 'vitri', 'location', 'loc', 'position', 'kedo', 'kenew', 'loaction'],
  wh: ['khothuc', 'khothucf3f7f10', 'nhapkhothuc', 'loaikho', 'kho', 'warehouse', 'wh', 'whcode'],
  qty: ['sllenke', 'slnhap', 'soluong', 'sl', 'qty', 'quantity', 'qtynew'],
  rolls: ['cuon', 'roll', 'rolls', 'rollqty'],
  boxes: ['thung', 'box', 'boxes', 'boxqty'],
  note: ['ghichu', 'note', 'remark'],
  fill: ['doday', 'dodayoke', 'dodayphantram', 'fill', 'fillpct', 'mucdaday', 'pct', 'phantramday'],
};

/* Cột nhập liệu ở CUỐI file tải về: kho thực + ô kệ là bắt buộc, còn lại để trống được. */
const INPUT_COLS = [
  { key: 'wh', header: 'Kho thực (F3/F7/F10)' },
  { key: 'loc', header: 'Vị trí ô kệ' },
  { key: 'qty', header: 'SL lên kệ' },
  { key: 'rolls', header: 'Cuộn' },
  { key: 'boxes', header: 'Thùng' },
  { key: 'note', header: 'Ghi chú' },
  /* Độ đầy của ô kệ (%) — ghi vào swh.wh_slot_fill, hiện luôn trên sơ đồ kho. */
  { key: 'fill', header: 'Độ đầy (%)' },
];

/* Cột thông tin trên file tải về — đọc lại lúc upload để dò đúng lô. */
const STOCK_FILE_COLS = [
  'Lô', 'Mã hàng', 'Tên hàng', 'Style', 'Mã kho', 'Tên kho',
  'Số lượng tồn', 'ĐVT', 'Số phiếu', 'Ngày nhập', 'Thành tiền USD', 'Trạng thái',
  ...INPUT_COLS.map((col) => col.header),
];

/* Độ rộng cột (19 cột: 12 thông tin + 7 cột nhập liệu). */
const STOCK_FILE_WIDTHS = [
  { wch: 22 }, { wch: 16 }, { wch: 30 }, { wch: 12 }, { wch: 8 }, { wch: 26 },
  { wch: 13 }, { wch: 7 }, { wch: 18 }, { wch: 12 }, { wch: 14 }, { wch: 12 },
  { wch: 20 }, { wch: 18 }, { wch: 11 }, { wch: 7 }, { wch: 7 }, { wch: 20 },
  { wch: 11 },
];

/* Hai cột bắt buộc phải điền khi tải lên — tô màu khác để nhìn header là biết ngay. */
const WH_MARK = 'Kho thực (F3/F7/F10)';
const LOC_MARK = 'Vị trí ô kệ';
const headerFill = (header) => {
  if (header === WH_MARK || header === LOC_MARK) return 'C2410C';
  return INPUT_COLS.some((col) => col.header === header) ? '1F6F4A' : '1D4E89';
};

/* Tiêu đề in đậm + nền màu: xanh đậm = cột thông tin, xanh lá = cột điền được để trống,
   cam = 2 cột bắt buộc phải điền. */
const paintHeader = (XLSX, sheet, total) => {
  const edge = { style: 'thin', color: { rgb: 'B8C4D6' } };
  const border = { top: edge, bottom: edge, left: edge, right: edge };
  for (let col = 0; col < total; col += 1) {
    const cell = sheet[XLSX.utils.encode_cell({ r: 0, c: col })];
    if (!cell) continue;
    cell.s = {
      font: { bold: true, sz: 11, color: { rgb: 'FFFFFF' } },
      fill: { patternType: 'solid', fgColor: { rgb: headerFill(STOCK_FILE_COLS[col]) } },
      alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
      border,
    };
  }
  sheet['!rows'] = [{ hpt: 30 }];
};

/* Vị trí + số lượng đang có của 1 lô: nhiều ô kệ thì ghi tách nhau bằng ";" */
const placedText = (placements, key) => (placements ?? [])
  .filter((item) => item.loc)
  .map((item) => (key === 'loc' ? item.loc : round2(item.qty)))
  .join(';');
/* "F10" / "GIF10" / "Kho F10" → F10; nhập bậy thì trả chuỗi đã nhập để giao diện báo lỗi. */
const frameFromText = (text) => {
  const raw = String(text ?? '').toUpperCase().replace(/\s+/g, '');
  if (!raw) return '';
  if (/F10|GIF10/.test(raw)) return 'F10';
  if (/F7|GIF7/.test(raw)) return 'F7';
  if (/F3|GIF3/.test(raw)) return 'F3';
  return raw.slice(0, 8);
};

/** Một ô số lượng có thể ghi "50; 25" (chia theo từng ô kệ) — tách thành mảng số. */
export const numbersOf = (text) => String(text ?? '')
  .split(';')
  .map((part) => Number(String(part).replace(/[^\d.,-]/g, '').replace(/\.(?=\d{3}\b)/g, '').replace(',', '.')))
  .filter((value) => Number.isFinite(value) && value > 0);

/**
 * Tách danh sách ô kệ người dùng gõ: nhận cả ";" và "," (dấu phẩy hay bị dùng khi
 * liệt kê ô) và bỏ mọi khoảng trắng thừa — "GIF10-A1-1-1; GIF10-A1-1-2" hay
 * "GIF10-A1-1-1, GIF10-A1-1-2" đều ra cùng một kết quả. Ô trùng chỉ giữ 1 lần để
 * không ghi 2 dòng cho cùng một ô.
 */
export const splitLocs = (text) => [...new Set(
  String(text ?? '')
    .split(/[;,]/)
    .map((part) => part.replace(/\s+/g, '').toUpperCase())
    .filter(Boolean),
)];

/**
 * Độ đầy (%) theo từng ô, ngăn bằng ";". Ô bỏ trống = giữ nguyên mức đầy hiện có (null),
 * 0 là giá trị hợp lệ (= bỏ đánh dấu), nên không dùng chung `numbersOf` (hàm đó bỏ số 0).
 */
export const pctsOf = (text) => String(text ?? '')
  .split(';')
  .map((part) => {
    const raw = String(part).replace(/[^\d.,-]/g, '').replace(',', '.');
    if (!raw) return null;
    const num = Number(raw);
    if (!Number.isFinite(num)) return null;
    return Math.max(0, Math.min(100, Math.round(num)));
  });
/** Bảng (mảng 2 chiều) đọc từ Excel/CSV → danh sách dòng chuẩn hoá. */
export /* ===================== 3. Đọc file người dùng tải lên (.xlsx / .csv) ===================== */
const linesFromMatrix = (matrix) => {
  const rows = (matrix ?? []).filter((cells) => (cells ?? []).some((cell) => String(cell ?? '').trim() !== ''));
  if (!rows.length) return [];
  const header = rows[0].map(norm);
  const indexOf = (field) => header.findIndex((cell) => FIELD_ALIASES[field].includes(cell));
  const map = {
    lot: indexOf('lot'),
    mat: indexOf('mat'),
    st: indexOf('st'),
    loc: indexOf('loc'),
    wh: indexOf('wh'),
    qty: indexOf('qty'),
    rolls: indexOf('rolls'),
    boxes: indexOf('boxes'),
    note: indexOf('note'),
    fill: indexOf('fill'),
  };
  const hasHeader = map.lot >= 0 || map.loc >= 0 || map.wh >= 0;
  const body = hasHeader ? rows.slice(1) : rows;
  const fallback = { lot: 0, mat: 1, loc: 2, wh: 3, qty: 4 };
  const at = (cells, field) => {
    const index = hasHeader ? map[field] : (fallback[field] ?? -1);
    return index >= 0 ? String(cells[index] ?? '').trim() : '';
  };

  return body.map((cells) => ({
    lot: at(cells, 'lot').toUpperCase(),
    mat: at(cells, 'mat'),
    st: at(cells, 'st'),
    loc: at(cells, 'loc').toUpperCase(),
    wh: frameFromText(at(cells, 'wh')),
    qty: at(cells, 'qty'),
    rolls: at(cells, 'rolls'),
    boxes: at(cells, 'boxes'),
    note: at(cells, 'note'),
    fill: at(cells, 'fill'),
  }));
};

const detectSep = (line) => {
  const count = (ch) => line.split(ch).length - 1;
  const candidates = [[';', count(';')], [',', count(',')], ['\t', count('\t')]];
  return candidates.sort((a, b) => b[1] - a[1])[0][0];
};

const splitLine = (line, sep) => {
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === sep) {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells.map((cell) => cell.trim());
};

export const readCsv = (text) => {
  const clean = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = clean.split('\n').filter((line) => line.trim().length > 0);
  if (!lines.length) return [];
  const sep = detectSep(lines[0]);
  return linesFromMatrix(lines.map((line) => splitLine(line, sep)));
};

/**
 * Nạp thư viện Excel theo nhu cầu: chỉ tải khi người dùng thật sự mở file / tải mẫu,
 * để gói JS chính không nặng thêm ~430 kB cho mọi lần vào trang.
 */
const loadXlsx = async () => {
  /* xlsx-js-style là bản tương thích xlsx + ghi được màu/nền ô cho phần tiêu đề. */
  const mod = await import('xlsx-js-style');
  return mod?.utils ? mod : (mod?.default ?? mod);
};

/** Đọc file Excel (.xlsx/.xls) → bảng 2 chiều. */
export const readExcel = async (file) => {
  const XLSX = await loadXlsx();
  const buffer = await file.arrayBuffer();
  const book = XLSX.read(buffer, { type: 'array' });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet) return [];
  return XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false, raw: false, defval: '' });
};

/* ===================== 3. Nội dung sheet hướng dẫn (bảng, không ghi chú trong cột dữ liệu) ===================== */
/* Bảng 2 — từng cột: cột nào bắt buộc, cột nào được để trống. */
const GUIDE_COLS = [
  ['1', 'Lô', 'Bắt buộc', 'KHÔNG được để trống', 'Hệ thống in sẵn — giữ nguyên, dùng để dò đúng lô.', '261221001-3-C0'],
  ['2', 'Mã hàng', 'Bắt buộc', 'KHÔNG được để trống', 'Hệ thống in sẵn — giữ nguyên.', 'F11CTRS00535'],
  ['3', 'Tên hàng', 'Bắt buộc', 'KHÔNG được để trống', 'Hệ thống in sẵn — chỉ để đọc.', 'Bộ body sơ sinh in hình gấu'],
  ['4', 'Style', 'Không bắt buộc', 'Được để trống nếu lô không có style', 'Giữ nguyên nếu đã có.', '1X367310'],
  ['5', 'Mã kho', 'Bắt buộc', 'KHÔNG được để trống', 'Hệ thống in sẵn — 1 lô nằm nhiều kho thì mỗi kho 1 dòng, cột này để phân biệt.', '102'],
  ['6', 'Tên kho', 'Không bắt buộc', 'Được để trống', 'Hệ thống in sẵn — chỉ để đọc.', 'Thành phẩm'],
  ['7', 'Số lượng tồn', 'Bắt buộc', 'KHÔNG được để trống', 'Hệ thống in sẵn = tồn hiện tại. Đây là số TỐI ĐA được lên kệ.', '600'],
  ['8', 'ĐVT', 'Bắt buộc', 'KHÔNG được để trống', 'Hệ thống in sẵn: PCS / SET / YD / KG …', 'PCS'],
  ['9', 'Số phiếu', 'Không bắt buộc', 'Được để trống (lô chưa có phiếu)', 'Hệ thống in sẵn — chỉ để đọc.', 'FRGI261221001'],
  ['10', 'Ngày nhập', 'Không bắt buộc', 'Được để trống', 'Hệ thống in sẵn — chỉ để đọc.', '23/12/2026'],
  ['11', 'Thành tiền USD', 'Không bắt buộc', 'Được để trống', 'Hệ thống in sẵn — chỉ để đọc.', '540'],
  ['12', 'Trạng thái', 'Không bắt buộc', 'Không sửa', 'Hệ thống in: Đã gán kệ / Chưa gán kệ — chỉ để đọc.', 'Đã gán kệ'],
  ['13', WH_MARK, 'BẮT BUỘC ĐIỀN', 'KHÔNG được để trống', 'Chỉ ghi F3 / F7 / F10 và phải đúng khu của kho đang chứa lô (kho 101 → F3/F10, kho 306 → F7/F10 …).', 'F10'],
  ['14', LOC_MARK, 'BẮT BUỘC ĐIỀN', 'KHÔNG được để trống', 'GIF3-D1-1-1 · GIF10-B2-1-3 · F7-1-1-1. Nhiều ô thì ngăn bằng ";" và phải cùng khu với cột 13.', 'GIF10-B1-1-1;GIF10-B1-1-2'],
  ['15', 'SL lên kệ', 'Không bắt buộc', 'Được để trống: 1 ô = lấy cả tồn, nhiều ô = chia đều', 'Nhiều ô thì ghi số theo đúng thứ tự ô, ngăn ";". Tổng không vượt quá "Số lượng tồn".', '1200;800'],
  ['16', 'Cuộn', 'Không bắt buộc', 'Được để trống', 'Số nguyên, chỉ để tham khảo.', '9'],
  ['17', 'Thùng', 'Không bắt buộc', 'Được để trống', 'Số nguyên, chỉ để tham khảo.', '3'],
  ['18', 'Ghi chú', 'Không bắt buộc', 'Được để trống', 'Chữ ngắn, không ảnh hưởng số lượng.', 'Hàng để đầu kệ'],
  ['19', 'Độ đầy (%)', 'Không bắt buộc', 'Được để trống: giữ nguyên mức đầy hiện tại của ô', '0–100. Nhiều ô: ghi theo thứ tự ô ("60;80"), hoặc 1 số áp cho tất cả ô.', '60;80'],
];

/* Bảng 3 — mọi tình huống khi điền; cột "Dòng mẫu" trỏ sang sheet cap_nhat_ke. */
const GUIDE_CASES = [
  ['2', 'Lô đã gán kệ, giữ nguyên 1 ô', 'Kho thực + Vị trí ô kệ (đúng ô đang có)', 'SL lên kệ, Độ đầy, Cuộn, Thùng, Ghi chú', 'Vị trí không đổi, số lượng không bị nhân đôi'],
  ['3', '1 lô → 2 ô kệ', 'Kho thực + 2 ô ngăn ";" + SL "1200;800" (+ Độ đầy "70;55")', 'Ghi chú, Cuộn, Thùng', 'Thêm ô mới, số lượng chia theo từng ô'],
  ['4', '1 lô → 3 ô kệ, vải YD số lẻ', 'Kho thực + 3 ô + SL "500.5;500;250" + Độ đầy "65;70;55"', 'Cuộn, Thùng, Ghi chú', '3 ô, tổng đúng 1250.5'],
  ['5', 'Kho 306 nằm khu F7', 'Kho thực = F7, ô kệ dạng F7-1-1-1', 'Độ đầy nếu muốn giữ mức cũ', 'Lên kệ khu F7'],
  ['6', 'Đơn vị KG / YD, số lẻ', 'SL ghi số lẻ bằng dấu chấm: 145.69', 'Cuộn, Thùng nếu hàng không đóng bao', 'Lên kệ đúng 145.69'],
  ['7', 'Đổi vị trí sang ô mới', 'Ghi ô MỚI (ô cũ không còn trong danh sách sẽ bị gỡ)', 'Độ đầy nếu muốn giữ', 'Ô cũ bị gỡ, ô mới được gán'],
  ['8', 'Ô đang đầy 100%', 'Chọn ô khác, hoặc hạ "Độ đầy (%)" của ô đó trước', '—', 'Ô 100% không nhận lô mới'],
  ['9', 'Lô mới nhập, chưa lên kệ lần nào', 'Kho thực + ô kệ + SL (để trống SL = cả tồn)', 'Độ đầy (trống = 0%)', 'Lần đầu lên kệ'],
  ['-', 'Lô đang 2 ô, muốn dồn về 1 ô', 'Kho thực + đúng 1 ô + SL = tổng', '—', 'Ô không khai trong file bị gỡ'],
  ['-', '1 lô nằm nhiều kho', 'File in ra nhiều dòng (mỗi kho 1 dòng): mỗi dòng điền khu của kho đó', '—', 'Các dòng xử lý độc lập'],
  ['-', 'Muốn gỡ hết khỏi kệ', 'Không làm bằng file — mở chi tiết ô kệ rồi bấm nút gỡ', '—', 'Tránh lỗi "Vị trí ô kệ trống"'],
  ['-', 'Dòng không muốn cập nhật', 'Xoá CẢ dòng (đừng để lại dòng chỉ có vài ô)', '—', 'Dòng đó không được ghi'],
  ['10', 'CHỈ điền cột bắt buộc — các cột còn lại để TRỐNG (null)', 'Kho thực + Vị trí ô kệ + SL lên kệ', 'Cuộn, Thùng, Ghi chú, Độ đầy = null (ô trống)', 'Vẫn ghi được: độ đầy giữ mức cũ, không ghi cuộn/thùng/ghi chú'],
  ['-', 'Bỏ trống cả SL lên kệ', 'Chỉ Kho thực + Vị trí ô kệ', 'SL, Cuộn, Thùng, Ghi chú, Độ đầy = null', '1 ô = lấy cả tồn, nhiều ô = chia đều'],
];

/* Bảng 4 — lỗi khi xem trước và cách sửa. */
const GUIDE_ERRORS = [
  ['Không tìm thấy lô', 'Thiếu Lô/Mã hàng, hoặc lô không có trong file "Tải danh sách"', 'Dùng đúng file tải về, xoá dòng trống, không tự thêm lô mới'],
  ['Chưa điền Kho thực (F3/F7/F10)', 'Cột 13 để trống', 'Điền F3, F7 hoặc F10'],
  ['Kho thực "F5" không hợp lệ — chỉ F3/F7/F10', 'Gõ sai khu (F5, GIF3, chữ khác)', 'Chỉ ghi đúng F3 / F7 / F10'],
  ['Kho này chỉ nằm ở khu F3 / F10', 'Khu không thuộc kho đang chứa lô', 'Đổi sang khu đúng như hệ thống liệt kê'],
  ['Ô kệ không hợp lệ', 'Trống, sai định dạng, hoặc khác khu với Kho thực', 'Ghi đúng dạng GIF3-D1-1-1 / GIF10-B2-1-3 / F7-1-1-1 và cùng khu'],
  ['Số lượng vượt quá tồn của lô (tối đa 600 PCS)', 'Tổng SL lớn hơn tồn hiện tại', 'Giảm SL để tổng ≤ tồn'],
  ['Số lượng không khớp số ô kệ', 'SL ghi nhiều số nhưng khác số ô và khác 1', 'Ghi đúng số ô, hoặc chỉ 1 số, hoặc để trống'],
];

/**
 * 9 dòng ví dụ của sheet dữ liệu mẫu — viết tay để phủ đủ mọi trường hợp hợp lệ,
 * không phụ thuộc dữ liệu thật (tồn kho thật có thể thiếu trường hợp).
 * Thứ tự cột = STOCK_FILE_COLS (12 thông tin + 7 cột cần điền).
 * Cách điền của từng dòng KHÔNG ghi trong bảng: xem bảng 3 ở sheet "Huong dan"
 * (cột "Dòng mẫu" trỏ đúng số dòng bên sheet dữ liệu):
 *   1. 1 lô → 1 ô kệ (TP, kho 102 → F10)
 *   2. 1 lô → 2 ô kệ, số lượng + độ đầy chia theo ô (TP)
 *   3. 1 lô → 3 ô kệ, vải YD số lẻ (NPL, kho 101 → F3)
 *   4. 1 lô → 1 ô kệ khu F7, đơn vị SET (BTP, kho 306)
 *   5. 1 lô → 1 ô kệ, đơn vị KG số lẻ (NPL, kho 101 → F10)
 *   6. 1 lô → 2 ô kệ để chuyển từ ô cũ sang ô mới
 *   7. 1 lô → 2 ô kệ trong cùng dãy, ô đang đầy 100%
 *   8. 1 lô chưa gán kệ lần nào (Trạng thái: Chưa gán kệ)
 *   9. Chỉ điền 2 cột bắt buộc + SL, 4 cột điền thêm để TRỐNG (null) — xem dòng 10
 */
const SAMPLE_ROWS = [
  ['261221001-3-C0', 'F11CTRS00535', 'Bộ body sơ sinh in hình gấu (3 chi tiết)', '1X367310',
    '102', 'Thành phẩm', 600, 'PCS', 'FRGI261221001', '23/12/2026', 540, 'Chưa gán kệ',
    'F10', 'GIF10-A3-2-1', 600, 0, 12, 'Hàng để đầu kệ', 60],
  ['261107002-5-C0', 'F1HCTRS00033', 'Túi ngủ cho bé Wearable Blanket W990610', 'W990610',
    '102', 'Thành phẩm', 2000, 'PCS', 'FRGI261107002', '18/12/2026', 1800, 'Đã gán kệ',
    'F10', 'GIF10-B1-1-1;GIF10-B1-1-2', '1200;800', 0, 40,
    'Đóng gói túi PE', '70;55'],
  ['251213004-18-G-Z103', 'M11301W00130', 'K0374 CVC JERSEY 60C/40P 150G 71 inch WHITE', 'F26-L940-ADZ-NK-56',
    '101', 'Nguyên phụ liệu', 1250.5, 'YD', 'PVN251213004', '24/12/2025', 1875.75, 'Đã gán kệ',
    'F3', 'GIF3-D1-1-1;GIF3-D1-1-2;GIF3-D2-1-1', '500.5;500;250', 9, 3,
    'Lô vải để giá trên', '65;70;55'],
  ['306S1CTRS106101-261223-2', '1S1CTRS106101', 'Áo thun bé gái Top1X332010A', '1X332010A',
    '306', 'Bán thành phẩm', 1000, 'SET', 'PN306261223', '23/12/2026', 950, 'Chưa gán kệ',
    'F7', 'F7-1-1-1', 1000, 0, 20, 'Để cùng pallet', 80],
  ['250709004-20-G-F153', 'M25000100270', 'Sợi cotton 21S nhập khẩu WH10417 - 富春', '190206J201A',
    '101', 'Nguyên phụ liệu', 145.69, 'KG', 'PVN250709004', '22/07/2025', 661.27, 'Đã gán kệ',
    'F10', 'GIF10-C2-1-3', 145.69, 4, 1, '4 bao, 1 thùng', 45],
  ['261222005-1-C0', 'F11CTRS00535', 'Bộ body sơ sinh in hình gấu (3 chi tiết)', '1X367310',
    '102', 'Thành phẩm', 800, 'PCS', 'FRGI261222005', '24/12/2026', 720, 'Đã gán kệ',
    'F10', 'GIF10-A3-2-2;GIF10-A3-3-1', '600;200', 0, 16,
    'Chuyển từ ô cũ sang', '50;25'],
  ['261207013-1-C0', 'F11CTRS00488', 'Quần dài bé trai kaki in hình khủng long', '1X359021',
    '102', 'Thành phẩm', 1200, 'PCS', 'FRGI261207013', '20/12/2026', 1080, 'Đã gán kệ',
    'F10', 'GIF10-D4-1-1;GIF10-D4-1-2', '700;500', 0, 24,
    'Ô đầu đã đầy', '100;65'],
  ['261222014-3-C0', 'F11CTRS00512', 'Áo khoác gió bé gái 2 lớp có mũ', '1X361140',
    '102', 'Thành phẩm', 350, 'PCS', 'FRGI261222014', '24/12/2026', 402.5, 'Chưa gán kệ',
    'F10', 'GIF10-E1-2-1', 350, 0, 7, 'Lô mới nhập', 40],
  /* Dòng 10 — ca "null": chỉ điền 2 cột bắt buộc + SL, các cột điền thêm để trống hẳn. */
  ['261225011-2-C0', 'F11CTRS00535', 'Bộ body sơ sinh in hình gấu (3 chi tiết)', '1X367310',
    '102', 'Thành phẩm', 480, 'PCS', 'FRGI261225011', '25/12/2026', 432, 'Đã gán kệ',
    'F10', 'GIF10-A3-1-1', 480, '', '', '', ''],
];

/* ---- Dựng sheet "Huong dan": mọi ghi chú nằm NGOÀI bảng dữ liệu, dạng bảng có cột rõ ràng ---- */
const GUIDE_WIDTHS = [{ wch: 8 }, { wch: 26 }, { wch: 21 }, { wch: 33 }, { wch: 50 }, { wch: 23 }];
const GUIDE_RULES = [
  'File để điền: bấm "Tải danh sách" ở màn Update stock location rồi mở file vừa tải.',
  'Không tự tạo file mới, không đổi tên cột, không xoá dòng tiêu đề (dòng 1).',
  'Mỗi dòng = 1 lô × 1 kho. Cột A–L là thông tin hệ thống in ra: KHÔNG sửa, KHÔNG xoá, KHÔNG để trống.',
  'Chỉ điền 7 cột cuối (M–S). BẮT BUỘC: "Kho thực (F3/F7/F10)" và "Vị trí ô kệ" — tiêu đề nền CAM.',
  '5 cột còn lại (SL lên kệ, Cuộn, Thùng, Ghi chú, Độ đầy) để trống được — tiêu đề nền XANH LÁ.',
  'Dòng không muốn cập nhật: xoá CẢ dòng, đừng để lại dòng chỉ có vài ô (sẽ báo "Không tìm thấy lô").',
  'Số lẻ dùng dấu chấm (1250.5). Dấu ";" để ngăn nhiều ô kệ hoặc nhiều số lượng.',
  'Không dùng dấu "," cho số lẻ — dấu "," được hiểu là ngăn cách giữa các ô kệ.',
  'Sheet "cap_nhat_ke" là 9 dòng ví dụ; cột "Dòng mẫu" ở bảng 3 cho biết mỗi dòng là tình huống nào.',
  'Xoá 9 dòng ví dụ trước khi dán dữ liệu thật, chỉ giữ lại dòng tiêu đề.',
];
const GUIDE_STEPS = [
  '1. Bấm "Tải danh sách" ở màn Update stock location rồi mở file vừa tải.',
  '2. Điền "Kho thực (F3/F7/F10)" và "Vị trí ô kệ"; các cột khác điền thêm nếu cần (xem bảng 2).',
  '3. Lưu file, bấm "Tải file lên" → bảng xem trước: ô nào gán, ô nào gỡ, dòng nào lỗi (lỗi ghi ngay trên dòng).',
  '4. Sửa các dòng lỗi theo bảng 4 rồi tải lại, sau đó bấm "Áp dụng" mới ghi thật.',
  '5. Ghi nhầm thì bấm "Hoàn tác" để trả lại đúng vị trí trước khi tải lên.',
];

const buildGuideSheet = (XLSX) => {
  const rows = [];
  const kinds = [];
  const merges = [];
  const spans = [];
  const add = (cells, kind, span = 0) => {
    rows.push(cells);
    kinds.push(kind);
    spans.push(span);
    if (span) merges.push({ s: { r: rows.length - 1, c: 0 }, e: { r: rows.length - 1, c: span - 1 } });
    return rows.length - 1;
  };

  add(['HƯỚNG DẪN CẬP NHẬT VỊ TRÍ KỆ BẰNG FILE EXCEL'], 'title', 6);
  add(['Bảng 2: từng cột có bắt buộc hay được để trống. Bảng 3: các tình huống khi điền. Bảng 4: cách sửa lỗi.'], 'sub', 6);
  add([], '');

  add(['1. QUY TẮC CHUNG'], 'section', 6);
  GUIDE_RULES.forEach((line, index) => add([`${index + 1}. ${line}`], 'bullet', 6));
  add([], '');

  add(['2. TỪNG CỘT — BẮT BUỘC HAY ĐƯỢC ĐỂ TRỐNG'], 'section', 6);
  add(['#', 'Cột', 'Bắt buộc?', 'Được để trống?', 'Cách ghi / định dạng', 'Ví dụ'], 'head');
  GUIDE_COLS.forEach((line) => add(line, 'cell'));
  add([], '');

  add(['3. CÁC TÌNH HUỐNG — ĐIỀN GÌ, ĐỂ TRỐNG GÌ'], 'section', 6);
  add(['Dòng mẫu', 'Tình huống', 'Điền gì', 'Để trống gì', 'Kết quả sau khi bấm Áp dụng', ''], 'head5');
  GUIDE_CASES.forEach((line) => add([...line, ''], 'cell5'));
  add([], '');

  add(['4. LỖI KHI XEM TRƯỚC VÀ CÁCH SỬA'], 'section', 6);
  add(['Thông báo', '', 'Nguyên nhân', '', 'Cách sửa', ''], 'head-err');
  GUIDE_ERRORS.forEach((line) => add([line[0], '', line[1], '', line[2], ''], 'cell-err'));
  add([], '');

  add(['5. QUY TRÌNH'], 'section', 6);
  GUIDE_STEPS.forEach((line) => add([line], 'bullet', 6));

  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet['!cols'] = GUIDE_WIDTHS;
  sheet['!merges'] = merges;

  /* Gộp ô cho bảng 3 (cột cuối) và bảng 4 (2 cặp cột). */
  const caseFirst = rows.findIndex((row, index) => kinds[index] === 'head5');
  const caseLast = rows.findIndex((row, index) => kinds[index] === 'head-err');
  for (let r = caseFirst; r < caseLast; r += 1) {
    if (kinds[r] === 'head5' || kinds[r] === 'cell5') {
      sheet['!merges'].push({ s: { r, c: 4 }, e: { r, c: 5 } });
    }
  }
  rows.forEach((row, r) => {
    if (kinds[r] !== 'head-err' && kinds[r] !== 'cell-err') return;
    sheet['!merges'].push({ s: { r, c: 0 }, e: { r, c: 1 } });
    sheet['!merges'].push({ s: { r, c: 2 }, e: { r, c: 3 } });
    sheet['!merges'].push({ s: { r, c: 4 }, e: { r, c: 5 } });
  });

  /* Chiều cao: dòng gộp ô phải đặt tay (Excel không tự giãn ô gộp), dòng bảng để trống
     chiều cao để Excel tự giãn theo nội dung. */
  const widthAt = (from, to) => GUIDE_WIDTHS.slice(from, to + 1).reduce((acc, col) => acc + col.wch, 0);
  const lineCount = (text, chars) => String(text ?? '')
    .split('\n')
    .reduce((acc, part) => acc + Math.max(1, Math.ceil((part.length + 1) / chars)), 0);
  sheet['!rows'] = rows.map((row, r) => {
    const kind = kinds[r];
    if (!row.length) return { hpt: 8 };
    if (kind === 'title') return { hpt: 24 };
    if (kind === 'section') return { hpt: 20 };
    if (kind === 'sub' || kind === 'bullet') {
      const lines = lineCount(row[0], widthAt(0, 5) - 2);
      return { hpt: Math.min(120, 15.5 * lines + 1) };
    }
    /* Bảng: để Excel tự giãn dòng theo nội dung. */
    return {};
  });

  /* Tô màu: tiêu đề mục, dòng đầu bảng, xen kẽ dòng dữ liệu. */
  const thin = { style: 'thin', color: { rgb: 'C9D4E3' } };
  const border = { top: thin, bottom: thin, left: thin, right: thin };
  const wrap = { vertical: 'top', wrapText: true };
  rows.forEach((row, r) => {
    const kind = kinds[r];
    if (!row.length) return;
    row.forEach((text, c) => {
      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      if (!cell) return;
      if (kind === 'title') {
        cell.s = { font: { bold: true, sz: 15, color: { rgb: '1D4E89' } }, alignment: { vertical: 'center' } };
      } else if (kind === 'sub') {
        cell.s = { font: { italic: true, sz: 10.5, color: { rgb: '5B6B84' } }, alignment: wrap };
      } else if (kind === 'section') {
        cell.s = {
          font: { bold: true, sz: 12, color: { rgb: 'FFFFFF' } },
          fill: { patternType: 'solid', fgColor: { rgb: '1D4E89' } },
          alignment: { vertical: 'center' },
        };
      } else if (kind === 'bullet') {
        cell.s = { font: { sz: 10.5, color: { rgb: '2A2440' } }, alignment: wrap };
      } else if (kind === 'head' || kind === 'head5' || kind === 'head-err') {
        if (!cell.v) return;
        cell.s = {
          font: { bold: true, sz: 10.5, color: { rgb: 'FFFFFF' } },
          fill: { patternType: 'solid', fgColor: { rgb: '2F5B8F' } },
          alignment: { horizontal: 'left', vertical: 'center', wrapText: true },
          border,
        };
      } else if (kind === 'cell' || kind === 'cell5' || kind === 'cell-err') {
        if (!cell.v) return;
        /* Hai cột bắt buộc điền: chữ cam đậm cho dễ thấy. */
        const strong = /BẮT BUỘC ĐIỀN/.test(String(row[2] ?? ''));
        cell.s = {
          font: { sz: 10.5, bold: !!strong, color: { rgb: strong ? 'C2410C' : '2A2440' } },
          fill: { patternType: 'solid', fgColor: { rgb: 'F7FAFD' } },
          alignment: wrap,
          border,
        };
      }
    });
  });

  return sheet;
};

/** File mẫu: sheet dữ liệu mẫu đứng TRƯỚC, sheet hướng dẫn đứng sau. */
export /* ===================== 4. Xuất file: mẫu hướng dẫn + danh sách tồn kho ===================== */
const downloadTemplate = async () => {
  const XLSX = await loadXlsx();

  const data = XLSX.utils.aoa_to_sheet([STOCK_FILE_COLS, ...SAMPLE_ROWS]);
  data['!cols'] = STOCK_FILE_WIDTHS;
  paintHeader(XLSX, data, STOCK_FILE_COLS.length);

  const book = XLSX.utils.book_new();
  /* Sheet đầu tiên là sheet người dùng điền — mở file là thấy ngay dữ liệu mẫu. */
  XLSX.utils.book_append_sheet(book, data, 'cap_nhat_ke');
  XLSX.utils.book_append_sheet(book, buildGuideSheet(XLSX), 'Huong dan');
  XLSX.writeFile(book, 'mau-cap-nhat-vi-tri-ke.xlsx');
};

/**
 * Xuất danh sách tồn kho ra Excel: 1 dòng = 1 lô × 1 kho,
 * 3 cột cuối được điền sẵn (kho thực, ô kệ, SL lên kệ = số lượng đang có);
 * lô đã nằm nhiều ô kệ thì vị trí và số lượng ghi tách nhau bằng ";".
 */
export const downloadStockFile = async (rows, shelf) => {
  const XLSX = await loadXlsx();
  const body = (rows ?? []).map((row) => {
    const placed = placementsFrom(shelf ?? {}, row).filter((item) => item.loc);
    /* Ô cũ chưa có số lượng thì chia theo tồn hiện tại để cột "SL lên kệ" luôn có số. */
    const locs = placed.some((item) => item.qty > 0)
      ? placed
      : placed.map((item, index) => ({ ...item, qty: evenSplit(round2(row.qty), placed.length)[index] }));
    /* Cột "Kho thực" phải điền sẵn, nếu để trống thì tải lên lại là mọi dòng báo lỗi
       "thiếu Kho thực". Lô chưa lên kệ thì gợi ý khu đầu tiên mà kho của lô đó thuộc về. */
    const ownFrames = framesOfRow(row);
    const guessFrame = WH_FRAMES.filter((frame) => ownFrames.has(frame))[0] ?? '';
    return [
      row.matLot || '',
      row.matNo || '',
      row.matName || '',
      row.style || '',
      row.wh || '',
      row.whName || '',
      round2(row.qty),
      row.unit || '',
      row.doc || '',
      row.whDate ? formatDate(row.whDate) : '',
      Number(row.usd) || 0,
      locs.length ? 'Đã gán kệ' : 'Chưa gán kệ',
      locs.length ? (frameOfLoc(locs[0].loc) || guessFrame) : guessFrame,
      locs.length ? locs.map((item) => item.loc).join(';') : '',
      locs.length ? placedText(locs, 'qty') : round2(row.qty),
      '', '', '', '',
    ];
  });

  const sheet = XLSX.utils.aoa_to_sheet([STOCK_FILE_COLS, ...body]);
  sheet['!cols'] = STOCK_FILE_WIDTHS;
  paintHeader(XLSX, sheet, STOCK_FILE_COLS.length);
  const last = XLSX.utils.encode_col(STOCK_FILE_COLS.length - 1);
  sheet['!autofilter'] = { ref: `A1:${last}${body.length + 1}` };
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'ton_kho');
  const stamp = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(book, `ton-kho-${stamp}.xlsx`);
};
export /* ===================== 5. Tiện ích dùng chung ===================== */
const frameOfLoc = (loc) => {
  const hit = String(loc || '').toUpperCase().match(/^GIF(\d+)/) || String(loc || '').toUpperCase().match(/^F(\d+)/);
  return hit ? `F${hit[1]}` : '';
};
export const evenSplit = (total, parts) => {
  if (!parts) return [];
  const each = Math.floor((Number(total) / parts) * 100) / 100;
  const list = Array.from({ length: parts }, () => each);
  list[parts - 1] = round2(list[parts - 1] + round2(Number(total) - each * parts));
  return list;
};

/* ===================== 6. Payload xếp kệ (dựng entry cho API) ===================== */
export const WH_FRAMES = ['F3', 'F7', 'F10'];

/** Kho/khu mở sẵn khi bấm "Cập nhật vị trí kệ": theo kho thật của lô (nhiều kho → nhiều kho trong hộp thoại). */
export const framesOfLots = (items) => {
  const fromWh = new Set();
  const fromLoc = new Set();
  (items ?? []).forEach((item) => {
    framesOfRow(item?.row).forEach((frame) => fromWh.add(frame));
    const hit = frameOfLoc(item?.placements?.[0]?.loc);
    if (hit) fromLoc.add(hit);
  });
  const source = fromWh.size ? fromWh : fromLoc;
  const list = WH_FRAMES.filter((frame) => source.has(frame));
  return list.length ? list : ['F3'];
};

/** Dòng tồn kho → dòng mà hộp thoại "Lên kệ" hiểu được (khoá = số phiếu | id phiếu | mã hàng). */
export const placeRowOf = (card) => {
  const [docNo, docId] = String(card?.row?.doc || '').split('/');
  const qty = round2(card?.row?.qty);
  const usd = Number(card?.row?.usd) || 0;
  const isStock = card?.row?.docKind && card.row.docKind !== 'PO';
  return {
    po_no: docNo || '',
    po_id: docId || '',
    mat_no: card?.row?.matNo || '',
    mat_name: card?.row?.matName || '',
    po_qty: qty,
    unit: card?.row?.unit || '',
    mat_lot: card?.row?.matLot || '',
    st_no: card?.row?.wh || '',
    po_date: card?.row?.whDate || '',
    shelf_loc: '',
    /* Chứng từ nhập kho: dòng không phải PO thì số phiếu chính là phiếu nhập kho. */
    pn_no: isStock ? docNo || '' : '',
    pn_id: isStock ? docId || '' : '',
    /* Tiền: bảng vị trí kệ có sẵn usd_pri / usd_amt, ghi luôn cho khớp dòng SQL nạp sẵn. */
    usd_pri: qty ? round2(usd / qty) : '',
    usd_amt: usd || '',
  };
};

/** Dựng payload xếp kệ cho một ô từ dòng file + dòng tồn kho tương ứng. */
export const entryOfLine = (line, cell) => {
  const [docNo, docId] = String(line.row?.doc || '').split('/');
  const isStock = line.row?.docKind && line.row.docKind !== 'PO';
  const lotQty = round2(line.row?.qty) || 1;
  const usd = Number(line.row?.usd) || 0;
  const pri = Math.round((usd / lotQty) * 1e6) / 1e6;
  return {
    /* Cùng quy ước khoá với màn "Lên kệ": phiếu | id phiếu | mã hàng | lô. */
    key: `${docNo || line.mat}|${docId ?? ''}|${line.mat}|${line.lot}`,
    po_no: docNo || line.mat,
    po_id: docId || '',
    mat_no: line.mat,
    mat_name: line.row?.matName || '',
    lot: line.lot,
    st_no: line.row?.wh || '',
    /* Đi từ danh sách tồn kho: máy chủ ghi add_flag = 3, dòng này khoá vĩnh viễn nút
       "Yêu cầu nhập kho chính thức" (hàng đã nằm trong kho). */
    src: 'stock',
    pn_no: isStock ? docNo || '' : '',
    pn_id: isStock ? docId || '' : '',
    qty: cell.qty,
    unit: line.row?.unit || '',
    usd_pri: pri,
    usd_amt: Math.round(pri * Number(cell.qty || 0) * 100) / 100,
    rolls: line.rolls,
    boxes: line.boxes,
    note: line.note,
  };
};

/** Dựng lại payload xếp kệ từ ảnh chụp trước khi ghi (dùng cho nút "Hoàn tác"). */
export const entryOfSnapshot = (snap, cell) => {
  const [docNo, docId] = String(snap.doc || '').split('/');
  const isStock = snap.docKind && snap.docKind !== 'PO';
  const lotQty = round2(snap.qty) || 1;
  const pri = Math.round(((Number(snap.usd) || 0) / lotQty) * 1e6) / 1e6;
  return {
    key: `${docNo || snap.mat}|${docId ?? ''}|${snap.mat}|${snap.lot}`,
    po_no: docNo || snap.mat,
    po_id: docId || '',
    mat_no: snap.mat,
    mat_name: snap.matName || '',
    lot: snap.lot,
    st_no: snap.st || '',
    /* Hoàn tác dòng của danh sách tồn kho → vẫn giữ khoá "không yêu cầu nhập kho". */
    src: 'stock',
    pn_no: isStock ? docNo || '' : '',
    pn_id: isStock ? docId || '' : '',
    qty: cell.qty,
    unit: snap.unit || '',
    usd_pri: pri,
    usd_amt: Math.round(pri * Number(cell.qty || 0) * 100) / 100,
  };
};
