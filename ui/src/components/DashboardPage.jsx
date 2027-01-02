import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertOctagon, AlertTriangle, ArrowDownToLine, BellRing, CalendarDays, CheckCircle2, ChevronDown,
  Clock,
  ExternalLink, FileSpreadsheet, GripVertical, HelpCircle, Package, PackagePlus, RefreshCw, Search,
  Shirt, Timer, ToyBrick, Trash2, TrendingDown, Truck, Undo2, Wallet, Warehouse, Wrench, X,
} from 'lucide-react';

import { api } from '../api.js';
import { useI18n } from '../lib/i18n.jsx';
import { useGuest } from '../lib/guest.jsx';
import useAutoRefresh from '../lib/useAutoRefresh.js';
import { formatCompact, formatDate, formatMoney, formatNumber, formatPercent, formatUsd } from '../lib/format.js';
import InboundBoardModal from './InboundBoardModal.jsx';

/**
 * Năm thẻ KPI bấm được: mỗi thẻ mở bảng chi tiết lấy đúng nguồn dữ liệu của thẻ đó
 * (tồn kho / tồn > 1 tháng → bi_stock; giao sớm, sắp về → phiếu mua hàng; fail → kho 154
 * + snapshot tháng trước) nên tổng của bảng luôn bằng số trên thẻ.
 */
const KPI_DETAIL_IDS = ['stock', 'early', 'aged', 'fail', 'incoming'];

/** Sáu thẻ KPI lấy số thật từ ERP/BI. */
const KPI_LIVE_IDS = ['empty', 'stock', 'early', 'aged', 'fail', 'incoming'];

/* Thứ tự hiển thị các thẻ trên dashboard: "giao sớm" đứng trước "tổng giá trị tồn kho". */
const KPI_ORDER = ['empty', 'early', 'stock', 'aged', 'fail', 'incoming'];

/** Mã kho + tên kho theo ngôn ngữ đang dùng: mã đậm ở trên, tên nhỏ nhạt ở dưới.
    Dùng chung cho cột "Kho" của bảng chi tiết và các dòng con xổ xuống theo kho. */
const whText = (code, t) => {
  const raw = String(code ?? '').trim();
  if (!raw) return null;
  const nameKey = `db.wh.${raw}`;
  const subKey = `db.wh.${raw}sub`;
  const name = t(nameKey);
  const sub = t(subKey);
  return {
    code: raw,
    name: name === nameKey ? '' : name,
    sub: sub === subKey ? '' : sub,
  };
};

const whCellNode = (code, t) => {
  const info = whText(code, t);
  if (!info) return <span className="db-muted">–</span>;
  const line = [info.name, info.sub].filter(Boolean).join(' ');
  return (
    <span className="db-cell-whname" title={line ? `${info.code} - ${line}` : info.code}>
      <b>{info.code}</b>
      {line && <small>{line}</small>}
    </span>
  );
};

/** Cột của bảng chi tiết: mỗi thẻ có bộ cột riêng, đúng những gì nguồn dữ liệu của thẻ
    có thể trả về. Rộng cố định theo px để tiêu đề luôn nằm gọn 1 dòng, riêng cột
    "Mã & tên hàng" co giãn theo chỗ trống. Bảng tự cuộn ngang khi cửa sổ hẹp. */
const STOCK_KPI_COLUMNS = [
  { key: 'style', label: 'db.col.style', width: 88 },
  { key: 'matLot', label: 'db.col.matLot', width: 176, code: true },
  { key: 'matType', label: 'db.col.matType', width: 96, wrap: true },
  { key: 'matNoName', label: 'db.col.matNoName', merged: true },
  /* Kho đang giữ lô: mã trên, tên nhỏ bên dưới — cùng kiểu với bảng chi tiết tồn kho. */
  { key: 'wh', label: 'db.col.wh', width: 96, whName: true },
  { key: 'whDate', label: 'db.col.poWh', width: 100, date: true },
  { key: 'days', label: 'db.col.days', width: 84, num: true },
  { key: 'qtyUnit', label: 'db.col.qty', width: 106, num: true, center: true },
  { key: 'usd', label: 'db.kpi.col.amount', width: 104, num: true, money: true },
];

const KPI_COLUMN_SETS = {
  /* Tồn kho và tồn > 1 tháng cùng là danh sách lô trong bi_stock. */
  stock: STOCK_KPI_COLUMNS,
  aged: STOCK_KPI_COLUMNS,
  early: [
    { key: 'style', label: 'db.col.style', width: 88 },
    { key: 'matNoName', label: 'db.col.matNoName', merged: true },
    { key: 'poNo', label: 'db.col.po', width: 124, code: true, po: true },
    /* Ngày PMC cần hàng và ngày NCC hẹn giao là 2 mốc khác nhau — để cạnh nhau cho dễ đối chiếu. */
    { key: 'pmcDate', label: 'db.col.pmc', width: 96, date: true },
    { key: 'dueDate', label: 'db.kpi.col.dueDate', width: 100, date: true },
    { key: 'rcvDate', label: 'db.kpi.col.rcvDate', width: 100, date: true },
    { key: 'qtyUnit', label: 'db.kpi.col.qtyUnit', width: 96, num: true, center: true },
    { key: 'earlyDays', label: 'db.kpi.col.early', width: 78, num: true },
    { key: 'amount', label: 'db.kpi.col.amount', width: 100, num: true, money: true },
  ],
  /* Thẻ lỗi có hộp thoại riêng (FailKpiPanel) nên không khai báo bộ cột ở đây. */
  incoming: [
    { key: 'poNo', label: 'db.col.po', width: 132, code: true, po: true },
    { key: 'matNoName', label: 'db.col.matNoName', merged: true },
    { key: 'dueDate', label: 'db.kpi.col.dueDate', width: 108, date: true },
    { key: 'qtyUnit', label: 'db.kpi.col.qtyUnit', width: 104, num: true, center: true },
  ],
};

/**
 * Màu lát theo năm trong các vòng tròn tồn kho.
 * Năm mới nhất giữ màu tím trung tính; hàng nằm kho càng lâu (năm cũ hơn) càng chuyển
 * sang màu cảnh báo: vàng → cam → đỏ. Luôn giữ chỗ cho STOCK_YEAR_SPAN năm gần nhất.
 */
const STOCK_YEAR_SPAN = 4;
/** Bấm vào cả vòng tròn thì lọc sẵn 2 năm gần nhất (mặc định hay xem); muốn 1 năm thì bấm ô số. */
const CARD_PICK_YEARS = 2;
const YEAR_COLOR = ['#a78bfa', '#f5c33b', '#ff8a3d', '#ef4d5e'];
/* Cùng tông nhưng đậm hơn để chữ/số đọc rõ trên nền trắng (màu gốc quá nhạt cho chữ 9px) */
const YEAR_INK = ['#7c5cd6', '#a97f0c', '#cc5f14', '#cf3444'];
/** Màu chấm (màu thật của năm) và màu chữ theo năm — dùng chung cho chú thích, dải chi tiết và khung tháng. */
const yearInk = (index) => YEAR_INK[Math.max(index, 0) % YEAR_INK.length];

/**
 * Nhóm hàng M1–M6 chính là 2 ký tự đầu của "Mã hàng" (cột Mã & tên hàng):
 * M1 = vật liệu bắt đầu bằng M1 (vải may quần áo trẻ em) ... M6.
 * Tên nhóm lấy từ i18n (`db.group.M1`…) để hiện đúng ngôn ngữ đang xem;
 * việc lọc vẫn dùng đúng 2 ký tự đầu của mã hàng.
 */
const groupLabel = (group, t) => {
  const label = t(`db.group.${group}`);
  return label.startsWith('db.group.') ? group : label;
};

const KPI_ICON = {
  empty: Warehouse,
  stock: Wallet,
  early: Truck,
  aged: Clock,
  fail: AlertTriangle,
  incoming: ArrowDownToLine,
};

const KPI_UNIT = { empty: 'slot', stock: 'usd', early: 'usd', aged: 'usd', fail: 'lot', incoming: 'lot' };

/**
 * Rê chuột qua lại giữa các biểu đồ: hiện thì ngay, ẩn thì chờ thêm một nhịp.
 * Nhờ vậy dải thông tin dưới biểu đồ không nhấp nháy (hiện rồi mất rồi hiện) khi
 * chuột lướt qua khe giữa hai cột / hai vòng tròn.
 * showDelay > 0 dùng cho khung nổi: phải dừng chuột một chút mới hiện, lướt nhanh thì không.
 */
const useHoverTip = ({ showDelay = 0, hideDelay = 110 } = {}) => {
  const [tip, setTip] = useState(null);
  const showTimer = useRef(0);
  const hideTimer = useRef(0);
  const show = useCallback((value) => {
    clearTimeout(hideTimer.current);
    clearTimeout(showTimer.current);
    if (!showDelay) {
      setTip(value);
      return;
    }
    showTimer.current = setTimeout(() => setTip(value), showDelay);
  }, [showDelay]);
  const hide = useCallback(() => {
    clearTimeout(showTimer.current);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setTip(null), hideDelay);
  }, [hideDelay]);
  /* Huỷ nhịp ẩn đang chờ — dùng khi chuột rời cột nhưng đã sang khung nổi của cột đó. */
  const hold = useCallback(() => {
    clearTimeout(hideTimer.current);
  }, []);
  useEffect(() => () => {
    clearTimeout(showTimer.current);
    clearTimeout(hideTimer.current);
  }, []);
  return [tip, show, hide, hold];
};

/** Ba chữ cái đầu của tháng theo tiếng Anh, dùng cho khung tháng của vòng tròn tồn kho. */
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const toMonthName = (raw, t, lang) => {
  const digits = String(raw ?? '').match(/\d+/)?.[0];
  if (!digits) return raw;
  return lang === 'zh' ? `${digits}月` : `${t('db.month')} ${digits}`;
};

/* Diễn giải mã kho trong ERP: tên kho lấy theo ngôn ngữ đang dùng (db.wh.*). */
const WH_CODES = ['101', '122', '154'];

const DETAIL_COLUMNS = {
  /* Bảng nằm nửa chiều rộng (~750px) với 10 cột. Khai báo theo % để khi cửa sổ hẹp
     (khoảng 1280px) bảng co lại theo khung thay vì bị cắt mất cột cuối. */
  receipts: [
    { key: 'info', label: 'db.col.info', width: '14.8%', info: true },
    { key: 'matNoName', label: 'db.col.matNoName', width: '13%', merged: true },
    { key: 'pmcDate', label: 'db.col.pmc', width: '9.6%', date: true },
    { key: 'supplyDate', label: 'db.col.supply', width: '9.6%', date: true },
    { key: 'rcvDate', label: 'db.col.rcv', width: '11%', date: true, sub: true },
    { key: 'amount', label: 'db.col.amount', width: '10.4%', num: true, money: true, center: true, title: 'db.col.amountFull' },
    { key: 'po', label: 'db.col.po', width: '14.4%', po: true },
    { key: 'gap', label: 'db.col.gap', width: '7.4%', gap: true, title: 'db.col.gapFull' },
    { key: 'status', label: 'db.col.status', width: '10.4%', status: true, center: true },
  ],
  stock: [
    { key: 'style', label: 'db.col.style', width: '12%' },
    { key: 'matLot', label: 'db.col.matLot', width: '13%' },
    { key: 'matType', label: 'db.col.matType', width: '10%' },
    { key: 'matNoName', label: 'db.col.matNoName', width: '17%', merged: true },
    { key: 'poWhDate', label: 'db.col.poWh', width: '17%', date: true },
    { key: 'days', label: 'db.col.days', width: '15%', num: true },
    { key: 'qty', label: 'db.col.qty', width: '16%', num: true },
  ],
};

/* Bảng tồn kho khi lấy từ ERP (bi_stock): có cột Style (cust_style) như câu SQL gốc.
   Số lô của ERP dài (ví dụ 250915006-54-G-F189) nên cột Mat Lot. rộng hơn bản Excel.
   Cột Kho cho biết hàng đang nằm ở 101 (kho chính) hay 122 (đã nhận, chưa chuyển sang 101). */
const STOCK_COLUMNS_ERP = [
  { key: 'info', label: 'db.col.info', width: '18%', info: true, lot: true },
  { key: 'matNoName', label: 'db.col.matNoName', width: '13%', merged: true },
  /* Cột Kho: mã kho ở dòng trên, tên kho (theo ngôn ngữ đang dùng) ở dòng dưới. */
  { key: 'wh', label: 'db.col.wh', width: '10.5%', whName: true },
  /* Gộp "Ngày nhập kho" và "Ngày tồn": ngày ở dòng trên, số ngày tồn ở dòng dưới. */
  { key: 'poWhDate', label: 'db.col.poWhDays', width: '13.5%', date: true, age: true, title: 'db.col.poWhDaysFull' },
  { key: 'qty', label: 'db.col.qty', width: '12.5%', num: true, unit: true, center: true },
  { key: 'lotDate', label: 'db.col.updDate', width: '12.5%', date: true, padLeft: true, title: 'db.col.updDateFull' },
  /* Ghi chú của bộ phận kinh doanh (lý do tồn trong bi_stock_reason). */
  { key: 'reason', label: 'db.col.salesNote', width: '10%', note: true, title: 'db.col.salesNoteFull' },
  { key: 'usd', label: 'db.col.amount', width: '10%', num: true, money: true, center: true, title: 'db.col.amountFull' },
];

/**
 * Hai bảng chi tiết nằm ngay trên trang dashboard (cuộn xuống dưới các biểu đồ).
 * Dữ liệu lấy theo từng trang từ /api/dashboard/detail nên mở trang vẫn nhẹ.
 */
