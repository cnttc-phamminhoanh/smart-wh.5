import { query } from './db.mjs';
import { RECEIPT_DETAIL_SQL } from './sql-text.mjs';

/**
 * Bảng "Chi tiết nhập hàng" + biểu đồ "PO nhận theo tháng" lấy thẳng từ ERP.
 *
 * Vì sao nạp cả 6 tháng một lần rồi giữ trong bộ nhớ:
 * - Khoảng 6 tháng là ~54 nghìn dòng, nhưng câu truy vấn gốc trên ERP mất 6–8 giây.
 *   Nạp một lần rồi tái sử dụng thì mỗi lần bấm trang / gõ tìm kiếm là tức thì, không hỏi
 *   lại SQL Server.
 * - Biểu đồ tháng và bảng chi tiết cùng một nguồn dòng, nên số trên biểu đồ và số trong
 *   bảng luôn khớp nhau.
 * - Bản cũ quá 10 phút thì trả ngay bản đang có và cập nhật ngầm phía sau, người dùng
 *   không phải chờ.
 * - Máy chủ vừa khởi động thì nạp trước (xem warmReceipts), lần mở dashboard đầu tiên
 *   đã có số sẵn.
 */
const TTL = 10 * 60 * 1000;

let cache = { at: 0, rows: null, monthly: null, totals: null, running: null };

const pad = (value) => String(value).padStart(2, '0');

/* Cột ngày trong SQL Server là kiểu ngày (không giờ); driver trả về Date theo UTC,
   nên đọc bằng getUTC* để ra đúng ngày và định dạng sẵn 'YYYY-MM-DD' cho UI. */
const toDay = (value) => {
  if (!value) return '';
  if (typeof value === 'string') return value.slice(0, 10);
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return '';
  return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
};

const toNumber = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/* Nhãn trạng thái trong câu SQL là tiếng Việt có dấu; so khớp sau khi bỏ dấu để
   không phụ thuộc bảng mã khi chép câu SQL. */
const strip = (value) => String(value ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/gi, 'd')
  .toLowerCase()
  .trim();

const statusOf = (raw) => {
  const key = strip(raw);
  if (key.startsWith('po som')) return 'early';
  if (key.startsWith('tre')) return 'late';
  return 'ontime';
};

const normalize = (row) => ({
  style: String(row.style ?? ''),
  matType: String(row.mat_type ?? ''),
  matNo: String(row.mat_no ?? ''),
  matName: String(row.mat_name ?? ''),
  pmcDate: toDay(row.pmc_date),
  supplyDate: toDay(row.supply_date),
  rcvDate: toDay(row.rcv_date),
  po: String(row.po_no ?? ''),
  qty: toNumber(row.qty),
  unit: String(row.unit ?? ''),
  gap: toNumber(row.gap_days),
  amount: toNumber(row.amount),
  status: statusOf(row.status),
});

/* ---------------- Tính số từ danh sách dòng ---------------- */

const monthKeyOf = (day) => (day ? day.slice(0, 7) : '');

/** 6 tháng gần nhất, cũ → mới, đúng như khung thời gian của câu SQL (tháng hiện tại là tháng cuối). */
export const recentMonths = (today = new Date()) => {
  const list = [];
  const base = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  for (let index = 5; index >= 0; index -= 1) {
    const date = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() - index, 1));
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    list.push({ key: `${year}-${pad(month)}`, year, month });
  }
  return list;
};

/**
 * "PO nhận theo tháng": đếm số PO khác nhau trong tháng (không đếm số dòng phiếu),
 * tách theo nhập sớm (trước hẹn từ 3 ngày) và trễ (sau hẹn).
 */
export const monthlyReceiptsFromRows = (rows, today = new Date()) => {
  const buckets = recentMonths(today).map((slot) => ({ slot, all: new Set(), early: new Set(), late: new Set() }));
  const byKey = new Map(buckets.map((bucket) => [bucket.slot.key, bucket]));
  rows.forEach((row) => {
    const bucket = byKey.get(monthKeyOf(row.rcvDate));
    if (!bucket) return;
    const key = row.po || `${row.matNo}|${row.rcvDate}|${row.style}`;
    bucket.all.add(key);
    if (row.status === 'early') bucket.early.add(key);
    if (row.status === 'late') bucket.late.add(key);
  });
  return buckets.map(({ slot, all, early, late }) => {
    const total = all.size;
    const earlyCount = early.size;
    const lateCount = late.size;
    return {
      label: `Tháng ${slot.month}`,
      year: slot.year,
      total,
      early: earlyCount,
      late: lateCount,
      ontime: Math.max(0, total - earlyCount - lateCount),
    };
  });
};

