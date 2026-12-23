import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { sqlData } from './data-mode.mjs';
import { getReceiptSummary } from './dashboard-receipts.mjs';
import { getStockSummary } from './dashboard-stock.mjs';

/**
 * Dashboard quản lý kho — dữ liệu lấy từ file "WH PO List.xlsx"
 * (2 sheet "Dashboard quản lý kho hàng" và "Dashboard lên dữ liệu").
 *
 * File JSON được sinh lại bằng:
 *   python tools\build-dashboard.py "C:\duong\dan\WH PO List.xlsx"
 *
 * Khi nối SQL Server thật, chỉ cần thay nội dung file này (hoặc thay 2 hàm
 * getDashboard / getDetail bằng truy vấn SQL) là giao diện giữ nguyên.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.join(here, '..', 'data', 'warehouse-dashboard.json');

let cache = { at: 0, data: null };

const load = () => {
  const stat = fs.statSync(DATA_FILE);
  if (cache.data && cache.at === stat.mtimeMs) return cache.data;
  const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  cache = { at: stat.mtimeMs, data };
  return data;
};

/**
 * Bỏ danh sách dòng lớn khỏi payload tổng quan — bảng chi tiết tải riêng.
 *
 * Ba phần "PO nhận theo tháng", "Chi tiết nhập hàng" và "Giá trị tồn kho theo năm"
 * lấy thẳng từ ERP; các phần còn lại (tồn kho chi tiết) vẫn đọc từ file JSON.
 * ERP lỗi thì giữ số cũ để dashboard vẫn mở được.
 */
export const getDashboard = async () => {
  const data = load();
  const strip = (detail) => ({
    sample: Boolean(detail?.sample),
    totals: detail?.totals ?? {},
    count: detail?.rows?.length ?? 0,
  });

  let monthlyReceipts = data.monthlyReceipts;
  let receiptDetail = strip(data.receiptDetail);
  let stockByYear = data.stockByYear;
  let stockByMonth = data.stockByMonth;
  let stockDetail = strip(data.stockDetail);
  /* Nguồn riêng cho khối tồn kho: ERP chưa cho đọc bi_stock thì vẫn là số mẫu. */
  let stockSource = 'excel';

  if (sqlData()) {
    try {
      const summary = await getReceiptSummary();
      monthlyReceipts = summary.monthly;
      receiptDetail = { sample: false, totals: summary.totals, count: summary.rows.length };
    } catch {
      /* giữ số cũ */
    }
    try {
      const stock = await getStockSummary();
      stockByYear = stock.chart;
      stockByMonth = stock.months;
      stockDetail = { sample: false, totals: stock.totals, count: stock.rows.length };
      stockSource = 'erp';
    } catch {
      /* giữ số cũ */
    }
  }

  return {
    source: sqlData() ? 'erp' : data.source,
    /* Chỉ gửi khung của 6 thẻ (id, nhãn, ghi chú bộ phận, cờ tiền). KHÔNG gửi số dự phòng
       từ file Excel: số hỏng thì giao diện hiện "—", không bao giờ hiện số mẫu như số thật. */
    kpis: (data.kpis ?? []).map((kpi) => ({
      id: kpi.id,
      label: kpi.label,
      note: kpi.note ?? '',
      money: Boolean(kpi.money),
    })),
    monthlyReceipts,
    stockByYear,
    stockSource,
    stockByMonth,
    receiptDetail,
    stockDetail,
  };
};

/**
 * Bốn con số KPI ở chế độ dữ liệu mẫu: lấy đúng 4 con số đã có trong file Excel,
 * không gọi ERP — để bật công tắc là cả dashboard đổi sang số mẫu, không trộn số thật.
 */
export const getDemoKpi = () => {
  const data = load();
  const pick = (id) => Number((data.kpis ?? []).find((kpi) => kpi.id === id)?.value ?? 0);
  return {
    demo: true,
    stock: pick('stock'),
    stockLots: 0,
    early: pick('early'),
    aged: pick('aged'),
    incoming: pick('incoming'),
  };
};

