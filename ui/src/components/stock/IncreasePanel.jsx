/*
 * "Chờ xử lý tồn tăng".
 *
 * Khi tồn kho của một lô tăng mà lô đang nằm ở nhiều ô kệ, máy chủ không tự chia
 * thêm vào ô nào — nó đẩy một việc chờ sang đây. Thủ kho chọn 1 hoặc nhiều ô đang
 * giữ lô để nhận thêm; tổng phần tăng phải khớp đúng số tồn tăng mới được ghi vào
 * bảng vị trí kệ. Ô nhập chỉ ghi nhận phần tăng, không cộng dồn số đang có trên kệ.
 */
import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Loader2, Trash2, X } from 'lucide-react';

import { api } from '../../api.js';
import { errKey } from '../../lib/err.js';
import { formatNumber } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import MatCode from '../MatCode.jsx';

const round3 = (value) => Math.round((Number(value) || 0) * 1000) / 1000;

const picksOf = (rows) => Object.entries(rows ?? {})
  .map(([loc, qty]) => ({ loc, qty: round3(Number(qty)) }))
  .filter((pick) => pick.qty > 0);

const totalOf = (picks) => round3(picks.reduce((sum, pick) => sum + pick.qty, 0));

/* Gợi ý chia đều phần tăng; lẻ dồn cho các ô đầu. */
const evenSplit = (total, count) => {
  const n = Math.max(1, count);
  const value = Number(total) || 0;
  if (!value) return Array(n).fill(0);
  if (!Number.isInteger(value)) {
    const share = round3(value / n);
    const out = Array(n).fill(share);
    out[n - 1] = round3(value - share * (n - 1));
    return out;
  }
  const base = Math.floor(value / n);
  const extra = value - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
};

