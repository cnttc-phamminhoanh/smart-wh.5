import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Boxes, ChevronLeft, ChevronRight, Loader2, RefreshCw, Search, ShieldAlert, X } from 'lucide-react';

import { api } from '../api.js';
import { formatDate, formatNumber } from '../lib/format.js';
import { useI18n } from '../lib/i18n.jsx';

/** Số dòng mỗi trang — đủ để nhìn một màn hình, không phải cuộn quá lâu. */
const PAGE_SIZE = 30;

/** Bốn bước của luồng nhập kho, đúng thứ tự hàng đi từ xưởng tới kho. */
const STEPS = [
  { key: 'xuong', no: 1, title: 'nb.step.xuong', sub: 'nb.step.xuongSub' },
  { key: 'qc', no: 2, title: 'nb.step.qc', sub: 'nb.step.qcSub' },
  { key: 'kho', no: 3, title: 'nb.step.kho', sub: 'nb.step.khoSub' },
  { key: 'request', no: 4, title: 'nb.step.inbound', sub: 'nb.step.inboundSub' },
];

/**
 * Hộp "Luồng nhập kho": bấm nhóm chip kho trên thẻ "Kệ hàng trống" để mở.
 *
 * Trên cùng là 4 bước hàng đi qua (Xưởng → QA/QC → Kho → Yêu cầu nhập), dưới là hai
 * bảng chi tiết chuyển tab qua lại:
 *   - CA / IQC : phiếu tạm nhập chưa kiểm
 *   - Kho      : phiếu đã kiểm, chờ nhập kho chính thức
 * Hộp này chủ yếu dùng trên điện thoại / iPad nên mỗi phiếu có thêm dạng "thẻ"
 * (mã phiếu, mã NPL, số lượng, số lô, ngày) thay cho bảng 9 cột bị cắt.
 * Dữ liệu đọc từ ERP; tài khoản chưa đủ quyền thì hộp báo rõ thiếu quyền bảng nào.
 */
