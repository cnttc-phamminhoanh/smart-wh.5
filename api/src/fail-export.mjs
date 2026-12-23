import ExcelJS from 'exceljs';

import { getFailPanel } from './kpi.mjs';

/**
 * Xuất Excel bảng chi tiết "Số lô hàng lỗi chưa xử lý" đúng như đang xem:
 * cùng bộ lọc giải pháp / nhóm tuổi / ô tìm kiếm của giao diện.
 */

/** Nhãn cột theo ngôn ngữ đang dùng trên giao diện. */
const COLUMNS = [
  { field: 'item', width: 42, vi: 'Tên hàng', en: 'Item name', zh: '品名' },
  { field: 'matNo', width: 18, vi: 'Mã hàng', en: 'Item code', zh: '编码' },
  { field: 'matLot', width: 24, vi: 'Số lô', en: 'Lot', zh: '批次' },
  { field: 'date', width: 12, vi: 'Ngày', en: 'Date', zh: '日期', date: true },
  { field: 'age', width: 8, vi: 'Tuổi (ngày)', en: 'Age (days)', zh: '库龄 (天)', num: true },
  { field: 'qty', width: 12, vi: 'Số lượng', en: 'Qty', zh: '数量', num: true },
  { field: 'unit', width: 8, vi: 'ĐVT', en: 'Unit', zh: '单位' },
  { field: 'usd', width: 14, vi: 'Giá trị (USD)', en: 'Value (USD)', zh: '金额 (USD)', num: true, money: true },
  { field: 'solution', width: 40, vi: 'Giải pháp', en: 'Solution', zh: '处理方案' },
  { field: 'style', width: 14, vi: 'Style', en: 'Style', zh: '款号' },
  { field: 'buyer', width: 16, vi: 'Khách', en: 'Buyer', zh: '客户' },
  { field: 'category', width: 12, vi: 'Nhóm', en: 'Category', zh: '品类' },
];

/* Tên giải pháp theo ngôn ngữ — trùng chuỗi hiển thị trên giao diện. */
const SOLUTION_LABELS = {
  vi: {
    aod: 'AOD / chọn dùng',
    rework: 'Nhà cung cấp trả phí làm lại tại xưởng',
    replaced: 'Nhà cung cấp bù liệu (dùng lại số PO gốc)',
    return: 'Trả lại nhà cung cấp (Y/N)',
    scrap: 'Bỏ / phế liệu',
    none: 'Chưa xác định',
  },
  en: {
    aod: 'AOD / Selected',
    rework: 'Suppliers paid rework cost on site',
    replaced: 'Replaced Material by Vendor (orig. PO)',
    return: 'Return to Vendor (Y/N)',
    scrap: 'Scrap',
    none: 'Not yet determined',
  },
  zh: {
    aod: 'AOD / 选用',
    rework: '供应商支付返工费',
    replaced: '供应商补料（用回原PO号）',
    return: '退回供应商 (Y/N)',
    scrap: '报废',
    none: '尚未确定',
  },
};

/* Ngưỡng tuổi tồn kho — giống hệt cách chia nhóm trong câu SQL và trên giao diện. */
const AGE_RANGES = {
  over3m: (age) => age !== null && age > 90,
  m1to3: (age) => age !== null && age > 30 && age <= 90,
  over15d: (age) => age !== null && age > 15 && age <= 30,
  under15d: (age) => age !== null && age <= 15,
};

/** Lọc đúng như màn hình: theo nhóm giải pháp, nhóm tuổi, khoảng ngày và từ khoá. */
const pickRows = (rows, {
  plan = '', age = '', q = '', from = '', to = '',
} = {}) => {
  const needle = String(q ?? '').trim().toLowerCase();
  return rows.filter((row) => {
    if (plan && row.solutionKey !== plan) return false;
    if (age && !(AGE_RANGES[age] ? AGE_RANGES[age](row.age) : true)) return false;
    /* Ngày dạng yyyy-mm-dd nên so sánh chuỗi là đúng thứ tự. */
    if (from && !(row.date && row.date >= from)) return false;
    if (to && !(row.date && row.date <= to)) return false;
    if (!needle) return true;
    return [row.item, row.matNo, row.matLot, row.style, row.buyer, row.solution, row.category, row.date]
      .some((value) => String(value ?? '').toLowerCase().includes(needle));
  });
};

const pad = (value) => String(value).padStart(2, '0');

const fileStamp = () => {
  const now = new Date();
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
};

const toDate = (value) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** Tạo file .xlsx cho bảng chi tiết lô lỗi theo bộ lọc hiện tại. */
export const buildFailWorkbook = async ({
  plan = '', age = '', q = '', from = '', to = '', lang = 'vi',
} = {}) => {
  const language = ['vi', 'en', 'zh'].includes(String(lang)) ? String(lang) : 'vi';
  const panel = await getFailPanel();
  const rows = pickRows(panel.rows ?? [], {
    plan, age, q, from, to,
  });
  const labels = SOLUTION_LABELS[language] ?? SOLUTION_LABELS.vi;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Smart WH';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Lo hang loi', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = COLUMNS.map((column) => ({
    header: column[language] ?? column.vi,
    key: column.field,
    width: column.width,
  }));

  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FF3B2E58' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3E9F8' } };
  header.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  header.height = 26;

  for (const row of rows) {
    const key = row.solutionKey || '';
    sheet.addRow({
      item: row.item || null,
      matNo: row.matNo || null,
      matLot: row.matLot || null,
      date: toDate(row.date),
      age: row.age === null || row.age === undefined ? null : Number(row.age),
      qty: row.qty === null || row.qty === undefined ? null : Number(row.qty),
      unit: row.unit || null,
      usd: row.usd === null || row.usd === undefined ? null : Number(row.usd),
      /* Có nhóm thì dùng tên đã dịch; chuỗi lạ (không khớp nhóm nào) giữ nguyên như ERP. */
      solution: key ? labels[key] ?? row.solution : row.solution || null,
      style: row.style || null,
      buyer: row.buyer || null,
      category: row.category || null,
    });
  }

  COLUMNS.forEach((column, index) => {
    const target = sheet.getColumn(index + 1);
    if (column.date) target.numFmt = 'dd/mm/yyyy';
    else if (column.money) target.numFmt = '#,##0.00';
    else if (column.num) target.numFmt = '#,##0.##';
    target.alignment = column.num || column.date
      ? { horizontal: 'right' }
      : { horizontal: 'left' };
  });

  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: COLUMNS.length },
  };

  const buffer = await workbook.xlsx.writeBuffer();
  return {
    buffer: Buffer.from(buffer),
    fileName: `Lo-hang-loi-${fileStamp()}.xlsx`,
    rowCount: rows.length,
  };
};
