/*
 * "Hàng đã lên kệ nhưng chưa rõ kho".
 *
 * Ca thật: hàng xếp lên kệ từ danh sách PO khi lô chưa có đơn nhập kho chính thức, nên dòng
 * kệ không ghi kho. Nhập chính thức xong, cùng lô tách thành 101 và 122 (đơn chuyển kho) →
 * số trên kệ đã có nhưng không biết ô nào của kho nào, có khi một ô chứa cả hai kho.
 *
 * Cách khai: mỗi ô chỉ chọn KHO, số lượng tự lấy theo tồn BI (ô còn bao nhiêu, kho còn bao
 * nhiêu thì lấy phần nhỏ hơn). Ô còn dư thì hiện nút "thêm kho cho ô này". Luật kiểm khớp
 * tuyệt đối mới cho ghi.
 */
import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Loader2, Plus, Trash2, X } from 'lucide-react';

import { api } from '../../api.js';
import { errKey } from '../../lib/err.js';
import { formatNumber } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import { whLabel } from '../../lib/warehouse.js';
import MatCode from '../MatCode.jsx';

const round3 = (value) => Math.round((Number(value) || 0) * 1000) / 1000;
const keyOf = (task) => `${task.mat}|${task.lot}`;

/** Gợi ý trước: ô nào khớp đúng số của một kho thì lấy kho đó, còn lại chia theo kho còn dư. */
const seedRows = (task) => {
  const left = new Map(task.khos.map((kho) => [kho.st, round3(kho.qty)]));
  const rows = [];
  task.cells.forEach((cell, index) => {
    const exact = task.khos.find((kho) => Math.abs(round3(left.get(kho.st)) - round3(cell.qty)) < 0.001);
    const fit = exact ?? task.khos.find((kho) => round3(left.get(kho.st)) >= round3(cell.qty) - 0.001);
    const st = (fit ?? task.khos[0])?.st ?? '';
    const take = round3(Math.min(cell.qty, Math.max(0, round3(left.get(st)))));
    rows.push({ key: `${cell.loc}#${index}a`, loc: cell.loc, st, qty: take });
    left.set(st, round3(round3(left.get(st)) - take));

    const rest = round3(round3(cell.qty) - take);
    if (rest > 0.0005) {
      const other = task.khos.find((kho) => round3(left.get(kho.st)) > 0.0005) ?? task.khos[0];
      rows.push({ key: `${cell.loc}#${index}b`, loc: cell.loc, st: other?.st ?? '', qty: rest });
      left.set(other?.st, round3(round3(left.get(other?.st)) - rest));
    }
  });
  return rows;
};

/** Số còn lại của ô (trừ chính dòng đang sửa). */
const cellLeftOf = (task, list, loc, exceptKey) => {
  const cell = task.cells.find((row) => row.loc === loc);
  const sum = list
    .filter((row) => row.loc === loc && row.key !== exceptKey)
    .reduce((total, row) => total + round3(row.qty), 0);
  return round3(round3(cell?.qty ?? 0) - sum);
};

/** Số còn lại của kho theo BI (trừ chính dòng đang sửa). */
const khoLeftOf = (task, list, st, exceptKey) => {
  const kho = task.khos.find((row) => row.st === st);
  const sum = list
    .filter((row) => row.st === st && row.key !== exceptKey)
    .reduce((total, row) => total + round3(row.qty), 0);
  return round3(round3(kho?.qty ?? 0) - sum);
};

/** Luật kiểm: mỗi ô khớp số trên ô, mỗi kho khớp end_qty của BI. */
const checkTask = (task, rows) => {
  const perCell = new Map();
  const perSt = new Map();
  rows.forEach((row) => {
    const qty = round3(row.qty);
    if (qty <= 0) return;
    perCell.set(row.loc, round3((perCell.get(row.loc) ?? 0) + qty));
    if (row.st) perSt.set(row.st, round3((perSt.get(row.st) ?? 0) + qty));
  });
  const cellBad = task.cells.filter((cell) => Math.abs(round3(perCell.get(cell.loc) ?? 0) - round3(cell.qty)) > 0.001);
  const stOk = task.khos.every((kho) => Math.abs(round3(perSt.get(kho.st) ?? 0) - round3(kho.qty)) <= 0.001);
  const noSt = rows.some((row) => round3(row.qty) > 0 && !row.st);
  const ok = !cellBad.length && stOk && !noSt && rows.every((row) => round3(row.qty) >= 0);
  return { ok, cellBad };
};