export default function InboundBoardModal({ onClose }) {
  const { t } = useI18n();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('iqc');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const alive = useRef(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await api.inboundBoard();
      if (!alive.current) return;
      setData(result);
    } catch (err) {
      if (!alive.current) return;
      setError(err?.message || t('nb.error'));
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    alive.current = true;
    load();
    return () => { alive.current = false; };
  }, [load]);

  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const table = data?.[tab] ?? null;
  const steps = data?.steps ?? {};

  /* Lọc theo ô tìm kiếm ngay trên máy: danh sách mỗi lần chỉ vài trăm dòng. */
  const rows = useMemo(() => {
    const list = table?.rows ?? [];
    const key = q.trim().toLowerCase();
    if (!key) return list;
    return list.filter((row) => (
      row.sheetNo.toLowerCase().includes(key)
      || row.matNo.toLowerCase().includes(key)
      || row.matName.toLowerCase().includes(key)
      || row.moNo.toLowerCase().includes(key)
      || row.lot.toLowerCase().includes(key)
    ));
  }, [table, q]);

  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const slice = rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  useEffect(() => { setPage(1); }, [tab, q]);

  const stepCount = (key) => {
    const value = steps?.[key];
    if (value === null || value === undefined) return '—';
    return t('nb.step.unit', { n: formatNumber(value) });
  };

  const statusText = (row) => t(`nb.qc.${row.qc || '0'}`);

  const warn = !table ? null : (!table.ok ? table : null);

  return (
    <div className="po-modal-root" role="presentation">
      <div className="po-modal-backdrop" onClick={onClose} />
      <div className="group-modal nb" role="dialog" aria-modal="true" aria-label={t('nb.title')}>
        <div className="group-head nb-head">
          <span className="nb-head-icon" aria-hidden="true"><Boxes size={18} /></span>
          <div className="nb-head-txt">
            <h2>{t('nb.title')}</h2>
            <p>{t('nb.sub')}</p>
          </div>
          <div className="nb-head-tools">
            <button
              type="button"
              className="nb-btn nb-refresh"
              onClick={load}
              disabled={loading}
              title={t('nb.refresh')}
              aria-label={t('nb.refresh')}
            >
              {loading ? <Loader2 size={14} className="nb-spin" /> : <RefreshCw size={14} />}
              <span>{t('nb.refresh')}</span>
            </button>
            <button
              type="button"
              className="nb-btn nb-btn-round nb-close"
              onClick={onClose}
              aria-label={t('nb.close')}
              title={t('nb.close')}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Dải 4 bước: số bước ở vòng tròn, tên bước, việc đang xảy ra và số phiếu. */}
        <div className="nb-steps" data-loading={loading ? 'true' : undefined}>
          {STEPS.map((step, index) => (
            <div
              key={step.key}
              className="nb-step"
              data-state={index < 2 ? 'done' : (index === 2 ? 'now' : 'next')}
            >
              <span className="nb-dot">{step.no}</span>
              <strong className="nb-step-title">{t(step.title)}</strong>
              <em className="nb-step-sub">{t(step.sub)}</em>
              <b className="nb-step-count">{stepCount(step.key)}</b>
            </div>
          ))}
        </div>

        <div className="nb-bar">
          <div className="nb-tabset" role="tablist">
            {[
              { key: 'iqc', label: 'nb.tab.iqc', data: data?.iqc },
              { key: 'kho', label: 'nb.tab.kho', data: data?.kho },
            ].map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={tab === item.key}
                className="nb-tab"
                data-on={tab === item.key ? 'true' : undefined}
                onClick={() => setTab(item.key)}
              >
                {t(item.label)}
                <i>{item.data?.ok ? t('nb.step.unit', { n: formatNumber(item.data.sheets) }) : '—'}</i>
              </button>
            ))}
          </div>
          <label className="nb-search">
            <Search size={14} />
            <input
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder={t('nb.search')}
              spellCheck="false"
            />
            {q && (
              <button type="button" className="nb-clear" onClick={() => setQ('')} aria-label={t('nb.clear')}>
                <X size={12} />
              </button>
            )}
          </label>
        </div>

        <div className="nb-body">
          {error && <div className="nb-warn" data-tone="error"><ShieldAlert size={16} /> {error}</div>}

          {!error && warn && (
            <div className="nb-warn" data-tone="perm">
              <ShieldAlert size={16} />
              <div>
                <strong>{t(warn.code === 'DEMO' ? 'nb.demo' : (warn.code === 'PERMISSION' ? 'nb.perm' : 'nb.error'))}</strong>
                {warn.code === 'PERMISSION' && <p>{t('nb.permHint')}</p>}
                {warn.code === 'ERROR' && <p className="nb-warn-raw">{warn.message}</p>}
              </div>
            </div>
          )}

          {!error && !warn && (
            <>
              {loading && !table ? (
                <div className="nb-skel" aria-hidden="true">
                  {[0, 1, 2, 3].map((i) => (
                    <div className="nb-skel-card" key={i}>
                      <span className="nb-skel-line" style={{ width: '42%' }} />
                      <span className="nb-skel-line" style={{ width: '66%', height: 12 }} />
                      <span className="nb-skel-line" style={{ width: '100%', height: 28, borderRadius: 9 }} />
                    </div>
                  ))}
                  <span className="nb-skel-text">{t('nb.loading')}</span>
                </div>
              ) : (
                <>
                  {/* Máy tính / iPad ngang: bảng đầy đủ các cột */}
                  <div className="nb-scroll">
                    <table className="nb-table">
                      {/* Bề rộng cột cố định: đổi trang hay đổi tab thì cột không nhảy,
                          nhãn ở đầu bảng luôn nằm đúng trên dữ liệu của nó. */}
                      <colgroup>
                        <col style={{ width: '11%' }} />
                        <col style={{ width: '4%' }} />
                        <col style={{ width: '12%' }} />
                        <col style={{ width: '28%' }} />
                        <col style={{ width: '9%' }} />
                        <col style={{ width: '6%' }} />
                        <col style={{ width: '9%' }} />
                        <col style={{ width: '12%' }} />
                        <col style={{ width: '9%' }} />
                      </colgroup>
                      <thead>
                        <tr>
                          <th>{t('nb.col.sheet')}</th>
                          <th className="nb-th-stt">{t('nb.col.stt')}</th>
                          <th className="nb-th-mo">{t('nb.col.mo')}</th>
                          <th>{t('nb.col.mat')}</th>
                          <th className="nb-num">{t('nb.col.qty')}</th>
                          <th className="nb-th-unit">{t('nb.col.unit')}</th>
                          <th>{t('nb.col.status')}</th>
                          <th className="nb-th-lot">{t('nb.col.lot')}</th>
                          <th className="nb-num nb-th-date">{t('nb.col.date')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {slice.map((row, index) => (
                          <tr key={`${row.sheetNo}-${row.matNo}-${index}`}>
                            <td className="nb-mono" title={row.sheetNo}>{row.sheetNo}</td>
                            <td className="nb-th-stt">{(current - 1) * PAGE_SIZE + index + 1}</td>
                            <td className="nb-mono nb-th-mo" title={row.moNo || ''}>{row.moNo || '–'}</td>
                            <td>
                              <b className="nb-mat">{row.matNo || '–'}</b>
                              <span className="nb-mat-name" title={row.matName || ''}>{row.matName || '–'}</span>
                            </td>
                            <td className="nb-num">
                              <b>{formatNumber(row.qty)}</b>
                              {row.returnQty > 0 && (
                                <span className="nb-back">{t('nb.backQty', { n: formatNumber(row.returnQty) })}</span>
                              )}
                            </td>
                            <td className="nb-th-unit">{row.unit || '–'}</td>
                            <td>
                              <span className="nb-pill" data-qc={row.qc}>{statusText(row)}</span>
                            </td>
                            <td className="nb-mono nb-th-lot" title={row.lot || ''}>{row.lot || '–'}</td>
                            <td className="nb-num nb-date nb-th-date">{formatDate(row.date)}</td>
                          </tr>
                        ))}
                        {!slice.length && (
                          <tr>
                            <td colSpan={9} className="nb-empty">{t('nb.empty')}</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  {/* Điện thoại / iPad dọc: mỗi phiếu là một thẻ, không bị cắt cột */}
                  <div className="nb-cards">
                    {slice.map((row, index) => (
                      <article
                        key={`c-${row.sheetNo}-${row.matNo}-${index}`}
                        className="nb-card"
                        data-qc={row.qc}
                      >
                        <div className="nb-card-top">
                          <b className="nb-card-sheet">{row.sheetNo}</b>
                          <span className="nb-card-date">{formatDate(row.date)}</span>
                          <span className="nb-pill" data-qc={row.qc}>{statusText(row)}</span>
                        </div>
                        <div className="nb-card-mat">
                          <b>{row.matNo || '–'}</b>
                          {row.matName && <span title={row.matName}>{row.matName}</span>}
                        </div>
                        <div className="nb-facts">
                          <span className="nb-fact">
                            <i>{t('nb.col.qty')}</i>
                            <b>{formatNumber(row.qty)} {row.unit || ''}</b>
                          </span>
                          <span className="nb-fact">
                            <i>{t('nb.col.mo')}</i>
                            <b title={row.moNo || ''}>{row.moNo || '–'}</b>
                          </span>
                          <span className="nb-fact">
                            <i>{t('nb.col.lot')}</i>
                            <b title={row.lot || ''}>{row.lot || '–'}</b>
                          </span>
                        </div>
                        {row.returnQty > 0 && (
                          <span className="nb-back">{t('nb.backQty', { n: formatNumber(row.returnQty) })}</span>
                        )}
                      </article>
                    ))}
                    {!slice.length && <div className="nb-empty nb-empty-card">{t('nb.empty')}</div>}
                  </div>
                </>
              )}
            </>
          )}
        </div>

        <div className="group-foot nb-foot">
          <span className="nb-foot-info">
            {table?.ok ? (
              <>
                <span className="nb-foot-full">
                  {t('nb.footInfo', {
                    sheets: formatNumber(table.sheets),
                    rows: formatNumber(rows.length),
                    total: formatNumber(table.rowsTotal),
                  })}
                </span>
                <span className="nb-foot-short">
                  {t('nb.footInfoShort', {
                    sheets: formatNumber(table.sheets),
                    rows: formatNumber(rows.length),
                    total: formatNumber(table.rowsTotal),
                  })}
                </span>
              </>
            ) : t('nb.footEmpty')}
            {table?.ok && table.truncated && <i className="nb-trunc">{t('nb.truncated', { n: formatNumber(table.rows.length) })}</i>}
          </span>
          <div className="group-foot-right nb-pager">
            <button
              type="button"
              className="nb-btn nb-btn-round"
              onClick={() => setPage((prev) => Math.max(1, prev - 1))}
              disabled={current <= 1}
              aria-label={t('nb.prev')}
            >
              <ChevronLeft size={15} />
            </button>
            <span className="nb-page">{t('nb.page', { page: current, pages })}</span>
            <button
              type="button"
              className="nb-btn nb-btn-round"
              onClick={() => setPage((prev) => Math.min(pages, prev + 1))}
              disabled={current >= pages}
              aria-label={t('nb.next')}
            >
              <ChevronRight size={15} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
