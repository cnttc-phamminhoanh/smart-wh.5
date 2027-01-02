import {
  ArrowDown,
  ArrowUp,
  Boxes,
  ChevronsUpDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Columns3,
  FileSpreadsheet,
  Plus,
  RefreshCw,
  AlertTriangle,
  PackageMinus,
  ScanLine,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';

import { api } from '../api.js';
import { PO_COLUMNS } from '../lib/columns.js';
import { shelfKeyOf } from '../lib/shelf.js';
import NccFilter from './NccFilter.jsx';
import {
  formatDate,
  formatNumber,
  todayIso,
  formatPercent,
  formatUsd,
  gapLabel,
  gapTone,
  gapNote,
} from '../lib/format.js';
import StatusBadge from './StatusBadge.jsx';
import MatCode from './MatCode.jsx';
import { statusInfo } from '../lib/status.js';
import { useI18n } from '../lib/i18n.jsx';
import { memo, useEffect, useMemo, useRef, useState } from 'react';

const ACCENT = {
  amber: '#ffd166',
  lemon: '#ffe9a8',
  slate: '#ded3ec',
};

const tierClass = (tier) => (tier === 'core' ? '' : `tier-${tier}`);

const alignClass = (align) => {
  if (align === 'right') return 'num';
  if (align === 'center') return 'center';
  return '';
};

const headAlignClass = (align) => {
  if (align === 'right') return 'num-head';
  if (align === 'center') return 'center-head';
  return '';
};

const skeletonWidth = (key) => {
  const map = {
    po_no: ['72%', '38%'],
    mat_no: ['62%', '84%'],
    mat_type: ['46%'],
    status_po: ['76%'],
    po_qty: ['58%'],
  };
  return map[key] ?? ['64%'];
};

function renderCell(column, row, t, place) {
  // Ô lên kệ sớm nhất làm đại diện; các ô còn lại gộp vào "+N"
  const firstSlot = place?.slots?.length
    ? place.slots.reduce((a, b) => ((a.on || '') <= (b.on || '') ? a : b))
    : null;
  const loc = firstSlot?.loc || place?.loc;
  const onShelf = firstSlot?.on || place?.on;
  switch (column.key) {
    case 'po_no':
      return (
        <div className="cell-po">
          <span className="po-head">
            <span className="po-no" title={row.po_no}>{row.po_no}</span>
            <span className="po-id">#{row.po_id}</span>
          </span>
          {row.temp_nos?.length > 0 && (
            <span className="po-temp" title={`${t('po.tempLabel')}: ${row.temp_nos.join(' · ')}`}>
              <span className="po-temp-no">{row.temp_nos[0]}</span>
              {row.temp_nos.length > 1 && <b className="po-more">+{row.temp_nos.length - 1}</b>}
            </span>
          )}
          {loc && (
            <span className="po-meta">
              <span
                className="po-loc"
                title={
                  place.slots?.length > 1
                    ? place.slots.map((slot) => `${slot.loc} · ${formatDate(slot.on)}`).join('\n')
                    : onShelf ? `${loc} · ${formatDate(onShelf)}` : loc
                }
              >
                {loc}
              </span>
              {onShelf && (
                <i
                  className="po-loc-day"
                  data-future={onShelf > todayIso() || undefined}
                  data-today={onShelf === todayIso() || undefined}
                >
                  {formatDate(onShelf)}
                </i>
              )}
              {place.slots?.length > 1 && (
                <b className="po-loc-more">+{place.slots.length - 1}</b>
              )}
            </span>
          )}
        </div>
      );
    case 'mat_no':
      return (
        <div className="cell-item">
          <MatCode code={row.mat_no} />
          <span className="mat-name" title={row.mat_name}>{row.mat_name || '—'}</span>
          {row.made_lots?.length > 0 && (
            <span className="mat-lot" title={`${t('po.lotLabel')}: ${row.made_lots.join(' · ')}`}>
              <span className="mat-lot-no">{row.made_lots[0]}</span>
              {row.made_lots.length > 1 && <b className="po-more">+{row.made_lots.length - 1}</b>}
            </span>
          )}
        </div>
      );
    case 'mat_type':
      return (
        <div className="cell-type">
          <span className="mat-type">{row.mat_type || '—'}</span>
          <span className="type-desc" title={row.mat_type_desc}>{row.mat_type_desc}</span>
        </div>
      );
    case 'status_po': {
      const parts = [];
      if (row.iqc_result === 2 && row.total_fail_qty > 0) {
        parts.push(t('status.iqcReturned', { qty: formatNumber(row.total_fail_qty) }));
      }
      if (row.pending_rcv_qty > 0) {
        parts.push(t('status.iqcPendingRcv', { qty: formatNumber(row.pending_rcv_qty) }));
      }
      return (
        <StatusBadge
          status={row.status_po}
          short
          iqc={row.iqc_result}
          qcPending={row.qc_pending}
          detail={parts.join(' · ')}
        />
      );
    }
    case 'po_qty':
      return (
        <span className="qty-cell">
          {formatNumber(row.po_qty)}
          {row.po_unit_no ? <i className="qty-unit">{row.po_unit_no}</i> : null}
        </span>
      );
    case 'temp_rcv_qty':
      return (
        <span
          className="qty-cell"
          title={row.pending_rcv_qty > 0
            ? t('status.iqcPendingRcv', { qty: formatNumber(row.pending_rcv_qty) })
            : undefined}
        >
          {formatNumber(row.temp_rcv_qty)}
          {row.temp_rcv_unit_no ? <i className="qty-unit">{row.temp_rcv_unit_no}</i> : null}
        </span>
      );
    case 'temp_foc_qty':
      return (
        <span className={row.temp_foc_qty ? 'qty-cell' : 'qty-cell dim'}>
          {formatNumber(row.temp_foc_qty)}
        </span>
      );
    case 'temp_rcv_date':
    case 'su_reply_date':
    case 'pmc_date':
    case 'po_date':
      return (
        <span className={row[column.key] ? 'date-cell' : 'date-cell dim'}>
          {formatDate(row[column.key])}
        </span>
      );
    case 'late_date':
    case 'gap_pmc_date': {
      const value = row[column.key];
      const note = gapNote(value, {
        kind: column.key === 'gap_pmc_date' ? 'pmc' : 'su',
        received: Boolean(row.temp_rcv_date),
      });
      const title = note
        ?? (value === null || value === undefined ? t('table.gapNoRcv') : t('table.noGap'));
      return (
        <span className="pill-gap" data-tone={gapTone(value)} title={title}>
          {gapLabel(value)}
        </span>
      );
    }
    case 'total_fail_qty':
    case 'fail_foc_qty': {
      const value = Number(row[column.key] ?? 0);
      return (
        <span className={value > 0 ? 'qty-cell' : 'qty-cell dim'} style={value > 0 ? { color: '#cd2f47' } : undefined}>
          {formatNumber(row[column.key])}
        </span>
      );
    }
    case 'r_total_fail_qty':
    case 'r_fail_qty':
    case 'r_fail_foc_qty': {
      const value = Number(row[column.key] ?? 0);
      return (
        <span className={value > 0 ? 'qty-cell' : 'qty-cell dim'} style={value > 0 ? { color: '#cd2f47' } : undefined}>
          {formatPercent(row[column.key])}
        </span>
      );
    }
    case 'temp_rcv_usd': {
      const value = Number(row.temp_rcv_usd ?? 0);
      return (
        <span className={value > 0 ? 'qty-cell' : 'qty-cell dim'}>
          {formatUsd(row.temp_rcv_usd)}
        </span>
      );
    }
    default:
      return String(row[column.key] ?? '—');
  }
}

function SkeletonRow() {
  return (
    <tr className="skeleton-row" aria-hidden="true">
      <td className="col-check" />
      {PO_COLUMNS.map((column) => (
        <td key={column.key} className={['tier', column.className, tierClass(column.tier)].filter(Boolean).join(' ')}>
          {skeletonWidth(column.key).map((width, i) => (
            <div
              key={i}
              className="skeleton"
              style={{ width, height: i === 0 ? 12 : 9, marginBottom: i === 0 ? 5 : 0 }}
            />
          ))}
        </td>
      ))}
    </tr>
  );
}

/** Đang bôi đen chữ trong bảng thì không mở chi tiết — người dùng chỉ muốn copy. */
const hasTextSelection = () => {
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim());
};

