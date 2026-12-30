const stripDiacritics = (value) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Trạng thái PO — khớp theo chuỗi đã bỏ dấu, nên viết không dấu cho chắc.
 * 9 giá trị dưới đây là đúng 9 nhánh CASE trong câu SQL danh sách PO.
 */
const STATUS_MAP = [
  {
    match: ['hang chua ve nha may'],
    labelKey: 'status.notArrived',
    shortKey: 'status.notArrivedShort',
    tone: 'lemon',
    emoji: '🚚',
  },
  {
    match: ['lo hang chua giao'],
    labelKey: 'status.notShipped',
    shortKey: 'status.notShippedShort',
    tone: 'slate',
    emoji: '📦',
  },
  {
    match: ['lo hang du kien ve hom nay'],
    labelKey: 'status.dueToday',
    shortKey: 'status.dueTodayShort',
    tone: 'violet',
    emoji: '📅',
  },
  {
    match: ['lo hang du kien sap ve'],
    labelKey: 'status.dueSoon',
    shortKey: 'status.dueSoonShort',
    tone: 'violet',
    emoji: '📅',
  },
  {
    match: ['lo hang tre hen'],
    labelKey: 'status.lateLot',
    shortKey: 'status.lateLotShort',
    tone: 'coral',
    emoji: '⚠️',
  },
  {
    match: ['cho xac nhan phieu', 'phieu cho xac nhan'],
    labelKey: 'status.waitConfirm',
    shortKey: 'status.waitConfirmShort',
    tone: 'amber',
    emoji: '⏳',
  },
  {
    match: ['dang doi kiem iqc', 'doi kiem iqc'],
    labelKey: 'status.waiting',
    shortKey: 'status.waitingShort',
    tone: 'amber',
    emoji: '⏳',
  },
  {
    match: ['kiem iqc'],
    labelKey: 'status.iqc',
    shortKey: 'status.iqcShort',
    tone: 'amber',
    emoji: '⏳',
  },
  {
    match: ['da kiem iqc', 'da kiem tra iqc'],
    labelKey: 'status.iqcChecked',
    shortKey: 'status.iqcCheckedShort',
    tone: 'blue',
    emoji: '🔍',
  },
  {
    match: ['da gui yeu cau nhap kho chinh thuc', 'da gui yeu cau nhap kho'],
    labelKey: 'status.importRequested',
    shortKey: 'status.importRequestedShort',
    tone: 'mint',
    emoji: '📝',
  },
  {
    match: ['da nhap ho chinh thuc', 'da ve nha may', 'da nhap kho'],
    labelKey: 'status.arrived',
    shortKey: 'status.arrivedShort',
    tone: 'slate',
    emoji: '✅',
  },
];

export const statusInfo = (status) => {
  const key = stripDiacritics(status);
  const found = STATUS_MAP.find((item) => item.match.includes(key));
  if (found) return found;
  return {
    raw: String(status ?? '').trim(),
    tone: 'slate',
    emoji: '•',
  };
};

export const normalizeStatusKey = stripDiacritics;

/** Đếm số PO của một trạng thái từ object statusCounts trả về API */
export const countStatus = (statusCounts, statusKey) => {
  const target = stripDiacritics(statusKey);
  let total = 0;
  Object.entries(statusCounts ?? {}).forEach(([status, count]) => {
    if (stripDiacritics(status).includes(target)) total += Number(count ?? 0);
  });
  return total;
};