export default function StAssignPanel({ onClose, onDone }) {
  const { t } = useI18n();
  const [tasks, setTasks] = useState([]);
  const [rows, setRows] = useState({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    setLoading(true);
    api.stockStTasks(controller.signal)
      .then((res) => {
        if (!alive) return;
        const items = res?.items ?? [];
        const seed = {};
        items.forEach((task) => { seed[keyOf(task)] = seedRows(task); });
        setTasks(items);
        setRows(seed);
      })
      .catch(() => { if (alive) setLoadError(true); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; controller.abort(); };
  }, []);

  const edit = (key, updater) => {
    setError('');
    setRows((prev) => ({ ...prev, [key]: updater(prev[key] ?? []) }));
  };

  const setRow = (key, rowKey, patch) => edit(key, (list) => list.map((row) => (row.key === rowKey ? { ...row, ...patch } : row)));

  /* Chọn kho → số lượng tự lấy: nhỏ hơn giữa phần còn lại của ô và phần còn lại của kho. */
  const pickKho = (key, task, row, st) => {
    const list = rows[key] ?? [];
    if (!st) {
      setRow(key, row.key, { st: '', qty: '' });
      return;
    }
    const left = Math.min(cellLeftOf(task, list, row.loc, row.key), khoLeftOf(task, list, st, row.key));
    setRow(key, row.key, { st, qty: left > 0.0005 ? round3(left) : 0 });
  };

  const addRow = (key, task, loc) => edit(key, (list) => {
    const used = new Set(list.filter((row) => row.loc === loc).map((row) => row.st));
    const free = task.khos.find((kho) => !used.has(kho.st) && khoLeftOf(task, list, kho.st, '') > 0.0005);
    const st = free?.st ?? '';
    const left = st ? Math.min(cellLeftOf(task, list, loc, ''), khoLeftOf(task, list, st, '')) : 0;
    return [...list, { key: `${loc}#${Date.now()}`, loc, st, qty: left > 0.0005 ? round3(left) : '' }];
  });

  const delRow = (key, rowKey) => edit(key, (list) => list.filter((row) => row.key !== rowKey));

  const submit = async (task) => {
    const key = keyOf(task);
    if (saving) return;
    /* Lúc lưu tính lại theo đúng thứ tự ô × kho đang chọn, để mỗi kho lấy đủ số của BI. */
    const leftKho = new Map(task.khos.map((kho) => [kho.st, round3(kho.qty)]));
    const leftCell = new Map(task.cells.map((cell) => [cell.loc, round3(cell.qty)]));
    const picks = [];
    (rows[key] ?? []).forEach((row) => {
      if (!row.st) return;
      const take = round3(Math.min(leftCell.get(row.loc) ?? 0, leftKho.get(row.st) ?? 0));
      if (take <= 0.0005) return;
      picks.push({ loc: row.loc, st: row.st, qty: take });
      leftCell.set(row.loc, round3(round3(leftCell.get(row.loc)) - take));
      leftKho.set(row.st, round3(round3(leftKho.get(row.st)) - take));
    });
    setSaving(key);
    try {
      const res = await api.resolveStTask({ mat: task.mat, lot: task.lot, picks });
      setTasks((prev) => prev.filter((row) => keyOf(row) !== key));
      onDone?.(res);
    } catch (err) {
      setError(t(errKey(err, 'stock.stk.fail')));
    } finally {
      setSaving('');
    }
  };

  return (
    <div className="stk-sheet wide">
      <div className="stk-sheet-head">
        <div>
          <h3>{t('stock.stk.title')}</h3>
          <em>{t('stock.stk.sub')}</em>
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
            {t('stock.stk.loading')}
          </div>
        )}

        {!loading && loadError && (
          <div className="stk-up-empty err">
            <AlertTriangle size={15} />
            {' '}
            {t('stock.stk.loadErr')}
          </div>
        )}

        {!loading && !loadError && !tasks.length && (
          <div className="stk-up-empty">{t('stock.stk.empty')}</div>
        )}

        {tasks.map((task) => {
          const key = keyOf(task);
          const list = rows[key] ?? [];
          const { ok, cellBad } = checkTask(task, list);
          const unit = task.unit ? ` ${task.unit}` : '';

          return (
            <article className="stk-ded" key={key}>
              <header className="stk-ded-head">
                <MatCode code={task.mat} />
                <em className="stk-ded-name">{task.matName || '—'}</em>
                <span className="stk-lot">{task.lot}</span>
                <span className="stk-wh unk">{t('stock.stk.noSt')}</span>
              </header>

              <div className="stk-ded-nums">
                <span>
                  {t('stock.stk.onShelf')}
                  {' '}
                  <b>{formatNumber(task.shelf)}</b>
                  {unit}
                </span>
              </div>

              <div className="stk-unk-khos">
                {task.khos.map((kho) => {
                  const got = round3(list.filter((row) => row.st === kho.st).reduce((total, row) => total + round3(row.qty), 0));
                  const good = Math.abs(got - round3(kho.qty)) < 0.001;
                  return (
                    <span className={`stk-unk-chip${good ? ' ok' : ''}`} key={kho.st}>
                      {kho.st}
                      {': '}
                      <b>{formatNumber(got)}</b>
                      {' / '}
                      {formatNumber(kho.qty)}
                    </span>
                  );
                })}
              </div>

              <div className="stk-unk-cells">
                {task.cells.map((cell) => {
                  const mine = list.filter((row) => row.loc === cell.loc);
                  const sum = round3(mine.reduce((total, row) => total + round3(row.qty), 0));
                  const good = Math.abs(sum - round3(cell.qty)) < 0.001;
                  const leftInCell = round3(round3(cell.qty) - sum);
                  const bad = cellBad.some((row) => row.loc === cell.loc);
                  /* Ô trống hoàn toàn (vừa xoá hết dòng) thì luôn hiện nút thêm để khai lại. */
                  const canAdd = mine.length === 0 || (
                    leftInCell > 0.0005
                    && mine.some((row) => row.st)
                    && task.khos.some((kho) => khoLeftOf(task, list, kho.st, '') > 0.0005 && !mine.some((row) => row.st === kho.st))
                  );
                  return (
                    <div className="stk-unk-cell" key={cell.loc}>
                      <div className="stk-unk-cell-head">
                        <span className="stk-loc-code">{cell.loc}</span>
                        <em>
                          {t('stock.stk.cellQty')}
                          {' '}
                          <b>{formatNumber(cell.qty)}</b>
                          {unit}
                        </em>
                        {!good && (
                          <em className={bad && sum > round3(cell.qty) ? 'bad' : ''}>
                            {t('stock.stk.cellLeft', { n: formatNumber(Math.max(0, leftInCell)) })}
                          </em>
                        )}
                      </div>

                      {mine.map((row) => {
                        const leftKho = row.st ? khoLeftOf(task, list, row.st, row.key) : 0;
                        const leftCell = cellLeftOf(task, list, row.loc, row.key);
                        const over = !!row.st && round3(row.qty) > leftKho + 0.0005;
                        const zero = !!row.st && round3(row.qty) <= 0.0005;
                        return (
                          <div key={row.key}>
                            <div className="stk-unk-line">
                              <select
                                className="stk-unk-sel"
                                value={row.st}
                                onChange={(event) => pickKho(key, task, row, event.target.value)}
                                aria-label={t('stock.stk.st')}
                              >
                                <option value="">{t('stock.stk.pick')}</option>
                                {task.khos.map((kho) => (
                                  <option
                                    value={kho.st}
                                    key={kho.st}
                                    disabled={kho.st !== row.st && khoLeftOf(task, list, kho.st, row.key) <= 0.0005}
                                  >
                                    {whLabel(kho.st, t)}
                                  </option>
                                ))}
                              </select>
                              <input
                                className="stk-unk-num"
                                type="text"
                                inputMode="decimal"
                                value={row.st ? formatNumber(row.qty) : ''}
                                readOnly
                                disabled={!row.st}
                                tabIndex={-1}
                                aria-label={t('stock.stk.qty')}
                              />
                              <button
                                type="button"
                                className="btn-icon"
                                onClick={() => delRow(key, row.key)}
                                aria-label={t('stock.stk.del')}
                                title={t('stock.stk.del')}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                            {(over || zero) && (
                              <em className="stk-unk-warn">
                                {leftKho <= 0.0005
                                  ? t('stock.stk.khoFull', { st: row.st })
                                  : (zero && leftCell <= 0.0005
                                    ? t('stock.stk.cellFull')
                                    : t('stock.stk.khoOver', { st: row.st, n: formatNumber(leftKho) }))}
                              </em>
                            )}
                          </div>
                        );
                      })}

                      {canAdd && (
                        <button
                          type="button"
                          className="stk-unk-add"
                          onClick={() => addRow(key, task, cell.loc)}
                        >
                          <Plus size={12} />
                          {t('stock.stk.addKho')}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              <footer className="stk-ded-foot">
                {!ok && <em className="warn">{t('stock.stk.short')}</em>}
                <button
                  type="button"
                  className="stk-btn primary"
                  disabled={!ok || saving === key}
                  onClick={() => submit(task)}
                >
                  {saving === key ? <Loader2 size={13} className="spin" /> : <Check size={13} />}
                  {saving === key ? t('stock.stk.saving') : t('stock.stk.confirm')}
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
