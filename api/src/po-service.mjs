import { sqlData } from './data-mode.mjs';
import { query } from './db.mjs';
import { demoStore } from './demo-store.mjs';
import { inspectOf, inspectStates } from './inspection.mjs';
import { noticeOf, noticesOfRows } from './po-lots.mjs';
import { sanitizeGroups } from './user-store.mjs';
import { GOODS_TYPE_SQL, PO_LIST_SQL } from './sql-text.mjs';

export const PO_COLUMNS = [
  'po_no', 'po_id', 'mat_no', 'mat_name', 'mat_type', 'mat_type_desc',
  'status_po', 'iqc_result', 'qc_pending', 'pending_rcv_qty', 'po_qty', 'temp_rcv_qty', 'temp_foc_qty', 'temp_rcv_date',
  'su_reply_date', 'late_date', 'pmc_date', 'po_date', 'gap_pmc_date',
  'total_fail_qty', 'r_total_fail_qty',
  // Các cột chỉ có khi nối SQL thật (file Excel cũ không có)
  'fail_foc_qty', 'r_fail_qty', 'r_fail_foc_qty', 'temp_rcv_usd',
  'po_unit_no', 'temp_rcv_unit_no',
];

const SORTABLE = new Map([
  ['po_no', 'po_no'],
  ['mat_no', 'mat_no'],
  ['status_po', 'status_po'],
  ['po_qty', 'po_qty'],
  ['temp_rcv_qty', 'temp_rcv_qty'],
  ['temp_rcv_date', 'temp_rcv_date'],
  ['su_reply_date', 'su_reply_date'],
  ['late_date', 'late_date'],
  ['pmc_date', 'pmc_date'],
  ['po_date', 'po_date'],
  ['gap_pmc_date', 'gap_pmc_date'],
  ['total_fail_qty', 'total_fail_qty'],
  ['r_total_fail_qty', 'r_total_fail_qty'],
  ['fail_foc_qty', 'fail_foc_qty'],
  ['r_fail_qty', 'r_fail_qty'],
  ['r_fail_foc_qty', 'r_fail_foc_qty'],
  ['temp_rcv_usd', 'temp_rcv_usd'],
]);

const NUMERIC = new Set([
  'po_id', 'iqc_result', 'qc_pending', 'pending_rcv_qty', 'po_qty', 'temp_rcv_qty', 'temp_foc_qty', 'late_date',
  'gap_pmc_date', 'total_fail_qty', 'r_total_fail_qty',
  'fail_foc_qty', 'r_fail_qty', 'r_fail_foc_qty', 'temp_rcv_usd',
]);

const DATES = new Set(['temp_rcv_date', 'su_reply_date', 'pmc_date', 'po_date']);

const toNumber = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const round2 = (value) => Math.round(value * 100) / 100;

const toIso = (value) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value).trim();
  if (!text || text === '-') return null;
  return text;
};

/** 00:00 của một ngày, bỏ hoàn toàn phần giờ (dữ liệu gốc có giờ 16:54 nên không được trừ trực tiếp). */
const startOfDay = (value) => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
};

/** Số ngày lệch theo lịch: later − earlier (dương = later sau earlier). */
const dayDiff = (later, earlier) => {
  const a = startOfDay(later);
  const b = startOfDay(earlier);
  if (!a || !b) return null;
  return Math.round((a.getTime() - b.getTime()) / 86_400_000);
};

const normalizeRow = (row) => {
  const result = {};
  for (const column of PO_COLUMNS) {
    const value = row[column];
    if (NUMERIC.has(column)) result[column] = toNumber(value);
    else if (DATES.has(column)) result[column] = toIso(value);
    else result[column] = value === null || value === undefined ? '' : String(value);
  }

  // Câu SQL thật đặt tên cột PMC là gap_pmc_day → nhận luôn để không mất số.
  if (row.gap_pmc_day !== undefined) result.gap_pmc_date = toNumber(row.gap_pmc_day);

  // GAP Days và PMC GAP Days: lấy nguyên giá trị từ file/DB (late_date, gap_pmc_date),
  // không tự tính lại — đúng số liệu nghiệp vụ bên bạn.

  // Ba cột tỉ lệ lỗi (r_total_fail_qty, r_fail_qty, r_fail_foc_qty) đã là % trong câu SQL,
  // hiển thị nguyên giá trị, không nhân lại.
  return result;
};

