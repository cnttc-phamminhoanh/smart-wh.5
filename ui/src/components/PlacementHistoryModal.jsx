import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';

import { api } from '../api.js';
import { formatDateTime, formatNumber } from '../lib/format.js';
import { useI18n } from '../lib/i18n.jsx';

/**
 * Lịch sử lên kệ của chính tài khoản đang đăng nhập — hộp thoại riêng, mở từ menu tài khoản.
 *
 * Trước đây phần này nhét chung vào hộp "Cấu hình nhóm mã & dãy kệ" thành một tab, nên
 * lịch sử bị dính thanh tab nhóm mã / dãy kệ (không liên quan gì) và bố cục chồng chéo.
 * Tách riêng: chỉ còn tiêu đề, bộ lọc theo loại thao tác và danh sách.
 */
const KINDS = ['all', 'place', 'move', 'remove'];

export default function PlacementHistoryModal({ onClose }) {
  const { t } = useI18n();
  /* null = đang tải; [] = tải xong không có dòng nào. */
  const [items, setItems] = useState(null);
  const [ready, setReady] = useState(true);
  const [kind, setKind] = useState('all');

  useEffect(() => {
    let alive = true;
    api
      .myPlacementLog()
      .then((result) => {
        if (!alive) return;
        setItems(Array.isArray(result?.items) ? result.items : []);
        setReady(result?.ready !== false);
      })
      .catch(() => {
        if (!alive) return;
        setItems([]);
        setReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  /* Số dòng theo từng loại để nút lọc hiện được số lượng, khỏi phải mở ra đếm. */
  const counts = useMemo(() => {
    const acc = { all: 0, place: 0, move: 0, remove: 0 };
    (items ?? []).forEach((item) => {
      acc.all += 1;
      if (acc[item.kind] !== undefined) acc[item.kind] += 1;
    });
    return acc;
  }, [items]);

  const shown = useMemo(
    () => (kind === 'all' ? items ?? [] : (items ?? []).filter((item) => item.kind === kind)),
    [items, kind],
  );

  return (
    <div className="po-modal-root" role="presentation">
      <div className="po-modal-backdrop" onClick={onClose} />
      <div className="group-modal set-modal" role="dialog" aria-modal="true" aria-label={t('history.title')}>
        <div className="group-head">
          <div>
            <h2>{t('history.title')}</h2>
            <p>{t('history.sub')}</p>
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label={t('groups.close')}
            title={t('groups.close')}
          >
            <X size={16} />
          </button>
        </div>

        <div className="hist-kinds" role="group" aria-label={t('history.title')}>
          {KINDS.map((code) => (
            <button
              key={code}
              type="button"
              className="hist-kind-btn"
              data-on={kind === code}
              aria-pressed={kind === code}
              onClick={() => setKind(code)}
            >
              {t(`history.kind.${code}`)}
              <em>{counts[code] ?? 0}</em>
            </button>
          ))}
        </div>

        <div className="hist-scroll">
          {!ready && <div className="hist-note">{t('history.off')}</div>}
          {items === null && <div className="group-empty">{t('data.loading')}</div>}
          {items !== null && shown.length === 0 && (
            <div className="group-empty">{kind === 'all' ? t('history.empty') : t('history.emptyKind')}</div>
          )}
          {shown.length > 0 && (
            /* Bảng 5 cột: thao tác · PO/mã NPL · ô kệ · số lượng · thời điểm.
               Trước đây mỗi dòng là hai hàng chữ rời rạc, không có tiêu đề cột nên rất khó đọc. */
            <div className="hist-table">
              <div className="hist-table-head" aria-hidden="true">
                <span>{t('history.colKind')}</span>
                <span>{t('history.colPo')}</span>
                <span>{t('history.colLoc')}</span>
                <span className="is-num">{t('history.colQty')}</span>
                <span className="is-num">{t('history.colAt')}</span>
              </div>
              {shown.map((item) => (
                <div
                  className="hist-tr"
                  data-kind={item.kind}
                  key={item.id ?? `${item.entry_key}-${item.at}-${item.kind}`}
                >
                  <span className="hist-tr-kind">{t(`wh.log.${item.kind}`)}</span>
                  <span className="hist-tr-po">
                    <b>{item.po_no}</b>
                    {item.po_id != null && <i>#{item.po_id}</i>}
                    <em title={item.mat_no}>{item.mat_no || '—'}</em>
                  </span>
                  <span className="hist-tr-loc" title={item.moved_to || item.loc}>
                    {item.kind === 'move' && item.moved_to
                      ? `${item.loc} → ${item.moved_to}`
                      : item.loc || '—'}
                  </span>
                  <span className="hist-tr-qty">{formatNumber(item.qty)}</span>
                  <span className="hist-tr-at">{formatDateTime(item.at)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
