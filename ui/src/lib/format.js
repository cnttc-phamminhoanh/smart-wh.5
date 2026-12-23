import { getLang, localeOf, translate } from './i18n.jsx';

const cache = new Map();

const getFormatter = (kind, options) => {
  const locale = localeOf(getLang());
  const key = `${kind}:${locale}:${options ? JSON.stringify(options) : ''}`;
  if (!cache.has(key)) cache.set(key, new Intl.NumberFormat(locale, options));
  return cache.get(key);
};

const plainNumber = (value) => getFormatter('n', undefined).format(value);
const compactNumber = (value) => getFormatter('c', { maximumFractionDigits: 1 }).format(value);

export const formatNumber = (value) => {
  if (value === null || value === undefined || value === '') return '–';
  const number = Number(value);
  if (!Number.isFinite(number)) return '–';
  return plainNumber(number);
};

/** Số gọn cho thẻ thống kê: vi 1,2 Tr · 15,3 Tỷ — en 1.2M · 15.3B — zh 120万 · 1.5亿 */
export const formatCompact = (value) => {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number)) return '0';
  const abs = Math.abs(number);
  const lang = getLang();

  if (lang === 'zh') {
    const zh = (scaled, unit) => {
      const digits = Math.abs(scaled) >= 100 ? 0 : 1;
      return `${getFormatter('c', { maximumFractionDigits: digits }).format(scaled)}${unit}`;
    };
    if (abs >= 100_000_000) return zh(number / 100_000_000, '亿');
    if (abs >= 10_000) return zh(number / 10_000, '万');
    return plainNumber(number);
  }

  if (lang === 'en') {
    if (abs >= 1_000_000_000) return `${compactNumber(number / 1_000_000_000)}B`;
    if (abs >= 1_000_000) return `${compactNumber(number / 1_000_000)}M`;
    if (abs >= 1_000) return `${compactNumber(number / 1_000)}K`;
    return plainNumber(number);
  }

  if (abs >= 1_000_000_000) return `${compactNumber(number / 1_000_000_000)} Tỷ`;
  if (abs >= 1_000_000) return `${compactNumber(number / 1_000_000)} Tr`;
  if (abs >= 10_000) return `${getFormatter('c', { maximumFractionDigits: 0 }).format(number / 1_000)} N`;
  return plainNumber(number);
};

const toDate = (value) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/* Ngày luôn hiển thị dd/mm/yyyy ở cả 3 ngôn ngữ (không phụ thuộc locale của máy). */
const pad = (number) => String(number).padStart(2, '0');

/* Ngày hôm nay theo giờ máy, dạng yyyy-mm-dd để so sánh chuỗi. */
export const todayIso = () => {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

export const formatDate = (value) => {
  const date = toDate(value);
  if (!date) return '–';
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
};

export const formatDateTime = (value) => {
  const date = toDate(value);
  if (!date) return '–';
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

export const formatPercent = (value) => {
  if (value === null || value === undefined) return '–';
  const number = Number(value);
  if (!Number.isFinite(number)) return '–';
  const rounded = Math.round(number * 10) / 10;
  return `${plainNumber(rounded)}%`;
};

/** Tiền USD: $ 1.234,56 (vi) · $1,234.56 (en) · 1,234.56 $ (zh) — 2 số lẻ. */
export const formatUsd = (value) => {
  if (value === null || value === undefined || value === '') return '–';
  const number = Number(value);
  if (!Number.isFinite(number)) return '–';
  const text = getFormatter('n', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(number);
  return getLang() === 'zh' ? `${text} $` : `$ ${text}`;
};

/** Số tiền không kèm ký hiệu tiền tệ — dùng trong ô hẹp mà nhãn USD đã ghi sẵn. */
export const formatMoney = (value) => {
  if (value === null || value === undefined || value === '') return '–';
  const number = Number(value);
  if (!Number.isFinite(number)) return '–';
  return getFormatter('n', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(number);
};

/** Dương = trễ (cảnh báo đỏ), âm = còn hạn / về sớm (bình thường). */
export const gapTone = (value) => {
  if (value === null || value === undefined) return 'zero';
  const number = Number(value);
  if (!Number.isFinite(number)) return 'zero';
  if (number > 0) return 'late';
  if (number < 0) return 'early';
  return 'zero';
};

export const gapLabel = (value) => {
  if (value === null || value === undefined) return '–';
  const number = Number(value);
  if (!Number.isFinite(number)) return '–';
  if (number === 0) return '0';
  return number > 0 ? `+${number}` : String(number);
};

/**
 * Ghi chú ngắn cho GAP Days (dùng ở tooltip và phần chi tiết).
 * kind: 'su' = so với ngày NCC trả lời, 'pmc' = so với PMC Date.
 * received: hàng đã về hay chưa (chưa về thì âm nghĩa là còn n ngày tới hạn).
 */
export const gapNote = (value, { kind = 'su', received = true } = {}) => {
  const number = Number(value);
  if (value === null || value === undefined || !Number.isFinite(number) || number === 0) return null;
  const lang = getLang();
  const n = Math.abs(number);
  const target = translate(lang, kind === 'pmc' ? 'drawer.gapTargetPmc' : 'drawer.gapTargetSu');

  if (number > 0) return translate(lang, 'drawer.gapLate', { n, target });
  if (kind === 'pmc') return translate(lang, 'drawer.gapPmcEarly', { n });
  return received
    ? translate(lang, 'drawer.gapSuEarly', { n })
    : translate(lang, 'drawer.gapSuLeft', { n });
};