const matchType = (matType, groups) => {
  if (!groups.length) return true;
  const value = String(matType ?? '').toUpperCase();
  return groups.some((code) => value.startsWith(code.toUpperCase()));
};

const matchText = (row, needle) => {
  if (!needle) return true;
  const haystack = [
    row.po_no, row.mat_no, row.mat_name, row.mat_type, row.mat_type_desc,
  ].join(' ').toLowerCase();
  return haystack.includes(needle);
};

/** Lọc theo Loại NPL (mã hoặc tên loại), áp dụng trên toàn bảng. */
const matchItemType = (row, needle) => {
  if (!needle) return true;
  const haystack = [row.mat_type, row.mat_type_desc].join(' ').toLowerCase();
  return haystack.includes(needle);
};

/** Cửa sổ mặc định: từ 30 ngày TRƯỚC đến 30 ngày SAU hôm nay (tính cả hai đầu). */
export const WINDOW_DAYS = 30;

const windowRange = () => {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - WINDOW_DAYS);

  const end = new Date();
  end.setHours(0, 0, 0, 0);
  end.setDate(end.getDate() + WINDOW_DAYS + 1); // mốc loại trừ: đầu ngày kế tiếp

  return { start, end };
};

const matchWindow = (row, { start, end }) => {
  if (!row.po_date) return false;
  const time = new Date(row.po_date).getTime();
  return Number.isFinite(time) && time >= start.getTime() && time < end.getTime();
};

/** PO đang trễ = đã về mà về muộn (GAP > 0), hoặc chưa về mà đã quá ngày NCC trả lời. */
const isOverdue = (row) => {
  if (row.temp_rcv_date) return Number(row.late_date) > 0;
  if (!row.su_reply_date) return false;
  const promised = startOfDay(row.su_reply_date);
  const today = startOfDay(new Date());
  return Boolean(promised && today && promised < today);
};

/**
 * PO chưa về đủ số lượng: phải CÓ hàng tạm nhập nhưng chưa đủ so với số lượng đặt.
 * Hàng chưa về lần nào (tạm nhập = 0) không tính vào nhóm này.
 */
const isShortage = (row) => {
  const received = Number(row.temp_rcv_qty ?? 0);
  return received > 0 && received < Number(row.po_qty ?? 0);
};

/**
 * Số đã lên kệ của một dòng PO: cộng số lượng ở MỌI ô kệ thật (F3 / F7 / F10).
 * Dòng "chưa xếp kệ" (loc = L) không tính — đó là hàng còn nằm trong kho, chưa lên ô nào.
 */
const placedQtyOf = (placedKeys, key) => {
  const list = placedKeys && typeof placedKeys.get === 'function' ? placedKeys.get(key) : null;
  if (!Array.isArray(list) || !list.length) return 0;
  const sum = list.reduce((total, item) => (
    String(item?.loc ?? '').trim().toUpperCase() === 'L' ? total : total + (Number(item?.qty) || 0)
  ), 0);
  return Math.round(sum * 1000) / 1000;
};

/**
 * Dòng còn phải theo dõi tiếp ở "PO chưa về đủ".
 *
 * Hai điều kiện, chỉ cần một cái còn thiếu là còn nằm trong danh sách:
 * 1. Đã lên kệ nhưng chưa đủ số lượng đặt — còn hàng phải xếp tiếp.
 * 2. Số lượng tạm nhập (hàng nhà cung cấp thực giao, ERP ghi nhận) chưa đủ số đặt —
 *    kể cả khi đã bê lên kệ đủ, vì thực tế hàng vẫn chưa về đủ nên còn phải theo dõi.
 * Chưa lên kệ lần nào thì vẫn nằm ở "Danh sách PO" (lần đầu người dùng làm từ đó),
 * kể cả khi nhà cung cấp mới giao một phần.
 */
const needsMore = (row, placedQty) => {
  const ordered = Number(row.po_qty ?? 0);
  if (!(ordered > 0)) return false;
  if (!(placedQty > 0)) return false;
  const placedShort = placedQty < ordered - 0.0005;
  const arrivedShort = Number(row.temp_rcv_qty ?? 0) < ordered - 0.0005;
  return placedShort || arrivedShort;
};

