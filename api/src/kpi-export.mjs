import ExcelJS from 'exceljs';

import { getKpiExportRows } from './kpi.mjs';

/**
 * Xuất Excel bảng chi tiết của 2 thẻ KPI ở Dashboard:
 *  - "giá trị lô hàng giao sớm" (early)
 *  - "tổng giá trị tồn kho" (stock)
 * Dùng đúng bộ lọc đang bật trên màn hình (mã M, mức, năm, ô tìm kiếm) nên file
 * tải về khớp với những dòng người dùng đang thấy.
 */

/** Nhãn cột theo ngôn ngữ đang dùng trên giao diện. */
const STOCK_COLUMNS = [
  { field: 'style', width: 14, vi: 'Style', en: 'Style', zh: '款号' },
  { field: 'matLot', width: 26, vi: 'Số lô', en: 'Lot', zh: '批次' },
  { field: 'matType', width: 16, vi: 'Loại NPL', en: 'Material type', zh: '物料类型' },
  { field: 'matNo', width: 20, vi: 'Mã hàng', en: 'Item code', zh: '编码' },
  { field: 'matName', width: 44, vi: 'Tên hàng', en: 'Item name', zh: '品名' },
  { field: 'whDate', width: 12, vi: 'Ngày nhập kho', en: 'Stock-in date', zh: '入库日期', date: true },
  { field: 'days', width: 10, vi: 'Số ngày tồn', en: 'Days in stock', zh: '库龄 (天)', num: true },
  { field: 'qty', width: 14, vi: 'Số lượng', en: 'Qty', zh: '数量', num: true },
  { field: 'unit', width: 8, vi: 'ĐVT', en: 'Unit', zh: '单位' },
  { field: 'usd', width: 14, vi: 'Giá trị (USD)', en: 'Value (USD)', zh: '金额 (USD)', num: true, money: true },
];

const EARLY_COLUMNS = [
  { field: 'style', width: 14, vi: 'Style', en: 'Style', zh: '款号' },
  { field: 'matNo', width: 20, vi: 'Mã hàng', en: 'Item code', zh: '编码' },
  { field: 'matName', width: 44, vi: 'Tên hàng', en: 'Item name', zh: '品名' },
  { field: 'poNo', width: 20, vi: 'Số PO', en: 'PO no.', zh: 'PO号' },
  { field: 'pmcDate', width: 12, vi: 'Ngày PMC cần', en: 'PMC need date', zh: 'PMC 需求日', date: true },
  { field: 'dueDate', width: 12, vi: 'Ngày NCC hẹn giao', en: 'Vendor ETA', zh: '供应商交期', date: true },
  { field: 'rcvDate', width: 12, vi: 'Ngày nhận', en: 'Received date', zh: '收货日期', date: true },
  { field: 'qty', width: 14, vi: 'Số lượng', en: 'Qty', zh: '数量', num: true },
  { field: 'unit', width: 8, vi: 'ĐVT', en: 'Unit', zh: '单位' },
  { field: 'earlyDays', width: 12, vi: 'Sớm (ngày)', en: 'Early (days)', zh: '提前 (天)', num: true },
  { field: 'amount', width: 14, vi: 'Giá trị (USD)', en: 'Value (USD)', zh: '金额 (USD)', num: true, money: true },
];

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

const toNumber = (value) => (value === null || value === undefined || value === '' ? null : Number(value));

const SHEETS = {
  stock: {
    columns: STOCK_COLUMNS,
    sheetName: 'Ton kho',
    filePrefix: 'Ton-kho',
    title: { vi: 'Tổng giá trị tồn kho', en: 'Stock value', zh: '库存总值' },
  },
  early: {
    columns: EARLY_COLUMNS,
    sheetName: 'Giao som',
    filePrefix: 'Giao-som',
    title: { vi: 'Giá trị lô hàng giao sớm', en: 'Early delivery value', zh: '提前交货金额' },
  },
};

/** Tạo file .xlsx cho bảng chi tiết tồn kho / giao sớm theo bộ lọc hiện tại. */
export const buildKpiWorkbook = async ({
  kind = 'stock', q = '', group = '', bucket = '', mat = '', year = '', lang = 'vi',
} = {}) => {
  const language = ['vi', 'en', 'zh'].includes(String(lang)) ? String(lang) : 'vi';
  const wanted = kind === 'early' ? 'early' : 'stock';
  const spec = SHEETS[wanted];
  const { rows, totalAmount } = await getKpiExportRows({
    kind: wanted, q, group, bucket, mat, year,
  });

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Smart WH';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(spec.sheetName, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = spec.columns.map((column) => ({
    header: column[language] ?? column.vi,
    key: column.field,
    width: column.width,
  }));

  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FF3B2E58' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3E9F8' } };
  header.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  header.height = 26;

  rows.forEach((row) => {
    sheet.addRow({
      style: row.style || null,
      matLot: row.matLot || null,
      matType: row.matType || null,
      matNo: row.matNo || null,
      matName: row.matName || null,
      poNo: row.poNo || null,
      whDate: toDate(row.whDate),
      pmcDate: toDate(row.pmcDate),
      dueDate: toDate(row.dueDate),
      rcvDate: toDate(row.rcvDate),
      days: toNumber(row.days),
      earlyDays: toNumber(row.earlyDays),
      qty: toNumber(row.qty),
      unit: row.unit || null,
      usd: toNumber(row.usd),
      /* Giao sớm giữ số chưa làm tròn để cột tiền cộng lại khớp dòng "Tổng". */
      amount: toNumber(row.amountRaw ?? row.amount),
    });
  });

  spec.columns.forEach((column, index) => {
    const target = sheet.getColumn(index + 1);
    if (column.date) target.numFmt = 'dd/mm/yyyy';
    else if (column.money) target.numFmt = '#,##0.00';
    else if (column.num) target.numFmt = '#,##0.##';
    target.alignment = column.num || column.date
      ? { horizontal: 'right' }
      : { horizontal: 'left' };
  });

  /* Dòng tổng ở cuối: cùng con số với dòng tổng của bảng chi tiết trên màn hình. */
  const totalRow = sheet.addRow({});
  const moneyField = wanted === 'early' ? 'amount' : 'usd';
  const moneyIndex = spec.columns.findIndex((column) => column.field === moneyField) + 1;
  totalRow.getCell(1).value = 'Tổng';
  totalRow.getCell(1).font = { bold: true };
  const sumCell = totalRow.getCell(moneyIndex);
  sumCell.value = Number(totalAmount) || 0;
  sumCell.font = { bold: true };
  sumCell.numFmt = '#,##0.00';

  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: spec.columns.length },
  };

  const buffer = await workbook.xlsx.writeBuffer();
  return {
    buffer: Buffer.from(buffer),
    fileName: `${spec.filePrefix}-${fileStamp()}.xlsx`,
    rowCount: rows.length,
  };
};