export default function IncreasePanel({ onClose, onDone, embedded = false }) {
  const { t } = useI18n();
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [rows, setRows] = useState({});
  const [saving, setSaving] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    setLoading(true);
    api.stockIncreaseTasks(controller.signal)
      .then((res) => {
        if (!alive) return;
        const items = res?.items ?? [];
        setTasks(items);
        setRows(Object.fromEntries(items.map((task) => [task.id, {}])));
      })
      .catch(() => { if (alive) setLoadError(true); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; controller.abort(); };
  }, []);

  const applySelection = (task, nextSelected) => {
    setRows((prev) => {
      const amounts = evenSplit(task.need, nextSelected.length);
      const next = {};
      nextSelected.forEach((key, index) => { next[key] = String(amounts[index]); });
      return { ...prev, [task.id]: next };
    });
  };

  const toggle = (task, loc) => {
    setError('');
    const current = rows[task.id] ?? {};
    const selected = Object.keys(current);
    const nextSelected = selected.includes(loc)
      ? selected.filter((key) => key !== loc)
      : [...selected, loc];
    applySelection(task, nextSelected);
  };

  const removeSlot = (task, loc) => toggle(task, loc);

  const setQty = (task, loc, raw) => {
    setError('');
    const clean = String(raw).replace(/[^0-9.]/g, '');
    setRows((prev) => {
      const current = prev[task.id] ?? {};
      const selected = Object.keys(current);
      const next = { ...current, [loc]: clean };
      /* Điền một ô xong, ô còn lại tự bù đúng phần còn lại; người dùng vẫn sửa được. */
      const others = selected.filter((key) => key !== loc);
      if (others.length) {
        const entered = Number(clean) || 0;
        const remainder = round3(round3(task.need) - entered);
        const remLoc = others[others.length - 1];
        next[remLoc] = String(remainder < 0 ? 0 : remainder);
      }
      return { ...prev, [task.id]: next };
    });
  };

  const submit = async (task) => {
    if (saving) return;
    const picks = picksOf(rows[task.id]);
    if (picks.length < 1) {
      setError(t('stock.inc.minSlots'));
      return;
    }
    const total = totalOf(picks);
    if (Math.abs(total - round3(task.need)) > 0.001) {
      setError(t('stock.inc.mismatch'));
      return;
    }
    setSaving(task.id);
    try {
      const res = await api.resolveIncreaseTask({ id: task.id, picks });
      setTasks((prev) => prev.filter((row) => row.id !== task.id));
      onDone?.(res);
    } catch (err) {
      setError(t(errKey(err, 'stock.inc.fail')));
    } finally {
      setSaving(0);
    }
  };

  const panelBody = (
    <>
      {loading && (
        <div className="stk-up-empty">
          <Loader2 size={15} className="spin" />
          {' '}
          {t('stock.inc.loading')}
        </div>
      )}

      {!loading && loadError && (
        <div className="stk-up-empty err">
          <AlertTriangle size={15} />
          {' '}
          {t('stock.inc.loadErr')}
        </div>
      )}

      {!loading && !loadError && !tasks.length && (
        <div className="stk-up-empty">{t('stock.inc.empty')}</div>
      )}

      {tasks.map((task) => {
        const current = rows[task.id] ?? {};
        const renderRows = task.cells.map((cell) => ({ loc: cell.loc, current: cell.qty }));
        const picks = picksOf(current);
        const total = totalOf(picks);
        const left = round3(round3(task.need) - total);
        const over = round3(total - round3(task.need));
        const unit = task.unit ? ` ${task.unit}` : '';
        const minOk = picks.length >= 1;
        const qtyOk = picks.every((pick) => pick.qty > 0) && Object.keys(current).length === picks.length;
        const ok = minOk && qtyOk && Math.abs(left) <= 0.0005;

        return (
          <article className="stk-ded stk-inc" key={task.id}>
            <header className="stk-ded-head">
              <MatCode code={task.matNo} />
              <em className="stk-ded-name">{task.matName || '—'}</em>
              <span className="stk-lot">{task.lot}</span>
              <span className="stk-wh" data-wh={task.st}>{task.st}</span>
            </header>

            <div className="stk-ded-nums">
              <span>
                {t('stock.inc.sum')}
                {' '}
                <b>{formatNumber(task.sum)}</b>
                {unit}
              </span>
              <span>
                {t('stock.inc.qty')}
                {' '}
                <b>{formatNumber(task.qty)}</b>
                {unit}
              </span>
              <span className="need">
                {t('stock.inc.need')}
                {' '}
                <b>{formatNumber(task.need)}</b>
                {unit}
              </span>
            </div>

            <table className="stk-ded-table stk-inc-table">
              <thead>
                <tr>
                  <th scope="col">{t('stock.inc.col.loc')}</th>
                  <th scope="col" className="num">
                    {t('stock.inc.col.now')}
                    {task.unit && <i>({task.unit})</i>}
                  </th>
                  <th scope="col" className="num">
                    {t('stock.inc.col.add')}
                    {task.unit && <i>({task.unit})</i>}
                  </th>
                  <th scope="col" className="num">
                    {t('stock.inc.col.after')}
                    {task.unit && <i>({task.unit})</i>}
                  </th>
                </tr>
              </thead>
              <tbody>
                {renderRows.map((row) => {
                  const on = current[row.loc] !== undefined;
                  const raw = on ? (current[row.loc] ?? '') : '';
                  const qty = on ? round3(Number(raw) || 0) : 0;
                  const after = round3(row.current + qty);
                  return (
                    <tr
                      key={row.loc}
                      className={`pick${on ? ' sel' : ''}`}
                      role="button"
                      tabIndex={on ? -1 : 0}
                      aria-pressed={on}
                      onClick={() => toggle(task, row.loc)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          toggle(task, row.loc);
                        }
                      }}
                    >
                      <td>
                        <span className="stk-ded-pick" aria-hidden="true">
                          {on ? <Check size={12} /> : null}
                        </span>
                        <span className="stk-loc-code">{row.loc}</span>
                        {on && (
                          <button
                            type="button"
                            className="stk-inc-remove"
                            aria-label={t('stock.inc.removeSlot')}
                            title={t('stock.inc.removeSlot')}
                            onClick={(event) => {
                              event.stopPropagation();
                              removeSlot(task, row.loc);
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </td>
                      <td className="num">{formatNumber(row.current)}</td>
                      <td className="num">
                        <input
                          className="stk-unk-num"
                          type="text"
                          inputMode="decimal"
                          value={raw}
                          disabled={!on}
                          onClick={(event) => event.stopPropagation()}
                          onChange={(event) => setQty(task, row.loc, event.target.value)}
                          aria-label={t('stock.inc.col.add')}
                        />
                      </td>
                      <td className="num"><b>{formatNumber(after)}</b></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            <footer className="stk-ded-foot">
              <div className="stk-inc-summary">
                <span>
                  {t('stock.inc.total')}
                  {' '}
                  <b>{formatNumber(total)}</b>
                  {unit}
                </span>
                {!ok && (
                  <em className="warn">
                    {!minOk
                      ? t('stock.inc.minSlots')
                      : over > 0.0005
                        ? t('stock.inc.over', { n: formatNumber(over) })
                        : t('stock.inc.left', { n: formatNumber(Math.max(0, left)) })}
                  </em>
                )}
              </div>
              <button
                type="button"
                className="stk-btn primary"
                disabled={!ok || saving === task.id}
                onClick={() => submit(task)}
              >
                {saving === task.id ? <Loader2 size={13} className="spin" /> : <Check size={13} />}
                {saving === task.id ? t('stock.inc.saving') : t('stock.inc.confirm')}
              </button>
            </footer>
          </article>
        );
      })}

      {error && (
        <div className="stk-up-errs">
          <em>{error}</em>
        </div>
      )}
    </>
  );

  if (embedded) return panelBody;

  return (
    <div className="stk-sheet wide">
      <div className="stk-sheet-head">
        <div>
          <h3>{t('stock.inc.title')}</h3>
          <em>{t('stock.inc.sub')}</em>
        </div>
        <button type="button" className="btn-icon" onClick={onClose} aria-label={t('stock.close')} title={t('stock.close')}>
          <X size={15} />
        </button>
      </div>

      <div className="stk-sheet-body">{panelBody}</div>

      <div className="stk-sheet-foot">
        <button type="button" className="stk-btn" onClick={onClose}>{t('stock.cancel')}</button>
      </div>
    </div>
  );
}