const buildStats = (rows) => {
  const statusCounts = {};
  let totalQty = 0;
  let receivedQty = 0;
  let failQty = 0;
  let lateCount = 0;
  let iqcCount = 0;
  let notArrivedCount = 0;
  let pendingValueUsd = 0;

  for (const row of rows) {
    const status = row.status_po || 'Khác';
    statusCounts[status] = (statusCounts[status] ?? 0) + 1;
    totalQty += Number(row.po_qty ?? 0);
    receivedQty += Number(row.temp_rcv_qty ?? 0);
    failQty += Number(row.total_fail_qty ?? 0);
    if (isOverdue(row)) lateCount += 1;
    // Bản SQL 12/2026 gộp bước IQC còn một trạng thái duy nhất: 'Kiểm IQC'.
    if (status === 'Dang doi kiem IQC' || status === 'Kiểm IQC') {
      iqcCount += 1;
      pendingValueUsd += Number(row.temp_rcv_usd ?? 0);
    }
    if (!row.temp_rcv_date) notArrivedCount += 1;
  }

  return {
    totalRows: rows.length,
    totalQty: round2(totalQty),
    receivedQty: round2(receivedQty),
    failQty: round2(failQty),
    lateCount,
    iqcCount,
    notArrivedCount,
    pendingValueUsd: round2(pendingValueUsd),
    statusCounts,
  };
};

/** Tìm nhóm mã NPL trong bas_goods_type. */
export const searchGoodsTypes = async ({ q = '', limit = 20 } = {}) => {
  const keyword = String(q).trim().slice(0, 60);
  const max = Math.min(Math.max(Number(limit) || 20, 1), 60);

  if (sqlData()) {
    const rows = await query(GOODS_TYPE_SQL, {
      q: keyword,
      limit: max,
    });
    return rows.map((row) => ({
      code: String(row.code ?? ''),
      name: String(row.name ?? ''),
      poCount: null,
    }));
  }

  const items = demoStore.allGoodsTypes();
  const upper = keyword.toUpperCase();
  const matched = items.filter((item) => {
    if (!upper) return true;
    return (
      item.code.toUpperCase().includes(upper)
      || String(item.name ?? '').toUpperCase().includes(upper)
    );
  });

  const ranked = matched
    .map((item) => ({
      ...item,
      poCount: demoStore.countByPrefix(item.code),
      exact: item.code.toUpperCase() === upper ? 0 : 1,
      startsWith: item.code.toUpperCase().startsWith(upper) ? 0 : 1,
    }))
    .filter((item) => item.poCount > 0)
    .sort((a, b) => {
      // Không nhập gì: gợi ý nhóm mã đang có nhiều PO nhất (dễ chọn nhất).
      if (!upper && a.poCount !== b.poCount) return b.poCount - a.poCount;
      return (
        a.exact - b.exact
        || a.startsWith - b.startsWith
        || a.level - b.level
        || a.code.length - b.code.length
        || a.code.localeCompare(b.code)
      );
    })
    .slice(0, max);

  return ranked.map(({ code, name, level, poCount }) => ({ code, name, level, poCount }));
};

/** Lọc theo ngày NCC trả lời (su_reply_date) so với hôm nay.
 *  Số ngày = ngày NCC trả lời − hôm nay: âm = đã trễ, 0 = hôm nay, dương = sắp tới.
 *  today = đúng hôm nay, tomorrow = ngày mai, late1w/2w = đã trễ 1–7 / 8–14 ngày,
 *  soon1w/2w = còn 2–7 / 8–14 ngày nữa tới ngày NCC trả lời. */
export const NCC_RANGES = {
  today: [0, 0],
  tomorrow: [1, 1],
  late1w: [-7, -1],
  soon1w: [2, 7],
  late2w: [-14, -8],
  soon2w: [8, 14],
};

/** Số ngày từ hôm nay tới ngày NCC trả lời (bỏ phần giờ để không lệch 1 ngày). */
const daysToPromise = (value) => {
  const promised = startOfDay(value);
  if (!promised) return null;
  return dayDiff(promised, startOfDay(new Date()));
};

