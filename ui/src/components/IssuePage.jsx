import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check, ChevronLeft, ChevronRight, ClipboardList, Inbox, Loader2, Package, RefreshCw, Search, X,
} from 'lucide-react';

import { api } from '../api.js';
import { formatDate, formatNumber } from '../lib/format.js';
import { useI18n } from '../lib/i18n.jsx';
import { toast } from './Toast.jsx';

/**
 * Phiếu phát liệu: PMC ra lệnh phát liệu bên ERP (WLAGI), thông báo hiện ở đây
 * cho quản kho xem và duyệt. Ứng dụng chỉ đọc ERP, trạng thái duyệt lưu ở swh.issue_notice.
 */
/* Bộ lọc trạng thái: 'pending' = chờ duyệt (chưa xem hoặc đã xem nhưng chưa duyệt).
   Trước đây tách "Chưa xem" và "Đã xem" thành 2 nút — nhưng mở phiếu để xem là việc
   tất yếu trước khi duyệt, nên nút "Đã xem" không giúp lọc gì, chỉ làm rối. */
const FILTERS = ['pending', 'approved', ''];

/* rem của ERP dạng "已下达 - 2026-12-15 11:22:56": chỉ lấy phần thời điểm. */
const releaseAt = (rem) => {
  const text = String(rem ?? '');
  const cut = text.indexOf('-');
  return (cut >= 0 ? text.slice(cut + 1) : text).trim();
};

/** Đang bôi đen chữ trong bảng thì không mở chi tiết — người dùng chỉ muốn copy.

 * Giống hệt bảng "Danh sách PO": bấm 1 lần vào dòng là mở chi tiết, nhưng nếu vừa kéo
 * chuột để chọn chữ thì thôi; bấm đúp để chọn 1 từ cũng không mở.
 */
const hasTextSelection = () => {
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim());
};

