import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Boxes, Check, ClipboardCheck, ClipboardList, Layers, PackageCheck, X } from 'lucide-react';

import { api } from '../api.js';
import { formatDateTime, formatNumber } from '../lib/format.js';
import { useI18n } from '../lib/i18n.jsx';

/**
 * Hộp thông báo trong tài khoản: phiếu tạm nhập vừa được QA/QC duyệt chuyển sang Kho,
 * lối tắt tới danh sách phiếu phát liệu đang chờ quản kho duyệt, yêu cầu nhập kho chính
 * thức do người khác gửi, và 2 việc tồn kho (chọn ô kệ để trừ tồn / khai kho cho lô đã
 * lên kệ) — bấm là mở thẳng cửa xử lý.
 * Bấm một thông báo → đánh dấu đã đọc rồi mở chi tiết để xem.
 *
 * Số báo đỏ trên chuông = những việc MỚI cần biết (phiếu mới sang Kho chưa xem +
 * phiếu phát liệu chờ duyệt + yêu cầu nhập kho chưa đọc). Việc tồn kho là danh sách
 * việc cần làm lâu dài nên chỉ liệt kê trong hộp, không cộng vào số báo đỏ.
 */
export default function NoticeBell({
  enabled = true,
  issueCount = 0,
  inbound,
  stock,
  onOpenIssues,
  onOpenInbound,
  onOpenStock,
  onRequestsChange,
}) {
  const { t } = useI18n();
  const [items, setItems] = useState([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState(null);
  const wrapRef = useRef(null);
  const inboundNew = Number(inbound?.unread) || 0;
  const inboundTotal = Number(inbound?.total) || 0;

  const load = useCallback((signal) => {
    if (!enabled) return Promise.resolve();
    return api.myNotices(signal)
      .then((result) => {
        setItems(result.items ?? []);
        setUnread(result.unread ?? 0);
      })
      .catch(() => {
        /* lỗi mạng thì giữ nguyên số cũ, lần sau tự cập nhật */
      });
  }, [enabled]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    /* Mở tab lại hoặc chờ 60 giây thì hỏi lại cho có thông báo mới */
    const timer = setInterval(() => load(), 60_000);
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [load]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event) => {
      if (!wrapRef.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!enabled) return null;

  const stockDed = Number(stock?.ded) || 0;
  const stockSt = Number(stock?.st) || 0;
  const stockTotal = stockDed + stockSt;

  /* Chỉ những thứ "mới phát sinh" mới làm chuông đỏ; việc tồn kho là việc tồn đọng. */
  const badge = inboundNew + issueCount + unread;

  /* 2 việc tồn kho hiện chung hộp này; bấm là mở đúng tab trong cửa "Thông báo". */
  const stockRows = [
    { tab: 'ded', n: stockDed, Icon: Layers, text: 'stock.bell.ded', sub: 'stock.bell.dedSub' },
    { tab: 'st', n: stockSt, Icon: Boxes, text: 'stock.bell.st', sub: 'stock.bell.stSub' },
  ].filter((row) => row.n > 0);

  /** Bấm xem: đánh dấu đã đọc (một lần), mở chi tiết. */
  const view = async (item) => {
    setDetail(item);
    setOpen(false);
    if (item.read) return;
    setItems((current) => current.map((row) => (row.id === item.id ? { ...row, read: true } : row)));
    setUnread((current) => Math.max(0, current - 1));
    try {
      await api.readNotices([item.id]);
      onRequestsChange?.();
    } catch {
      /* đánh dấu lỗi thì lần mở sau thử lại, không chặn việc xem */
    }
  };

  const readAll = async () => {
    const ids = items.filter((row) => !row.read).map((row) => row.id);
    if (!ids.length) return;
    setItems((current) => current.map((row) => ({ ...row, read: true })));
    setUnread(0);
    try {
      await api.readNotices(ids);
      onRequestsChange?.();
    } catch {
      await load();
    }
  };

  return (
    <div className="notice-wrap" ref={wrapRef}>
      <button
        type="button"
        className="notice-btn"
        data-open={open}
        onClick={() => setOpen((value) => !value)}
        title={t('notice.title')}
        aria-label={t('notice.title')}
        aria-expanded={open}
      >
        <Bell size={16} />
        {badge > 0 && (
          <span className="notice-dot" title={t('notice.badgeHint', { n: badge })}>
            {badge > 9 ? '9+' : badge}
          </span>
        )}
      </button>

      {open && (
        <div className="notice-panel" role="dialog" aria-label={t('notice.title')}>
          <div className="notice-head">
            <strong>{t('notice.title')}</strong>
            <span className="notice-count">{unread > 0 ? t('notice.unread', { n: unread }) : ''}</span>
            {unread > 0 && (
              <button type="button" className="notice-all" onClick={readAll} title={t('notice.readAll')}>
                <Check size={12} />
              </button>
            )}
          </div>
          <div className="notice-list">
            {inboundNew > 0 && (
              <button
                type="button"
                className="notice-item"
                data-unread="true"
                onClick={() => {
                  setOpen(false);
                  onOpenInbound?.();
                }}
              >
                <span className="notice-item-icon">
                  <PackageCheck size={13} />
                </span>
                <span className="notice-item-main">
                  <b>{t('notice.inboundTitle', { n: formatNumber(inboundNew) })}</b>
                  <span className="notice-item-mat">
                    {inboundTotal > inboundNew
                      ? t('notice.inboundSubSome', { total: formatNumber(inboundTotal) })
                      : t('notice.inboundSub')}
                  </span>
                </span>
                <span className="notice-item-mark" aria-hidden="true" />
              </button>
            )}
            {issueCount > 0 && (
              <button
                type="button"
                className="notice-item"
                data-unread="true"
                onClick={() => {
                  setOpen(false);
                  onOpenIssues?.();
                }}
              >
                <span className="notice-item-icon">
                  <ClipboardList size={13} />
                </span>
                <span className="notice-item-main">
                  <b>{t('issue.bellTitle', { n: formatNumber(issueCount) })}</b>
                  <span className="notice-item-mat">{t('issue.bellSub')}</span>
                </span>
                <span className="notice-item-mark" aria-hidden="true" />
              </button>
            )}
            {stockRows.map(({ tab, n, Icon, text, sub }) => (
              <button
                key={tab}
                type="button"
                className="notice-item"
                data-unread="true"
                onClick={() => {
                  setOpen(false);
                  onOpenStock?.(tab);
                }}
              >
                <span className="notice-item-icon">
                  <Icon size={13} />
                </span>
                <span className="notice-item-main">
                  <b>{t(text, { n: formatNumber(n) })}</b>
                  <span className="notice-item-mat">{t(sub)}</span>
                </span>
                <span className="notice-item-mark" aria-hidden="true" />
              </button>
            ))}
            {items.length === 0 && issueCount === 0 && inboundNew === 0 && stockTotal === 0 && (
              <div className="notice-empty">{t('notice.empty')}</div>
            )}
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                className="notice-item"
                data-unread={!item.read}
                onClick={() => view(item)}
              >
                <span className="notice-item-icon">
                  <ClipboardCheck size={13} />
                </span>
                <span className="notice-item-main">
                  <b>{item.po_no}</b>
                  <span className="notice-item-mat">
                    {item.mat_no}
                    {item.mat_name ? ` · ${item.mat_name}` : ''}
                  </span>
                  <em>
                    {t('notice.from')}
                    {' '}
                    {item.from || '—'}
                    {item.at ? ` · ${formatDateTime(item.at)}` : ''}
                  </em>
                </span>
                {!item.read && <span className="notice-item-mark" aria-hidden="true" />}
              </button>
            ))}
          </div>
        </div>
      )}

      {detail && (
        <div className="po-modal-root" role="presentation">
          <div className="po-modal-backdrop" onClick={() => setDetail(null)} />
          <div className="place-modal is-notice" role="dialog" aria-modal="true" aria-label={t('notice.detailTitle')}>
            <div className="group-head">
              <div>
                <span className="pk-step-badge">
                  <ClipboardCheck size={11} />
                  {' '}
                  {t('inbound.title')}
                </span>
                <h2>{t('notice.detailTitle')}</h2>
                <em className="pk-step-sub">
                  {t('notice.from')}
                  {' '}
                  {detail.from || '—'}
                  {detail.at ? ` · ${formatDateTime(detail.at)}` : ''}
                </em>
              </div>
              <button
                type="button"
                className="btn-icon"
                onClick={() => setDetail(null)}
                aria-label={t('wh.cancel')}
                title={t('wh.cancel')}
              >
                <X size={16} />
              </button>
            </div>

            <div className="notice-detail">
              <div className="notice-row">
                <span>PO</span>
                <b>{detail.po_no}</b>
              </div>
              <div className="notice-row">
                <span>NPL</span>
                <b>
                  {detail.mat_no}
                  {detail.mat_name ? ` · ${detail.mat_name}` : ''}
                </b>
              </div>
              <div className="notice-row">
                <span>{t('wh.qty')}</span>
                <b>
                  {formatNumber(detail.qty)}
                  {' '}
                  {detail.unit}
                </b>
              </div>
              {detail.loc && (
                <div className="notice-row">
                  <span>{t('wh.slot')}</span>
                  <b>{detail.loc}</b>
                </div>
              )}
              {detail.note && (
                <div className="notice-row is-note">
                  <span>{t('wh.notesShort')}</span>
                  <b>{detail.note}</b>
                </div>
              )}
            </div>

            <div className="pk-fillstep-foot">
              <button type="button" className="btn btn-primary" onClick={() => setDetail(null)}>
                {t('wh.close')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