const matchNcc = (row, ncc) => {
  const range = NCC_RANGES[ncc];
  if (!range) return true;
  const days = daysToPromise(row.su_reply_date);
  if (days === null) return false;
  return days >= range[0] && days <= range[1];
};

/** Dựng mệnh đề WHERE dùng chung cho danh sách và file xuất Excel. */const buildSqlFilters = ({ groups, typeWord, keyword, allDates, window, ncc, params }) => {
  const clauses = [];

  if (!allDates) {
    params.windowStart = window.start;
    params.windowEnd = window.end;
    clauses.push('b.po_date >= @windowStart AND b.po_date < @windowEnd');
  }

  if (groups.length) {
    const parts = groups.map((code, index) => {
      params[`type${index}`] = code;
      return `b.mat_type LIKE @type${index} + N'%'`;
    });
    clauses.push(`(${parts.join(' OR ')})`);
  }

  if (typeWord) {
    params.itemType = `%${typeWord}%`;
    clauses.push('(b.mat_type LIKE @itemType OR b.mat_type_desc LIKE @itemType)');
  }

  if (keyword) {
    params.q = `%${keyword}%`;
    clauses.push(
      '(b.po_no LIKE @q OR b.mat_no LIKE @q OR b.mat_name LIKE @q OR b.mat_type LIKE @q OR b.mat_type_desc LIKE @q)',
    );
  }

  if (ncc && NCC_RANGES[ncc]) {
    params.nccMin = NCC_RANGES[ncc][0];
    params.nccMax = NCC_RANGES[ncc][1];
    clauses.push(
      'DATEDIFF(day, CAST(GETDATE() AS date), b.su_reply_date) BETWEEN @nccMin AND @nccMax',
    );
  }

  return clauses;
};

/**
 * Nhớ tạm kết quả SQL theo bộ lọc (không theo trang, không theo cách sắp xếp).
 * Lần đầu phải chạy câu SQL đầy đủ (~1 giây cho ~6.6k dòng); các lần sau chỉ cắt
 * trang trong bộ nhớ nên bấm chuyển trang gần như tức thì, không gọi lại database.
 */
const LIST_CACHE_TTL = 60_000;
const LIST_CACHE_MAX = 4;
const listCache = new Map();

const cacheLookup = (key) => {
  const entry = listCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > LIST_CACHE_TTL) {
    listCache.delete(key);
    return null;
  }
  return entry;
};

const cacheStore = (key, entry) => {
  listCache.set(key, entry);
  while (listCache.size > LIST_CACHE_MAX) {
    const [oldestKey] = [...listCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    listCache.delete(oldestKey);
  }
};

/** Đổi nguồn dữ liệu (thật ⇄ mẫu) thì xoá dòng đã nhớ, tránh trộn hai nguồn với nhau. */
export const clearListCache = () => listCache.clear();

/** So chữ theo kiểu Việt + số: "A2" đứng trước "A20". Tạo một lần vì localeCompare
 *  có tùy chọn rất chậm (6.6k dòng sẽ mất gần 1 giây nếu tạo mới mỗi lần so sánh). */
const collator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });

/** Giữ thứ tự giống bảng: ô trống xuống cuối, số so theo số, chữ so theo chữ. */
const compareRows = (column, direction) => (a, b) => {
  const left = a[column];
  const right = b[column];
  const leftEmpty = left === null || left === undefined || left === '';
  const rightEmpty = right === null || right === undefined || right === '';
  if (leftEmpty || rightEmpty) {
    if (leftEmpty && rightEmpty) return 0;
    return leftEmpty ? 1 : -1;
  }
  if (typeof left === 'number' && typeof right === 'number') return (left - right) * direction;
  return collator.compare(String(left), String(right)) * direction;
};

/* ------------------------------- Kệ PO ------------------------------- */

const parseShelfKey = (key) => {
  const [poNo = '', poId = '', matNo = ''] = String(key ?? '').split('|');
  return { poNo, poId, matNo };
};

/** Khoá PO đúng như bảng wh_placements dùng: po_no|po_id|mat_no. */
const keyOfRow = (row) =>
  `${String(row?.po_no ?? '').trim()}|${String(row?.po_id ?? '').trim()}|${String(row?.mat_no ?? '').trim()}`;