function DetailTable({ type, month, onClearMonth, year, onClearYear, matGroup = '' }) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  /* Kho đang lọc ở bảng tồn kho: '' = tất cả, hoặc '101' / '122' / '154'. */
  const [whFilter, setWhFilter] = useState('');
  const [state, setState] = useState({ rows: [], total: 0, pages: 1, totals: {}, loading: true, source: 'excel' });
  const periodMonth = month?.key ?? year?.key ?? '';
  const periodKey = `${periodMonth}|${matGroup}`;
  const chip = month ?? year;

  useEffect(() => {
    const timer = setTimeout(() => {
      setTerm(query.trim());
      setPage(1);
    }, 280);
    return () => clearTimeout(timer);
  }, [query]);

  /* Bấm sang tháng / năm khác hoặc đổi kho thì bảng quay về trang 1. */
  useEffect(() => {
    setPage(1);
  }, [periodKey, whFilter]);

  useEffect(() => {
    const controller = new AbortController();
    setState((prev) => ({ ...prev, loading: true }));
    api.dashboardDetail(type, { q: term, page, pageSize: 50, month: periodMonth, matGroup, wh: whFilter }, controller.signal)
      .then((result) => setState({
        rows: result.rows ?? [],
        total: result.total ?? 0,
        pages: result.pages ?? 1,
        totals: result.totals ?? {},
        source: result.source ?? 'excel',
        loading: false,
      }))
      .catch((err) => {
        if (err.name !== 'AbortError') setState((prev) => ({ ...prev, loading: false }));
      });
    return () => controller.abort();
  }, [type, term, page, periodKey, periodMonth, matGroup, whFilter]);

  const isStock = type === 'stock';
  const columns = isStock && state.source === 'erp' ? STOCK_COLUMNS_ERP : DETAIL_COLUMNS[type];
  const totals = state.totals ?? {};

  const renderCell = (row, col) => {
    const value = row[col.key];
    /* Cột gộp "Thông tin hàng": nhập hàng = mã kiểu + loại vật tư,
       tồn kho = mã kiểu + loại vật tư + số lô (+ lý do tồn). */
    if (col.info) {
      const style = row.style || '–';
      const matType = String(row.matType ?? '').trim();
      const lot = col.lot ? String(row.matLot ?? '').trim() : '';
      return (
        <span
          className="db-cell-info"
          title={[style, matType, lot].filter(Boolean).join(' · ')}
        >
          <b>{style}</b>
          {matType && <small>{matType}</small>}
          {lot && <em>{lot}</em>}
        </span>
      );
    }
    if (col.merged) {
      const code = row.matNo || '–';
      const name = row.matName || '–';
      return (
        <span className="db-cell-stack" title={`${code} — ${name}`}>
          <b>{code}</b>
          <small>{name}</small>
        </span>
      );
    }
    if (col.date) {
      const base = formatDate(value);
      /* Lô chưa có phiếu nhận: ngày lấy từ sổ tồn, đánh dấu * để không ai tưởng là ngày phiếu nhận. */
      const text = row.noPin ? `${base}*` : base;
      /* Gộp ngày nhập kho + số ngày tồn trong cùng một ô. */
      if (col.age) {
        const days = row.days;
        return (
          <span className="db-cell-date" title={[base, row.noPin ? t('db.cell.noPin') : '', days !== null && days !== undefined ? `${formatNumber(days)} ${t('db.daysUnit')}` : ''].filter(Boolean).join(' · ')}>
            <span className={row.noPin ? 'db-cell-nopin' : undefined}>{text}</span>
            {days !== null && days !== undefined && (
              <small className="db-cell-age">{formatNumber(days)} {t('db.daysUnit')}</small>
            )}
          </span>
        );
      }
      const qty = Number(row.qty);
      if (!col.sub || !Number.isFinite(qty) || !qty) {
        return row.noPin
          ? <span className="db-cell-nopin" title={t('db.cell.noPin')}>{text}</span>
          : text;
      }
      const unit = row.unit ? ` ${row.unit}` : '';
      const amount = `${formatNumber(qty)}${unit}`;
      return (
        <span className="db-cell-date" title={amount}>
          <span>{text}</span>
          <small>{amount}</small>
        </span>
      );
    }
    if (col.money) {
      /* Tiền hiện đủ 2 số lẻ (trước đây làm tròn nên dòng nào lẻ dưới 0,5 USD bị hiện 0$). */
      return value === null || value === undefined || value === ''
        ? '–'
        : <span className="db-cell-money">{formatUsd(value)}</span>;
    }
    /* Cột "Ngày tạo lô": ngày tạo lô, tuổi lô và lý do tồn nằm chung một cột. */
    if (col.lotDate) {
      const dateText = value ? formatDate(value) : '–';
      const lotAge = row.lotAge;
      const reason = String(row.reason ?? '').replace(/\s+/g, ' ').trim();
      return (
        <span
          className="db-cell-lotdate"
          title={[dateText, lotAge !== null && lotAge !== undefined ? `${t('db.col.lotAge')}: ${formatNumber(lotAge)}` : '', reason && `${t('db.reason')}: ${reason}`].filter(Boolean).join(' · ')}
        >
          <span>{dateText}</span>
          {lotAge !== null && lotAge !== undefined && (
            <small>{formatNumber(lotAge)} {t('db.daysUnit')}</small>
          )}
          {reason && <em className="db-cell-reason">{reason}</em>}
        </span>
      );
    }
    /* Tồn kho: "Ngày tồn" (theo ngày nhập kho) và "Tuổi lô" (theo ngày tạo lô) là 2 cột riêng. */
    if (col.num && col.lotAge) {
      const lotDate = row.lotDate ? formatDate(row.lotDate) : '';
      const title = `${t('db.col.lotAge')}${lotDate ? ` · ${t('db.col.lotDate')}: ${lotDate}` : ''}`;
      return (
        <span className="db-cell-days" title={title}>
          {value === null || value === undefined ? '–' : formatNumber(value)}
        </span>
      );
    }
    /* Tồn kho: số lượng và đơn vị nằm cùng một hàng, in đậm để không bị bỏ qua. */
    if (col.num && col.unit) {
      if (value === null || value === undefined) return '–';
      return (
        <span className="db-cell-qty">
          <span>{formatNumber(value)}</span>
          {row.unit ? <small>{row.unit}</small> : null}
        </span>
      );
    }
    if (col.num) return value === null || value === undefined ? '–' : formatNumber(value);
    /* Cột Kho: hiện mã kho (101 / 122 / 154) ở dòng trên, tên kho ở dòng dưới.
       Bản cũ chỉ hiện tên nên người xem tìm mã 154 không thấy, dù hàng kho 154 vẫn có trong bảng. */
    if (col.whName) return whCellNode(value, t);
    /* Ghi chú của bộ phận kinh doanh: nhãn vàng nhạt, cắt đuôi bằng dấu …, rê chuột xem đầy đủ. */
    if (col.note) {
      const text = String(value ?? '').replace(/\s+/g, ' ').trim();
      if (!text) return <span className="db-muted">–</span>;
      return (
        <span className="db-cell-note" title={text}>
          <em className="db-cell-reason">{text}</em>
        </span>
      );
    }
    if (col.gap) {
      if (value === null || value === undefined) return '–';
      const tone = value < 0 ? 'is-early' : (value > 0 ? 'is-late' : '');
      return <span className={`db-gap ${tone}`}>{value > 0 ? `+${value}` : value}</span>;
    }
    if (col.status) {
      if (!value) return <span className="db-muted">–</span>;
      const tone = value === 'early' ? 'is-early' : (value === 'late' ? 'is-late' : 'is-ontime');
      return <span className={`db-pill ${tone}`}>{t(`db.status.${value}`)}</span>;
    }
    if (col.po) {
      return value
        ? <span className="db-cell-po" title={value}>{value}</span>
        : <span className="db-muted">–</span>;
    }
    if (col.wrap) return <span className="db-cell-clamp" title={value || ''}>{value || '–'}</span>;
    /* Số lô dài (241001002-1-G-Z261): cho xuống 2 dòng thay vì cắt mất phần đuôi. */
    if (col.lot) return <span className="db-cell-lot" title={value || ''}>{value || '–'}</span>;
    return <span className="db-cell-long" title={value || ''}>{value || '–'}</span>;
  };

  return (
    <section className="db-detail" id={`db-sec-${type}`}>
      <header className="db-detail-head">
        <div className="db-detail-title">
          <h3>{isStock ? t('db.detail.stock') : t('db.detail.receipts')}</h3>
          {chip && (
            <button
              type="button"
              className="db-month-chip"
              onClick={month ? onClearMonth : onClearYear}
              title={month ? t('db.detail.clearMonth') : t('db.detail.clearYear')}
            >
              {chip.label}
              <X size={11} />
            </button>
          )}
        </div>
        <div className="db-detail-tools">
          {/* Lọc theo kho đang giữ hàng (101 / 122 / 154) — nằm ngay cạnh ô tìm kiếm.
              Bấm lại kho đang chọn để bỏ lọc, quay về xem tất cả. */}
          {isStock && (
            <div className="db-wh-filter" role="group" aria-label={t('db.col.wh')}>
              <button
                type="button"
                className="db-wh-chip"
                data-on={whFilter ? undefined : 'true'}
                onClick={() => setWhFilter('')}
              >
                {t('db.detail.allWh')}
              </button>
              {WH_CODES.map((code) => (
                <button
                  key={code}
                  type="button"
                  className="db-wh-chip"
                  data-on={whFilter === code ? 'true' : undefined}
                  title={`${code} · ${t(`db.wh.${code}`)}`}
                  onClick={() => setWhFilter((prev) => (prev === code ? '' : code))}
                >
                  {code}
                </button>
              ))}
            </div>
          )}
          <label className="db-search">
            <Search size={13} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={isStock ? t('db.detail.searchStock') : t('db.detail.searchReceipts')}
            />
          </label>
        </div>
      </header>

      <div className="db-detail-body">
        <table className="db-table" data-kind={type}>
          <colgroup>
            {columns.map((col) => <col key={col.key} style={{ width: col.width }} />)}
          </colgroup>
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col.key} className={[col.num || col.gap ? 'is-num' : '', col.center ? 'is-mid' : '', col.money ? 'is-money' : '', col.po ? 'is-po' : '', col.padLeft ? 'is-padl' : ''].filter(Boolean).join(' ')} title={t(col.title ?? col.label)}>{t(col.label)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {state.rows.map((row, index) => (
              <tr key={`${row.matNo}-${row.matLot ?? row.rcvDate}-${index}`}>
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className={[
                      col.num || col.gap ? 'is-num' : '',
                      col.center ? 'is-mid' : '',
                      col.money ? 'is-money' : '',
                      col.po ? 'is-po' : '',
                      col.key === 'matNo' || col.key === 'style' || col.key === 'matLot' ? 'is-code' : '',
                      col.padLeft ? 'is-padl' : '',
                    ].filter(Boolean).join(' ')}
                  >
                    {renderCell(row, col)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!state.loading && state.rows.length === 0 && <div className="db-empty">{t('db.detail.empty')}</div>}
      </div>

      <footer className={isStock ? 'db-detail-foot is-stock' : 'db-detail-foot'}>
        <span className="db-pager">
          <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || state.loading}>‹</button>
          <em>{page} / {state.pages}</em>
          <button type="button" onClick={() => setPage((p) => Math.min(state.pages, p + 1))} disabled={page >= state.pages || state.loading}>›</button>
        </span>
        <span className="db-count">{state.loading && !state.rows.length ? '…' : t('db.detail.rows', { n: formatNumber(state.total) })}</span>
        {isStock ? (
          <>
            <span>{t('db.detail.totalQty')}: <b>{formatNumber(Math.round(totals.qty ?? 0))}</b></span>
            <span>{t('db.detail.totalAmount')}: <b>{formatUsd(totals.usd ?? 0)}</b></span>
            <span>{t('db.detail.daysAvg')}: <b>{formatNumber(totals.daysAvg ?? 0)}</b></span>
            <span>{t('db.detail.daysMax')}: <b>{formatNumber(totals.daysMax ?? 0)}</b></span>
          </>
        ) : (
          <>
            {/* Đếm theo DÒNG hàng của bảng. Một PO thường có nhiều dòng vật tư, nên số dòng
                luôn lớn hơn số PO trên biểu đồ — ghi thêm "Số PO" để không bị tưởng là lệch số. */}
            <span title={t('db.detail.countByRow')}>{t('db.detail.poCount')}: <b>{formatNumber(totals.pos ?? 0)}</b></span>
            <span title={t('db.detail.countByRow')}>{t('db.detail.earlyCount')}: <b>{formatNumber(totals.early)}</b></span>
            <span title={t('db.detail.countByRow')}>{t('db.detail.lateCount')}: <b>{formatNumber(totals.late)}</b></span>
            <span title={t('db.detail.gapAvgTip')}>{t('db.detail.gapAvg')}: <b>{formatNumber(totals.gapAvg ?? 0)}</b></span>
            <span>{t('db.detail.totalAmount')}: <b>{formatUsd(totals.amount ?? 0)}</b></span>
          </>
        )}
      </footer>
    </section>
  );
}
/**
 * Nhớ kết quả từng trang bảng KPI + gộp các lần gọi trùng nhau.
 * Nhờ vậy bấm thẻ chỉ gửi đúng 1 request (trước đây React chạy effect 2 lần nên có 1 request bị huỷ),
 * và mở lại cùng một bảng thì hiện ngay không phải chờ.
 */
const KPI_CACHE = new Map();
const KPI_PENDING = new Map();

function loadKpiDetail(params) {
  const key = `${params.kind}|${params.q}|${params.page}|${params.pageSize}|${params.group ?? ''}|${params.bucket ?? ''}|${params.mat ?? ''}|${params.year ?? ''}`;
  if (KPI_CACHE.has(key)) return Promise.resolve(KPI_CACHE.get(key));
  if (KPI_PENDING.has(key)) return KPI_PENDING.get(key);
  const request = api.kpiDetail(params)
    .then((data) => {
      if (KPI_CACHE.size > 60) KPI_CACHE.clear();
      KPI_CACHE.set(key, data);
      return data;
    })
    .finally(() => KPI_PENDING.delete(key));
  KPI_PENDING.set(key, request);
  return request;
}

/**
 * Biểu đồ của thẻ "giá trị lô giao sớm": 4 thẻ dọc theo mức giao sớm, mỗi thẻ một tổng số
 * và tách tiếp theo mã M của hai nhóm hàng (may mặc M1–M3, đồ chơi M4–M6).
 * Bấm tên mức sớm để lọc cả mức; bấm một mã M để lọc đúng mã đó trong mức ấy.
 */
const EARLY_SECTIONS = [
  { group: 'garment', mats: ['M1', 'M2', 'M3'] },
  { group: 'toy', mats: ['M4', 'M5', 'M6'] },
];
/** Icon cảnh báo ở góc phải mỗi thẻ giao sớm: càng sớm nhiều ngày càng gắt. */
const EARLY_BUCKET_ICONS = {
  lt7: Timer,
  '7to10': BellRing,
  '10to15': AlertTriangle,
  gt15: AlertOctagon,
};

function EarlyChart({ panel, pick, onPick }) {
  const { t } = useI18n();
  /* Số liệu đang xem: số lô hay giá trị tiền. */
  const [metric, setMetric] = useState('lots');
  const buckets = panel?.buckets ?? [];
  const cellAt = useMemo(() => new Map(
    (panel?.cells ?? []).map((cell) => [`${cell.mat}|${cell.bucket}`, cell]),
  ), [panel]);
  const amountOf = (key) => (metric === 'usd' ? (key?.amount ?? 0) : (key?.lots ?? 0));
  /* Trong thẻ nhỏ, giá trị chỉ in số (không kèm $) để cộng lại vẫn khớp số tổng. */
  const showTight = (key) => (metric === 'usd'
    ? formatMoney(key?.amount ?? 0)
    : formatNumber(key?.lots ?? 0));
  const cellOf = (mat, bucket) => cellAt.get(`${mat}|${bucket}`) ?? { lots: 0, amount: 0 };
  const isCellOn = (mat, bucket) => pick.mat === mat && pick.bucket === bucket;

  return (
    <section className="db-early">
      <header className="db-early-head">
        <h4>{t('db.early.title')}</h4>
        {/* Cụm bên phải: nhãn lọc đang bật (nếu có) rồi tới công tắc Số lô / Giá trị. */}
        <div className="db-early-right">
          {(pick.mat || pick.bucket) && (
            <button type="button" className="db-early-clear" onClick={() => onPick({ mat: '', bucket: '' })}>
              {pick.mat || ''}
              {pick.mat && pick.bucket ? ' · ' : ''}
              {pick.bucket ? t(`db.early.bucket.${pick.bucket}`) : ''}
              <X size={10} />
            </button>
          )}
          <div className="db-early-metric">
            {['lots', 'usd'].map((key) => (
              <button
                key={key}
                type="button"
                data-on={metric === key ? 'true' : undefined}
                onClick={() => setMetric(key)}
              >
                {t(`db.early.metric.${key}`)}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="db-early-grid">
        {buckets.map((bucket) => {
          const Warn = EARLY_BUCKET_ICONS[bucket.key];
          /* Cả thẻ là một nút: bấm chỗ nào trên thẻ cũng lọc mức sớm này, không phải nhắm
             đúng vào nhãn nhỏ như trước. Đang lọc riêng một mã M trong thẻ thì bấm thẻ là
             quay về lọc cả mức — chỉ khi thẻ đã là lựa chọn duy nhất thì bấm mới bỏ lọc,
             tránh việc bấm thẻ lại nhảy ra toàn bộ danh sách. */
          const onBucket = () => {
            if (pick.bucket === bucket.key && !pick.mat) {
              onPick({ mat: '', bucket: '' });
              return;
            }
            onPick({ mat: '', bucket: bucket.key });
          };
          return (
          <article
            className="db-early-bcard"
            data-bucket={bucket.key}
            data-on={pick.bucket === bucket.key ? 'true' : undefined}
            key={bucket.key}
            role="button"
            tabIndex={0}
            aria-pressed={pick.bucket === bucket.key && !pick.mat}
            title={`${t(`db.early.bucket.${bucket.key}`)} · ${formatNumber(bucket.lots)} ${t('db.unit.lot')} · ${formatUsd(bucket.amount)}`}
            onClick={onBucket}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onBucket();
              }
            }}
          >
            {/* Huy hiệu cảnh báo góc phải trên: nền nhạt cùng tông mức, viền mảnh — nhìn như
                một nhãn được thiết kế chứ không phải icon rời. */}
            <span className="db-early-ico" aria-hidden="true">
              {Warn ? <Warn size={12} strokeWidth={2.5} /> : null}
            </span>
            <span className="db-early-bt">
              {t(`db.early.bucket.${bucket.key}`)}
            </span>
            <div className="db-early-big">
              <b>{metric === 'usd' ? formatUsd(bucket.amount) : formatNumber(bucket.lots)}</b>
              {metric === 'lots' && <i>{t('db.unit.lot')}</i>}
            </div>
            <span className="db-early-sub">
              {metric === 'usd'
                ? `${formatNumber(bucket.lots)} ${t('db.unit.lot')}`
                : formatUsd(bucket.amount)}
            </span>
            <span className="db-early-div" />
            {EARLY_SECTIONS.map((section) => (
              <div className="db-early-grow" key={section.group}>
                <span className="db-early-gname">{t(`db.early.short.${section.group}`)}</span>
                <span className="db-early-gpills">
                  {section.mats.map((mat) => {
                    const cell = cellOf(mat, bucket.key);
                    const value = amountOf(cell);
                    return (
                      <button
                        key={mat}
                        type="button"
                        className="db-early-gpill"
                        data-on={isCellOn(mat, bucket.key) ? 'true' : undefined}
                        data-zero={value ? undefined : 'true'}
                        onClick={(event) => {
                          /* Bấm viên mã M thì chỉ lọc mã đó, không kích hoạt lọc cả thẻ. */
                          event.stopPropagation();
                          onPick(isCellOn(mat, bucket.key)
                            ? { mat: '', bucket: '' }
                            : { mat, bucket: bucket.key });
                        }}
                        title={`${mat} · ${t(`db.early.bucket.${bucket.key}`)} · ${formatNumber(cell.lots)} ${t('db.unit.lot')} · ${formatUsd(cell.amount)}`}
                      >
                        <span>{mat}</span>
                        <b>{value ? showTight(cell) : '–'}</b>
                      </button>
                    );
                  })}
                </span>
              </div>
            ))}
          </article>
          );
        })}
      </div>
    </section>
  );
}

/**
 * Biểu đồ của thẻ "tổng giá trị tồn kho" — theo đúng báo cáo BI của khách:
 * 6 mức tuổi tồn (> 365 / 90–365 / 30–90 / 15–30 / 7–15 / dưới 7 ngày) × mã hàng.
 * Hai khối (may mặc M1–M3 / đồ chơi M4–M6), mỗi khối 6 thẻ màu theo mức độ đáng lo,
 * đầu thẻ có icon cảnh báo. Thẻ chỉ cao 3 dòng mã M nên cả biểu đồ hiện trọn, không phải
 * cuộn.
 *
 * Rê chuột vào thẻ hoặc dòng mã M: hiện một thẻ nhỏ (không dùng tooltip mặc định của trình
 * duyệt) ghi số lô và tiền từng năm nhập kho, để người dùng đọc được ngay trong hộp thoại.
 * Bấm tên mức để lọc cả mức; bấm một dòng mã M để lọc mã × mức đó. Tổng ở góc phải =
 * M1–M6 + mã khác, đúng bằng tổng tiền của bảng chi tiết bên dưới.
 */
const STOCK_BUCKET_ICONS = {
  over365: AlertOctagon,
  d90: AlertTriangle,
  d30: TrendingDown,
  d15: BellRing,
  d7: Timer,
  normal: CheckCircle2,
};
/* Hai nhóm hàng: áo (may mặc) và khối đồ chơi — dùng icon nét mảnh cùng bộ với các icon khác
   trong thẻ, không dùng emoji để không lệch tông màu của bảng điều khiển. */
const STOCK_SECTIONS = [
  { group: 'garment', mats: ['M1', 'M2', 'M3'], Icon: Shirt },
  { group: 'toy', mats: ['M4', 'M5', 'M6'], Icon: ToyBrick },
];
const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;

/* Thẻ nhỏ hiện khi rê chuột: vẽ ra ngoài hộp thoại (portal) để không bị khung cuộn cắt mất,
   và tự né mép phải / mép dưới màn hình. */
function StockTip({ tip }) {
  if (!tip) return null;
  const width = 226;
  const height = 40 + tip.rows.length * 18;
  const left = tip.x + width + 18 > window.innerWidth ? tip.x - width - 12 : tip.x + 14;
  const top = tip.y + height + 14 > window.innerHeight ? tip.y - height - 10 : tip.y + 12;
  return createPortal(
    <div className="db-stock-tip" data-bucket={tip.tone} style={{ left, top, width }}>
      <div className="db-stock-tip-h">
        {/* Chấm màu cùng mức cảnh báo: nhìn thẻ nhỏ là biết đang xem mức nào. */}
        <i className="db-stock-tip-dot" aria-hidden="true" />
        <span>{tip.title}</span>
      </div>
      {tip.sub ? <div className="db-stock-tip-sub">{tip.sub}</div> : null}
      <div className="db-stock-tip-rows">
        {tip.rows.map((row) => (
          <div className="db-stock-tip-row" key={row.k} data-sum={row.sum ? 'true' : undefined}>
            <span>{row.k}</span>
            <b>{row.v}</b>
          </div>
        ))}
      </div>
    </div>,
    document.body,
  );
}

function StockChart({ panel, pick, onPick }) {
  const { t } = useI18n();
  const [tip, setTip] = useState(null);
  /* Chỉ hiện MỘT dãy 6 thẻ tại một thời điểm; hai nút chuyển qua lại may mặc ↔ đồ chơi.
     Nhờ vậy biểu đồ thấp lại, bảng chi tiết bên dưới có thêm chỗ. */
  const [sectionKey, setSectionKey] = useState('garment');
  const section = STOCK_SECTIONS.find((item) => item.group === sectionKey) ?? STOCK_SECTIONS[0];
  const buckets = useMemo(() => panel?.buckets ?? [], [panel]);
  const years = useMemo(() => panel?.years ?? [], [panel]);
  const cellAt = useMemo(() => new Map(
    (panel?.cells ?? []).map((cell) => [`${cell.mat}|${cell.bucket}|${cell.year}`, cell]),
  ), [panel]);
  /* Từng kho của một dòng mã M trong một mức tuổi tồn — để xổ xuống xem hàng nằm kho nào. */
  const whAt = useMemo(() => {
    const map = new Map();
    (panel?.whCells ?? []).forEach((cell) => {
      const key = `${cell.mat}|${cell.bucket}`;
      map.set(key, [...(map.get(key) ?? []), cell]);
    });
    return map;
  }, [panel]);
  /* Danh sách kho của từng dòng M mở sẵn khi biểu đồ hiện; chỉ dòng nào người dùng bấm
     thu gọn mới được đưa vào đây. Để tập "đã đóng" thay vì "đã mở" thì dữ liệu kho nạp
     chậm sau cũng tự mở đúng mặc định mà không cần biết khoá trước. */
  const [closedWh, setClosedWh] = useState(() => new Set());
  const toggleWh = (key) => setClosedWh((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  /* Các dòng đang xem mà mã nằm từ 2 kho — nút "xem chi tiết" mở/thu gọn cả loạt. */
  const expandables = useMemo(() => buckets.flatMap((bucket) => section.mats
    .map((mat) => `${mat}|${bucket.key}`)
    .filter((key) => (whAt.get(key)?.length ?? 0) > 1)), [buckets, section, whAt]);
  const allOpen = expandables.length > 0 && expandables.every((key) => !closedWh.has(key));
  const toggleAllWh = () => setClosedWh(allOpen
    ? new Set([...closedWh, ...expandables])
    : new Set([...closedWh].filter((key) => !expandables.includes(key))));

  /* Một ô trên thẻ gộp các năm nhập kho lại thành một con số, kèm số lô cho thẻ nhỏ. */
  const amountAt = (mat, bucketKey) => round2(years
    .reduce((sum, year) => sum + (cellAt.get(`${mat}|${bucketKey}|${year}`)?.amount ?? 0), 0));
  const lotsAt = (mat, bucketKey) => years
    .reduce((sum, year) => sum + (cellAt.get(`${mat}|${bucketKey}|${year}`)?.lots ?? 0), 0);
  /* Mỗi khối có tổng riêng cho từng mức tuổi, đúng như báo cáo BI: cộng 3 mã M của khối. */
  const sectionAmount = (section, bucketKey) => round2(section.mats
    .reduce((sum, mat) => sum + amountAt(mat, bucketKey), 0));
  const sectionLots = (section, bucketKey) => section.mats
    .reduce((sum, mat) => sum + lotsAt(mat, bucketKey), 0);
  const place = (event, next) => setTip({ ...next, x: event.clientX, y: event.clientY });
  const move = (event) => setTip((prev) => (prev ? { ...prev, x: event.clientX, y: event.clientY } : prev));

  /* Năm không có lô nào thì ghi "–" cho gọn mắt, không hiện $ 0,00. */
  const yearCell = (value) => ({ v: value ? formatUsd(value) : '–' });

  /* Thẻ nhỏ của một thẻ mức tuổi: tên mức, dải ngày, số lô của khối và tiền từng năm. */
  const cardTip = (section, bucket) => ({
    tone: bucket.key,
    title: t(`db.stock.status.${bucket.key}`),
    sub: `${t(`db.stock.range.${bucket.key}`)} · ${formatNumber(sectionLots(section, bucket.key))} ${t('db.unit.lot')}`,
    rows: [
      /* Nhãn ngắn "M1–M3" / "M4–M6" cho vừa một dòng, không xuống hàng. Dòng này là tổng của
         3 mã nên tách hẳn khỏi danh sách năm bên dưới. */
      {
        k: `${section.mats[0]}–${section.mats[section.mats.length - 1]}`,
        v: formatUsd(sectionAmount(section, bucket.key)),
        sum: true,
      },
      ...years.map((year) => ({
        k: String(year),
        ...yearCell(round2(section.mats
          .reduce((sum, mat) => sum + (cellAt.get(`${mat}|${bucket.key}|${year}`)?.amount ?? 0), 0))),
      })),
    ],
  });

  /* Thẻ nhỏ của một dòng mã M: số lô và tiền từng năm của đúng mã đó trong mức tuổi này. */
  const matTip = (mat, bucket) => ({
    tone: bucket.key,
    title: `${mat} · ${t(`db.stock.status.${bucket.key}`)}`,
    sub: `${t(`db.stock.range.${bucket.key}`)} · ${formatNumber(lotsAt(mat, bucket.key))} ${t('db.unit.lot')}`,
    rows: years.map((year) => ({
      k: String(year),
      ...yearCell(cellAt.get(`${mat}|${bucket.key}|${year}`)?.amount ?? 0),
    })),
  });

  return (
    <section className="db-stock">
      <header className="db-stock-head">
        <h4>{t('db.stock.title')}</h4>
        <div className="db-stock-right">
          {(pick.mat || pick.bucket || pick.year) && (
            <button type="button" className="db-early-clear" onClick={() => onPick({ mat: '', bucket: '', year: '' })}>
              {[pick.mat === 'other' ? t('db.stock.otherShort') : pick.mat,
                pick.bucket ? t(`db.stock.status.${pick.bucket}`) : '', pick.year]
                .filter(Boolean).join(' · ')}
              <X size={10} />
            </button>
          )}
        </div>
        {/* Hai nút chuyển nhóm hàng: may mặc (M1–M3) và đồ chơi (M4–M6) — để cùng dòng tiêu đề
            cho gọn, không chiếm thêm một dòng trống phía trên các thẻ. Chip lọc đang bật nằm
            TRƯỚC hai nút này để mắt đọc "đang lọc gì → đang xem nhóm nào". */}
        <div className="db-stock-tabs" role="tablist" aria-label={t('db.stock.title')}>
          {STOCK_SECTIONS.map((item) => (
            <button
              type="button"
              role="tab"
              key={item.group}
              className="db-stock-tab"
              data-on={item.group === section.group ? 'true' : undefined}
              aria-selected={item.group === section.group}
              onClick={() => {
                setSectionKey(item.group);
                setTip(null);
              }}
            >
              <item.Icon size={12} strokeWidth={2.4} />
              <span>{t(`db.stock.section.${item.group}`)}</span>
            </button>
          ))}
        </div>
        {/* Xem chi tiết theo kho cho MỌI dòng M đang xem (chỉ dòng nằm từ 2 kho) — để cuối dòng
            tiêu đề như một hành động phụ, không tranh chỗ với chip lọc và hai nút chuyển nhóm. */}
        {expandables.length > 0 && (
          <button
            type="button"
            className="db-stock-expall"
            data-on={allOpen ? 'true' : undefined}
            onClick={toggleAllWh}
          >
            <span>{allOpen ? t('db.stock.whAllClose') : t('db.stock.whAllOpen')}</span>
            <ChevronDown size={10} strokeWidth={3} />
          </button>
        )}
      </header>

      <div className="db-stock-grid">
        {buckets.map((bucket) => {
          const Icon = STOCK_BUCKET_ICONS[bucket.key];
          return (
            <article className="db-stock-card" data-bucket={bucket.key} key={bucket.key}>
              <button
                type="button"
                className="db-stock-ht"
                data-on={pick.bucket === bucket.key && !pick.mat ? 'true' : undefined}
                onClick={() => onPick({ mat: '', bucket: pick.bucket === bucket.key ? '' : bucket.key, year: '' })}
                onMouseEnter={(event) => place(event, cardTip(section, bucket))}
                onMouseMove={move}
                onMouseLeave={() => setTip(null)}
                onBlur={() => setTip(null)}
              >
                {Icon ? <Icon size={11} /> : null}
                <span>{t(`db.stock.status.${bucket.key}`)}</span>
                {/* Dải ngày để cùng dòng với tên mức (không xuống hàng), chữ nhỏ và
                    nhạt hơn để tên mức vẫn là thứ đập vào mắt trước. */}
                <em>{t(`db.stock.range.${bucket.key}`)}</em>
              </button>
              <div className="db-stock-amtrow">
                <div className="db-stock-big">{formatUsd(sectionAmount(section, bucket.key))}</div>
                {/* Số lô của đúng mức tuổi này — lấp khoảng trống bên phải con số và cho biết
                    quy mô, cùng số đang hiện trong thẻ nhỏ khi rê chuột. */}
                <span className="db-stock-lots">
                  {formatNumber(sectionLots(section, bucket.key))} {t('db.unit.lot')}
                </span>
              </div>
              <div className="db-stock-div" />
              {section.mats.map((mat) => {
                const amount = amountAt(mat, bucket.key);
                const on = pick.mat === mat && pick.bucket === bucket.key && !pick.year;
                const rowKey = `${mat}|${bucket.key}`;
                const whList = whAt.get(rowKey) ?? [];
                const open = !closedWh.has(rowKey);
                /* Một kho thì ghi luôn tên kho trên dòng M; nhiều kho thì xổ xuống từng dòng. */
                const onlyInfo = whList.length === 1 ? whText(whList[0].st, t) : null;
                const onlyText = onlyInfo ? [onlyInfo.name, onlyInfo.sub].filter(Boolean).join(' ') : '';
                return (
                  <div className="db-stock-mblock" key={mat} data-zero={amount ? undefined : 'true'}>
                    <div className="db-stock-mrowwrap">
                      <button
                        type="button"
                        className="db-stock-mrow"
                        data-on={on ? 'true' : undefined}
                        onClick={() => onPick(on
                          ? { mat: '', bucket: '', year: '' }
                          : { mat, bucket: bucket.key, year: '' })}
                        onMouseEnter={(event) => place(event, matTip(mat, bucket))}
                        onMouseMove={move}
                        onMouseLeave={() => setTip(null)}
                        onBlur={() => setTip(null)}
                      >
                        {/* Số lô của đúng mã này: huy hiệu nhỏ nằm ở góc trên bên phải mã M. */}
                        <span className="db-stock-matbox">
                          <span className="db-stock-mat">{mat}</span>
                          {lotsAt(mat, bucket.key) > 0 && (
                            <em
                              className="db-stock-mlots"
                              title={`${formatNumber(lotsAt(mat, bucket.key))} ${t('db.unit.lot')}`}
                            >
                              {formatNumber(lotsAt(mat, bucket.key))}
                            </em>
                          )}
                        </span>
                        {onlyText && <small className="db-stock-matwh">{onlyText}</small>}
                        <b>{amount ? formatUsd(amount) : '–'}</b>
                      </button>
                      {whList.length > 1 && (
                        <button
                          type="button"
                          className="db-stock-mexp"
                          data-on={open ? 'true' : undefined}
                          aria-expanded={open}
                          title={t('db.stock.whOpen')}
                          onClick={() => toggleWh(rowKey)}
                        >
                          <ChevronDown size={10} strokeWidth={3} />
                        </button>
                      )}
                    </div>
                    {open && whList.length > 1 && (
                      <ul className="db-stock-whlist">
                        {whList.map((cell) => {
                          const info = whText(cell.st, t);
                          const name = info ? [info.name, info.sub].filter(Boolean).join(' ') : '';
                          return (
                            <li className="db-stock-whrow" key={cell.st}>
                              <span className="db-stock-whcode">{cell.st}</span>
                              {name && <small className="db-stock-whname">{name}</small>}
                              <em className="db-stock-whlots">
                                {formatNumber(cell.lots)} {t('db.unit.lot')}
                              </em>
                              <b>{formatUsd(cell.amount)}</b>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
              })}
            </article>
          );
        })}
      </div>

      <StockTip tip={tip} />
    </section>
  );
}

/**
 * Kéo hộp thoại bằng thanh tiêu đề, dùng chung cho mọi popup KPI.
 *
 * Lưu ý về lỗi "giật giật, mờ mờ": nếu người dùng đang bôi đen chữ trong hộp rồi nắm thanh
 * tiêu đề kéo, trình duyệt sẽ hiểu là kéo "khối chữ đang chọn" (hiện ảnh ma mờ và giật).
 * Vì vậy khi bắt đầu kéo ta xoá vùng chọn và chặn thao tác mặc định của chuột.
 */
function useModalDrag() {
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const from = useRef(null);
  const modalRef = useRef(null);
  /* Giữ hộp thoại trong tầm nhìn: ngang thì canh giữa nên chỉ dịch được trong khoảng trống
     mỗi bên; dọc thì cho kéo xuống khá sâu (để lộ hàng thẻ KPI phía trên) nhưng luôn còn
     ít nhất 200px hộp thoại trên màn hình, không mất hút. */
  const clamp = (x, y) => {
    const el = modalRef.current;
    if (!el) return { x, y };
    const top = (window.innerHeight - el.offsetHeight) / 2;
    const side = Math.max(0, (window.innerWidth - el.offsetWidth) / 2 - 8);
    const minY = 8 - top;
    const maxY = Math.max(minY, window.innerHeight - 200 - top);
    return {
      x: Math.min(side, Math.max(-side, x)),
      y: Math.min(maxY, Math.max(minY, y)),
    };
  };
  return {
    offset,
    modalRef,
    style: { transform: `translate(${offset.x}px, ${offset.y}px)` },
    headProps: {
      onPointerDown: (event) => {
        if (event.button !== 0) return;
        if (event.target.closest('input,textarea,button,a,label,select')) return;
        window.getSelection?.()?.removeAllRanges();
        event.preventDefault();
        from.current = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      },
      onPointerMove: (event) => {
        const start = from.current;
        if (!start) return;
        setOffset(clamp(start.ox + event.clientX - start.x, start.oy + event.clientY - start.y));
      },
      onPointerUp: (event) => {
        if (!from.current) return;
        from.current = null;
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      },
      onPointerCancel: (event) => {
        if (!from.current) return;
        from.current = null;
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      },
    },
  };
}

/**
 * Bảng chi tiết mở ra khi bấm một thẻ KPI (tồn kho / giao sớm / tồn > 1 tháng / sắp về 1 tuần).
 * Dữ liệu lấy từ /api/dashboard/kpi/detail (mua hàng thật trong ERP), mỗi trang 50 dòng.
 */
function KpiDetailPanel({ kind, onClose }) {
  const { t, lang } = useI18n();
  const guest = useGuest();
  const drag = useModalDrag();
  const [query, setQuery] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  /* Biểu đồ đang bấm: mã M + mức (mức sớm của thẻ giao sớm, mức tuổi tồn của thẻ tồn kho)
     + năm nhập kho (chỉ thẻ tồn kho mới có năm). */
  const [pick, setPick] = useState({ mat: '', bucket: '', year: '' });
  const [state, setState] = useState({
    rows: [], total: null, pages: 1, totalAmount: 0, panel: null, loading: true,
  });

  useEffect(() => {
    const timer = setTimeout(() => {
      setTerm(query.trim());
      setPage(1);
    }, 280);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    setPage(1);
    setPick({ mat: '', bucket: '', year: '' });
  }, [kind]);

  useEffect(() => {
    let alive = true;
    setState((prev) => ({ ...prev, loading: true }));
    loadKpiDetail({
      kind, q: term, page, pageSize: 50, mat: pick.mat, bucket: pick.bucket, year: pick.year,
    })
      .then((result) => {
        if (!alive) return;
        setState({
          rows: result.rows ?? [],
          total: result.total ?? 0,
          pages: result.pages ?? 1,
          totalAmount: result.totalAmount ?? 0,
          panel: result.panel ?? null,
          loading: false,
        });
      })
      .catch(() => {
        if (alive) setState((prev) => ({ ...prev, loading: false }));
      });
    return () => { alive = false; };
  }, [kind, term, page, pick.mat, pick.bucket, pick.year]);

  /* Bấm lại đúng ô đang chọn (hoặc nút X) thì bỏ lọc. */
  const togglePick = (next) => {
    setPage(1);
    setPick((current) => (
      current.mat === next.mat && current.bucket === next.bucket && current.year === next.year
        ? { mat: '', bucket: '', year: '' }
        : next
    ));
  };

  /* Mỗi thẻ có bộ cột riêng, khớp với dữ liệu mà API trả về cho thẻ đó. */
  const columns = useMemo(() => KPI_COLUMN_SETS[kind] ?? KPI_COLUMN_SETS.stock, [kind]);

  /**
   * Xuất Excel bảng chi tiết đang xem: cùng ô tìm kiếm và ô biểu đồ đang bấm,
   * nên file tải về khớp đúng những dòng trên màn hình.
   */
  const exportExcel = () => {
    const link = document.createElement('a');
    link.href = api.kpiExportUrl({
      kind,
      q: term,
      mat: pick.mat,
      bucket: pick.bucket,
      year: pick.year,
      lang,
    });
    link.click();
  };
  /* Khách chỉ xem: máy chủ đã chặn tải file, nên ẩn luôn nút cho khỏi bấm rồi báo lỗi. */
  const canExport = !guest && (kind === 'stock' || kind === 'early');

  /* Nội dung ô có phân tách màu: tiền đậm, số PO tím, % lỗi và số ngày là "nhãn" màu
     để liếc qua là thấy lô nào đáng chú ý. */
  const cellNode = (row, col) => {
    const value = row[col.key];
    if (col.merged) {
      const code = row.matNo || '–';
      const name = row.matName || '–';
      return (
        <span className="db-cell-stack" title={`${code} — ${name}`}>
          <b>{code}</b>
          <small>{name}</small>
        </span>
      );
    }
    if (col.money) return <b className="db-kpi-amt">{formatUsd(value)}</b>;
    /* Kho đang giữ lô: mã trên, tên nhỏ bên dưới (giống bảng chi tiết tồn kho). */
    if (col.whName) return whCellNode(value, t);
    if (col.date) {
      if (!value) return '–';
      /* Lô chưa có phiếu nhận: ngày lấy từ sổ tồn, đánh dấu * cho rõ nguồn. */
      return row.noPin
        ? <span className="db-cell-nopin" title={t('db.cell.noPin')}>{formatDate(value)}*</span>
        : formatDate(value);
    }
    if (col.key === 'qtyUnit') {
      const qty = row.qty;
      if (qty === null || qty === undefined) return <span className="db-kpi-nil">–</span>;
      return (
        <>
          <b className="db-kpi-qty">{formatNumber(qty)}</b>
          {row.unit ? <i className="db-kpi-unit">{row.unit}</i> : null}
        </>
      );
    }
    if (col.key === 'failPct') {
      const pct = Number(value) || 0;
      if (pct <= 0) return <span className="db-kpi-mute">0%</span>;
      const tone = pct >= 5 ? 'bad' : 'warn';
      return <span className="db-kpi-pill" data-tone={tone}>{formatPercent(pct)}</span>;
    }
    if (col.key === 'earlyDays') {
      if (!value) return <span className="db-kpi-nil">–</span>;
      return <span className="db-kpi-pill" data-tone="early">+{formatNumber(value)}</span>;
    }
    if (col.key === 'stockDays' || col.key === 'days') {
      if (value === null || value === undefined) return <span className="db-kpi-nil">–</span>;
      /* Chỉ tô màu khi đã tồn lâu, số nhỏ để chữ thường cho đỡ rối mắt */
      if (value <= 30) return <span className="db-kpi-mute">{formatNumber(value)}</span>;
      return <span className="db-kpi-pill" data-tone={value > 90 ? 'bad' : 'warn'}>{formatNumber(value)}</span>;
    }
    if (col.num) return value === null || value === undefined ? <span className="db-kpi-nil">–</span> : formatNumber(value);
    if (!value) return <span className="db-kpi-nil">–</span>;
    return value;
  };

  /* Phím Esc đóng bảng, quen tay như các hộp thoại khác */
  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  return createPortal(
    <div className="po-modal-root" role="dialog" aria-modal="true" aria-label={t(`db.kpi.${kind}`)}>
      <div className="po-modal-backdrop" onClick={onClose} aria-hidden="true" />
      <section className="po-modal db-kpi-modal" data-kind={kind} ref={drag.modalRef} style={drag.style}>
        <header className="db-kpi-head" {...drag.headProps} title={t('db.fail.dragHint')}>
          <GripVertical size={13} className="db-kpi-grip" />
          <h3>{t(`db.kpi.${kind}`)}</h3>
          <span className="db-kpi-total">
            {state.total === null ? '…' : formatNumber(state.total)} {t('db.kpi.count')}
          </span>
          {state.totalAmount > 0 && (
            <span className="db-kpi-sum">{formatUsd(state.totalAmount)}</span>
          )}
          <span className="db-kpi-head-end">
            <button type="button" className="db-kpi-close" onClick={onClose} title={t('db.kpi.close')}>
              <X size={13} />
            </button>
          </span>
        </header>
        {kind === 'early' && state.panel && (
          <EarlyChart panel={state.panel} pick={pick} onPick={togglePick} />
        )}
        {kind === 'stock' && state.panel && (
          <StockChart panel={state.panel} pick={pick} onPick={togglePick} />
        )}
        {/* Tiêu đề bảng chi tiết + số dòng bên trái, ô tìm kiếm bên phải — cả hai nằm sát
            ngay trên bảng để thấy rõ ô tìm lọc chính bảng này. */}
        <div className="db-kpi-tools">
          <h4 className="db-kpi-tools-title">
            {t('db.kpi.tableTitle')}
            <span className="db-kpi-tools-count">
              {state.total === null ? '…' : t('db.detail.rows', { n: formatNumber(state.total) })}
            </span>
          </h4>
          <div className="db-kpi-tools-right">
            <label className="db-search db-kpi-search">
              <Search size={13} />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('db.kpi.search')}
              />
            </label>
            {canExport && (
              <button
                type="button"
                className="db-kpi-export"
                onClick={exportExcel}
                title={t('db.kpi.exportTitle')}
              >
                <FileSpreadsheet size={13} />
                <span>{t('table.export')}</span>
              </button>
            )}
          </div>
        </div>
        <div className="db-kpi-body">
          <table className="db-table db-kpi-table">
            <colgroup>
              {columns.map((col) => (
                <col key={col.key} style={col.width ? { width: `${col.width}px` } : undefined} />
              ))}
            </colgroup>
            <thead>
              <tr>
                {columns.map((col) => (
                  <th key={col.key} className={[col.num ? 'is-num' : '', col.center ? 'is-mid' : '', col.key === 'qtyUnit' ? 'is-qty' : ''].filter(Boolean).join(' ')}>{t(col.label)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {state.loading && state.rows.length === 0
                ? Array.from({ length: 9 }, (_, index) => (
                  <tr key={`skeleton-${index}`} className="is-skeleton">
                    {columns.map((col) => <td key={col.key}><span /></td>)}
                  </tr>
                ))
                : state.rows.map((row, index) => (
                  <tr key={`${row.poNo}-${row.matNo}-${index}`}>
                    {columns.map((col) => (
                      <td
                        key={col.key}
                        title={typeof row[col.key] === 'string' ? row[col.key] : undefined}
                        className={[
                          col.num ? 'is-num' : '',
                          col.center ? 'is-mid' : '',
                          col.code ? 'is-code' : '',
                          col.po ? 'is-po' : '',
                          col.date ? 'is-date' : '',
                          col.key === 'qtyUnit' ? 'is-qty' : '',
                          col.key === 'source' ? 'is-src' : '',
                        ].filter(Boolean).join(' ')}
                      >
                        {cellNode(row, col)}
                      </td>
                    ))}
                  </tr>
                ))}
            </tbody>
          </table>
          {!state.loading && state.rows.length === 0 && <div className="db-empty">{t('db.kpi.none')}</div>}        </div>
        <footer className="db-detail-foot">
          <span className="db-pager">
            <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || state.loading}>‹</button>
            <em>{page} / {state.pages}</em>
            <button type="button" onClick={() => setPage((p) => Math.min(state.pages, p + 1))} disabled={page >= state.pages || state.loading}>›</button>
          </span>
        </footer>
      </section>
    </div>,
    document.body,
  );
}

/* Bảng lô lỗi (kế hoạch xử lý + tuổi tồn + chi tiết) nhớ 60 giây: mở/đóng liên tục không chờ. */
const FAIL_CACHE = { at: 0, data: null, pending: null };
function loadFailPanel() {
  if (FAIL_CACHE.data && Date.now() - FAIL_CACHE.at < 60000) return Promise.resolve(FAIL_CACHE.data);
  if (FAIL_CACHE.pending) return FAIL_CACHE.pending;
  FAIL_CACHE.pending = api.failPanel()
    .then((data) => {
      FAIL_CACHE.data = data;
      FAIL_CACHE.at = Date.now();
      return data;
    })
    .finally(() => { FAIL_CACHE.pending = null; });
  return FAIL_CACHE.pending;
}

/* Mỗi nhóm giải pháp có một icon riêng để phân biệt bằng hình, không dựa vào màu
   (màu đỏ/cam/vàng/xanh đã dành cho mức cảnh báo tuổi tồn). */
const FAIL_PLAN_ICONS = {
  aod: CheckCircle2,
  rework: Wrench,
  replaced: PackagePlus,
  return: Undo2,
  scrap: Trash2,
  none: HelpCircle,
};

/* Trang nghiệp vụ để các bộ phận cập nhật giải pháp xử lý cho từng lô hàng lỗi.
   Trỏ qua đường dẫn tương đối để không lộ địa chỉ máy chủ nội bộ trong file JS công khai
   và để link vẫn mở được khi ứng dụng chạy HTTPS. nginx chuyển tiếp /fail-materials/
   sang máy 172.18.1.12:4003 (xem deploy/nginx-smart-wh.conf). */
const FAIL_SOLUTION_URL = '/fail-materials/';

/* Ngưỡng chia nhóm tuổi — giữ đúng như câu SQL và như file Excel xuất ra. */
const FAIL_AGE_FILTERS = {
  over3m: (age) => age !== null && age > 90,
  m1to3: (age) => age !== null && age > 30 && age <= 90,
  over15d: (age) => age !== null && age > 15 && age <= 30,
  under15d: (age) => age !== null && age <= 15,
};

/* Bảng chi tiết lô lỗi: 10 cột (tên hàng và mã hàng gộp chung), khai báo theo % để co giãn. */
const FAIL_COLUMNS = [
  { key: 'item', label: 'db.fail.col.item', width: '19%' },
  { key: 'matLot', label: 'db.fail.col.lot', width: '13%', code: true },
  { key: 'date', label: 'db.fail.col.date', width: '7.2%', date: true },
  { key: 'age', label: 'db.fail.col.age', width: '4.8%', num: true, center: true },
  { key: 'qtyUnit', label: 'db.fail.col.qty', width: '7.6%', center: true },
  { key: 'usd', label: 'db.fail.col.value', width: '7.2%', money: true },
  { key: 'solution', label: 'db.fail.col.solution', width: '22%' },
  { key: 'style', label: 'db.fail.col.style', width: '6.8%' },
  { key: 'buyer', label: 'db.fail.col.buyer', width: '5.2%' },
  { key: 'category', label: 'db.fail.col.category', width: '6%' },
];

const pad2 = (value) => String(value).padStart(2, '0');

/** Đổi Date → chuỗi yyyy-mm-dd (đúng định dạng dữ liệu của bảng). */
const ymd = (date) => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;

/**
 * Ô chọn ngày tự vẽ, thay cho lịch mặc định của trình duyệt (lịch đó xấu và lệch theme).
 * Bấm ô → mở lịch tháng ngay phía trên, chọn ngày là đóng; có nút "Hôm nay" và "Xoá".
 */
function DateField({
  value, onChange, placeholder, min = '', max = '',
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(() => {
    const base = value ? new Date(`${value}T00:00:00`) : new Date();
    return { y: base.getFullYear(), m: base.getMonth() };
  });
  const wrap = useRef(null);

  useEffect(() => {
    if (!open) return () => {};
    const onDoc = (event) => { if (!wrap.current?.contains(event.target)) setOpen(false); };
    /* Esc đóng lịch trước, không đóng cả hộp thoại (chặn ở pha capture). */
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const today = ymd(new Date());
  const first = new Date(cursor.y, cursor.m, 1);
  const lead = (first.getDay() + 6) % 7; /* tuần bắt đầu thứ Hai */
  const total = new Date(cursor.y, cursor.m + 1, 0).getDate();
  const cells = [...Array(lead).fill(0), ...Array.from({ length: total }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(0);

  const shift = (delta) => {
    const next = new Date(cursor.y, cursor.m + delta, 1);
    setCursor({ y: next.getFullYear(), m: next.getMonth() });
  };

  const openCal = () => {
    const base = value ? new Date(`${value}T00:00:00`) : new Date();
    setCursor({ y: base.getFullYear(), m: base.getMonth() });
    setOpen(true);
  };

  return (
    <span className="db-cal" ref={wrap}>
      <button
        type="button"
        className="db-cal-field"
        data-empty={value ? undefined : 'true'}
        data-open={open ? 'true' : undefined}
        onClick={() => (open ? setOpen(false) : openCal())}
        title={placeholder}
      >
        <CalendarDays size={12} />
        <span>{value ? formatDate(value) : placeholder}</span>
      </button>
      {open && (
        <div className="db-cal-pop" role="dialog" aria-label={placeholder}>
          <div className="db-cal-head">
            <button type="button" onClick={() => shift(-1)} aria-label="‹">‹</button>
            <b>{`${pad2(cursor.m + 1)}/${cursor.y}`}</b>
            <button type="button" onClick={() => shift(1)} aria-label="›">›</button>
          </div>
          <div className="db-cal-dow">
            {t('db.cal.dow').split(',').map((day) => <i key={day}>{day}</i>)}
          </div>
          <div className="db-cal-grid">
            {cells.map((day, index) => {
              if (!day) return <span key={`blank-${index}`} />;
              const dayValue = `${cursor.y}-${pad2(cursor.m + 1)}-${pad2(day)}`;
              const blocked = (min && dayValue < min) || (max && dayValue > max);
              return (
                <button
                  key={dayValue}
                  type="button"
                  className="db-cal-day"
                  data-on={dayValue === value ? 'true' : undefined}
                  data-today={dayValue === today ? 'true' : undefined}
                  disabled={Boolean(blocked)}
                  onClick={() => { onChange(dayValue); setOpen(false); }}
                >
                  {day}
                </button>
              );
            })}
          </div>
          <div className="db-cal-foot">
            <button type="button" onClick={() => { onChange(today); setOpen(false); }}>{t('db.cal.today')}</button>
            <button type="button" onClick={() => { onChange(''); setOpen(false); }}>{t('db.cal.clear')}</button>
          </div>
        </div>
      )}
    </span>
  );
}

/**
 * Hộp thoại của thẻ "Số lô hàng lỗi chưa xử lý" (kho 154), theo mẫu khách gửi:
 *  - kế hoạch xử lý những lô hàng Fail (đếm lô theo từng giải pháp của bộ phận mua hàng)
 *  - cảnh báo tuổi tồn kho hàng Fail (thanh ngang 4 nhóm tuổi + tổng)
 *  - bảng chi tiết từng lô
 */
function FailKpiPanel({ onClose }) {
  const { t, lang } = useI18n();
  const guest = useGuest();
  const [query, setQuery] = useState('');
  /* Lọc theo khoảng ngày của lô (ngày tồn). Để trống một đầu nghĩa là không giới hạn đầu đó. */
  const [range, setRange] = useState({ from: '', to: '' });
  /* Bấm vào một dòng kế hoạch / một nhóm tuổi thì bảng chi tiết chỉ còn đúng nhóm đó.
     Bấm lại (hoặc bấm dòng Tổng, hoặc nút X) thì bỏ lọc. */
  const [pick, setPick] = useState(null);
  /* Kéo hộp thoại: dịch chuyển theo con trỏ, để vừa xem thẻ KPI vừa xem hộp thoại. */
  const drag = useModalDrag();
  const [state, setState] = useState({ data: null, loading: true });

  useEffect(() => {
    let alive = true;
    loadFailPanel()
      .then((data) => { if (alive) setState({ data, loading: false }); })
      .catch(() => { if (alive) setState({ data: null, loading: false }); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const togglePick = (kind, key) => {
    setPick((cur) => (cur && cur.kind === kind && cur.key === key ? null : { kind, key }));
  };

  const data = state.data;
  const total = Number(data?.total ?? 0);
  const plan = data?.plan ?? [];
  const age = data?.age ?? [];
  const ageMax = Math.max(1, ...age.filter((row) => row.key !== 'total').map((row) => row.lots));

  const rows = useMemo(() => {
    let list = data?.rows ?? [];
    if (pick) {
      list = pick.kind === 'plan'
        ? list.filter((row) => row.solutionKey === pick.key)
        : list.filter((row) => FAIL_AGE_FILTERS[pick.key]?.(row.age) ?? true);
    }
    /* Ngày lô là chuỗi yyyy-mm-dd nên so sánh chuỗi là đúng thứ tự thời gian. */
    if (range.from) list = list.filter((row) => row.date && row.date >= range.from);
    if (range.to) list = list.filter((row) => row.date && row.date <= range.to);
    const needle = query.trim().toLowerCase();
    if (!needle) return list;
    /* Tìm được cả theo ngày đang hiện trên bảng (28/11/2026) lẫn dạng 2026-11-28. */
    return list.filter((row) => [
      row.item, row.matNo, row.matLot, row.style, row.buyer, row.solution, row.category,
      row.date, row.date ? formatDate(row.date) : '', row.date ? row.date.split('-').reverse().join('/') : '',
    ].some((value) => String(value ?? '').toLowerCase().includes(needle)));
  }, [data, pick, query, range]);

  const pickLabel = !pick
    ? ''
    : pick.kind === 'plan'
      ? t(`db.fail.plan.${pick.key}`)
      : t(`db.fail.age.${pick.key}`);

  const exportExcel = () => {
    const link = document.createElement('a');
    link.href = api.failExportUrl({
      plan: pick?.kind === 'plan' ? pick.key : '',
      age: pick?.kind === 'age' ? pick.key : '',
      q: query.trim(),
      from: range.from,
      to: range.to,
      lang,
    });
    link.download = '';
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const cell = (row, col) => {
    const value = row[col.key];
    /* Tên hàng ở trên, mã hàng in đậm ở dưới — gộp 2 cột làm một cho gọn bề ngang. */
    if (col.key === 'item') {
      return (
        <span className="db-fail-combo" title={`${row.matNo} — ${row.item}`}>
          <span className="db-fail-combo-name">{row.item || '–'}</span>
          <b className="db-fail-combo-code">{row.matNo || '–'}</b>
        </span>
      );
    }
    if (col.key === 'qtyUnit') {
      if (row.qty === null || row.qty === undefined) return <span className="db-kpi-nil">–</span>;
      return (
        <>
          <b className="db-kpi-qty">{formatNumber(row.qty)}</b>
          {row.unit ? <i className="db-kpi-unit">{row.unit}</i> : null}
        </>
      );
    }
    if (col.money) return <b className="db-kpi-amt">{formatUsd(value)}</b>;
    if (col.date) return value ? formatDate(value) : '–';
    if (col.key === 'age') {
      if (value === null || value === undefined) return <span className="db-kpi-nil">–</span>;
      /* Mọi giá trị đều có nhãn màu: xanh (≤15 ngày), vàng (16–90), đỏ (>90). */
      const tone = value > 90 ? 'bad' : value > 15 ? 'warn' : 'ok';
      return <span className="db-kpi-pill" data-tone={tone}>{formatNumber(value)}</span>;
    }
    /* Giải pháp hiện theo tên của ngôn ngữ đang dùng, kèm icon của nhóm để dò nhanh. */
    if (col.key === 'solution') {
      const key = row.solutionKey || (value ? '' : 'none');
      const SolIcon = FAIL_PLAN_ICONS[key];
      const text = !value ? t('db.fail.noSolution') : key ? t(`db.fail.plan.${key}`) : value;
      return (
        <span className="db-fail-sol" data-sol={key || undefined} title={value || undefined}>
          {SolIcon ? <SolIcon size={11} strokeWidth={2.2} /> : null}
          {text}
        </span>
      );
    }
    if (!value) return <span className="db-kpi-nil">–</span>;
    return value;
  };

  return createPortal(
    <div
      className="po-modal-root db-fail-root"
      role="dialog"
      aria-modal="true"
      aria-label={t('db.kpi.fail')}
    >
      <div className="po-modal-backdrop" onClick={onClose} aria-hidden="true" />
      <section
        className="po-modal db-kpi-modal db-fail-modal"
        ref={drag.modalRef}
        style={drag.style}
      >
        <header
          className="db-kpi-head"
          {...drag.headProps}
          title={t('db.fail.dragHint')}
        >
          <GripVertical size={13} className="db-fail-grip" />
          <h3>{t('db.kpi.fail')}</h3>
          <span className="db-kpi-total">
            {state.loading && !data ? '…' : formatNumber(data?.total ?? 0)} {t('db.kpi.count')}
          </span>
          <span className="db-kpi-head-end">
            <button type="button" className="db-kpi-close" onClick={onClose} title={t('db.kpi.close')}>
              <X size={13} />
            </button>
          </span>
        </header>

        <div className="db-fail-top">
          <section className="db-fail-card" data-panel="plan">
            <h4>{t('db.fail.planTitle')}</h4>
            <ul className="db-fail-plan">
              {(state.loading && !plan.length ? Array.from({ length: 6 }, (_, index) => index) : plan).map((row, index) => {
                if (state.loading && !plan.length) {
                  return <li key={`p-skeleton-${index}`} className="db-fail-plan-row is-skeleton"><span /><span /></li>;
                }
                const share = total ? Math.round((row.lots / total) * 100) : 0;
                const PlanIcon = FAIL_PLAN_ICONS[row.key];
                const active = pick?.kind === 'plan' && pick.key === row.key;
                return (
                  <li
                    key={row.sortNo}
                    className="db-fail-plan-row"
                    data-sol={row.key}
                    data-active={active ? 'true' : undefined}
                    role="button"
                    tabIndex={0}
                    onClick={() => togglePick('plan', row.key)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        togglePick('plan', row.key);
                      }
                    }}
                    title={row.solution}
                  >
                    <span className="db-fail-plan-icon">{PlanIcon ? <PlanIcon size={12} strokeWidth={2.2} /> : null}</span>
                    <span className="db-fail-plan-name">{t(`db.fail.plan.${row.key}`)}</span>
                    <span className="db-fail-plan-share">{share}%</span>
                    <span className="db-fail-plan-count">
                      <b>{formatNumber(row.lots)}</b>
                      <i>{t('db.unit.lot')}</i>
                    </span>
                  </li>
                );
              })}
            </ul>
            <a
              className="db-fail-note"
              href={FAIL_SOLUTION_URL}
              target="_blank"
              rel="noreferrer"
              title={FAIL_SOLUTION_URL}
            >
              <ExternalLink size={11} />
              {t('db.fail.planNote')}
            </a>
          </section>

          <section className="db-fail-card" data-panel="age">
            <h4>{t('db.fail.ageTitle')}</h4>
            <div className="db-fail-bars">
              {age.map((row) => {
                const isTotal = row.key === 'total';
                const share = isTotal || !total ? null : Math.round((row.lots / total) * 100);
                const active = pick?.kind === 'age' && pick.key === row.key;
                return (
                  <div
                    key={row.key}
                    className="db-fail-bar"
                    data-age={isTotal ? undefined : row.key}
                    data-total={isTotal ? 'true' : undefined}
                    data-active={active ? 'true' : undefined}
                    role="button"
                    tabIndex={0}
                    onClick={() => (isTotal ? setPick(null) : togglePick('age', row.key))}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        if (isTotal) setPick(null);
                        else togglePick('age', row.key);
                      }
                    }}
                  >
                    <span className="db-fail-bar-label">
                      {!isTotal && <i className="db-fail-dot" data-sol={row.key} />}
                      {t(`db.fail.age.${row.key}`)}
                    </span>
                    <span className="db-fail-bar-track" data-total={isTotal ? 'true' : undefined}>
                      {!isTotal && (
                        <span
                          className="db-fail-bar-fill"
                          style={{ width: `${Math.round((row.lots / ageMax) * 100)}%` }}
                        />
                      )}
                    </span>
                    <span className="db-fail-bar-share">{share === null ? '' : `${share}%`}</span>
                    <b className="db-fail-bar-value">{formatNumber(row.lots)}</b>
                    <i className="db-fail-bar-unit">{t('db.unit.lot')}</i>
                  </div>
                );
              })}
              {!age.length && <div className="db-empty">{t('db.empty')}</div>}
            </div>
          </section>
        </div>

        <div className="db-fail-detail">
          <div className="db-fail-detail-head">
            <h4>
              {t('db.fail.detailTitle')}
              <span className="db-fail-detail-count">{t('db.detail.rows', { n: formatNumber(rows.length) })}</span>
            </h4>
            {pick && (
              <button
                type="button"
                className="db-fail-chip"
                data-kind={pick.kind}
                onClick={() => setPick(null)}
                title={t('db.fail.clearFilter')}
              >
                <span>{pickLabel}</span>
                <X size={10} />
              </button>
            )}
            <label className="db-search db-fail-search">
              <Search size={12} />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('db.fail.search')}
              />
            </label>
            <div className="db-fail-range" data-on={range.from || range.to ? 'true' : undefined}>
              <DateField
                value={range.from}
                onChange={(next) => setRange((cur) => ({ ...cur, from: next }))}
                placeholder={t('db.fail.dateFrom')}
                max={range.to}
              />
              <i>–</i>
              <DateField
                value={range.to}
                onChange={(next) => setRange((cur) => ({ ...cur, to: next }))}
                placeholder={t('db.fail.dateTo')}
                min={range.from}
              />
              {(range.from || range.to) && (
                <button
                  type="button"
                  className="db-fail-range-x"
                  onClick={() => setRange({ from: '', to: '' })}
                  title={t('db.fail.clearDate')}
                >
                  <X size={10} />
                </button>
              )}
            </div>
            {/* Khách chỉ xem: không có nút tải Excel. */}
            {!guest && (
              <button
                type="button"
                className="db-fail-export"
                onClick={exportExcel}
                title={t('db.fail.exportTitle')}
              >
                <FileSpreadsheet size={13} />
                <span>{t('table.export')}</span>
              </button>
            )}
          </div>
          <div className="db-fail-detail-body">
            <table className="db-table db-kpi-table db-fail-table">
              <colgroup>
                {FAIL_COLUMNS.map((col) => <col key={col.key} style={{ width: col.width }} />)}
              </colgroup>
              <thead>
                <tr>
                  {FAIL_COLUMNS.map((col) => (
                    <th key={col.key} className={[col.num ? 'is-num' : '', col.center ? 'is-mid' : ''].filter(Boolean).join(' ')}>{t(col.label)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {state.loading && !rows.length
                  ? Array.from({ length: 6 }, (_, index) => (
                    <tr key={`d-skeleton-${index}`} className="is-skeleton">
                      {FAIL_COLUMNS.map((col) => <td key={col.key}><span /></td>)}
                    </tr>
                  ))
                  : rows.map((row, index) => (
                    <tr key={`${row.matNo}-${row.matLot}-${index}`}>
                      {FAIL_COLUMNS.map((col) => (
                        <td
                          key={col.key}
                          title={typeof row[col.key] === 'string' ? row[col.key] : undefined}
                          className={[
                            col.num ? 'is-num' : '',
                            col.center ? 'is-mid' : '',
                            col.code ? 'is-code' : '',
                            col.date ? 'is-date' : '',
                          ].filter(Boolean).join(' ')}
                        >
                          {cell(row, col)}
                        </td>
                      ))}
                    </tr>
                  ))}
              </tbody>
            </table>
            {!state.loading && !rows.length && <div className="db-empty">{t('db.kpi.none')}</div>}
          </div>
        </div>
      </section>
    </div>,
    document.body,
  );
}

/**
 * Bảng chi tiết rất nặng (50 dòng × 9 cột, mỗi ô đều định dạng số/ngày).
 * Bọc memo để rê chuột trên biểu đồ không phải vẽ lại hai bảng này mỗi lần.
 */
const DetailTableMemo = memo(DetailTable);

/* Khung "tồn kho theo tháng" rộng/cao cố định để tính chỗ đặt trước khi mở. */
const TIP_WIDTH = 272;
const TIP_HEIGHT = 170;

/** 12 tháng theo năm của một nhóm: Map<nhóm, Map<năm, number[12]>> → lấy phần của 1 nhóm. */
const monthMapFor = (map, group) => map?.get(group) ?? null;

/**
 * Cụm vòng tròn M1–M6 + dải thông tin cuối thẻ + khung tồn kho theo tháng.
 * Tách riêng khỏi trang: rê chuột chỉ vẽ lại đúng cụm nhỏ này, không đụng tới
 * hàng KPI, biểu đồ cột và hai bảng chi tiết phía dưới nên không còn giật.
 */
const StockPieList = memo(function StockPieList({
  groups, months, years, pickYears, yearPick, onPickYear, onPickGroup,
}) {
  const { t } = useI18n();
  /* Đệm ẩn dài hơn một chút: khung tháng nằm cạnh vòng tròn, chuột cần kịp đi qua khe hở. */
  const [focus, showFocus, hideFocus, holdFocus] = useHoverTip({ hideDelay: 220 });
  const [tip, showTip, hideTip, holdTip] = useHoverTip({ showDelay: 60, hideDelay: 220 });
  /* Nhớ đang hiện nhóm/năm nào: rê chuột trong cùng một lát thì không cần vẽ lại
     (onMouseMove bắn liên tục, vẽ lại mỗi lần sẽ giật). */
  const tipKey = useRef('');

  const soleYear = (year) => Boolean(yearPick?.years.length === 1 && yearPick.years[0] === year);
  const yearIndexOf = (year) => years.indexOf(year);

  /** 12 tháng của một nhóm trong 1 năm cụ thể; không có số thì trả 12 số 0. */
  const monthsOf = (group, year) => monthMapFor(months, group)?.get(year) ?? new Array(12).fill(0);
  /** Năm mới nhất mà nhóm có hàng — dùng khi rê chuột vào giữa vòng tròn (không trỏ lát nào). */
  const newestYear = (group) => {
    const byYear = monthMapFor(months, group);
    return byYear && byYear.size ? Math.max(...byYear.keys()) : years[0];
  };

  const hover = (event, group) => {
    /* Rê lên lát của năm nào thì hiện 12 tháng của năm đó (lát mang sẵn data-arc-year);
       rê vào giữa vòng tròn — không trỏ lát nào — thì hiện năm mới nhất đang có hàng. */
    const arc = event.target?.closest?.('[data-arc-year]');
    const activeYear = Number(arc?.getAttribute('data-arc-year')) || newestYear(group.group);
    const list = monthsOf(group.group, activeYear);

    /* Vẫn ở đúng nhóm + năm đó thì thôi, không dựng lại khung nổi. */
    const key = `${group.group}|${activeYear}`;
    if (tipKey.current === key) return;
    tipKey.current = key;

    const item = event.currentTarget.closest('.db-pie-item') ?? event.currentTarget;
    const rect = item.getBoundingClientRect();
    const card = item.closest('.db-card');
    const cardRect = card?.getBoundingClientRect();
    const stripRect = card?.querySelector('.db-strip')?.getBoundingClientRect();
    const gridRect = card?.querySelector('.db-pie-grid')?.getBoundingClientRect();

    /* Neo mép trên vào đầu lưới vòng tròn để rê sang vòng khác khung đứng yên,
       và luôn nằm trong thẻ: không tràn lên hàng KPI, không đè dải thông tin. */
    const minTop = (cardRect?.top ?? 0) + 6;
    const maxTop = (stripRect?.top ?? cardRect?.bottom ?? window.innerHeight) - 6 - TIP_HEIGHT;
    let top = (gridRect?.top ?? rect.top) - 2;
    if (maxTop > minTop) top = Math.min(Math.max(top, minTop), maxTop);
    else top = Math.max(8, Math.min(top, window.innerHeight - TIP_HEIGHT - 8));

    /* Đặt sang bên cạnh vòng tròn đang trỏ (nửa trái thẻ → sang phải, nửa phải → sang trái). */
    const minLeft = (cardRect?.left ?? 0) + 6;
    const maxLeft = (cardRect?.right ?? window.innerWidth) - 6 - TIP_WIDTH;
    const cardMid = cardRect ? (cardRect.left + cardRect.right) / 2 : window.innerWidth / 2;
    let left = rect.left + rect.width / 2 <= cardMid
      ? rect.right + 8
      : rect.left - TIP_WIDTH - 8;
    if (maxLeft > minLeft) left = Math.min(Math.max(left, minLeft), maxLeft);
    else left = Math.min(Math.max(8, left), Math.max(8, window.innerWidth - TIP_WIDTH - 8));

    const payload = {
      group: group.group,
      total: group.total,
      year: activeYear,
      /* Màu của năm đang xem — lấy đúng màu đã dùng cho lát vòng tròn và ghi chú,
         để 12 cột tháng trong khung đọc ra ngay là của năm nào. */
      color: YEAR_COLOR[Math.max(yearIndexOf(activeYear), 0) % YEAR_COLOR.length],
      ink: yearInk(yearIndexOf(activeYear)),
      /* Đầu khung là tổng của đúng 12 tháng đang hiện, không phải tổng mọi năm của vòng tròn. */
      monthTotal: list.reduce((sum, usd) => sum + (Number(usd) || 0), 0),
      rows: group.arcs,
      months: list,
      max: Math.max(...list, 1),
      style: { left, top, transform: 'none' },
    };
    showFocus(payload);
    showTip(payload);
  };

  const leave = () => {
    tipKey.current = '';
    hideFocus();
    hideTip();
  };

  /* Cuộn trang trong lúc khung tháng đang mở → giấu đi, tránh khung trôi sai chỗ. */
  useEffect(() => {
    if (!focus) return undefined;
    const close = () => {
      tipKey.current = '';
      hideTip();
      hideFocus();
    };
    document.addEventListener('scroll', close, true);
    return () => document.removeEventListener('scroll', close, true);
  }, [focus, hideTip, hideFocus]);

  return (
    <>
      {groups.length === 0 ? (
        <div className="db-empty">{t('db.empty')}</div>
      ) : (
        <div className="db-pie-grid" onMouseLeave={leave}>
          {groups.map((group) => (
            <div
              className={`db-pie-item${focus && focus.group !== group.group ? ' is-dim' : ''}`}
              key={group.group}
              role="button"
              tabIndex={0}
              title={`${group.group} — ${groupLabel(group.group, t)} · ${t('db.chart.pickYear')}`}
              data-picked={yearPick?.group === group.group ? 'true' : undefined}
              onMouseEnter={(event) => hover(event, group)}
              onMouseMove={(event) => hover(event, group)}
              onClick={() => onPickGroup(group.group, pickYears)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onPickGroup(group.group, pickYears);
                }
              }}
            >
              <div className="db-pie">
                <svg viewBox="0 0 44 44" className="db-pie-svg" role="img" aria-label={group.group}>
                  <circle cx="22" cy="22" r="18" fill="none" stroke="#f4effb" strokeWidth="7" />
                  {group.arcs.map((row) => {
                    const index = yearIndexOf(row.year);
                    return (
                      <circle
                        key={row.year}
                        data-arc-year={row.year}
                        cx="22"
                        cy="22"
                        r="18"
                        fill="none"
                        stroke={YEAR_COLOR[index % YEAR_COLOR.length]}
                        strokeWidth={soleYear(row.year) ? 8.5 : 7}
                        strokeDasharray={group.arcs.length === 1 ? undefined : `${Math.max(row.arc - 0.8, 0.4)} 113.097`}
                        strokeDashoffset={-row.offset}
                        transform="rotate(-90 22 22)"
                      />
                    );
                  })}
                </svg>
                <b>{group.group}</b>
              </div>
              <div className="db-pie-years">
                {/* Tên loại vật tư để cạnh vòng (có chỗ cho chữ 9px) thay vì nhồi vào lòng vòng 68px */}
                <em className="db-pie-type" title={groupLabel(group.group, t)}>{groupLabel(group.group, t)}</em>
                {group.rows.filter((row) => row.usd > 0).map((row) => {
                  const index = yearIndexOf(row.year);
                  return (
                    <button
                      key={row.year}
                      type="button"
                      className="db-year-btn"
                      style={{ color: yearInk(index) }}
                      data-arc-year={row.year}
                      data-aged={index > 0 ? 'true' : undefined}
                      data-picked={soleYear(row.year) ? 'true' : undefined}
                      title={`${row.year} — ${groupLabel(group.group, t)} · ${t('db.chart.pickYear')}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onPickYear(row.year, group.group);
                      }}
                    >
                      <i style={{ background: YEAR_COLOR[index % YEAR_COLOR.length] }} />
                      <span className="db-year-usd">$</span>
                      {formatNumber(Math.round(row.usd))}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="db-strip" data-idle={focus ? undefined : 'true'}>
        {focus && (
          <>
            <strong>{focus.group}</strong>
            {focus.rows.map((row) => {
              const index = yearIndexOf(row.year);
              return (
                <span key={row.year} data-aged={index > 0 ? 'true' : undefined} style={{ color: yearInk(index) }}>
                  <i style={{ background: YEAR_COLOR[index % YEAR_COLOR.length] }} />
                  {row.year}
                  <b>{formatNumber(Math.round(row.usd))}</b>
                  <em>{row.sharePct.toFixed(1)}%</em>
                </span>
              );
            })}
          </>
        )}
      </div>
      {tip && createPortal(
        /* Rê được vào khung: vào khung thì huỷ nhịp ẩn, rời khung mới đóng. */
        <div
          className="db-pie-tip"
          style={tip.style}
          role="tooltip"
          onMouseEnter={() => {
            holdFocus();
            holdTip();
          }}
          onMouseLeave={leave}
        >
          <div className="db-pie-tip-head">
            <b>{tip.group}</b>
            <small>{groupLabel(tip.group, t)}</small>
            <span className="db-pie-tip-year" style={{ color: tip.ink, background: `${tip.color}22` }}>
              <i style={{ background: tip.color }} />
              {tip.year}
            </span>
            <strong style={{ color: tip.ink }}>${formatNumber(Math.round(tip.monthTotal ?? tip.total))}</strong>
          </div>
          <div className="db-pie-tip-months">
            {tip.months.map((usd, index) => (
              <span className="db-pie-tip-m" key={index} data-zero={usd > 0 ? undefined : 'true'}>
                <em>{MONTH_SHORT[index] ?? index + 1}</em>
                <i>
                  <i style={{ width: `${usd > 0 ? Math.max(4, (usd / tip.max) * 100) : 0}%`, background: tip.color }} />
                </i>
                <b style={{ color: tip.ink }}>{usd > 0 ? formatNumber(Math.round(usd)) : '–'}</b>
              </span>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
});

/**
 * `boardSignal` : con số tăng dần mỗi lần người dùng bấm "phiếu mới chuyển sang Kho"
 *                 trên chuông → mở hộp Luồng nhập kho ngay (hộp nằm trong trang này).
 */
function DashboardPage({
  onOpenWarehouse, active = true, dataMode = 'db', boardSignal = 0, onInboundUnreadChange,
}) {
  const { t, lang } = useI18n();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  /* Tự làm mới ngầm thì không bật lớp "đang tải" để các thẻ không chớp */
  const silentRef = useRef(false);
  // Chỗ trống trên thanh tiêu đề (cạnh nút ngôn ngữ) để gắn 2 nút "Dữ liệu Excel" + "Tải lại"
  const [actionSlot, setActionSlot] = useState(null);
  useEffect(() => {
    setActionSlot(document.getElementById('swh-header-slot'));
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const silent = silentRef.current;
    silentRef.current = false;
    if (!silent) setLoading(true);
    setError('');
    api.dashboard(controller.signal)
      .then((result) => setData(result))
      .catch((err) => {
        if (err.name !== 'AbortError') setError(err.message);
      })
      .finally(() => {
        if (!silent) setLoading(false);
      });
    return () => controller.abort();
  }, [tick, dataMode]);

  /* Bấm nút "Tải lại" thì xoá luôn số đã nhớ trên máy chủ rồi nạp lại — nếu không,
     sửa SQL xong bấm Tải lại vẫn thấy số cũ (máy chủ giữ 10 phút) và tưởng là chưa ăn.
     Tự làm mới 60 giây một lần thì để "silent" cho khỏi nặng máy chủ ERP. */
  const reload = useCallback(async (silent = false) => {
    KPI_CACHE.clear();
    silentRef.current = silent;
    if (!silent) {
      try {
        await api.dashboardRefresh();
      } catch {
        /* máy chủ không nạp được thì vẫn vẽ lại bằng số đang có */
      }
    }
    setTick((value) => value + 1);
  }, []);

  /* Đổi nguồn dữ liệu (thật ⇄ mẫu) thì bỏ bảng KPI đã nhớ, tránh trộn hai nguồn. */
  useEffect(() => {
    KPI_CACHE.clear();
    setKpiKind('');
  }, [dataMode]);

  /* Chỉ tự làm mới khi đang mở dashboard; đổi trang qua lại thì dùng lại số đã có. */
  useAutoRefresh(() => reload(true), { intervalMs: 60000, enabled: active });

  // Thẻ KPI đang mở bảng chi tiết ('' = đóng) + 4 con số KPI lấy từ ERP
  const [kpiKind, setKpiKind] = useState('');
  const [kpiSum, setKpiSum] = useState(null);
  /* Hộp "Luồng nhập kho" (bấm nhóm chip kho F7/F10 trên thẻ "Kệ hàng trống"). */
  const [boardOpen, setBoardOpen] = useState(false);
  /* Chuông thông báo gọi mở hộp từ xa: mỗi lần tín hiệu tăng thì mở (kể cả đang mở). */
  useEffect(() => {
    if (boardSignal > 0) setBoardOpen(true);
  }, [boardSignal]);
  useEffect(() => {
    const controller = new AbortController();
    api.kpiSummary(controller.signal)
      .then((result) => setKpiSum(result))
      .catch(() => setKpiSum(null));
    return () => controller.abort();
  }, [tick, dataMode]);

  /* Thẻ "giá trị lô hàng giao sớm" phải quét phiếu mua hàng của 6 tháng (hơn 24 nghìn dòng)
     nên lần đầu mở thường chậm hơn các thẻ khác. Nạp sẵn ngay sau khi dashboard có số, lúc
     máy rảnh, để cú bấm đầu tiên vẫn mở tức thì. Đã nhớ trong KPI_CACHE nên lần sau không gọi lại. */
  useEffect(() => {
    if (!active || !kpiSum) return undefined;
    const run = () => {
      loadKpiDetail({ kind: 'early', q: '', page: 1, pageSize: 50 }).catch(() => {});
    };
    if (typeof window.requestIdleCallback === 'function') {
      const idle = window.requestIdleCallback(run, { timeout: 3000 });
      return () => window.cancelIdleCallback(idle);
    }
    const timer = setTimeout(run, 900);
    return () => clearTimeout(timer);
  }, [active, kpiSum]);

  // Dải chi tiết dưới biểu đồ, đổi theo cột / vòng tròn đang rê chuột
  const [barTip, showBarTip, hideBarTip] = useHoverTip();
  /* Hai lớp trạng thái cho cùng một lần rê:
     - pieFocus: đổi ngay, cho dải thông tin cuối biểu đồ (chữ hiện tức thì)
     - pieTip: chờ 80ms mới hiện khung tháng, để lướt nhanh qua các vòng không bật khung */
  // Tháng đang bấm ở biểu đồ "PO nhận theo tháng" — bảng Chi tiết nhập hàng chạy theo tháng đó
  const [monthPick, setMonthPick] = useState(null);

  const monthKeyOf = (item) => {
    const digits = String(item?.label ?? '').match(/\d+/)?.[0];
    const n = Number(digits);
    return n ? `${item.year}-${String(n).padStart(2, '0')}` : '';
  };

  const pickMonth = (item) => {
    const key = monthKeyOf(item);
    if (!key) return;
    setMonthPick((prev) => (prev?.key === key
      ? null
      : { key, label: toMonthName(item.label, t, lang) }));
  };

  /* Giữ nguyên tham chiếu giữa các lần vẽ để rê chuột không tính lại biểu đồ. */
  const receipts = useMemo(() => data?.monthlyReceipts ?? [], [data]);
  const stockYear = useMemo(() => data?.stockByYear ?? [], [data]);
  /* Nhãn nguồn dữ liệu: 2 khối PO nhận theo tháng + chi tiết nhập hàng đã lấy từ ERP. */
  const fromErp = data?.source === 'erp';

  /* ---- biểu đồ 1: PO nhập sớm / tổng PO nhận theo tháng ---- */
  const receiptMax = useMemo(
    () => Math.max(1, ...receipts.map((item) => item.total)),
    [receipts],
  );

  /* 4 năm gần nhất luôn hiện trên chú thích — năm chưa có hàng vẫn giữ chỗ với màu tương ứng. */
  const stockYears = useMemo(() => {
    if (!stockYear.length) return [];
    const newest = Math.max(...stockYear.map((item) => item.year));
    return Array.from({ length: STOCK_YEAR_SPAN }, (_, index) => newest - index);
  }, [stockYear]);

  /* ---- biểu đồ 2: mỗi nhóm mã một vòng tròn, chia lát theo năm ---- */
  const pieGroups = useMemo(() => {
    const byGroup = new Map();
    stockYear.forEach((item) => {
      const list = byGroup.get(item.group) ?? [];
      list.push(item);
      byGroup.set(item.group, list);
    });
    const CIRCUM = 2 * Math.PI * 18;
    return [...byGroup.keys()].sort().map((group) => {
      const found = byGroup.get(group) ?? [];
      const rows = stockYears.map((year) => {
        const hit = found.find((item) => item.year === year);
        return { year, usd: hit?.usd ?? 0 };
      });
      const total = rows.reduce((sum, item) => sum + item.usd, 0);
      // Chỉ vẽ lát cho năm có số; năm nào chiếm quá ít thì nâng lên mức tối thiểu cho nhìn thấy,
      // con số thật vẫn hiện nguyên ở phần chú thích bên cạnh.
      const live = rows
        .filter((item) => item.usd > 0)
        .map((item) => ({ ...item, share: total > 0 ? item.usd / total : 0 }));
      const lifted = live.map((item) => Math.max(item.share, 0.05));
      const sum = lifted.reduce((a, b) => a + b, 0) || 1;
      let acc = 0;
      const arcs = live.map((item, index) => {
        const part = lifted[index] / sum;
        const slice = {
          ...item,
          sharePct: item.share * 100,
          arc: part * CIRCUM,
          offset: acc,
        };
        acc += part * CIRCUM;
        return slice;
      });
      return { group, rows, arcs, total };
    });
  }, [stockYear, stockYears]);

  /* Tồn kho theo tháng, tách riêng từng năm: Map<nhóm, Map<năm, 12 tháng>>.
     Nhờ vậy rê chuột lên lát của năm nào thì khung nổi hiện đúng 12 tháng của năm đó. */
  const stockMonths = useMemo(() => {
    const map = new Map();
    (data?.stockByMonth ?? []).forEach((row) => {
      const group = String(row.group ?? '').toUpperCase();
      const year = Number(row.year);
      const month = Number(row.month);
      if (!group || !year || !(month >= 1 && month <= 12)) return;
      const byYear = map.get(group) ?? new Map();
      const list = byYear.get(year) ?? new Array(12).fill(0);
      list[month - 1] += Number(row.usd) || 0;
      byYear.set(year, list);
      map.set(group, byYear);
    });
    return map;
  }, [data]);


  // Bộ lọc của bảng Chi tiết tồn kho: nhóm hàng (M1–M6) + các năm.
  // Bấm cả vòng tròn → nhóm đó, mọi năm trên vòng; bấm 1 ô số → nhóm đó, đúng năm đó.
  const [yearPick, setYearPick] = useState(null);

  const pickYear = (year, group = '') => {
    setYearPick((prev) => {
      if (prev && (prev.group ?? '') === group && prev.years.length === 1 && prev.years[0] === year) {
        return null;
      }
      return group ? { group, years: [year] } : { years: [year] };
    });
  };

  const pickGroup = (group, years) => {
    const next = [...years].sort((a, b) => b - a);
    setYearPick((prev) => {
      const same = prev && prev.group === group
        && prev.years.length === next.length
        && prev.years.every((year, index) => year === next[index]);
      return same ? null : { group, years: next };
    });
  };

  /* Chỉ khi lọc đúng 1 năm mới tô đậm ô năm đó; lọc cả nhóm thì tô viền cả thẻ. */
  const soleYear = (year) => Boolean(yearPick?.years.length === 1 && yearPick.years[0] === year);

  /* Bộ lọc của bảng tồn kho: giữ nguyên tham chiếu để bảng không vẽ lại khi chỉ rê chuột. */
  const yearFilter = useMemo(() => {
    if (!yearPick) return null;
    const label = yearPick.years.length === 1
      ? String(yearPick.years[0])
      : `${yearPick.years[yearPick.years.length - 1]}–${yearPick.years[0]}`;
    return {
      key: yearPick.years.map(String).join(','),
      label: yearPick.group ? `${yearPick.group} · ${label}` : label,
    };
  }, [yearPick]);

  const clearMonth = useCallback(() => setMonthPick(null), []);
  const clearYear = useCallback(() => setYearPick(null), []);

  const yearGroup = yearPick?.group ?? '';

  /* Sắp lại thứ tự thẻ theo KPI_ORDER; dữ liệu gốc trong file JSON giữ nguyên. */
  const kpiCards = useMemo(() => {
    const list = data?.kpis ?? [];
    const rank = (id) => {
      const at = KPI_ORDER.indexOf(id);
      return at < 0 ? KPI_ORDER.length : at;
    };
    return [...list].sort((a, b) => rank(a.id) - rank(b.id));
  }, [data?.kpis]);

  const kpiText = (kpi) => {
    if (kpi.money) return `$${formatNumber(Math.round(kpi.value))}`;
    return formatNumber(Math.round(kpi.value));
  };

  const kpiUnit = (kpi) => {
    const kind = KPI_UNIT[kpi.id] ?? 'lot';
    if (kind === 'usd') return 'USD';
    if (kind === 'slot') return t('db.unit.slot');
    return t('db.unit.lot');
  };

  const kpiLabel = (kpi) => {
    const key = `db.kpi.${kpi.id}`;
    const text = t(key);
    return text === key ? kpi.label : text;
  };

  const noteText = (note) => {
    if (!note) return '';
    const clean = note.replace(/\s+([!,.;:])/g, '$1').trim();
    if (lang === 'vi') return clean;
    if (clean.includes('kho')) return t('db.note.warehouse');
    if (clean.includes('thu mua')) return t('db.note.purchase');
    if (clean.includes('PMC')) return t('db.note.pmc');
    return t('db.note.sales');
  };

  /* Rê chuột lên thẻ một chút là tải sẵn trang 1, bấm vào là có dữ liệu ngay.
     Chờ 220ms để không tải khi chỉ lướt chuột ngang qua. */
  const hoverTimer = useRef(0);
  const prefetchKpi = (id) => {
    if (!KPI_DETAIL_IDS.includes(id)) return;
    clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => {
      if (id === 'fail') {
        loadFailPanel().catch(() => {});
        return;
      }
      loadKpiDetail({ kind: id, q: '', page: 1, pageSize: 50 }).catch(() => {});
    }, 220);
  };
  const cancelPrefetch = () => clearTimeout(hoverTimer.current);

  return (
    <div className="db-page">
      {active && actionSlot && createPortal(
        <div className="db-head-actions">
          {/* Số liệu thật thì không cần nhãn nguồn nữa; chỉ hiện nhãn khi đã tải xong mà vẫn là số mẫu. */}
          {!loading && !fromErp && kpiCards.length > 0 && (
            <span className="db-tag" title={t('db.sampleHint')}>{t('db.sample')}</span>
          )}
          <button type="button" className="wh-zbtn is-text" onClick={() => reload()} disabled={loading} data-spin={loading}>
            <RefreshCw size={13} />
            <span className="wh-zbtn-label">{t('db.reload')}</span>
          </button>
        </div>,
        actionSlot,
      )}

      {error && <div className="db-error">{t('db.error')} <span>{error}</span></div>}

      <div className="db-kpis">
        {(kpiCards.length
          ? kpiCards
          : Array.from({ length: 6 }, (_, index) => ({ id: `s${index}` }))).map((kpi) => {
          const Icon = KPI_ICON[kpi.id] ?? Package;
          /* Sáu thẻ đều lấy số từ ERP. Ở chế độ dữ liệu thật mà không có số (SQL lỗi / chưa xong)
             thì hiện "—", không rơi về số mẫu trong file Excel cũ. */
          const liveValue = kpiSum && KPI_LIVE_IDS.includes(kpi.id) ? kpiSum[kpi.id] : null;
          const noData = KPI_LIVE_IDS.includes(kpi.id)
            && dataMode !== 'demo'
            && !loading
            && (liveValue === null || liveValue === undefined);
          const shown = noData ? { ...kpi, value: null } : (liveValue === null ? kpi : { ...kpi, value: liveValue });
          /* Đang tải số (lần đầu mất vài chục giây): hiện "…" chứ không hiện "—" như bị lỗi. */
          const pending = KPI_LIVE_IDS.includes(kpi.id)
            && dataMode !== 'demo'
            && !noData
            && (liveValue === null || liveValue === undefined);
          /* Thẻ "kệ hàng trống" tách riêng 2 kho F3 / F10, mỗi kho một con số để dễ theo dõi. */
          const splitSlots = kpi.id === 'empty' && kpiSum?.slots?.length ? kpiSum.slots : null;
          const chips = KPI_DETAIL_IDS.includes(kpi.id) && dataMode !== 'demo';
          /* Thẻ "ô kệ trống" mở sơ đồ kho; các thẻ còn lại chỉ hiện số (nguồn khác bảng chi tiết). */
          const target = kpi.id === 'empty'
            ? 'map'
            : (KPI_DETAIL_IDS.includes(kpi.id) ? 'receipts' : '');
          const clickable = Boolean(kpi.label) && (chips || Boolean(target));
          const click = chips
            ? () => setKpiKind((prev) => (prev === kpi.id ? '' : kpi.id))
            : (kpi.id === 'empty'
              ? onOpenWarehouse
              : () => document.getElementById(`db-sec-${target}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
          return (
            <button
              key={kpi.id}
              type="button"
              className="db-kpi"
              data-tone={kpi.id}
              data-loading={loading}
              data-clickable={clickable}
              data-open={kpiKind === kpi.id ? 'true' : undefined}
              onClick={clickable ? click : undefined}
              onMouseEnter={chips ? () => prefetchKpi(kpi.id) : undefined}
              onMouseLeave={chips ? cancelPrefetch : undefined}
              onFocus={chips ? () => prefetchKpi(kpi.id) : undefined}
              title={clickable ? (chips ? t('db.card.openDetail') : t('db.card.openMap')) : undefined}
            >
              <span className="db-kpi-top">
                <span className="db-kpi-label">{kpi.label ? kpiLabel(kpi) : ''}</span>
                <span className="db-kpi-icon"><Icon size={13} strokeWidth={2.1} /></span>
              </span>
              {splitSlots ? (() => {
                const freeSum = splitSlots.reduce(
                  (sum, slot) => sum + Math.max(0, slot.total - (slot.used || 0)),
                  0,
                );
                const totalSum = splitSlots.reduce((sum, slot) => sum + slot.total, 0);
                /* Một chip = mã kho + số ô còn trống; tổng số ô và số ô đã dùng để trong tooltip. */
                const renderSlotChip = (slot, busy) => {
                  const free = Math.max(0, slot.total - (slot.used || 0));
                  const tight = slot.total > 0 && free / slot.total <= 0.05;
                  return (
                    <span
                      key={slot.code}
                      className="db-slot-chip"
                      data-tight={tight ? 'true' : undefined}
                      title={t('db.kpi.emptyRowTip', {
                        free: formatNumber(free),
                        total: formatNumber(slot.total),
                        used: formatNumber(slot.used || 0),
                      })}
                    >
                      <em>{slot.code}</em>
                      <b>{busy ? '…' : formatNumber(free)}</b>
                    </span>
                  );
                };
                return (
                  /* Gọn: một con số lớn = tổng ô còn trống / tổng số ô, bên dưới là 3 chip theo kho.
                     Chip chỉ hiện số ô trống, tổng số ô để trong tooltip cho khỏi rối. */
                  <>
                    <strong className="db-kpi-value db-slot-sum" data-nodata={noData ? 'true' : undefined}>
                      {pending ? '…' : formatNumber(freeSum)}
                      {!pending && <i>{' / '}{formatNumber(totalSum)}</i>}
                    </strong>
                    {/* Chip theo kho: F3 đứng riêng một nút, F7 và F10 gộp trong một khung
                        (hai kho nhỏ cùng nhóm) — vẫn hiện số ô trống riêng của từng kho. */}
                    <span className="db-slot-chips">
                      {splitSlots.slice(0, 1).map((slot) => renderSlotChip(slot, pending))}
                      {splitSlots.length > 1 && (
                        /* Nhóm chip F7 + F10: bấm vào đây mở hộp "Luồng nhập kho" (phiếu chờ kiểm
                           / chờ nhập). Chặn nổi bọt để không mở luôn sơ đồ kho của cả thẻ. */
                        <span
                          className="db-slot-group"
                          role="button"
                          tabIndex={0}
                          title={t('nb.openHint')}
                          onClick={(event) => {
                            event.stopPropagation();
                            setBoardOpen(true);
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== 'Enter' && event.key !== ' ') return;
                            event.preventDefault();
                            event.stopPropagation();
                            setBoardOpen(true);
                          }}
                        >
                          {splitSlots.slice(1).map((slot) => renderSlotChip(slot, pending))}
                        </span>
                      )}
                    </span>
                  </>
                );
              })() : (
                <strong className="db-kpi-value" data-nodata={noData ? 'true' : undefined}>
                  {kpi.label ? (noData ? '—' : (pending ? '…' : kpiText(shown))) : '—'}
                  {kpi.label && !noData && !pending && <i>{kpiUnit(shown)}</i>}
                </strong>
              )}
              {/* Thẻ "kệ hàng trống" không có dòng ghi chú (chip F3/F7/F10 đã tự giải thích),
                  nên bỏ hẳn ô ghi chú: giữ lại sẽ thành một khoảng trống thừa dưới đáy thẻ. */}
              {(!splitSlots || noData) && (
                <span className="db-kpi-note">
                  {kpi.label
                    ? (noData ? t('db.kpi.noData') : noteText(kpi.note))
                    : ''}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {kpiKind && (kpiKind === 'fail'
        ? <FailKpiPanel onClose={() => setKpiKind('')} />
        : <KpiDetailPanel kind={kpiKind} onClose={() => setKpiKind('')} />)}

      <div className="db-grid is-two">
        {/* PO nhập sớm / nhập trễ / tổng PO nhận theo tháng */}
        <section className="db-card">
          <header className="db-card-head is-row">
            <h3>
              {t('db.chart.receipts')}
              {/* Ghi rõ đơn vị: mỗi cột là SỐ PO khác nhau nhận trong tháng (không phải số dòng,
                  cũng không phải số lô) — trước đây nhìn "1.651" không hiểu là gì. */}
              <em className="db-card-unit">({t('db.chart.receiptsUnit')})</em>
            </h3>
            <div className="db-legend">
              <span><i style={{ background: '#b28ce9' }} />{t('db.legend.total')}</span>
              <span><i style={{ background: '#ffb0c6' }} />{t('db.legend.early')}</span>
              <span><i style={{ background: '#ff9f43' }} />{t('db.legend.late')}</span>
            </div>
          </header>
          {receipts.length === 0 ? (
            <div className="db-empty">{t('db.empty')}</div>
          ) : (
            <>
              <div className="db-columns" style={{ '--rows': receipts.length }}>
                {receipts.map((item) => (
                  <div
                    className={`db-col${barTip?.item.label === item.label ? ' is-on' : ''}${barTip && barTip.item.label !== item.label ? ' is-dim' : ''}`}
                    key={item.label}
                    data-picked={monthPick?.key && monthPick.key === monthKeyOf(item) ? 'true' : undefined}
                    style={{ '--fill': Math.max(0.02, item.total / receiptMax) }}
                    role="button"
                    tabIndex={0}
                    title={`${t('db.chart.pickMonth')} · ${toMonthName(item.label, t, lang)}: ${formatNumber(item.total)} ${t('db.chart.receiptsUnit')}`}
                    onMouseEnter={() => showBarTip({ item })}
                    onMouseLeave={hideBarTip}
                    onClick={() => pickMonth(item)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        pickMonth(item);
                      }
                    }}
                  >
                    <div className="db-col-bars">
                      <div
                        className="db-bar is-total"
                        style={{ height: `${Math.max(2, (item.total / receiptMax) * 100)}%` }}
                      >
                        <b>{formatCompact(item.total)}</b>
                      </div>
                      <div
                        className="db-bar is-early"
                        style={{ height: `${Math.max(2, (item.early / receiptMax) * 100)}%` }}
                      >
                        <b>{formatCompact(item.early)}</b>
                      </div>
                      <div
                        className="db-bar is-late"
                        style={{ height: `${Math.max(2, (item.late / receiptMax) * 100)}%` }}
                      >
                        <b>{formatCompact(item.late)}</b>
                      </div>
                    </div>
                    <span className="db-col-label">
                      {toMonthName(item.label, t, lang)}
                    </span>
                  </div>
                ))}
              </div>
              <div className="db-strip" data-idle={barTip ? undefined : 'true'}>
                {barTip && (
                  <>
                    <strong>{toMonthName(barTip.item.label, t, lang)}</strong>
                    <span><i style={{ background: '#b28ce9' }} />{t('db.legend.total')}<b>{formatNumber(barTip.item.total)}</b></span>
                    <span>
                      <i style={{ background: '#ffb0c6' }} />{t('db.legend.early')}
                      <b>{formatNumber(barTip.item.early)}</b>
                      <em>{Math.round((barTip.item.early / Math.max(barTip.item.total, 1)) * 100)}%</em>
                    </span>
                    <span>
                      <i style={{ background: '#ff9f43' }} />{t('db.legend.late')}
                      <b>{formatNumber(barTip.item.late)}</b>
                      <em>{Math.round((barTip.item.late / Math.max(barTip.item.total, 1)) * 100)}%</em>
                    </span>
                    <span>
                      <i style={{ background: '#8fd3f4' }} />{t('db.status.ontime')}
                      <b>{formatNumber(barTip.item.ontime ?? 0)}</b>
                      <em>{Math.round(((barTip.item.ontime ?? 0) / Math.max(barTip.item.total, 1)) * 100)}%</em>
                    </span>
                  </>
                )}
              </div>
            </>
          )}
        </section>

        {/* Tồn kho theo năm — mỗi nhóm mã một vòng tròn, chia theo năm */}
        <section className="db-card">
          <header className="db-card-head is-row">
            <h3>{t('db.chart.stockYear')}</h3>
            {stockYears.length > 0 && (
              <div className="db-legend">
                {stockYears.map((year, index) => (
                  <button
                    key={year}
                    type="button"
                    className="db-year-btn"
                    style={{ color: yearInk(index) }}
                    data-aged={index > 0 ? 'true' : undefined}
                    data-picked={soleYear(year) ? 'true' : undefined}
                    title={t('db.chart.pickYear')}
                    onClick={() => pickYear(year)}
                  >
                    <i style={{ background: YEAR_COLOR[index % YEAR_COLOR.length] }} />
                    {year}
                  </button>
                ))}
              </div>
            )}
          </header>
          {data && data.stockSource !== 'erp' && (
            <div className="db-pending">{t('db.stockPending')}</div>
          )}
          <StockPieList
            groups={pieGroups}
            months={stockMonths}
            years={stockYears}
            pickYears={stockYears.slice(0, CARD_PICK_YEARS)}
            yearPick={yearPick}
            onPickYear={pickYear}
            onPickGroup={pickGroup}
          />
        </section>
      </div>

      <div className="db-tables">
        <DetailTableMemo type="receipts" month={monthPick} onClearMonth={clearMonth} />
        <DetailTableMemo
          type="stock"
          year={yearFilter}
          matGroup={yearGroup}
          onClearYear={clearYear}
        />
      </div>

      {boardOpen && (
        <InboundBoardModal
          onClose={() => setBoardOpen(false)}
          onUnreadChange={onInboundUnreadChange}
        />
      )}
    </div>
  );
}

/* Dashboard cũng giữ trong DOM khi chuyển tab: bọc memo để thao tác bên danh sách PO
   không vẽ lại toàn bộ biểu đồ. */
export default memo(DashboardPage);