const FIELD = {
  receipts: ['style', 'matType', 'matNo', 'matName', 'pmcDate', 'supplyDate', 'rcvDate', 'po', 'status', 'gap'],
  stock: ['style', 'matLot', 'matType', 'matNo', 'matName', 'unit', 'reason', 'poWhDate', 'days', 'lotAge', 'lotDate', 'wh', 'qty', 'usd'],
};

/** Tổng của một tập dòng (dùng khi bảng chi tiết đang lọc theo tháng). */
const totalsOf = (type, rows) => {
  if (type === 'stock') {
    let qtySum = 0;
    let daySum = 0;
    let dayMax = 0;
    let dayCount = 0;
    let usdSum = 0;
    rows.forEach((row) => {
      qtySum += Number(row.qty) || 0;
      usdSum += Number(row.usd) || 0;
      if (row.days === null || row.days === undefined) return; /* lô chưa rõ ngày nhập: không tính vào trung bình */
      const days = Number(row.days);
      if (!Number.isFinite(days)) return;
      daySum += days;
      dayCount += 1;
      if (days > dayMax) dayMax = days;
    });
    return {
      lots: rows.length,
      qty: qtySum,
      usd: Math.round(usdSum * 100) / 100,
      daysAvg: dayCount ? Math.round((daySum / dayCount) * 10) / 10 : 0,
      daysMax: dayMax,
    };
  }
  const gaps = rows.map((row) => Number(row.gap)).filter((n) => Number.isFinite(n));
  const amountSum = rows.reduce((sum, row) => sum + (Number.isFinite(row.amount) ? row.amount : 0), 0);
  /* Số PO khác nhau: biểu đồ tháng đếm theo PO, bảng chi tiết đếm theo dòng — gửi kèm để
     người xem đối chiếu được hai con số thay vì tưởng bảng bị lệch. */
  const pos = new Set(rows.map((row) => String(row.po ?? '')).filter(Boolean));
  return {
    rows: rows.length,
    pos: pos.size,
    early: rows.filter((row) => row.status === 'early').length,
    late: rows.filter((row) => row.status === 'late').length,
    earlyValue: gaps.filter((n) => n < 0).reduce((a, b) => a + b, 0),
    /* Trung bình TRỊ TUYỆT ĐỐI: số ngày lệch hẹn trung bình, không phân biệt sớm/trễ.
       Trước đây lấy trung bình cộng có dấu nên dòng sớm và dòng trễ bù nhau ra gần 0,
       nhìn như "không lệch ngày nào" dù thực tế lệch vài ngày. */
    gapAvg: gaps.length ? Math.round((gaps.reduce((a, b) => a + Math.abs(b), 0) / gaps.length) * 10) / 10 : 0,
    gapMax: gaps.length ? Math.max(...gaps.map((n) => Math.abs(n))) : 0,
    amount: Math.round(amountSum * 100) / 100,
  };
};

/**
 * Tổng số lô + giá trị tồn của từng kho đang giữ hàng (101 / 122 / 154).
 * Luôn tính trên toàn bộ lô để người xem thấy ngay kho 154 có bao nhiêu hàng,
 * và ba số cộng lại đúng bằng tổng của bảng chi tiết.
 */
const whSummary = (rows) => {
  const map = new Map();
  (rows ?? []).forEach((row) => {
    const code = String(row.wh ?? '').trim();
    if (!code) return;
    const item = map.get(code) ?? { wh: code, lots: 0, usd: 0, qty: 0 };
    item.lots += 1;
    item.usd += Number(row.usd) || 0;
    item.qty += Number(row.qty) || 0;
    map.set(code, item);
  });
  return [...map.values()]
    .map((item) => ({ ...item, usd: Math.round(item.usd * 100) / 100 }))
    .sort((a, b) => (a.wh < b.wh ? -1 : 1));
};

/**
 * Một trang của bảng chi tiết: lọc theo tháng (yyyy-mm) hoặc theo năm (yyyy) và từ khoá rồi cắt trang.
 * Tháng dùng để bấm vào cột "PO nhận theo tháng", năm dùng để bấm vào vòng tròn "Giá trị tồn kho".
 */