/**
 * Gắn trạng thái kiểm hàng (đơn tạm nhập T8) cho một trang dòng PO:
 * `inspect_state` = 'none' | 'waiting' | 'done', kèm `inspect_at` (ngày kiểm gần nhất).
 */
export const withInspect = async (rows) => {
  if (!Array.isArray(rows) || !rows.length) return rows;
  if (!sqlData()) return rows.map((row) => ({ ...row, inspect_state: null, inspect_at: null }));
  const states = await inspectStates(rows);
  if (!states) return rows.map((row) => ({ ...row, inspect_state: null, inspect_at: null }));
  return rows.map((row) => {
    const hit = inspectOf(states, row);
    return { ...row, inspect_state: hit.state, inspect_at: hit.at ?? null };
  });
};

/**
 * Gắn số đơn tạm nhập và số lô cho các dòng ĐANG hiện trên trang.
 * Chỉ tra cho đúng trang đó (một câu truy vấn gộp), không tra cho cả danh sách.
 */
export const withNotice = async (rows) => {
  if (!Array.isArray(rows) || !rows.length) return rows;
  const blank = { temp_nos: [], made_lots: [] };
  if (!sqlData()) return rows.map((row) => ({ ...row, ...blank }));
  const map = await noticesOfRows(rows);
  return rows.map((row) => {
    const hit = noticeOf(map, row);
    return { ...row, temp_nos: hit.temps, made_lots: hit.lots };
  });
};

// Số truy vấn chi tiết chạy song song khi mở kệ (kệ thường vài chục PO).
const SHELF_PARALLEL = 6;

/**
 * Lấy dữ liệu các PO trên kệ. Ưu tiên số liệu mới nhất; PO đã ra khỏi cửa sổ 30 ngày
 * (câu SQL không trả về nữa) thì dùng bản lưu lúc lên kệ để vẫn nhìn thấy trên kệ.
 */
export const getShelfRows = async (shelf = []) => {
  const rows = [];
  for (let index = 0; index < shelf.length; index += SHELF_PARALLEL) {
    const chunk = shelf.slice(index, index + SHELF_PARALLEL);
    const part = await Promise.all(chunk.map(async (entry) => {
      const { poNo, poId, matNo } = parseShelfKey(entry?.key);
      let fresh = null;
      try {
        fresh = await getPoDetail({ poNo, matNo, poId });
      } catch {
        fresh = null;
      }
      const base = fresh ?? (entry?.row ? normalizeRow(entry.row) : null);
      if (!base) return null;
      return {
        ...base,
        shelf_key: entry.key,
        shelf_at: entry.at ?? null,
        shelf_stale: !fresh,
      };
    }));
    rows.push(...part.filter(Boolean));
  }
  return rows;
};

/** Danh sách PO.
 *  - `type`: lọc theo Loại NPL, tìm trên toàn bộ dữ liệu (không giới hạn 30 ngày).
 *  - `q`: tìm PO / mã hàng / Item Type / nhóm mã, chỉ trong cửa sổ ±30 ngày.
 *  Không truyền gì: ±30 ngày, giới hạn trong các nhóm mã của tài khoản. */