/** Tổng của cả bảng chi tiết nhập hàng (dòng chân bảng). */
export const receiptTotals = (rows) => {
  let early = 0;
  let late = 0;
  let earlyValue = 0;
  let gapAbsSum = 0;
  let gapCount = 0;
  let gapMax = 0;
  let amount = 0;
  rows.forEach((row) => {
    if (row.status === 'early') early += 1;
    if (row.status === 'late') late += 1;
    if (Number.isFinite(row.amount)) amount += row.amount;
    const gap = Number(row.gap);
    if (!Number.isFinite(gap)) return;
    if (gap < 0) earlyValue += gap;
    gapAbsSum += Math.abs(gap);
    gapCount += 1;
    if (Math.abs(gap) > gapMax) gapMax = Math.abs(gap);
  });
  return {
    rows: rows.length,
    /* Số PO khác nhau trong tập dòng — biểu đồ tháng đếm theo PO, bảng theo dòng. */
    pos: new Set(rows.map((row) => String(row.po ?? '')).filter(Boolean)).size,
    early,
    late,
    earlyValue,
    /* Trung bình TRỊ TUYỆT ĐỐI số ngày lệch hẹn (sớm/trễ đều tính là lệch) — trung bình cộng
       có dấu sẽ bị hai phía bù trừ và ra gần 0. */
    gapAvg: gapCount ? Math.round((gapAbsSum / gapCount) * 10) / 10 : 0,
    gapMax,
    amount: Math.round(amount * 100) / 100,
  };
};

/* ---------------- Nạp và giữ trong bộ nhớ ---------------- */

const byNewest = (a, b) => {
  if (a.rcvDate !== b.rcvDate) return a.rcvDate < b.rcvDate ? 1 : -1;
  if (a.po !== b.po) return a.po < b.po ? -1 : 1;
  return a.matNo < b.matNo ? -1 : a.matNo > b.matNo ? 1 : 0;
};

/**
 * ERP tách một lần nhận hàng thành nhiều dòng (khác số phiếu nhận, khác số lượng),
 * nhưng các cột đang hiển thị thì giống hệt nhau — để nguyên sẽ thành nhiều dòng
 * trông như bị lặp. Gộp lại theo đúng các cột hiển thị và cộng số lượng.
 */
const mergeRows = (rows) => {
  const byKey = new Map();
  rows.forEach((row) => {
    const key = [row.style, row.matType, row.matNo, row.matName, row.pmcDate, row.supplyDate, row.rcvDate, row.po, row.gap, row.status].join('|');
    const hit = byKey.get(key);
    if (hit) {
      hit.qty = (hit.qty ?? 0) + (row.qty ?? 0);
      if (row.amount !== null && row.amount !== undefined) {
        hit.amount = (hit.amount ?? 0) + row.amount;
      }
      if (!hit.unit) hit.unit = row.unit;
      return;
    }
    byKey.set(key, { ...row });
  });
  return [...byKey.values()];
};

const fetchRows = async () => {
  const rows = await query(RECEIPT_DETAIL_SQL);
  // SQL không còn ORDER BY (sắp xếp trên ERP tốn thêm vài giây cho hàng chục nghìn dòng),
  // sắp tại đây: ngày nhập mới nhất lên trước.
  return mergeRows(rows.map(normalize)).sort(byNewest);
};

/** Nạp mới (hoặc nạp lại) và trả về danh sách dòng. Gọi trùng thì dùng chung một lượt. */
export const refreshReceipts = () => {
  if (cache.running) return cache.running;
  cache.running = fetchRows()
    .then((rows) => {
      cache = {
        at: Date.now(),
        rows,
        monthly: monthlyReceiptsFromRows(rows),
        totals: receiptTotals(rows),
        running: null,
      };
      return rows;
    })
    .catch((error) => {
      cache.running = null;
      throw error;
    });
  return cache.running;
};

const ensureCache = async () => {
  if (cache.rows) {
    if (Date.now() - cache.at > TTL) {
      // Còn bản cũ: trả ngay, làm mới ngầm để lần sau có số mới.
      refreshReceipts().catch(() => {});
    }
    return cache;
  }
  await refreshReceipts();
  return cache;
};

/** Dòng chi tiết nhập hàng đang có; tự nạp nếu chưa có. */
export const getReceiptRows = async () => (await ensureCache()).rows;

/** Số tổng hợp cho trang dashboard (biểu đồ tháng + dòng chân bảng). */
export const getReceiptSummary = async () => {
  const { rows, monthly, totals } = await ensureCache();
  return { rows, monthly, totals };
};

/** Nạp trước sau khi máy chủ chạy để lần mở dashboard đầu tiên không phải chờ. */
export const warmReceipts = () => refreshReceipts().catch(() => {});