export const getDetail = async (type, {
  q = '', page = 1, pageSize = 50, month = '', matType = '', matGroup = '', wh = '',
} = {}) => {
  const data = load();
  let rows;
  let baseTotals;
  let source = 'excel';
  if (sqlData()) {
    /* Cả hai bảng chi tiết dùng dòng lấy từ ERP (đã nạp sẵn trong bộ nhớ); ERP lỗi thì rơi về số mẫu. */
    try {
      if (type === 'stock') {
        const stock = await getStockSummary();
        rows = stock.rows;
        baseTotals = stock.totals;
      } else {
        const summary = await getReceiptSummary();
        rows = summary.rows;
        baseTotals = summary.totals;
      }
      source = 'erp';
    } catch {
      /* giữ số cũ */
    }
  }
  if (!rows) {
    const detail = type === 'stock' ? data.stockDetail : data.receiptDetail;
    rows = detail?.rows ?? [];
    baseTotals = detail?.totals ?? {};
  }
  const needle = String(q).trim().toLowerCase();
  const fields = FIELD[type] ?? FIELD.receipts;
  const monthKey = String(month)
    .split(',')
    .map((part) => part.trim())
    .filter((part) => /^\d{4}(-\d{2})?$/.test(part))
    .join(',');
  const periods = monthKey ? monthKey.split(',') : [];
  const dateField = type === 'stock' ? 'poWhDate' : 'rcvDate';
  let filtered = needle
    ? rows.filter((row) => fields.some((field) => String(row[field] ?? '').toLowerCase().includes(needle)))
    : rows;
  if (periods.length) {
    filtered = filtered.filter((row) => {
      const value = String(row[dateField] ?? '');
      return periods.some((part) => value.startsWith(part));
    });
  }
  /* Bấm vào vòng tròn M1–M6 thì lọc thêm theo loại vật tư của nhóm đó. */
  const types = String(matType)
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (types.length) {
    filtered = filtered.filter((row) => types.includes(String(row.matType ?? '')));
  }
  /* Nhóm hàng M1–M6 = 2 ký tự đầu của "Mã hàng" (cột Mã & tên hàng). */
  const groups = String(matGroup)
    .split(',')
    .map((part) => part.trim().toUpperCase())
    .filter((part) => /^M\d$/.test(part));
  if (groups.length) {
    filtered = filtered.filter((row) => groups.some((code) => String(row.matNo ?? '').toUpperCase().startsWith(code)));
  }
  /* Lọc theo kho đang giữ hàng (101 / 122 / 154) — bấm vào ô tổng của từng kho. */
  const whs = String(wh)
    .split(',')
    .map((part) => part.trim())
    .filter((part) => /^\d{2,4}$/.test(part));
  if (whs.length) {
    filtered = filtered.filter((row) => whs.includes(String(row.wh ?? '')));
  }
  /* Tổng theo từng kho: luôn tính trên TOÀN BỘ lô (không phụ thuộc ô tìm kiếm / bộ lọc)
     để người xem thấy ngay kho 154 có hàng hay không, và ba số này cộng lại đúng bằng
     con số trên thẻ "Tổng giá trị tồn kho". */
  const whSum = type === 'stock' ? whSummary(rows) : null;
  const size = Math.min(Math.max(Number(pageSize) || 50, 10), 200);
  const total = filtered.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(Number(page) || 1, 1), pages);
  const start = (current - 1) * size;
  /* Có lọc (tháng / năm / từ khoá / nhóm hàng) thì chân bảng tính theo đúng tập đang xem,
     không lọc gì thì dùng số tổng đã tính sẵn. */
  const narrowed = Boolean(needle) || periods.length > 0 || types.length > 0 || groups.length > 0 || whs.length > 0;
  return {
    type,
    source,
    month: monthKey,
    total,
    page: current,
    pages,
    pageSize: size,
    wh: whs.join(','),
    whSum,
    totals: narrowed ? totalsOf(type, filtered) : baseTotals,
    rows: filtered.slice(start, start + size),
  };
};