export const getPoList = async ({
  userGroups = [],
  q = '',
  type = '',
  ncc = '',
  page = 1,
  pageSize = 50,
  sortBy = 'mat_no',
  sortDir = 'asc',
  shelf = false,
  userShelf = [],
  /* Khoá các PO đã nằm trên kệ kho — không hiện lại trong danh sách PO nữa. */
  placedKeys = null,
  /* Chỉ lấy PO chưa về đủ số lượng (tạm nhập < số lượng đặt). */
  shortage = false,
} = {}) => {
  const groups = sanitizeGroups(userGroups);
  const keyword = String(q ?? '').trim().slice(0, 60);
  const typeWord = String(type ?? '').trim().slice(0, 60);
  const nccKey = NCC_RANGES[ncc] ? String(ncc) : '';
  const size = Math.min(Math.max(Number(pageSize) || 50, 1), 200);
  const currentPage = Math.max(Number(page) || 1, 1);
  const sortColumn = SORTABLE.get(sortBy) ?? 'po_no';
  const sortDirection = String(sortDir).toLowerCase() === 'asc' ? 'ASC' : 'DESC';

  /**
   * Gắn ô kệ đang chứa dòng PO. Dòng đã lên kệ mà còn nợ hàng vẫn nằm trong danh sách,
   * nên phải hiện nhãn "Kệ B1-1-2" để nhìn là biết hàng đã lên kệ rồi.
   */
  const withPlace = (row) => {
    const at = placedKeys && typeof placedKeys.get === 'function' ? placedKeys.get(keyOfRow(row)) : null;
    const placedQty = placedQtyOf(placedKeys, keyOfRow(row));
    if (!at || !at.length) return { ...row, placed_qty: placedQty };
    return {
      ...row,
      shelf_loc: at[0].loc || '',
      shelf_on: at[0].on || '',
      placed_qty: placedQty,
      shelf_slots: at.map((slot) => ({ loc: slot.loc || '', qty: Number(slot.qty) || 0 })),
    };
  };

  /* Còn phải lên kệ tiếp hay không — dùng chung cho danh sách và tab "chưa về đủ". */
  const pendingRow = (row) => (placedKeys
    ? needsMore(row, placedQtyOf(placedKeys, keyOfRow(row)))
    : isShortage(row));

  // Đang mở "Kệ PO": chỉ lấy các PO người dùng đã chọn, không phụ thuộc cửa sổ 30 ngày.
  if (shelf) {
    const shelfRows = await getShelfRows(userShelf);
    const needle = keyword.toLowerCase();
    const typeNeedle = typeWord.toLowerCase();
    const filtered = shelfRows.filter(
      (row) => matchItemType(row, typeNeedle) && matchText(row, needle) && matchNcc(row, nccKey)
        && (!shortage || isShortage(row)),
    );
    const direction = sortDirection === 'ASC' ? 1 : -1;
    const ordered = [...filtered].sort((a, b) => {
      const result = compareRows(sortColumn, direction)(a, b);
      if (result !== 0) return result;
      return collator.compare(String(b.po_no ?? ''), String(a.po_no ?? ''));
    });
    const offset = (currentPage - 1) * size;

    return {
      mode: sqlData() ? 'sql' : 'demo',
      rows: await withNotice(await withInspect(ordered.slice(offset, offset + size))),
      page: currentPage,
      pageSize: size,
      total: filtered.length,
      scope: 'shelf',
      shelf: true,
      ncc: nccKey,
      groups,
      windowDays: WINDOW_DAYS,
      windowFrom: null,
      windowTo: null,
      stats: buildStats(filtered),
    };
  }
  // Lọc Loại NPL (không kèm tìm kiếm) thì xét toàn bộ dữ liệu; còn lại chỉ cửa sổ ±30 ngày.
  // Khi nối SQL thật: cửa sổ 30 ngày đã nằm sẵn trong câu SQL (tính theo ngày NCC trả lời),
  // nên không thêm điều kiện ngày lần nữa — thêm vào sẽ bị giao hai cửa sổ, mất dữ liệu.
  const typeOnly = Boolean(typeWord) && !keyword;
  const allDates = sqlData() ? true : typeOnly;
  const scope = sqlData() ? 'window' : (typeOnly ? 'all' : 'window');
  const window = windowRange();

  if (sqlData()) {
    const baseSql = PO_LIST_SQL.replace(/;\s*$/, '');
    const cacheKey = JSON.stringify([groups, keyword, typeWord, nccKey]);

    let entry = cacheLookup(cacheKey);
    if (!entry) {
      const params = {};
      const clauses = buildSqlFilters({ groups, typeWord, keyword, allDates, window, ncc: nccKey, params });
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

      // Một lần lấy TOÀN BỘ dòng khớp bộ lọc rồi nhớ lại; số liệu thống kê tính từ
      // chính các dòng đó nên luôn khớp với bảng và không phải chạy câu SQL thứ hai.
      const allRows = await query(`SELECT b.* FROM (${baseSql}) b ${where}`, params);

      entry = { at: Date.now(), rows: allRows.map(normalizeRow) };
      cacheStore(cacheKey, entry);
    }

    /* Danh sách PO chỉ giữ đơn CHƯA lên kệ và không còn thiếu hàng; đơn đã về một phần
       (hoặc đã lên kệ một phần) chuyển hết sang tab "PO chưa về đủ" để xếp tiếp. */
    /* Tính CẢ HAI nhóm trong một lượt: nhóm đang xem và số dòng của tab "PO chưa về đủ".
       Nút chuyển tab cần con số đó, mà dữ liệu đã nằm sẵn trong bộ nhớ nên không tốn
       thêm câu SQL nào; nếu để giao diện tự hỏi lần hai thì mỗi lần mở danh sách là 2 lượt. */
    const isDefaultRow = (row) => {
      const placedQty = placedQtyOf(placedKeys, keyOfRow(row));
      return placedQty <= 0 && !needsMore(row, placedQty);
    };
    const isPendingRow = (row) => needsMore(row, placedQtyOf(placedKeys, keyOfRow(row)));
    const defaultRows = placedKeys
      ? entry.rows.filter(isDefaultRow)
      : entry.rows.filter((row) => !isShortage(row));
    const shortRows = placedKeys
      ? entry.rows.filter(isPendingRow)
      : entry.rows.filter((row) => isShortage(row));
    const shown = shortage ? shortRows : defaultRows;
    const listTotal = defaultRows.length;
    const shortageTotal = shortRows.length;

    const direction = sortDirection === 'ASC' ? 1 : -1;
    const ordered = [...shown].sort((a, b) => {
      const result = compareRows(sortColumn, direction)(a, b);
      if (result !== 0) return result;
      // Cùng giá trị thì PO số lớn lên trước, giống ORDER BY ... , b.po_no DESC của SQL.
      return collator.compare(String(b.po_no ?? ''), String(a.po_no ?? ''));
    });

    const offset = (currentPage - 1) * size;
    const pageRows = await withNotice(await withInspect(ordered.slice(offset, offset + size).map(withPlace)));

    const stats = buildStats(shown);

    return {
      mode: 'sql',
      rows: pageRows,
      page: currentPage,
      pageSize: size,
      total: stats.totalRows,
      shortageTotal,
      listTotal,
      scope,
      ncc: nccKey,
      groups,
      windowDays: WINDOW_DAYS,
      windowFrom: window.start.toISOString(),
      windowTo: window.end.toISOString(),
      stats,
    };
  }

  const needle = keyword.toLowerCase();
  const typeNeedle = typeWord.toLowerCase();
  const matched = demoStore.allRows()
    .filter(
      (row) => matchType(row.mat_type, groups)
        && matchItemType(row, typeNeedle)
        && matchText(row, needle)
        && matchNcc(row, nccKey)
        && (allDates || matchWindow(row, window)),
    )
    .map(normalizeRow);
  /* Cùng quy ước với nhánh SQL: tách hai nhóm rồi mới lấy nhóm đang xem. */
  const isDemoDefault = (row) => !placedKeys
    ? !isShortage(row)
    : placedQtyOf(placedKeys, keyOfRow(row)) <= 0 && !pendingRow(row);
  const isDemoPending = (row) => (placedKeys ? pendingRow(row) : isShortage(row));
  const defaultRows = matched.filter(isDemoDefault);
  const shortRows = matched.filter(isDemoPending);
  const filtered = shortage ? shortRows : defaultRows;
  const listTotal = defaultRows.length;
  const shortageTotal = shortRows.length;

  const direction = sortDirection === 'ASC' ? 1 : -1;
  const sorted = [...filtered].sort((a, b) => {
    const left = a[sortColumn];
    const right = b[sortColumn];
    if (left === null || left === undefined) return 1;
    if (right === null || right === undefined) return -1;
    if (typeof left === 'number' && typeof right === 'number') {
      return (left - right) * direction;
    }
    return String(left).localeCompare(String(right)) * direction;
  });

  const start = (currentPage - 1) * size;
  const pageRows = sorted.slice(start, start + size).map(withPlace);

  return {
    mode: 'demo',
    rows: pageRows,
    page: currentPage,
    pageSize: size,
    total: filtered.length,
    shortageTotal,
    listTotal,
    scope,
    ncc: nccKey,
    groups,
    windowDays: WINDOW_DAYS,
    windowFrom: window.start.toISOString(),
    windowTo: window.end.toISOString(),
    stats: buildStats(filtered),
  };
};

