/*
 * "Chờ chọn ô kệ để trừ tồn".
 *
 * Khi tồn kho của một lô giảm mà lô đang nằm ở nhiều ô kệ, máy chủ không tự đoán
 * trừ ô nào — nó đẩy một việc chờ sang đây. Thủ kho bấm chọn ô kệ (không nhập số):
 * máy trừ hết ô chọn trước rồi mới sang ô chọn sau, hiện luôn số còn lại của từng ô.
 */
import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Loader2, X } from 'lucide-react';

import { api } from '../../api.js';
import { errKey } from '../../lib/err.js';
import { formatNumber } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import MatCode from '../MatCode.jsx';

const round3 = (value) => Math.round((Number(value) || 0) * 1000) / 1000;

/* Chia số cần trừ vào các ô theo đúng thứ tự đã chọn: đầy ô trước mới sang ô sau. */
const allocate = (task, order) => {
  let left = round3(task.need);
  const take = {};
  (order ?? []).forEach((loc) => {
    const cell = (task.cells ?? []).find((row) => row.loc === loc);
    if (!cell) return;
    const qty = round3(Math.max(0, Math.min(round3(cell.qty), left)));
    take[loc] = qty;
    left = round3(left - qty);
  });
  return { take, left };
};

export default function DeductPanel({ onClose, onDone }) {
  const { t } = useI18n();
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [picks, setPicks] = useState({});
  const [saving, setSaving] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    setLoading(true);
    api.stockDeductTasks(controller.signal)
      .then((res) => {
        if (!alive) return;
        const items = res?.items ?? [];
        setTasks(items);
        setPicks(Object.fromEntries(items.map((task) => [task.id, []])));
      })
      .catch(() => { if (alive) setLoadError(true); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; controller.abort(); };
  }, []);

  const toggle = (task, loc) => {
    setError('');
    setPicks((prev) => {
      const order = prev[task.id] ?? [];
      return {
        ...prev,
        [task.id]: order.includes(loc) ? order.filter((row) => row !== loc) : [...order, loc],
      };
    });
  };

  const submit = async (task, take) => {
    if (saving) return;
    const chosen = Object.entries(take)
      .map(([loc, qty]) => ({ loc, qty: round3(qty) }))
      .filter((pick) => pick.qty > 0);
    const total = round3(chosen.reduce((sum, pick) => sum + pick.qty, 0));
    if (Math.abs(total - round3(task.need)) > 0.001) {
      setError(t('stock.ded.mismatch'));
      return;
    }
    setSaving(task.id);
    try {
      const res = await api.resolveDeductTask({ id: task.id, picks: chosen });
      setTasks((prev) => prev.filter((row) => row.id !== task.id));
      onDone?.(res);
    } catch (err) {
      setError(t(errKey(err, 'stock.ded.fail')));
    } finally {
      setSaving(0);
    }
  };

  return (
    <div className="stk-sheet wide">
      <div className="stk-sheet-head">
        <div>
          <h3>{t('stock.ded.title')}</h3>
          <em>{t('stock.ded.sub')}</em>
        </div>
        <button type="button" className="btn-icon" onClick={onClose} aria-label={t('stock.close')} title={t('stock.close')}>
          <X size={15} />
        </button>
      </div>

      <div className="stk-sheet-body">
        {loading && (
          <div className="stk-up-empty">
            <Loader2 size={15} className="spin" />
            {' '}
            {t('stock.ded.loading')}
          </div>
        )}

        {!loading && loadError && (
          <div className="stk-up-empty err">
            <AlertTriangle size={15} />
            {' '}
            {t('stock.ded.loadErr')}
          </div>
        )}

        {!loading && !loadError && !tasks.length && (
          <div className="stk-up-empty">{t('stock.ded.empty')}</div>
        )}

        {tasks.map((task) => {
          const order = picks[task.id] ?? [];
          const { take, left } = allocate(task, order);
          const unit = task.unit ? ` ${task.unit}` : '';
          const ok = Math.max(0, left) <= 0.0005;

          return (
            <article className="stk-ded" key={task.id}>
              <header className="stk-ded-head">
                <MatCode code={task.matNo} />
                <em className="stk-ded-name">{task.matName || '—'}</em>
                <span className="stk-lot">{task.lot}</span>
                <span className="stk-wh" data-wh={task.st}>{task.st}</span>
              </header>

              <div className="stk-ded-nums">
                <span>
                  {t('stock.ded.sum')}
                  {' '}
                  <b>{formatNumber(task.sum)}</b>
                  {unit}
                </span>
                <span>
                  {t('stock.ded.qty')}
                  {' '}
                  <b>{formatNumber(task.qty)}</b>
                  {unit}
                </span>
                <span className="need">
                  {t('stock.ded.need')}
                  {' '}
                  <b>{formatNumber(task.need)}</b>
                  {unit}
                </span>
              </div>

              <table className="stk-ded-table">
                <thead>
                  <tr>
                    <th scope="col">{t('stock.ded.col.loc')}</th>
                    <th scope="col" className="num">
                      {t('stock.ded.col.now')}
                      {task.unit && <i>({task.unit})</i>}
                    </th>
                    <th scope="col" className="num">
                      {t('stock.ded.col.take')}
                      {task.unit && <i>({task.unit})</i>}
                    </th>
                    <th scope="col" className="num">
                      {t('stock.ded.col.left')}
                      {task.unit && <i>({task.unit})</i>}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {task.cells.map((cell) => {
                    const on = order.includes(cell.loc);
                    const qty = round3(take[cell.loc] ?? 0);
                    const blocked = ok && !on;
                    return (
                      <tr
                        key={cell.loc}
                        className={`pick${on ? ' sel' : ''}${blocked ? ' dis' : ''}`}
                        role="button"
                        tabIndex={blocked ? -1 : 0}
                        aria-pressed={on}
                        onClick={() => { if (!blocked) toggle(task, cell.loc); }}
                        onKeyDown={(event) => {
                          if (blocked) return;
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            toggle(task, cell.loc);
                          }
                        }}
                      >
                        <td>
                          <span className="stk-ded-pick" aria-hidden="true">
                            {on ? <Check size={12} /> : null}
                          </span>
                          <span className="stk-loc-code">{cell.loc}</span>
                        </td>
                        <td className="num">{formatNumber(cell.qty)}</td>
                        <td className="num">{qty > 0 ? <b>{formatNumber(qty)}</b> : '—'}</td>
                        <td className="num">{formatNumber(round3(cell.qty - qty))}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <footer className="stk-ded-foot">
                <button
                  type="button"
                  className="stk-btn primary"
                  disabled={!ok || saving === task.id}
                  onClick={() => submit(task, take)}
                >
                  {saving === task.id ? <Loader2 size={13} className="spin" /> : <Check size={13} />}
                  {saving === task.id ? t('stock.ded.saving') : t('stock.ded.confirm')}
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
      </div>

      <div className="stk-sheet-foot">
        <button type="button" className="stk-btn" onClick={onClose}>{t('stock.cancel')}</button>
      </div>
    </div>
  );
}
