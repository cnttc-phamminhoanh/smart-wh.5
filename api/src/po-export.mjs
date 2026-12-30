import ExcelJS from 'exceljs';

import { getPoRowsForExport } from './po-service.mjs';

/** Nhãn cột theo ngôn ngữ đang dùng trên giao diện. */
const COLUMNS = [
  { field: 'po_no', width: 18, vi: 'Số PO', en: 'PO No.', zh: 'PO 号' },
  { field: 'po_id', width: 7, vi: 'ID', en: 'ID', zh: 'ID' },
  { field: 'mat_no', width: 16, vi: 'Mã NPL', en: 'Item Code', zh: '物料编码' },
  { field: 'mat_name', width: 46, vi: 'Tên NPL', en: 'Item Name', zh: '物料名称' },
  { field: 'mat_type', width: 14, vi: 'Mã loại NPL', en: 'Item Type Code', zh: 'Item Type 编码' },
  { field: 'mat_type_desc', width: 18, vi: 'Tên loại NPL', en: 'Item Type', zh: 'Item Type 名称' },
  { field: 'status_po', width: 22, vi: 'Trạng thái', en: 'Status', zh: '状态', status: true },
  { field: 'po_qty', width: 11, vi: 'SL đặt', en: 'PO Qty', zh: '订购数量', num: true },
  { field: 'po_unit_no', width: 9, vi: 'ĐVT PO', en: 'PO Unit', zh: 'PO 单位' },
  { field: 'temp_rcv_qty', width: 13, vi: 'SL tạm nhập', en: 'Temp Rcv Qty', zh: '临时入库数量', num: true },
  { field: 'temp_rcv_unit_no', width: 11, vi: 'ĐVT tạm nhập', en: 'Rcv Unit', zh: '入库单位' },
  { field: 'temp_rcv_usd', width: 16, vi: 'Giá trị tạm nhập (USD)', en: 'Temp Rcv Value (USD)', zh: '临时入库金额 (USD)', num: true, money: true },
  { field: 'temp_foc_qty', width: 10, vi: 'SL FOC', en: 'FOC Qty', zh: 'FOC 数量', num: true },
  { field: 'temp_rcv_date', width: 14, vi: 'Ngày tạm nhập', en: 'Temp Rcv Date', zh: '临时入库日期', date: true },
  { field: 'su_reply_date', width: 14, vi: 'NCC trả lời', en: 'Supplier Date', zh: '供应商回复日期', date: true },
  { field: 'late_date', width: 12, vi: 'Lệch ngày', en: 'GAP Days', zh: 'GAP 天数', num: true },
  { field: 'pmc_date', width: 13, vi: 'Ngày PMC', en: 'PMC Date', zh: 'PMC 日期', date: true },
  { field: 'po_date', width: 13, vi: 'Ngày PO', en: 'PO Date', zh: 'PO 日期', date: true },
  { field: 'gap_pmc_date', width: 14, vi: 'Lệch PMC', en: 'PMC GAP Days', zh: 'PMC GAP 天数', num: true },
  { field: 'total_fail_qty', width: 11, vi: 'SL lỗi', en: 'Fail Qty', zh: '不良数量', num: true },
  { field: 'fail_foc_qty', width: 12, vi: 'SL lỗi FOC', en: 'FOC Fail Qty', zh: 'FOC 不良数', num: true },
  { field: 'r_total_fail_qty', width: 11, vi: 'Lỗi %', en: 'Fail %', zh: '不良率 %', num: true },
  { field: 'r_fail_qty', width: 13, vi: '% lỗi hàng nhập', en: 'Fail% (Rcv)', zh: '入库不良率 %', num: true },
  { field: 'r_fail_foc_qty', width: 13, vi: '% lỗi FOC', en: 'Fail% (FOC)', zh: 'FOC 不良率 %', num: true },
];

const STATUS_LABELS = {
  vi: {
    'Dang doi kiem IQC': 'Lô hàng đợi kiểm IQC',
    'Kiểm IQC': 'Kiểm IQC',
    'Da kiem IQC': 'Đã kiểm IQC',
    'Hang chua ve nha may': 'PO chưa về',
    'Da nhap ho chinh thuc': 'Đã nhập kho chính thức',
    'Da gui yeu cau nhap kho chinh thuc': 'Đã gửi yêu cầu nhập kho chính thức',
    'Lo hang tre hen': 'Lô hàng trễ hẹn',
    'Lo hang du kien sap ve': 'Lô dự kiến sắp về',
    'Lo hang du kien ve hom nay': 'Lô dự kiến về hôm nay',
    'Lo hang chua giao': 'Lô hàng chưa giao',
  },
  en: {
    'Dang doi kiem IQC': 'Shipments awaiting IQC',
    'Kiểm IQC': 'IQC check',
    'Da kiem IQC': 'IQC checked',
    'Hang chua ve nha may': 'PO not received',
    'Da nhap ho chinh thuc': 'Officially imported',
    'Da gui yeu cau nhap kho chinh thuc': 'Import request sent',
    'Lo hang tre hen': 'Late shipment',
    'Lo hang du kien sap ve': 'Shipment due soon',
    'Lo hang du kien ve hom nay': 'Shipment due today',
    'Lo hang chua giao': 'Not shipped yet',
  },
  zh: {
    'Dang doi kiem IQC': '待 IQC 批次',
    'Kiểm IQC': 'IQC 检验',
    'Da kiem IQC': '已检 IQC',
    'Hang chua ve nha may': '未到货 PO',
    'Da nhap ho chinh thuc': '已正式入库',
    'Da gui yeu cau nhap kho chinh thuc': '已发正式入库申请',
    'Lo hang tre hen': '批次逾期',
    'Lo hang du kien sap ve': '预计即将到货',
    'Lo hang du kien ve hom nay': '预计今日到货',
    'Lo hang chua giao': '尚未发货',
  },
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

/** Tạo file .xlsx cho danh sách PO theo đúng bộ lọc hiện tại. */
export const buildPoWorkbook = async ({
  userGroups = [],
  q = '',
  type = '',
  ncc = '',
  lang = 'vi',
  shelf = false,
  userShelf = [],
  shortage = false,
  placedKeys = null,
} = {}) => {
  const language = ['vi', 'en', 'zh'].includes(String(lang)) ? String(lang) : 'vi';
  const rows = await getPoRowsForExport({ userGroups, q, type, ncc, shelf, userShelf, shortage, placedKeys });

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Smart WH';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('PO', {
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

  const statusLabels = STATUS_LABELS[language] ?? STATUS_LABELS.vi;

  for (const row of rows) {
    const record = {};
    for (const column of COLUMNS) {
      const value = row[column.field];
      if (column.date) record[column.field] = toDate(value);
      else if (column.num) record[column.field] = value === null || value === undefined ? null : Number(value);
      else if (column.status) record[column.field] = statusLabels[value] ?? value;
      else record[column.field] = value === '' ? null : value;
    }
    sheet.addRow(record);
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
    fileName: `PO-list-${fileStamp()}.xlsx`,
    rowCount: rows.length,
  };
};
