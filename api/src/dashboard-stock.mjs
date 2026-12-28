import { biQuery } from './db.mjs';
import { STOCK_ALL_LOTS_SQL, STOCK_DETAIL_SQL } from './sql-text.mjs';
import { readCache, writeCache } from './cache-disk.mjs';

/**
 * Bảng "Chi tiết tồn kho" + biểu đồ "Giá trị tồn kho theo năm" lấy thẳng từ ERP (bi_stock).
 *
 * Vì sao nạp một lần rồi giữ trong bộ nhớ:
 * - Chỉ một câu SQL cho cả hai khối, nên bấm một vòng tròn M1–M6 là lọc ngay trên dữ liệu
 *   đã có, không hỏi lại SQL Server; số trên biểu đồ và tổng của bảng chi tiết luôn khớp.
 * - Bản cũ quá 10 phút thì trả ngay bản đang có và cập nhật ngầm phía sau.
 * - Máy chủ vừa chạy thì nạp trước (xem warmStock) để lần mở dashboard đầu tiên có số sẵn.
 * - Truy vấn lỗi (thiếu quyền, sai tên bảng...) thì nhớ 1 phút mới thử lại, tránh mỗi lần
 *   mở dashboard lại ném thêm một câu SQL hỏng xuống ERP.
 */
const TTL = 10 * 60 * 1000;
const FAIL_TTL = 60 * 1000;
const DISK_KEY = 'dashboard-stock';

let cache = { at: 0, rows: null, chart: null, totals: null, months: [], running: null, failAt: 0, error: null };

/* Máy chủ chạy lại: dùng ngay bản đã lưu lần trước, khỏi chờ ERP 10–20 giây. */
{
  const saved = readCache(DISK_KEY);
  if (saved?.payload?.rows?.length) {
    cache = {
      ...cache,
      at: saved.at,
      rows: saved.payload.rows,
      chart: saved.payload.chart ?? null,
      totals: saved.payload.totals ?? null,
      months: saved.payload.months ?? [],
    };
  }
}

const pad = (value) => String(value).padStart(2, '0');

/* Cột ngày của SQL Server trả về Date theo UTC — đọc bằng getUTC* để ra đúng ngày. */
const toDay = (value) => {
  if (!value) return '';
  if (typeof value === 'string') return value.slice(0, 10);
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return '';
  return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
};