function PoTable({
  data,
  loading,
  error,
  applied,
  groups = [],
  forceAll,
  shortage = false,
  /* Số dòng đang nằm trong tab "PO chưa về đủ" — hiện ngay trên nút để thủ kho biết
     còn bao nhiêu đơn phải xếp tiếp, không phải mở tab ra đếm. */
  shortageCount = 0,
  onToggleShortage,
  keyword = '',
  onSearchKeyword,
  onClearKeyword,
  onNcc,
  onToggleAll,
  onSort,
  onRow,
  /* Mở trang nổi "Cập nhật tồn kho" (nút nằm cạnh bộ lọc NCC trên thanh tiêu đề). */
  onOpenStock,
  onPage,
  onPageSize,
  onRetry,
  onClearSearch,
  mode,
  selected,
  /* Mã NPL đang được chọn: các dòng khác mã bị khoá, chỉ xem không tick được. */
  lockedMat = '',
  shelfKeys,
  shelfLocs,
  shelfMode = false,
  shelfBusy = false,
  /* Tài khoản khách: ẩn các nút thao tác, chỉ để xem. */
  readOnly = false,
  onToggleSelect,
  onToggleSelectPage,
  onShelfAdd,
  onClearSelection,
  /* Các ô vừa quét được: nhắc ngay trên bảng rằng PO tick tiếp theo sẽ vào những ô này.
     Quét một lần được nhiều ô (hàng nhiều thì chia một PO ra 2–3 ô). */
  targetLocs = [],
  onRemoveTarget,
  onClearTarget,
  /* Mở hộp quét mã ngay trong app. Điện thoại dùng nút này vì nút trên header bị ẩn. */
  onScan,
}) {
  const { t, lang } = useI18n();
  const openTimer = useRef(null);
  const typeTimer = useRef(null);
  const tableRef = useRef(null);
  const [term, setTerm] = useState(keyword ?? '');
  /* Điện thoại: thanh công cụ gói lại sau một nút "Tùy chọn" cho gọn màn hình.
     Máy tính thì nút này bị CSS ẩn đi, mọi thứ vẫn hiện như cũ. */
  const [optsOpen, setOptsOpen] = useState(false);

  // Số cột đang thực sự hiện (cột phụ bị ẩn theo bề ngang màn hình / nút "Xem đủ cột").
  // Ô thông báo rỗng phải gộp đúng số cột này, nếu gộp thừa thì các cột hiện bị bóp lại
  // và hàng tiêu đề không trải hết bề ngang bảng.
  const [visibleCols, setVisibleCols] = useState(PO_COLUMNS.length + 1);

  useEffect(() => {
    const table = tableRef.current;
    if (!table) return undefined;
    const count = () => {
      const heads = table.querySelectorAll('thead th');
      let total = 0;
      heads.forEach((th) => {
        if (getComputedStyle(th).display !== 'none') total += 1;
      });
      if (total > 0) setVisibleCols(total);
    };
    count();
    window.addEventListener('resize', count);
    return () => window.removeEventListener('resize', count);
  }, [forceAll]);

  // Ô tìm trong bảng phản chiếu từ khóa đang áp dụng (bị xoá từ chip × cũng trống theo).
  useEffect(() => {
    setTerm(keyword ?? '');
  }, [keyword]);

  useEffect(() => () => clearTimeout(typeTimer.current), []);

  // Gõ là tìm luôn: chờ 350ms sau lần gõ cuối rồi mới gọi, tránh bắn request mỗi ký tự.
  const changeTerm = (value) => {
    setTerm(value);
    clearTimeout(typeTimer.current);
    typeTimer.current = setTimeout(() => {
      const next = value.trim();
      if (next !== String(keyword ?? '').trim()) onSearchKeyword?.(next);
    }, 350);
  };

  const submitTerm = (event) => {
    event.preventDefault();
    clearTimeout(typeTimer.current);
    onSearchKeyword?.(term.trim());
  };

  const clearTerm = () => {
    clearTimeout(typeTimer.current);
    setTerm('');
    onClearKeyword?.();
  };

  // Tải Excel: dùng thẻ <a> để trình duyệt tải file bằng cookie đăng nhập hiện có.
  const exportExcel = () => {
    const link = document.createElement('a');
    link.href = api.poExportUrl({
      q: applied.q,
      type: applied.type,
      ncc: applied.ncc,
      short: applied.short,
      lang,
    });
    link.download = '';
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  // Mở chi tiết trễ 200ms: nếu người dùng bấm 2 lần để bôi đen 1 từ thì không mở.
  const scheduleOpen = (row) => {
    clearTimeout(openTimer.current);
    openTimer.current = setTimeout(() => {
      if (hasTextSelection()) return;
      onRow(row);
    }, 200);
  };

  useEffect(() => () => clearTimeout(openTimer.current), []);
  const rows = useMemo(() => data?.rows ?? [], [data]);
  // Chọn dòng để lên kệ: khoá là "po_no|po_id|mat_no".
  const picked = selected ?? new Set();
  const pickedCount = picked.size;
  // Dòng đã nằm trên kệ: có trong kệ của mình, hoặc server báo đã có người xếp (row.shelf_loc).
  // Ở "Danh sách PO" chỉ tin server: bản đồ kệ tải sẵn trên máy có thể còn cũ sau khi bỏ khỏi kệ.
  const rowOnShelf = (key, row) => (shelfMode
    ? Boolean(shelfKeys?.has(key) || shelfLocs?.has(key))
    : Boolean(row?.shelf_loc));
  const pickedOnShelf = [...picked.entries()].filter(([key, row]) => rowOnShelf(key, row)).length;
  // Toàn bộ dòng đang chọn đã nằm trên kệ: nút "Lên kệ" đổi nghĩa thành "đổi ô kệ".
  // Đổi ô kệ chỉ làm được với ĐÚNG 1 PO (việc đó đụng vào ô đang chứa hàng thật).
  // Tick nhiều dòng — kể cả nhiều dòng đã nằm trên kệ — thì nút vẫn là "Lên kệ":
  // mở hộp lên kệ cho tất cả, mỗi dòng xếp phần còn thiếu của mình.
  const pickedAllOnShelf = pickedCount === 1 && pickedOnShelf === 1 && !shortage;
  /* Chọn cả trang chỉ gom các dòng cùng một mã NPL: ưu tiên mã đang chọn, chưa chọn gì
     thì lấy mã của dòng đầu tiên — không bao giờ trộn nhiều mã trong một lần lên kệ. */
  const pickMat = lockedMat || rows[0]?.mat_no || '';
  const pickableRows = pickMat ? rows.filter((row) => row.mat_no === pickMat) : rows;
  const pageAllPicked = pickableRows.length > 0
    && pickableRows.every((row) => picked.has(shelfKeyOf(row)));
  // Lên kệ giờ là chọn đúng ô kệ trong kho, nên PO đã có trên kệ vẫn xếp lại / đổi ô được.
  const canAdd = pickedCount > 0;
  const total = data?.total ?? 0;
  const pageSize = data?.pageSize ?? applied.pageSize;
  const page = data?.page ?? applied.page;
  const pages = Math.max(Math.ceil(total / pageSize), 1);
  const start = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, total);
  const hasFilter = Boolean(applied.q);
  const firstLoad = loading && !data;
  const groupLabel = groups.length
    ? groups.slice(0, 3).join(', ') + (groups.length > 3 ? ` +${groups.length - 3}` : '')
    : t('groups.none');

  // Đánh dấu ranh giới nhóm Mã NPL (chỉ khi đang sắp theo cột Mã & tên NPL,
  // vì lúc đó các dòng cùng mã mới nằm liền nhau).
  const groupMarks = useMemo(() => {
    if (applied.sortBy !== 'mat_no') return [];
    let groupIndex = -1;
    return rows.map((row, index) => {
      const prev = rows[index - 1];
      const next = rows[index + 1];
      const start = index > 0 && row.mat_no !== prev?.mat_no;
      if (index === 0 || start) groupIndex += 1;
      const end = !next || next.mat_no !== row.mat_no;
      return { start, end, alt: groupIndex % 2 === 1 };
    });
  }, [rows, applied.sortBy]);

  return (
    <section className="card table-card po-list-card">
      <div className="table-head" data-opts={optsOpen ? 'true' : undefined}>
        <h3 className="table-title">
          <span className="count-pill">{loading && !data ? '…' : `${formatNumber(total)} PO`}</span>
          {/* Cụm chip lọc: trên máy tính trải phẳng như cũ, trên điện thoại gom thành một
              khối riêng để khi mở "Tùy chọn" không bị đẩy lộn xộn. */}
          <span className="title-chips">
            <NccFilter value={applied.ncc} onChange={onNcc} />
            {hasFilter && (
              <span className="search-chip" title={t('table.searchChipTip')}>
                <Search size={12} />
                <b>{applied.q}</b>
                <button
                  type="button"
                  className="search-chip-x"
                  onClick={onClearSearch}
                  aria-label={t('table.searchClear')}
                  title={t('table.searchClear')}
                >
                  <X size={11} />
                </button>
              </span>
            )}
            <span
              className="group-chip is-static"
              data-on={groups.length > 0}
              title={t('table.groupChipTip')}
            >
              <Columns3 size={12} />
              {groupLabel}
            </span>
          </span>
          {/* Ô đích để ngoài khối chip: trên điện thoại khối chip bị ẩn cho gọn, còn ô đích
              thì luôn phải thấy để biết hàng sẽ xếp vào đâu. Quét được nhiều ô thì hiện
              từng chip, bấm ✕ để bỏ riêng ô đó. */}
          {targetLocs.length > 0 && (
            <span className="scan-chips" data-many={targetLocs.length > 1 ? 'true' : undefined}>
              <span className="scan-chips-label" title={t('scan.targetTip')}>
                <ScanLine size={12} />
                <em>{t('scan.target')}</em>
              </span>
              {targetLocs.map((item) => (
                <span className="scan-chip" key={item.loc} title={t('scan.targetTip')}>
                  <b>{item.loc}</b>
                  {targetLocs.length > 1 && (
                    <button
                      type="button"
                      className="scan-chip-x"
                      onClick={() => onRemoveTarget?.(item.loc)}
                      aria-label={t('scan.clear')}
                      title={t('scan.clear')}
                    >
                      <X size={11} />
                    </button>
                  )}
                </span>
              ))}
              {targetLocs.length > 1 && (
                <button type="button" className="scan-chips-clear" onClick={onClearTarget} title={t('scan.clear')}>
                  <X size={11} />
                </button>
              )}
              {/* Điện thoại: lời nhắc hiện ngay dưới chip (khối chip bên trái bị ẩn nên nhắc ở đây). */}
              <span className="scan-chips-tip">{t('scan.tickHint')}</span>
            </span>
          )}
          {/* Điện thoại: nút quét mã đặt ngay trong bảng, vì nút trên header bị ẩn cho gọn. */}
          {onScan && !readOnly && (
            <button
              type="button"
              className="qscan-inline"
              onClick={onScan}
              title={t('scan.buttonTip')}
            >
              <ScanLine size={13} />
              {t('scan.button')}
            </button>
          )}
          {/* Điện thoại: chỉ hiện một nút này, bấm mới mở các ô lọc / nút bên dưới. */}
          <button
            type="button"
            className="th-opts"
            data-on={optsOpen ? 'true' : undefined}
            onClick={() => setOptsOpen((value) => !value)}
            aria-expanded={optsOpen}
            title={t('table.options')}
          >
            <SlidersHorizontal size={13} />
            {t('table.options')}
          </button>
        </h3>

        <div className="table-head-right">
          <form className="tb-search" onSubmit={submitTerm} role="search">
            <Search size={13} className="tb-search-icon" aria-hidden="true" />
            <input
              className="tb-search-input"
              type="search"
              value={term}
              placeholder={t('table.searchPlaceholder')}
              aria-label={t('table.searchAria')}
              title={t('table.searchAria')}
              autoComplete="off"
              onChange={(event) => changeTerm(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  if (term) clearTerm();
                  event.currentTarget.blur();
                }
              }}
            />
            {term && (
              <button
                type="button"
                className="tb-search-x"
                onClick={clearTerm}
                aria-label={t('table.searchClear')}
                title={t('table.searchClear')}
              >
                <X size={11} />
              </button>
            )}
          </form>
          {/* Tồn kho: mở trang nổi ngay trên nền danh sách PO. Đặt giữa ô tìm kiếm và nút
              "PO đã lên kệ" để nằm cùng dãy nút thao tác, không lẫn với chip lọc bên trái. */}
          {onOpenStock && (
            <button
              type="button"
              className="stock-open"
              onClick={onOpenStock}
              title={t('stock.btnTip')}
            >
              <Boxes size={13} />
              {t('stock.btn')}
            </button>
          )}
          <button
            type="button"
            className="view-toggle"
            aria-pressed={shortage}
            onClick={onToggleShortage}
            title={t('table.shortageTitle')}
          >
            <PackageMinus size={14} />
            {t('table.shortage')}
            {shortageCount > 0 && <span className="view-count">{formatNumber(shortageCount)}</span>}
          </button>
          <button
            type="button"
            className="view-toggle"
            aria-pressed={forceAll}
            onClick={onToggleAll}
            title={t('table.allColsTitle')}
          >
            <Columns3 size={14} />
            {forceAll ? t('table.allColsOn') : t('table.allCols')}
          </button>
          {/* Nút xuất Excel đứng cuối dãy nút cho dễ tìm. Khách chỉ xem nên không có nút này. */}
          {!readOnly && (
            <button
              type="button"
              className="view-toggle btn-export is-icon"
              onClick={exportExcel}
              aria-label={t('table.export')}
              title={t('table.exportTitle')}
            >
              <FileSpreadsheet size={15} />
              {/* Điện thoại: nút nằm trong khối "Tùy chọn" nên hiện thêm chữ cho khỏi trống. */}
              <span className="btn-export-lbl">{t('table.export')}</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="table-error">
          <AlertTriangle size={15} />
          <span>{error}</span>
          <button type="button" className="page-btn" onClick={onRetry}>
            <RefreshCw size={13} /> {t('table.retry')}
          </button>
        </div>
      )}

      <div className={`table-scroll${forceAll ? ' force-all' : ''}${loading && data ? ' is-loading' : ''}`}>
        <table className="po-table" ref={tableRef}>
          <thead>
            <tr>
              {/* Tab "PO chưa về đủ" không tick chọn: mỗi dòng là một đơn vị (PO + ID + mã NPL)
                  và việc lên kệ ở đó là xếp tiếp cho đúng dòng ấy — làm hàng loạt rất dễ
                  xếp nhầm số lượng của từng đơn.
                  Vẫn giữ ô trống đúng bề rộng cột để chuyển tab bảng không bị co giật. */}
              {!readOnly && (shortage ? (
                <th className="col-check col-check-blank" scope="col" aria-hidden="true" />
              ) : (
                <th className="col-check" scope="col">
                  <input
                    type="checkbox"
                    className="row-check"
                    checked={pageAllPicked}
                    disabled={pickableRows.length === 0}
                    onChange={() => onToggleSelectPage?.(pickableRows, pageAllPicked)}
                    aria-label={t('shelf.pickAllSame')}
                    title={t('shelf.pickAllSame')}
                  />
                </th>
              ))}
              {PO_COLUMNS.map((column) => {
                const active = applied.sortBy === column.key;
                const label = t(column.labelKey);
                return (
                  <th
                    key={column.key}
                    scope="col"
                    className={[
                      column.className,
                      tierClass(column.tier),
                      headAlignClass(column.align),
                    ].filter(Boolean).join(' ')}
                    title={t(column.hintKey)}
                  >
                    {column.sortable ? (
                      <button
                        type="button"
                        className="sort-btn"
                        data-active={active}
                        onClick={() => onSort(column.key)}
                        title={t('table.sortTitle', { col: label })}
                      >
                        <span className="th-label">{label}</span>
                        {column.tier === 'core' && (active
                          ? (applied.sortDir === 'asc' ? <ArrowUp /> : <ArrowDown />)
                          : <ChevronsUpDown />)}
                      </button>
                    ) : <span className="th-label">{label}</span>}
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody>
            {firstLoad && Array.from({ length: 9 }).map((_, index) => (
              <SkeletonRow key={index} index={index} />
            ))}

            {!firstLoad && rows.map((row, index) => {
              const accent = ACCENT[statusInfo(row.status_po).tone] ?? ACCENT.slate;
              const mark = groupMarks[index] ?? {};
              /* Đang chọn một mã NPL: dòng khác mã thì làm mờ và không cho tick. */
              const locked = Boolean(lockedMat) && row.mat_no !== lockedMat;
              return (
                <tr
                  key={`${row.po_no}-${row.po_id}-${row.mat_no}-${index}`}
                  className={[
                    mark.start ? 'is-group-start' : '',
                    mark.end ? 'is-group-end' : '',
                    mark.alt ? 'is-group-alt' : '',
                    locked ? 'is-locked' : '',
                  ].filter(Boolean).join(' ')}
                  style={{ '--row-accent': accent }}
                  onClick={(event) => {
                    if (hasTextSelection()) return;
                    if (event.detail > 1) {
                      clearTimeout(openTimer.current);
                      return;
                    }
                    scheduleOpen(row);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onRow(row);
                    }
                  }}
                  tabIndex={0}
                  title={t('table.rowTitle')}
                >
                  {(() => {
                    const key = shelfKeyOf(row);
                    const onShelf = rowOnShelf(key, row);
                    return (
                      !readOnly && (shortage ? (
                        /* Giữ chỗ đúng cột tick để bảng không đổi bề rộng khi chuyển tab. */
                        <td className="col-check col-check-blank" aria-hidden="true" />
                      ) : (
                        <td className="col-check" onClick={(event) => event.stopPropagation()}>
                          <input
                            type="checkbox"
                            className="row-check"
                            checked={picked.has(key)}
                            disabled={locked}
                            onChange={() => onToggleSelect?.(key, row)}
                            aria-label={t('shelf.pickAria')}
                            title={locked ? t('shelf.lockedHint') : (onShelf ? t('shelf.onShelf') : t('shelf.pickAria'))}
                          />
                        </td>
                      ))
                    );
                  })()}
                  {PO_COLUMNS.map((column) => (
                    <td
                      key={column.key}
                      className={[column.className, tierClass(column.tier), alignClass(column.align)]
                        .filter(Boolean).join(' ')}
                    >
                      {renderCell(
                        column,
                        row,
                        t,
                        /* Ô kệ + ngày lên kệ chỉ có nghĩa khi dòng thực sự còn hàng trên kệ.
                           Dòng nằm trong "Danh sách PO" là dòng chưa lên kệ (đã bỏ khỏi kệ thì
                           phần này phải mất), nên không lấy thông tin còn sót từ "kệ của tôi". */
                        shelfMode || Number(row.placed_qty) > 0
                          ? (shelfLocs?.get(shelfKeyOf(row))
                            // Dòng chưa có trong "kệ của tôi" nhưng hàng đã nằm trên kệ (do người khác xếp).
                            ?? (row.shelf_loc ? { loc: row.shelf_loc, on: row.shelf_on || '' } : undefined))
                          : undefined,
                      )}
                    </td>
                  ))}
                </tr>
              );
            })}

            {!firstLoad && rows.length === 0 && !error && (
              <tr className="is-empty">
                <td colSpan={visibleCols}>
                  <div className="table-empty">
                    <div className="emoji" aria-hidden="true">{shelfMode ? '📦' : '🧺'}</div>
                    <h4>
                      {shelfMode
                        ? t('shelf.emptyTitle')
                        : (shortage
                          ? t('table.emptyShortage')
                          : (hasFilter ? t('table.emptyFiltered') : t('table.emptyNoData')))}
                    </h4>
                    <p>
                      {shelfMode
                        ? t('shelf.emptyHint')
                        : (shortage
                          ? t('table.emptyShortageHint')
                          : (hasFilter ? t('table.emptyFilteredHint') : t('table.emptyNoDataHint')))}
                    </p>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="table-foot">
        <div className="foot-info">
          {t('table.foot', {
            start: formatNumber(start),
            end: formatNumber(end),
            total: formatNumber(total),
          })}
          {mode === 'demo' && <span className="foot-mode">{t('table.demoNote')}</span>}
        </div>

        <div className="foot-right">
          <select
            className="mini-select"
            value={pageSize}
            onChange={(event) => onPageSize(Number(event.target.value))}
            aria-label={t('table.pagesAria')}
          >
            {[50, 100, 200].map((size) => (
              <option key={size} value={size}>{t('table.perPage', { n: size })}</option>
            ))}
          </select>

          <button type="button" className="page-btn" onClick={() => onPage(1)} disabled={page <= 1} aria-label={t('table.first')}>
            <ChevronsLeft size={14} />
          </button>
          <button type="button" className="page-btn" onClick={() => onPage(page - 1)} disabled={page <= 1} aria-label={t('table.prev')}>
            <ChevronLeft size={14} />
          </button>
          <span className="page-index">{t('table.pageIndex', { page: formatNumber(page), pages: formatNumber(pages) })}</span>
          <button type="button" className="page-btn" onClick={() => onPage(page + 1)} disabled={page >= pages} aria-label={t('table.next')}>
            <ChevronRight size={14} />
          </button>
          <button type="button" className="page-btn" onClick={() => onPage(pages)} disabled={page >= pages} aria-label={t('table.last')}>
            <ChevronsRight size={14} />
          </button>
        </div>
      </div>

      {/* Thanh thao tác khi đã tick chọn PO.
          Ở đây CHỈ còn "Lên kệ": đổi ô kệ và bỏ khỏi kệ phải làm trong sơ đồ kho (bấm vào ô),
          vì đó là việc đụng tới hàng đang nằm thật trên kệ, làm từ danh sách rất dễ nhầm ô. */}
      {pickedCount > 0 && !shortage && (
        <div className="shelf-bar" role="region" aria-label={t('shelf.barTitle')}>
          <span className="shelf-bar-count">{t('shelf.selected', { n: formatNumber(pickedCount) })}</span>
          <button
            type="button"
            className="shelf-btn is-primary"
            onClick={onShelfAdd}
            disabled={shelfBusy || !canAdd}
            title={pickedAllOnShelf ? t('shelf.moveHint') : undefined}
          >
            <Plus size={13} />
            {pickedAllOnShelf ? t('shelf.move') : t('shelf.add')}
          </button>
          <button
            type="button"
            className="shelf-bar-x"
            onClick={onClearSelection}
            aria-label={t('shelf.clear')}
            title={t('shelf.clear')}
          >
            <X size={13} />
          </button>
        </div>
      )}
    </section>
  );
}

export default memo(PoTable);