/** Lấy TOÀN BỘ dòng khớp bộ lọc hiện tại (không phân trang) để xuất Excel. */
export const getPoRowsForExport = async ({
  userGroups = [],
  q = '',
  type = '',
  ncc = '',
  shelf = false,
  userShelf = [],
  shortage = false,
  placedKeys = null,
} = {}) => {
  const groups = sanitizeGroups(userGroups);
  const keyword = String(q ?? '').trim().slice(0, 60);
  const typeWord = String(type ?? '').trim().slice(0, 60);
  const nccKey = NCC_RANGES[ncc] ? String(ncc) : '';

  if (shelf) {
    const needle = keyword.toLowerCase();
    const typeNeedle = typeWord.toLowerCase();
    return (await getShelfRows(userShelf))
      .filter((row) => matchItemType(row, typeNeedle) && matchText(row, needle) && matchNcc(row, nccKey)
        && (!shortage || isShortage(row)))
      .sort((a, b) => String(a.mat_no).localeCompare(String(b.mat_no))
        || String(b.po_no).localeCompare(String(a.po_no))
        || Number(a.po_id ?? 0) - Number(b.po_id ?? 0));
  }

  const allDates = sqlData() ? true : Boolean(typeWord) && !keyword;
  const window = windowRange();

  if (sqlData()) {
    const baseSql = PO_LIST_SQL.replace(/;\s*$/, '');
    const params = {};
    const clauses = buildSqlFilters({ groups, typeWord, keyword, allDates, window, ncc: nccKey, params });
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await query(
      `SELECT b.* FROM (${baseSql}) b ${where} ORDER BY b.mat_no ASC, b.po_no DESC, b.po_id ASC`,
      params,
    );
    const normalized = rows.map(normalizeRow).map((row) => ({
      ...row,
      placed_qty: placedQtyOf(placedKeys, keyOfRow(row)),
    }));
    if (!placedKeys) return shortage ? normalized.filter(isShortage) : normalized;
    return normalized.filter((row) => (shortage
      ? needsMore(row, row.placed_qty)
      : row.placed_qty <= 0 && !needsMore(row, row.placed_qty)));
  }

  const needle = keyword.toLowerCase();
  const typeNeedle = typeWord.toLowerCase();
  return demoStore.allRows()
    .filter(
      (row) => matchType(row.mat_type, groups)
        && matchItemType(row, typeNeedle)
        && matchText(row, needle)
        && matchNcc(row, nccKey)
        && (allDates || matchWindow(row, window)),
    )
    .map(normalizeRow)
    .filter((row) => !shortage || isShortage(row))
    .sort((a, b) => String(a.mat_no).localeCompare(String(b.mat_no))
      || String(b.po_no).localeCompare(String(a.po_no))
      || Number(a.po_id ?? 0) - Number(b.po_id ?? 0));
};

