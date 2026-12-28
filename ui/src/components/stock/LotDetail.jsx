/* Chi tiết một lô trong màn Cập nhật vị trí tồn kho. */
import { useEffect, useState } from 'react';
import { Boxes, X } from 'lucide-react';

import { api } from '../../api.js';
import { formatDate, formatNumber, formatUsd } from '../../lib/format.js';
import { useI18n, whLabel } from '../../lib/i18n.jsx';
import { DOC_KIND_KEY, frameOfLoc, whPairs } from '../../lib/stock-file.js';
import MatCode from '../MatCode.jsx';

/**
 * Chi tiết một lô khi bấm vào dòng. Tab "Đã gán kệ" chỉ để xem — không hiện nút thao tác.
 * Dòng NPL hiện thêm số đơn tạm nhập T8 (đọc từ pur_notice2 theo mã hàng + số lô).
 */
export default function LotDetail({ card, tab, onClose, onPick, onAssign }) {
  const { t, lang } = useI18n();
  const row = card.row;
  const cells = (card.placements ?? []).filter((item) => item.loc);
  const isNpl = String(row.matKind || '').toUpperCase() === 'NPL';
  const [temps, setTemps] = useState(null);
  const [mos, setMos] = useState(null);

  /* NPL hỏi số đơn tạm nhập, TP/BTP hỏi lệnh sản xuất — mỗi lô chỉ gọi 1 lần khi mở. */
  useEffect(() => {
    const controller = new AbortController();
    if (isNpl) {
      api.stockTempReceipt({ mat: row.matNo, lot: row.matLot }, controller.signal)
        .then((res) => { if (!controller.signal.aborted) setTemps(res?.nos ?? []); })
        .catch(() => { if (!controller.signal.aborted) setTemps([]); });
    } else {
      api.stockMo({ mat: row.matNo, lot: row.matLot }, controller.signal)
        .then((res) => { if (!controller.signal.aborted) setMos(res?.mos ?? []); })
        .catch(() => { if (!controller.signal.aborted) setMos([]); });
    }
    return () => controller.abort();
  }, [isNpl, row.matNo, row.matLot]);

  const item = (label, value) => (
    <div className="stk-d-item" key={label}>
      <span className="stk-d-label">{label}</span>
      <span className="stk-d-value">{value || '—'}</span>
    </div>
  );

  return (
    <div className="stk-detail-back" role="presentation" onClick={onClose}>
      <div
        className="stk-detail"
        role="dialog"
        aria-label={t('stock.d.title')}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="stk-d-head">
          <div className="stk-d-title">
            <MatCode code={row.matNo} />
            <span className="stk-d-name" title={row.matName}>{row.matName || '—'}</span>
            <span className="stk-d-tags">
              {row.matLot ? <i className="stk-d-tag lot">{row.matLot}</i> : null}
              <i className={cells.length ? 'stk-d-tag ok' : 'stk-d-tag off'}>
                {cells.length ? t('stock.d.placed') : t('stock.d.notPlaced')}
              </i>
            </span>
          </div>
          <button type="button" className="stk-x" onClick={onClose} aria-label={t('stock.close')} title={t('stock.close')}>
            <X size={14} />
          </button>
        </div>

        <div className="stk-d-body">
          {/* Hai số chính: số lượng tồn và giá trị USD */}
          <div className="stk-d-hero">
            <div className="stk-d-stat">
              <span className="stk-d-stat-label">{t('stock.col.qtyUnit')}</span>
              <b>{formatNumber(row.qty)}</b>
              <i>{row.unit || ''}</i>
            </div>
            <div className="stk-d-stat money">
              <span className="stk-d-stat-label">{t('db.col.amount')}</span>
              <b>{formatUsd(row.usd)}</b>
              <i>{row.qty ? `${formatNumber(Number((row.usd / row.qty).toFixed(2)))} USD/${row.unit || ''}` : t('stock.d.usdHint')}</i>
            </div>
          </div>

          <div className="stk-d-sec">
            <h4 className="stk-d-sec-t">{t('stock.d.info')}</h4>
            <div className="stk-d-grid">
              {item(t('stock.col.doc'), (
                <span className="stk-d-doc">
                  {row.doc || '—'}
                  {DOC_KIND_KEY[row.docKind] ? <i className="stk-doc-kind" data-kind={row.docKind}>{t(DOC_KIND_KEY[row.docKind])}</i> : null}
                </span>
              ))}
              {item(t('stock.whWord'), whPairs(row).map(({ code, name }) => `${code}${name ? ` · ${whLabel(t, code, name, lang)}` : ''}`).join(' / '))}
              {item(t('stock.col.whDate'), row.whDate ? formatDate(row.whDate) : '')}
              {item(t('stock.d.style'), row.style)}
              {item(t('stock.d.reason'), row.reason)}
              {/* TP/BTP là hàng nhà máy tự sản xuất → không cần nhà cung cấp. */}
              {isNpl ? item(t('stock.d.supplier'), row.supplier) : null}
            </div>
          </div>

          {/* NPL bắt buộc có đơn tạm nhập T8 → hiện số đơn + trạng thái kiểm */}
          {isNpl && (
            <div className="stk-d-sec">
              <h4 className="stk-d-sec-t">{t('stock.d.tempNo')}</h4>
              {temps === null && <span className="stk-d-muted">{t('stock.d.loading')}</span>}
              {temps !== null && !temps.length && (
                <span className="stk-d-muted">{t('stock.d.tempNone')}</span>
              )}
              {temps !== null && temps.length > 0 && (
                <div className="stk-d-temps">
                  {temps.map((doc) => (
                    <span className="stk-d-temp" key={doc.no}>
                      <b>{doc.no}</b>
                      <em>{formatNumber(doc.qty)} {doc.unit || row.unit || ''}</em>
                      <i className={doc.done ? 'ok' : 'wait'}>
                        {doc.done ? t('stock.d.tempDone') : t('stock.d.tempWait')}
                      </i>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TP/BTP: lệnh sản xuất (MO) — số lệnh kèm id, lấy từ phiếu nhập kho thành phẩm.
              Lô sản xuất cho tồn kho (mo_no = COMMON) không có lệnh thật → ẩn cả mục. */}
          {!isNpl && (mos === null || mos.length > 0) && (
            <div className="stk-d-sec">
              <h4 className="stk-d-sec-t">{t('stock.d.mo')}</h4>
              {mos === null && <span className="stk-d-muted">{t('stock.d.loading')}</span>}
              {mos !== null && mos.length > 0 && (
                <div className="stk-d-temps">
                  {mos.map((mo) => (
                    <span className="stk-d-temp" key={`${mo.no}-${mo.id}`}>
                      <b>{mo.no}</b>
                      <i className="id">{t('stock.d.moId')} {mo.id}</i>
                      <em>{formatNumber(mo.qty)} {mo.unit || row.unit || ''}</em>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="stk-d-sec">
            <h4 className="stk-d-sec-t">{t('stock.d.where')}</h4>
            {cells.length ? (
              <div className="stk-d-cells">
                {cells.map((cell) => (
                  <div className="stk-d-cell" key={`${cell.loc}-${cell.qty}`}>
                    <b>{frameOfLoc(cell.loc) || '—'}</b>
                    <span className="stk-d-cell-loc">{cell.loc}</span>
                    <em>{formatNumber(cell.qty)} {row.unit || ''}</em>
                  </div>
                ))}
              </div>
            ) : (
              <span className="stk-d-muted">{t('stock.d.notPlaced')}</span>
            )}
          </div>
        </div>

        {tab !== 'assigned' && (
          <div className="stk-d-foot">
            <button type="button" className="stk-btn ghost" onClick={onPick}>{t('stock.d.pick')}</button>
            <button type="button" className="stk-btn primary" onClick={onAssign}>
              <Boxes size={13} />
              {t('stock.d.assign')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
