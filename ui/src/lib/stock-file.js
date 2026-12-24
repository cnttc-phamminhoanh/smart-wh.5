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

/* Tiêu đề in đậm + nền màu: xanh đậm cho cột thông tin, xanh lá cho cột cần điền. */
const paintHeader = (XLSX, sheet, total) => {
  const edge = { style: 'thin', color: { rgb: 'B8C4D6' } };
  const border = { top: edge, bottom: edge, left: edge, right: edge };
  for (let col = 0; col < total; col += 1) {
    const cell = sheet[XLSX.utils.encode_cell({ r: 0, c: col })];
    if (!cell) continue;
    cell.s = {
      font: { bold: true, sz: 11, color: { rgb: 'FFFFFF' } },
      fill: { patternType: 'solid', fgColor: { rgb: col >= total - INPUT_COLS.length ? '1F6F4A' : '1D4E89' } },
      alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
      border,
    };
  }
  sheet['!rows'] = [{ hpt: 26 }];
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

export const splitLocs = (text) => String(text ?? '')
  .split(';')
  .map((part) => part.trim().toUpperCase())
  .filter(Boolean);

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

/** Nội dung sheet hướng dẫn trong file mẫu — người dùng đọc là làm được. */
const GUIDE_LINES = [
  ['HƯỚNG DẪN CẬP NHẬT VỊ TRÍ KỆ BẰNG FILE EXCEL'],
  [''],
  ['1. Bấm "Tải danh sách" ở màn Cập nhật vị trí tồn kho để lấy file tồn kho hiện tại.'],
  ['2. Điền 2 cột BẮT BUỘC ở cuối file: "Kho thực (F3/F7/F10)" và "Vị trí ô kệ".'],
  ['   - Kho thực chỉ nhận F3 / F7 / F10 và phải đúng khu của kho đang chứa lô hàng.'],
  ['   - Một lô nằm nhiều ô thì ghi các ô cách nhau bằng dấu ";" — ví dụ: GIF3-A1-1-1;GIF3-A1-2-3'],
  ['3. Cột "SL lên kệ" đã điền sẵn đúng số lượng đang có:'],
  ['   - Lô để 1 ô kệ: giữ nguyên số đó.'],
  ['   - Lô để nhiều ô kệ: ghi số lượng tách nhau bằng ";" theo đúng thứ tự ô kệ — ví dụ 50;25.'],
  ['   - Bỏ trống thì hệ thống chia đều tồn cho các ô đã khai.'],
  ['4. Cuộn / Thùng / Ghi chú: thông tin kèm theo ô, không ảnh hưởng số lượng.'],
  ['5. Cột "Độ đầy (%)" — mức đầy của ô kệ, 0–100, hiện ngay trên sơ đồ kho:'],
  ['   - Một lô nhiều ô thì ghi % theo đúng thứ tự ô — ví dụ 60;80.'],
  ['   - Bỏ trống thì ô kệ giữ nguyên mức đầy đang có.'],
  ['   - Ô đang 100% sẽ không nhận thêm lô mới cho tới khi giảm % xuống.'],
  ['6. Lưu file rồi bấm "Tải file lên" — hệ thống hiện bảng xem trước:'],
  ['   ô nào sẽ gán, ô nào sẽ gỡ, bao nhiêu dòng lỗi. Bấm "Áp dụng" mới ghi thật.'],
  ['   Ghi xong có nút "Hoàn tác" để trả lại đúng vị trí trước khi tải lên.'],
  [''],
  ['LƯU Ý'],
  ['- Không đổi tên cột, không xoá dòng tiêu đề.'],
  ['- Mã hàng và số lô phải khớp với dòng tồn kho trong file tải về.'],
  ['- Ô kệ phải đúng định dạng: GIF3-A1-1-1 / GIF10-B2-1-3 / F7-1-1.'],
  ['- Tải lên lại cùng một lô là cập nhật (không nhân đôi số lượng).'],
];

/** File mẫu: 1 sheet hướng dẫn + 1 sheet dữ liệu đúng các cột ứng dụng đọc. */
export /* ===================== 4. Xuất file: mẫu hướng dẫn + danh sách tồn kho ===================== */
const downloadTemplate = async (cards) => {
  const XLSX = await loadXlsx();
  const guide = XLSX.utils.aoa_to_sheet(GUIDE_LINES);
  guide['!cols'] = [{ wch: 110 }];

  const sample = (cards ?? []).slice(0, 8).map((card) => {
    const code = card.placements?.[0]?.wh || card.row.wh || '101';
    const frame = (WH_FRAMES_OF[code] ?? ['F3'])[0];
    const locs = (card.placements ?? []).filter((item) => item.loc);
    return [
      card.row.matLot || '',
      card.row.matNo || '',
      card.row.matName || '',
      card.row.style || '',
      card.row.wh || '',
      card.row.whName || '',
      round2(card.row.qty),
      card.row.unit || '',
      card.row.doc || '',
      card.row.whDate ? formatDate(card.row.whDate) : '',
      Number(card.row.usd) || 0,
      locs.length ? 'Đã gán kệ' : 'Chưa gán kệ',
      /* Cột cần điền: kho thực + ô kệ + số lượng (nhiều ô kệ thì ngăn bằng ";"). */
      locs.length ? frameOfLoc(locs[0].loc) : frame,
      locs.length ? locs.map((item) => item.loc).join(';')
        : (frame === 'F7' ? 'F7-1-1' : `${frame === 'F10' ? 'GIF10' : 'GIF3'}-A1-1-1`),
      locs.length ? placedText(locs, 'qty') : round2(card.row.qty),
      '', '', '', '',
    ];
  });

  const data = XLSX.utils.aoa_to_sheet([STOCK_FILE_COLS, ...sample]);
  data['!cols'] = STOCK_FILE_WIDTHS;
  paintHeader(XLSX, data, STOCK_FILE_COLS.length);

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, guide, 'Huong dan');
  XLSX.utils.book_append_sheet(book, data, 'cap_nhat_ke');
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
      locs.length ? frameOfLoc(locs[0].loc) : '',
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
    pn_no: isStock ? docNo || '' : '',
    pn_id: isStock ? docId || '' : '',
    qty: cell.qty,
    unit: snap.unit || '',
    usd_pri: pri,
    usd_amt: Math.round(pri * Number(cell.qty || 0) * 100) / 100,
  };
};