/** Gắn số đã lên kệ + ô kệ cho MỘT dòng (dùng cho chi tiết PO). */
export const attachPlacedQty = (row, placedKeys) => {
  if (!row) return row;
  const key = keyOfRow(row);
  const list = placedKeys && typeof placedKeys.get === 'function' ? (placedKeys.get(key) ?? []) : [];
  return {
    ...row,
    placed_qty: placedQtyOf(placedKeys, key),
    shelf_loc: list[0]?.loc || '',
    shelf_on: list[0]?.on || '',
    shelf_slots: list.map((slot) => ({ loc: slot.loc || '', qty: Number(slot.qty) || 0 })),
  };
};

/** Chi tiết 1 dòng PO. */
export const getPoDetail = async ({ poNo, matNo, poId }) => {
  if (sqlData()) {
    const baseSql = PO_LIST_SQL.replace(/;\s*$/, '');
    const rows = await query(
      `SELECT TOP 1 b.* FROM (${baseSql}) b
       WHERE b.po_no = @poNo AND b.mat_no = @matNo AND b.po_id = @poId`,
      { poNo, matNo, poId: toNumber(poId) },
    );
    return rows.length ? normalizeRow(rows[0]) : null;
  }

  const row = demoStore.allRows().find(
    (item) => item.po_no === poNo
      && item.mat_no === matNo
      && Number(item.po_id) === Number(poId),
  );
  return row ? normalizeRow(row) : null;
};