const toNumber = (value) => {
  if (value === null || value === undefined || value === '') return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const normalize = (row) => ({
  /* bi_stock có cột cust_style → bảng chi tiết hiện được cột Style như câu SQL gốc. */
  style: String(row.style ?? ''),
  matLot: String(row.mat_lot ?? ''),
  matType: String(row.mat_type ?? ''),
  matNo: String(row.mat_no ?? ''),
  matName: String(row.mat_name ?? ''),
  /* po_wh_date = ngày nhập kho chính thức sớm nhất (phiếu nhận mua); lô chưa có phiếu nhận
     thì lấy ngày nhập kho trong sổ tồn, kèm cờ noPin để giao diện nói rõ. */
  poWhDate: toDay(row.po_wh_date),
  noPin: Number(row.no_pin) === 1,
  /* Kho đang giữ hàng: 101 (kho chính), 122 (đã nhận, chưa chuyển sang 101) hoặc
     154 (hàng IQC FAIL đang giữ chờ xử lý). */
  wh: String(row.st_no ?? ''),
  /* Lô không có phiếu nhận thì không có số ngày tồn — để trống thay vì hiện 0. */
  days: row.stock_days === null || row.stock_days === undefined
    ? null
    : Math.trunc(toNumber(row.stock_days)),
  /* Tuổi lô = số ngày kể từ ngày tạo lô (made_lot_date), khác "số ngày tồn" tính từ ngày nhập kho. */
  lotAge: row.lot_age_days === null || row.lot_age_days === undefined
    ? null
    : Math.trunc(toNumber(row.lot_age_days)),
  /* Ngày tạo lô (Lot Date) — hiện trong chú thích của cột tuổi lô. */
  lotDate: toDay(row.lot_date),
  /* "Lý do tồn": kho 101/122 do bộ phận kho ghi ở bi_stock_reason, kho 154 là giải pháp
     xử lý lô lỗi trên phiếu thông báo mua hàng; chưa đọc được thì để trống. */
  reason: String(row.reason_dl ?? '').replace(/\s+/g, ' ').trim(),
  unit: String(row.unit_no ?? ''),
  /* Cờ "nằm kho hơn 30 ngày" do SQL tính sẵn (chỉ có ở bảng KPI detail). */
  aged: Number(row.is_aged) === 1,
  qty: toNumber(row.stock_qty),
  usd: toNumber(row.stock_usd),
  group: String(row.mat_group ?? String(row.mat_no ?? '').slice(0, 2)).toUpperCase(),
  year: Number(row.wh_year) || 0,
});

/* Dòng nằm lâu nhất lên trước, đúng thứ tự câu SQL gốc: Stock Days giảm dần → mã hàng → số lô.
   Lô chưa rõ ngày (days = null) xuống cuối. */
const byOldest = (a, b) => {
  const left = a.days ?? -1;
  const right = b.days ?? -1;
  if (left !== right) return right - left;
  if (a.matNo !== b.matNo) return a.matNo < b.matNo ? -1 : 1;
  return a.matLot < b.matLot ? -1 : a.matLot > b.matLot ? 1 : 0;
};

/** Nhóm mã hiện trên biểu đồ "Giá trị tồn kho theo năm" — chỉ M1–M6 như báo cáo gốc. */
const CHART_GROUP_KEYS = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6'];

/**
 * Biểu đồ: mỗi nhóm mã (M1–M6) × mỗi năm một con số USD — đúng câu "tồn theo năm" của khách:
 * mốc là năm nhập kho chính thức, chỉ giữ 4 năm gần nhất (năm nay và 3 năm trước).
 * Mã ngoài M1–M6 (J, RI…) không vẽ lên biểu đồ; bảng "Chi tiết tồn kho" bên dưới vẫn có đủ.
 */
const chartFromRows = (rows) => {
  const minYear = new Date().getFullYear() - 3;
  const byKey = new Map();
  rows.forEach((row) => {
    if (!row.group || !row.year || row.year < minYear) return;
    if (!CHART_GROUP_KEYS.includes(row.group)) return;
    const key = `${row.group}|${row.year}`;
    byKey.set(key, (byKey.get(key) ?? 0) + row.usd);
  });
  return [...byKey.entries()]
    .map(([key, usd]) => {
      const [group, year] = key.split('|');
      return { group, year: Number(year), usd: Math.round(usd * 100) / 100 };
    })
    .sort((a, b) => (a.group === b.group ? b.year - a.year : a.group < b.group ? -1 : 1));
};

/**
 * Tồn kho theo tháng của từng nhóm mã, TÁCH RIÊNG TỪNG NĂM (rê chuột lên vòng tròn M1–M6).
 *
 * Trước đây chỉ trả 12 tháng của năm nay nên khung nổi không biết mình đang nói tới năm nào.
 * Nay trả đủ mọi năm đang có hàng (2023–2026), mỗi dòng kèm `year`, để giao diện hiện
 * đúng 12 tháng của lát năm đang trỏ và ghi rõ năm đó.
 */
const monthsFromRows = (rows) => {
  const byKey = new Map();
  rows.forEach((row) => {
    if (!row.group || !row.year) return;
    /* Khung tháng chỉ phục vụ các vòng tròn M1–M6 nên bỏ mã khác cho nhẹ dữ liệu. */
    if (!CHART_GROUP_KEYS.includes(row.group)) return;
    const month = Number(String(row.poWhDate ?? '').slice(5, 7));
    if (!month || month < 1 || month > 12) return;
    const key = `${row.group}|${row.year}|${month}`;
    byKey.set(key, (byKey.get(key) ?? 0) + row.usd);
  });
  return [...byKey.entries()]
    .map(([key, usd]) => {
      const [group, year, month] = key.split('|');
      return { group, year: Number(year), month: Number(month), usd: Math.round(usd * 100) / 100 };
    })
    .sort((a, b) => (a.group === b.group
      ? (a.year === b.year ? a.month - b.month : a.year - b.year)
      : a.group < b.group ? -1 : 1));
};

/** Dòng chân bảng chi tiết tồn kho: số lô, tổng số lượng, số ngày tồn trung bình / lớn nhất. */
const totalsFromRows = (rows) => {
  let qtySum = 0;
  let usdSum = 0;
  let daySum = 0;
  let dayCount = 0;
  let dayMax = 0;
  rows.forEach((row) => {
    qtySum += row.qty;
    usdSum += row.usd;
    if (row.days === null) return;
    daySum += row.days;
    dayCount += 1;
    if (row.days > dayMax) dayMax = row.days;
  });
  return {
    lots: rows.length,
    qty: qtySum,
    usd: Math.round(usdSum * 100) / 100,
    daysAvg: dayCount ? Math.round((daySum / dayCount) * 10) / 10 : 0,
    daysMax: dayMax,
  };
};

const fetchRows = async () => {
  /* bi_stock nằm trên máy chủ SQL thứ hai (BI_DB_*), không phải máy chủ ERP. */
  const raw = await biQuery(STOCK_DETAIL_SQL);
  // SQL không có ORDER BY (sắp xếp trên ERP tốn thêm thời gian); sắp tại đây.
  return raw.map(normalize).sort(byOldest);
};

/** Nạp mới (hoặc nạp lại). Gọi trùng thì dùng chung một lượt. */
export const refreshStock = () => {
  if (cache.running) return cache.running;
  if (cache.failAt && Date.now() - cache.failAt < FAIL_TTL) {
    return Promise.reject(cache.error ?? new Error('stock query failed'));
  }
  cache.running = fetchRows()
    .then((rows) => {
      const chart = chartFromRows(rows);
      const totals = totalsFromRows(rows);
      const months = monthsFromRows(rows);
      cache = {
        at: Date.now(),
        rows,
        chart,
        totals,
        months,
        running: null,
        failAt: 0,
        error: null,
      };
      writeCache(DISK_KEY, { rows, chart, totals, months });
      return rows;
    })
    .catch((error) => {
      cache = { ...cache, running: null, failAt: Date.now(), error };
      throw error;
    });
  return cache.running;
};

const ensureCache = async () => {
  if (cache.rows) {
    if (Date.now() - cache.at > TTL) refreshStock().catch(() => {});
    return cache;
  }
  await refreshStock();
  return cache;
};

/* Không để trang dashboard treo khi máy chủ tồn kho chậm hoặc đang mất mạng:
   quá thời gian chờ thì trả số cũ, còn lượt nạp phía sau vẫn chạy tiếp và tự vào bộ nhớ. */
const waitFor = (promise, timeoutMs) => {
  if (!timeoutMs) return promise;
  let timer = null;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Hết thời gian chờ máy chủ tồn kho')), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise.finally(() => clearTimeout(timer)), limit]);
};

/** Dòng chi tiết tồn kho đang có; tự nạp nếu chưa có. */
export const getStockRows = async ({ timeoutMs } = {}) => (await waitFor(ensureCache(), timeoutMs)).rows;

/** Số cho dashboard: danh sách dòng, biểu đồ theo năm, tổng quan theo tháng, dòng chân bảng.
 *  Câu SQL tồn kho chạy ~10 giây (hỏi ngày phiếu nhận của hơn 5.000 mã qua linked server),
 *  nên chờ tối đa 30 giây: trước đây chờ 6 giây rồi lặng lẽ rơi về số mẫu trong file Excel
 *  — bảng chi tiết vì thế hiện dữ liệu cũ và cột tiền toàn 0. */
export const getStockSummary = async ({ timeoutMs = 30000 } = {}) => {
  const { rows, chart, totals, months } = await waitFor(ensureCache(), timeoutMs);
  return { rows, chart, totals, months };
};

/** Chỉ biểu đồ theo năm. */
export const getStockByYear = async ({ timeoutMs } = {}) => (await waitFor(ensureCache(), timeoutMs)).chart;

/** Nạp trước sau khi máy chủ chạy để lần mở dashboard đầu tiên không phải chờ. */
export const warmStock = () => refreshStock().catch(() => {});

/** Toàn bộ lô tồn kho 101 và 122 (mọi nhóm hàng, 4 năm gần nhất) — dùng cho bảng chi tiết của
 *  2 thẻ "tổng giá trị tồn kho" và "tồn hơn 1 tháng" để tổng bảng khớp số trên thẻ.
 *  Bảng "Chi tiết tồn kho" của dashboard dùng getStockSummary ở trên; bảng đó nay cũng gồm
 *  mọi nhóm hàng của kho 101 + 122 + 154 (không còn lọc riêng M1–M6). */
let allCache = { at: 0, rows: null, running: null, failAt: 0, error: null };

export const getAllStockRows = async ({ timeoutMs = 8000 } = {}) => {
  if (allCache.rows) {
    if (Date.now() - allCache.at > TTL) getAllStockRows.refresh().catch(() => {});
    return allCache.rows;
  }
  return getAllStockRows.refresh({ timeoutMs });
};

getAllStockRows.refresh = ({ timeoutMs } = {}) => {
  if (allCache.running) return allCache.running;
  if (allCache.failAt && Date.now() - allCache.failAt < FAIL_TTL) {
    return Promise.reject(allCache.error ?? new Error('stock query failed'));
  }
  const run = biQuery(STOCK_ALL_LOTS_SQL)
    .then((raw) => {
      const rows = raw.map(normalize).sort(byOldest);
      allCache = { at: Date.now(), rows, running: null, failAt: 0, error: null };
      return rows;
    })
    .catch((error) => {
      allCache = { ...allCache, running: null, failAt: Date.now(), error };
      throw error;
    });
  allCache = { ...allCache, running: run };
  return timeoutMs ? waitFor(run, timeoutMs) : run;
};
