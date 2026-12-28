import { useEffect, useMemo, useState } from 'react';
import { Check, ClipboardCheck, Loader2, Search, Send, X } from 'lucide-react';

import { api } from '../api.js';
import { formatNumber } from '../lib/format.js';
import { useI18n } from '../lib/i18n.jsx';

const nameOf = (row) => row.displayName?.trim() || row.username;

/**
 * Gửi yêu cầu nhập kho chính thức cho văn thư.
 * Mở từ popup ô kệ trên sơ đồ kho; chỉ khi mọi PO trong ô đã hoàn thành kiểm
 * (máy chủ còn kiểm tra lại lần nữa theo sheet_sta của pur_notice1).
 */
const qtyOf = (row) => row.qty ?? row.temp_rcv_qty ?? row.po_qty ?? null;
const unitOf = (row) => row.unit || row.temp_rcv_unit_no || row.po_unit_no || '';
const locOf = (row) => row.loc ?? row.shelf_loc ?? '';

export default function RequestInboundModal({ items = [], onClose, onSent }) {
  const { t } = useI18n();
  const [people, setPeople] = useState([]);
  const [loading, setLoading] = useState(true);
  const [picked, setPicked] = useState(() => new Set());
  const [term, setTerm] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    api.recipients(controller.signal)
      .then((result) => setPeople(result.items ?? []))
      .catch(() => setPeople([]))
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, []);

  const shown = useMemo(() => {
    const needle = term.trim().toLowerCase();
    if (!needle) return people;
    return people.filter((row) => `${nameOf(row)} ${row.username}`.toLowerCase().includes(needle));
  }, [people, term]);

  const toggle = (username) => {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(username)) next.delete(username);
      else next.add(username);
      return next;
    });
  };

  const send = async () => {
    if (busy) return;
    if (!picked.size) {
      setError(t('inbound.needPick'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await api.requestInbound({
        to: [...picked],
        note,
        items: items.map((row) => ({
          po_no: row.po_no,
          po_id: row.po_id,
          mat_no: row.mat_no,
          mat_name: row.mat_name,
          qty: qtyOf(row),
          unit: unitOf(row),
          loc: locOf(row),
        })),
      });
      onSent?.(result);
    } catch (err) {
      setError(err?.message || t('inbound.blocked'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="po-modal-root" role="presentation">
      <div className="po-modal-backdrop" onClick={onClose} />
      <div className="place-modal is-inbound" role="dialog" aria-modal="true" aria-label={t('inbound.title')}>
        <div className="group-head">
          <div>
            <span className="pk-step-badge">
              <ClipboardCheck size={11} />
              {' '}
              {t('inspect.done')}
            </span>
            <h2>{t('inbound.title')}</h2>
            <em className="pk-step-sub">{t('inbound.sub')}</em>
          </div>
          <button type="button" className="btn-icon" onClick={onClose} aria-label={t('wh.cancel')} title={t('wh.cancel')}>
            <X size={16} />
          </button>
        </div>

        <div className="pk-inbound-body">
          <div className="pk-inbound-side">
            <div className="pk-inbound-label">{t('inbound.to')}</div>
            <label className="pk-search">
              <Search size={13} />
              <input
                type="search"
                value={term}
                autoComplete="off"
                aria-label={t('inbound.search')}
                onChange={(event) => setTerm(event.target.value)}
                placeholder={t('inbound.search')}
              />
              {term && (
                <button
                  type="button"
                  className="search-x"
                  onClick={() => setTerm('')}
                  aria-label={t('filter.clearInput')}
                  title={t('filter.clearInput')}
                >
                  <X size={11} />
                </button>
              )}
            </label>
            <em className="pk-inbound-hint">{t('inbound.toHint')}</em>
            <div className="pk-people">
              {loading && (
                <div className="pk-people-empty">
                  <Loader2 size={14} className="spin" />
                  {' '}
                  {t('notice.loading')}
                </div>
              )}
              {!loading && shown.length === 0 && <div className="pk-people-empty">{t('inbound.empty')}</div>}
              {shown.map((row) => {
                const on = picked.has(row.username);
                return (
                  <button
                    key={row.username}
                    type="button"
                    className="pk-person"
                    data-on={on}
                    aria-pressed={on}
                    onClick={() => toggle(row.username)}
                  >
                    <span className="pk-person-tick">{on ? <Check size={11} /> : null}</span>
                    <span className="pk-person-name">{nameOf(row)}</span>
                    <span className="pk-person-id">{row.username}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pk-inbound-main">
            <div className="pk-inbound-label">{t('inbound.note')}</div>
            <textarea
              className="pk-inbound-note"
              value={note}
              rows={3}
              maxLength={300}
              onChange={(event) => setNote(event.target.value)}
            />
            <div className="pk-inbound-items">
              {items.map((row, index) => (
                <div className="pk-inbound-item" key={`${row.po_no}-${row.mat_no}-${index}`}>
                  <b className="pk-inbound-po">{row.po_no}</b>
                  <span className="pk-inbound-mat">
                    {row.mat_no}
                    {' · '}
                    {row.mat_name || '—'}
                  </span>
                  <span className="pk-inbound-qty">
                    {formatNumber(qtyOf(row))}
                    {' '}
                    {unitOf(row)}
                  </span>
                  {locOf(row) && <span className="pk-inbound-loc">{locOf(row)}</span>}
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="pk-fillstep-foot">
          {error && <em className="pk-error">{error}</em>}
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t('wh.cancel')}
          </button>
          <button type="button" className="btn btn-primary" onClick={send} disabled={busy || !picked.size}>
            <Send size={13} />
            {' '}
            {busy ? t('wh.saving') : t('inbound.send')}
          </button>
        </div>
      </div>
    </div>
  );
}