export default function IssuePage({ active = true, onSummary }) {
  const { t } = useI18n();

  /* Mã kho trong ERP (st_no) đổi ra tên kho theo ngôn ngữ đang dùng.
     Mã nào chưa có tên thì hiện "Kho <mã>" để người dùng vẫn hiểu đó là kho. */
  const whLabel = (code) => {
    const raw = String(code ?? '').trim();
    if (!raw) return '—';
    const key = `issue.wh.${raw}`;
    const label = t(key);
    return label === key ? t('issue.whOther', { code: raw }) : label;
  };

  const [status, setStatus] = useState('pending');
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openNo, setOpenNo] = useState('');
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [openLines, setOpenLines] = useState(3);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  /* Ô tìm kiếm: gõ là tìm luôn (chờ 300ms cho người dùng gõ xong), không cần bấm Enter */
  const searchRef = useRef(null);
  /* Mở chi tiết trễ 200ms: bấm 2 lần để bôi đen 1 từ thì không mở, chỉ chọn chữ. */
  const openTimer = useRef(null);
  /* Nút "Tải lại" gắn lên thanh tiêu đề, cạnh nút đổi ngôn ngữ — giống tab Dashboard. */
  const [actionSlot, setActionSlot] = useState(null);

  useEffect(() => {
    const next = q.trim();
    if (next === term) return undefined;
    const timer = setTimeout(() => {
      setTerm(next);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [q, term]);

  useEffect(() => {
    setActionSlot(document.getElementById('swh-header-slot'));
  }, []);

  const load = useCallback(async (signal) => {
    setLoading(true);
    /* Gắn nhãn bộ lọc vào kết quả: bảng chỉ vẽ khi nhãn khớp bộ lọc đang chọn, nên chuyển
       tab là không còn thấy lẫn phiếu của tab cũ trong lúc chờ máy chủ. */
    const key = `${status}|${term}|${page}`;
    try {
      const result = await api.issues({ q: term, status, page, pageSize: 20 }, signal);
      /* Đổi tab trong lúc chờ: kết quả của tab cũ về muộn thì bỏ, không ghi đè danh sách mới. */
      if (signal?.aborted) return;
      setData({ ...result, key });
      /* Đếm cùng phép với số trên tab (chờ duyệt = chưa xem + đã xem), hết lệch nhau. */
      onSummary?.(result?.summary);
      setError('');
    } catch (err) {
      if (err?.name !== 'AbortError') setError(err?.message || t('issue.loadFail'));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [term, status, page, t, onSummary]);

  useEffect(() => {
    if (!active) return undefined;
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [active, load]);

  /* Cập nhật tại chỗ: dòng vừa xem chuyển 'Đã xem'. Giữ dòng lại trong danh sách để còn
     bấm duyệt tiếp — chỉ đổi nhãn trạng thái; số "chờ duyệt" không đổi (vẫn phải duyệt). */
  const markSeenLocally = (sheetNo) => {
    setData((current) => {
      if (!current) return current;
      const rows = (current.rows ?? []).map((row) => (
        row.sheet_no === sheetNo && row.status === 'new' ? { ...row, status: 'seen' } : row
      ));
      const summary = { ...(current.summary ?? {}) };
      if (summary.new) {
        summary.new = Math.max(Number(summary.new) - 1, 0);
        summary.seen = (Number(summary.seen) || 0) + 1;
      }
      return { ...current, rows, summary };
    });
  };

  const openDetail = async (sheetNo, lineCount = 3) => {
    setOpenLines(Number(lineCount) || 3);
    setOpenNo(sheetNo);
    setDetail(null);
    setNote('');
    setDetailLoading(true);
    try {
      const result = await api.issueDetail(sheetNo);
      /* Phiếu mới: đánh dấu đã xem TRƯỚC khi vẽ nội dung, để hộp chỉ hiện đúng 1 trạng thái
         (không chớp "Chờ duyệt" rồi đổi sang "Đã xem"). */
      if (result?.notice?.status === 'new') {
        await api.issueSeen(sheetNo).catch(() => null);
        markSeenLocally(sheetNo);
        setDetail({ ...result, notice: { ...result.notice, status: 'seen' } });
      } else {
        setDetail(result);
      }
    } catch (err) {
      setError(err?.message || t('issue.loadFail'));
      setOpenNo('');
    } finally {
      setDetailLoading(false);
    }
  };

  /* Bấm một lần vào dòng là mở chi tiết, giống bảng "Danh sách PO". Chờ 200ms trước khi mở để:
     - bấm đúp chọn 1 từ (ví dụ mã NPL) thì lần bấm thứ 2 huỷ hẹn, chỉ bôi đen chữ;
     - kéo chuột bôi đen nhiều ô để copy thì thấy vùng chọn nên không mở. */
  const scheduleOpen = (row) => {
    clearTimeout(openTimer.current);
    openTimer.current = setTimeout(() => {
      if (hasTextSelection()) return;
      openDetail(row.sheet_no, row.line_count);
    }, 200);
  };

  useEffect(() => () => clearTimeout(openTimer.current), []);

  const closeDetail = () => {
    setOpenNo('');    setDetail(null);
  };

  const approve = async () => {
    if (busy || !openNo) return;
    setBusy(true);
    try {
      await api.approveIssue(openNo, note);
      toast(t('issue.approved', { no: openNo }));
      closeDetail();
      load();
    } catch (err) {
      toast(err?.message || t('issue.approveFail'), { kind: 'warn' });
    } finally {
      setBusy(false);
    }
  };

  const submitSearch = (event) => {
    event?.preventDefault();
    setTerm(q.trim());
    setPage(1);
  };

  const clearSearch = () => {
    setQ('');
    setTerm('');
    setPage(1);
    /* Giữ con trỏ trong ô tìm kiếm để người dùng thấy ngay là đã bỏ lọc và gõ tiếp được */
    requestAnimationFrame(() => searchRef.current?.focus());
  };

  /* Bộ lọc đang chọn — chỉ vẽ dữ liệu nào được tải đúng theo bộ lọc này. */
  const queryKey = `${status}|${term}|${page}`;
  const rows = data?.key === queryKey ? (data.rows ?? []) : [];
  const total = data?.key === queryKey ? (data.total ?? 0) : 0;
  /* Vừa đổi bộ lọc: dữ liệu đang có là của bộ lọc cũ. Coi như đang tải ngay từ
     lúc bấm, không chờ lệnh tải chạy — nếu không sẽ nháy khung "không có phiếu"
     một nhịp rồi danh sách mới hiện ra, nhìn như bị giật. */
  const pending = loading || data?.key !== queryKey;
  /* Đang tìm: hoặc đang chờ gõ xong, hoặc đang tải lại danh sách theo từ khoá */
  const searchBusy = q.trim() !== term || (loading && Boolean(term));
  const pageSize = data?.pageSize ?? 20;
  const pages = Math.max(Math.ceil(total / pageSize), 1);
  const start = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, total);

  const statusLabel = useMemo(() => ({
    pending: t('issue.status.pending'),
    new: t('issue.status.new'),
    seen: t('issue.status.seen'),
    approved: t('issue.status.approved'),
    rejected: t('issue.status.rejected'),
  }), [t]);

  /* Số liệu tóm tắt của phiếu, hiện thành các chip nhỏ ngay trên bảng vật tư */
  const brief = useMemo(() => {
    const lines = detail?.lines ?? [];
    const units = [...new Set(lines.map((line) => line.unit_no).filter(Boolean))];
    const qty = lines.reduce((sum, line) => sum + (Number(line.qty) || 0), 0);
    return {
      lines: lines.length,
      mats: new Set(lines.map((line) => line.goods_no).filter(Boolean)).size,
      lots: new Set(lines.map((line) => line.made_lot).filter(Boolean)).size,
      qty: units.length <= 1 ? `${formatNumber(qty)}${units[0] ? ` ${units[0]}` : ''}` : formatNumber(qty),
    };
  }, [detail]);

  const summary = data?.summary ?? {};
  const allCount = (summary.new ?? 0) + (summary.seen ?? 0)
    + (summary.approved ?? 0) + (summary.rejected ?? 0);
  /* Cùng phép đếm "chờ duyệt" với server (pending) — không tự cộng lại để khỏi lệch. */
  const countOf = {
    '': allCount,
    pending: summary.pending ?? ((summary.new ?? 0) + (summary.seen ?? 0)),
    approved: summary.approved,
  };

  return (
    <div className="issue-page">
      {active && actionSlot && createPortal(
        <button
          type="button"
          className="wh-zbtn is-text"
          onClick={() => load()}
          disabled={loading}
          data-spin={loading}
        >
          <RefreshCw size={13} />
          <span className="wh-zbtn-label">{t('issue.reload')}</span>
        </button>,
        actionSlot,
      )}

      <section className="card table-card">
        <div className="table-head">
          <h3 className="table-title">
            <ClipboardList size={15} />
            {' '}
            {t('issue.title')}
          </h3>

          <div className="table-head-right">
            <form
              className="tb-search issue-search"
              onSubmit={submitSearch}
              role="search"
              data-busy={searchBusy}
              data-on={Boolean(q)}
            >
              <Search size={13} className="tb-search-icon" aria-hidden="true" />
              <input
                ref={searchRef}
                className="tb-search-input"
                type="search"
                value={q}
                placeholder={t('issue.searchPh')}
                aria-label={t('issue.searchPh')}
                autoComplete="off"
                onChange={(event) => setQ(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    if (q) clearSearch();
                    event.currentTarget.blur();
                  }
                }}
              />
              {searchBusy && <Loader2 size={12} className="spin tb-search-spin" aria-hidden="true" />}
              {q && (
                <button type="button" className="tb-search-x" onClick={clearSearch} aria-label={t('issue.clearFilter')} title={t('issue.clearFilter')}>
                  <X size={11} />
                </button>
              )}
            </form>

            <div className="issue-seg" role="group" aria-label={t('issue.col.status')}>
              {FILTERS.map((key) => (
                <button
                  key={key || 'all'}
                  type="button"
                  className="issue-seg-btn"
                  data-on={status === key}
                  aria-pressed={status === key}
                  onClick={() => { setStatus(key); setPage(1); }}
                >
                  {key ? statusLabel[key] : t('issue.status.all')}
                  {data && countOf[key] ? <b>{formatNumber(countOf[key])}</b> : null}
                </button>
              ))}
            </div>
          </div>
        </div>

        {(term || searchBusy) && (
          <div className="issue-filter" data-busy={searchBusy}>
            <span className="issue-filter-kw">
              <Search size={12} />
              {searchBusy
                ? t('issue.searchingFor', { term: q.trim() || term })
                : t('issue.foundFor', { term })}
            </span>
            {!searchBusy && <b>{t('issue.foundCount', { n: formatNumber(total) })}</b>}
            <button type="button" className="issue-filter-x" onClick={clearSearch}>
              <X size={11} />
              {t('issue.clearFilter')}
            </button>
          </div>
        )}

        {error && (
          <div className="table-error">
            <X size={15} />
            <span>{error}</span>
            <button type="button" className="page-btn" onClick={() => load()}>
              <RefreshCw size={13} />
              {' '}
              {t('issue.reload')}
            </button>
          </div>
        )}

        <div className="table-scroll" data-busy={searchBusy}>
          <table className="po-table issue-table">
            <thead>
              <tr>
                <th>{t('issue.col.sheet')}</th>
                <th>{t('issue.col.sheetDate')}</th>
                <th>{t('issue.col.mat')}</th>
                <th>{t('issue.col.lots')}</th>
                <th className="num">{t('issue.col.qty')}</th>
                <th>{t('issue.moNo')}</th>
                <th>{t('issue.col.status')}</th>
              </tr>
            </thead>
            <tbody>
              {/* Đang tải bộ lọc mới: hiện vài dòng chờ đúng chiều cao dòng thật, KHÔNG hiện
                  "không có phiếu" rồi vài giây sau mới đổ danh sách vào — đó là lúc danh sách
                  trông bị giật. Cũng không dùng một ô xoay tròn ở góc trái (nhìn thô, hay bị cắt). */}
              {/* Bốn dòng chờ: cộng đầu bảng vừa đúng chiều cao tối thiểu của khung, nên
                  chuyển tab không thấy khung co giãn (6 dòng trước đây cao hơn khung ~30px). */}
              {pending && rows.length === 0 && Array.from({ length: 4 }).map((_, i) => (
                <tr className="issue-sk-row" key={`sk-${i}`} aria-hidden="true">
                  <td><span className="sk-bar" style={{ width: `${72 - i * 4}%` }} /></td>
                  <td><span className="sk-bar" style={{ width: '58%' }} /></td>
                  <td><span className="sk-bar" style={{ width: '82%' }} /></td>
                  <td><span className="sk-bar" style={{ width: '64%' }} /></td>
                  <td><span className="sk-bar" style={{ width: '48%' }} /></td>
                  <td><span className="sk-bar" style={{ width: '70%' }} /></td>
                  <td><span className="sk-bar is-pill" style={{ width: '64%' }} /></td>
                </tr>
              ))}
              {!pending && rows.length === 0 && (
                <tr>
                  <td colSpan={7}>
                    <div className="issue-empty">
                      <Inbox size={26} />
                      <span>{t('issue.empty')}</span>
                    </div>
                  </td>
                </tr>
              )}
              {rows.map((row) => {
                /* Trong tab "Chờ duyệt" thì mọi phiếu chưa duyệt đều ghi là "Chờ duyệt",
                   kể cả phiếu vừa mở ra xem (đã xem) — tránh cảnh tab chờ duyệt mà một
                   dòng lại hiện "Đã xem". Trạng thái "Đã xem" chỉ hiện ở tab riêng. */
                const shownState = status === 'new' && row.status === 'seen' ? 'new' : row.status;
                return (
                <tr
                  key={row.sheet_no}
                  data-state={row.status}
                  onClick={(event) => {
                    /* Mũi tên là nút riêng, bấm vào nó thì tự mở ngay (không chờ). */
                    if (event.target.closest('.issue-go')) return;
                    /* Bấm lần 2 của cú đúp = đang chọn 1 từ để copy → huỷ hẹn mở. */
                    if (event.detail > 1) {
                      clearTimeout(openTimer.current);
                      return;
                    }
                    if (hasTextSelection()) return;
                    scheduleOpen(row);
                  }}
                >
                  <td>
                    <span className="issue-no">
                      {row.sheet_no}
                      <button
                        type="button"
                        className="issue-go"
                        onClick={() => openDetail(row.sheet_no, row.line_count)}
                        aria-label={t('issue.openDetail')}
                        title={t('issue.openDetail')}
                      >
                        <ChevronRight size={13} />
                      </button>
                    </span>
                    <small className="issue-sub">
                      {row.created_by_name || '—'}
                    </small>
                  </td>
                  {/* data-label: trên điện thoại bảng đổi thành thẻ, nhãn cột hiện ngay trên giá trị. */}
                  <td className="issue-date" data-label={t('issue.col.sheetDate')}>
                    {row.sheet_date ? formatDate(String(row.sheet_date).slice(0, 10)) : '—'}
                  </td>
                  <td data-label={t('issue.col.mat')}>
                    {row.mat_first ? (
                      <span className="issue-mat" title={row.mat_count > 1 ? t('issue.matCount', { n: row.mat_count }) : row.mat_first}>
                        {row.mat_first}
                        {row.mat_count > 1 && <i>+{row.mat_count - 1}</i>}
                      </span>
                    ) : <span className="db-muted">—</span>}
                  </td>
                  <td data-label={t('issue.col.lots')}>
                    {row.lot_count ? (
                      <span className="issue-lot" title={t('issue.lotCount', { n: row.lot_count })}>
                        {row.lot_first || '—'}
                        {row.lot_count > 1 && <i>+{row.lot_count - 1}</i>}
                      </span>
                    ) : <span className="db-muted">—</span>}
                  </td>
                  <td className="num" data-label={t('issue.col.qty')}>
                    {row.qty_sum == null
                      ? '—'
                      : row.unit_count > 1
                        ? t('issue.multiUnit', { n: formatNumber(row.unit_count) })
                        : (
                          <span className="issue-qty">
                            {formatNumber(row.qty_sum)}
                            <em>{row.unit_first || ''}</em>
                          </span>
                        )}
                  </td>
                  <td data-label={t('issue.moNo')}>
                    {row.mo_no ? (
                      <span className="issue-mo" title={row.mo_no}>{row.mo_no}</span>
                    ) : <span className="db-muted">—</span>}
                  </td>
                  <td>
                    <span className="issue-state" data-state={shownState}>
                      {statusLabel[shownState] ?? shownState}
                    </span>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="table-foot">
          <div className="foot-info">
            {t('issue.foot', {
              start: formatNumber(start),
              end: formatNumber(end),
              total: formatNumber(total),
            })}
          </div>
          <div className="foot-right">
            <button type="button" className="page-btn" onClick={() => setPage((v) => Math.max(v - 1, 1))} disabled={page <= 1}>
              <ChevronLeft size={14} />
            </button>
            <span className="foot-page">{t('issue.page', { p: page, n: pages })}</span>
            <button type="button" className="page-btn" onClick={() => setPage((v) => Math.min(v + 1, pages))} disabled={page >= pages}>
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
      </section>

      {openNo && (
        <div className="po-modal-root" role="presentation">
          <div className="po-modal-backdrop" onClick={closeDetail} />
          <div className="place-modal is-issue" role="dialog" aria-modal="true" aria-label={t('issue.detailTitle')}>
            <div className="issue-head">
              <div className="issue-head-main">
                <span className="issue-head-icon">
                  <ClipboardList size={19} />
                </span>
                <div className="issue-head-text">
                  <span className="issue-head-kicker">{t('issue.detailTitle')}</span>
                  <div className="issue-head-no">{openNo}</div>
                </div>
              </div>
              <div className="issue-head-right">
                {detail?.notice && (
                  <span className="issue-state" data-state={detail.notice.status}>
                    {statusLabel[detail.notice.status] ?? detail.notice.status}
                  </span>
                )}
                {!detail && detailLoading && <span className="sk-bar is-pill" aria-hidden="true" />}
                <button type="button" className="btn-icon issue-close" onClick={closeDetail} aria-label={t('wh.cancel')} title={t('wh.cancel')}>
                  <X size={16} />
                </button>
              </div>
            </div>

            {detailLoading && !detail && (
              <div className="issue-detail is-skeleton" aria-busy="true">
                <div className="issue-facts">
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="issue-fact is-sk">
                      <span className="sk-bar is-label" />
                      <span className="sk-bar is-value" />
                    </div>
                  ))}
                </div>
                {/* Giữ chỗ đúng bằng số dòng của phiếu để hộp không đổi chiều cao khi dữ liệu về */}
                <div className="issue-lines-head is-sk">
                  <span className="sk-bar is-label" style={{ width: 104 }} />
                  <span className="sk-bar is-chip" />
                  <span className="sk-bar is-chip" />
                  <span className="sk-bar is-chip" />
                </div>
                <div className="issue-lines is-sk">
                  <div className="sk-head" />
                  {Array.from({ length: Math.min(Math.max(openLines, 1), 10) }).map((_, i) => (
                    <div key={i} className="sk-row" />
                  ))}
                  <span className="sk-spin">
                    <Loader2 size={15} className="spin" />
                    {' '}
                    {t('issue.loading')}
                  </span>
                </div>
                <div className="issue-detail-foot">
                  <span className="sk-bar is-input" />
                </div>
              </div>
            )}

            {detail && (
              <div className="issue-detail">
                <div className="issue-facts">
                  <div className="issue-fact">
                    <em>{t('issue.col.date')}</em>
                    <b>{detail.header?.sheet_date ? formatDate(String(detail.header.sheet_date).slice(0, 10)) : '—'}</b>
                  </div>
                  <div className="issue-fact">
                    <em>{t('issue.createdBy')}</em>
                    <b title={detail.header?.created_by_name || detail.header?.create_user || ''}>
                      {detail.header?.created_by_name || detail.header?.create_user || '—'}
                    </b>
                  </div>
                  <div className="issue-fact">
                    <em>{t('issue.releasedAt')}</em>
                    <b>{releaseAt(detail.header?.rem) || '—'}</b>
                  </div>
                  <div className="issue-fact">
                    <em>{t('issue.moNo')}</em>
                    <b title={detail.header?.def04 || ''}>{detail.header?.def04 || '—'}</b>
                  </div>
                </div>

                <div className="issue-lines-head">
                  <span className="issue-lines-title">
                    <Package size={13} />
                    {t('issue.linesTitle')}
                  </span>
                  <div className="issue-chips">
                    <span className="issue-chip"><b>{brief.lines}</b> {t(brief.lines === 1 ? 'issue.chip.linesOne' : 'issue.chip.lines')}</span>
                    <span className="issue-chip"><b>{brief.mats}</b> {t(brief.mats === 1 ? 'issue.chip.matsOne' : 'issue.chip.mats')}</span>
                    <span className="issue-chip"><b>{brief.lots}</b> {t(brief.lots === 1 ? 'issue.chip.lotsOne' : 'issue.chip.lots')}</span>
                    <span className="issue-chip is-strong"><b>{brief.qty}</b></span>
                  </div>
                </div>

                <div className="issue-lines">
                  <table className="po-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>{t('issue.line.id')}</th>
                        <th>{t('issue.line.mat')}</th>
                        <th>{t('issue.line.name')}</th>
                        <th className="num">{t('issue.line.qty')}</th>
                        <th>{t('issue.line.unit')}</th>
                        <th>{t('issue.line.lot')}</th>
                        <th>{t('issue.line.store')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.lines.map((line, index) => (
                        <tr key={`${line.sheet_id}-${line.goods_no}`}>
                          {/* data-label: trên điện thoại mỗi dòng vật tư thành một thẻ nhỏ. */}
                          <td className="issue-idx">{index + 1}</td>
                          <td data-label={t('issue.line.id')}><span className="issue-line-id">{line.sheet_id ?? '—'}</span></td>
                          <td><span className="issue-mat">{line.goods_no}</span></td>
                          <td className="issue-name" title={line.goods_name}>{line.goods_name || '—'}</td>
                          <td className="num"><span className="issue-qty">{line.qty == null ? '—' : formatNumber(line.qty)}</span></td>
                          <td className="issue-unit">{line.unit_no || '—'}</td>
                          <td data-label={t('issue.line.lot')}><span className="issue-lot">{line.made_lot || '—'}</span></td>
                          <td>
                            <span className="issue-wh" data-wh={String(line.st_no ?? '')} title={whLabel(line.st_no)}>
                              {whLabel(line.st_no)}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="issue-detail-foot" data-done={detail.notice?.status === 'approved'}>
                  {detail.notice?.status === 'approved' ? (
                    <em className="issue-done">
                      <Check size={14} />
                      {t('issue.approvedAt', {
                        by: detail.notice.acted_by || '—',
                        at: detail.notice.acted_at ? formatDate(String(detail.notice.acted_at).slice(0, 10)) : '—',
                      })}
                    </em>
                  ) : (
                    <>
                      <div className="issue-approve-row">
                        <input
                          className="issue-note"
                          type="text"
                          maxLength={200}
                          value={note}
                          onChange={(event) => setNote(event.target.value)}
                          placeholder={t('issue.notePh')}
                        />
                        <button type="button" className="btn btn-primary issue-approve" onClick={approve} disabled={busy}>
                          <Check size={15} />
                          {' '}
                          {busy ? t('wh.saving') : t('issue.approve')}
                        </button>
                      </div>
                      {/* Nói rõ bấm "Duyệt" sẽ làm gì — để người dùng không tưởng là app tự
                          tạo phiếu xuất kho bên ERP. */}
                      <p className="issue-approve-hint">{t('issue.approveHint')}</p>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
