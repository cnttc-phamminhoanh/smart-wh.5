/* Tải file Excel/CSV lên để gán ô kệ hàng loạt (xem trước → áp dụng → hoàn tác). */
import { useRef, useState } from 'react';
import { AlertTriangle, Check, FileSpreadsheet, Inbox, Loader2, X } from 'lucide-react';

import { api } from '../../api.js';
import { formatNumber } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import {
  WH_FRAMES,
  downloadTemplate,
  entryOfLine,
  evenSplit,
  frameOfLoc,
  framesOfRow,
  linesFromMatrix,
  numbersOf,
  pctsOf,
  placementsFrom,
  readCsv,
  readExcel,
  round2,
  splitLocs,
} from '../../lib/stock-file.js';
import MatCode from '../MatCode.jsx';

const HINT_KEY = 'stock.up.hint2';

export default function BulkSheet({ loadAll, onClose, onDone }) {
  const { t } = useI18n();
  const [fileName, setFileName] = useState('');
  const [lines, setLines] = useState([]);
  const [readError, setReadError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);
  const rowsRef = useRef([]);

  /* Bảng dòng tồn kho đầy đủ (không chỉ trang đang xem) để đối chiếu mã + lô. */
  const ensureRows = async () => {
    if (rowsRef.current.length) return rowsRef.current;
    const all = await loadAll();
    rowsRef.current = all;
    return all;
  };

  const check = (parsed, all, shelfNow = {}) => {
    const index = new Map();
    all.forEach((row) => {
      const base = `${row.matNo}|${row.matLot}`;
      index.set(`${base}|${row.wh}`, row);
      if (!index.has(base)) index.set(base, row);
    });

    return parsed.map((line, position) => {
      const base = { ...line, no: position + 2, cells: [], olds: [], dels: [] };
      if (!line.lot || !line.mat) return { ...base, status: 'err', why: 'stock.up.err.lot' };
      const row = index.get(`${line.mat}|${line.lot}|${line.st}`) ?? index.get(`${line.mat}|${line.lot}`);
      if (!row) return { ...base, status: 'err', why: 'stock.up.err.lot' };
      /* Kho thực + ô kệ là 2 cột bắt buộc: thiếu là không cập nhật. */
      if (!line.wh) return { ...base, row, status: 'err', why: 'stock.up.err.wh' };
      if (!WH_FRAMES.includes(line.wh)) return { ...base, row, status: 'err', why: 'stock.up.err.wh' };
      if (!framesOfRow(row).has(line.wh)) return { ...base, row, status: 'err', why: 'stock.up.err.frame' };
      const locs = splitLocs(line.loc);
      if (!locs.length) return { ...base, row, status: 'err', why: 'stock.up.err.loc' };
      if (locs.some((loc) => frameOfLoc(loc) !== line.wh)) {
        return { ...base, row, status: 'err', why: 'stock.up.err.loc' };
      }
      const total = round2(row.qty);
      const given = numbersOf(line.qty);
      let shares;
      if (!given.length) shares = evenSplit(total, locs.length);
      else if (given.length === locs.length) shares = given.map((value) => round2(value));
      else if (given.length === 1) shares = evenSplit(given[0], locs.length);
      else return { ...base, row, status: 'err', why: 'stock.up.err.qty' };
      const sum = round2(shares.reduce((acc, value) => acc + value, 0));
      if (sum <= 0 || sum > total + 0.01) return { ...base, row, status: 'err', why: 'stock.up.err.qty' };
      const pcts = pctsOf(line.fill);
      /* Ô đang nằm ở đó (theo bảng thật) — để bảng xem trước biết ô nào sẽ bị gỡ. */
      const olds = placementsFrom(shelfNow, row).filter((item) => item.loc);
      const keep = locs;
      return {
        ...base,
        row,
        status: 'ok',
        why: '',
        olds,
        dels: olds.filter((item) => !keep.includes(item.loc)),
        cells: locs.map((loc, at) => ({
          loc,
          qty: shares[at],
          fill: pcts.length === locs.length ? pcts[at] : (pcts.length === 1 ? pcts[0] : null),
        })),
      };
    });
  };

  const readFile = async (file) => {
    if (!file) return;
    setReadError('');
    setLines([]);
    setFileName(file.name);
    const name = String(file.name || '').toLowerCase();
    try {
      const all = await ensureRows();
      const shelfRes = await api.stockPlacements().catch(() => null);
      const shelfNow = shelfRes?.placements ?? {};
      let parsed;
      if (name.endsWith('.csv') || name.endsWith('.txt')) {
        parsed = readCsv(await file.text());
      } else {
        parsed = linesFromMatrix(await readExcel(file));
      }
      setLines(check(parsed, all, shelfNow));
    } catch {
      setLines([]);
      setReadError('stock.up.readErr');
    }
  };

  /* Tổng hợp để hiện "xem trước": gán bao nhiêu ô, gỡ bao nhiêu ô, bao nhiêu dòng lỗi. */
  const okLines = lines.filter((line) => line.status !== 'err');
  const errCount = lines.length - okLines.length;
  const addCells = okLines.reduce((acc, line) => acc + (line.status === 'done' ? 0 : line.cells.length), 0);
  const delCells = okLines.reduce((acc, line) => acc + (line.status === 'done' ? 0 : line.dels.length), 0);

  const apply = async () => {
    if (busy) return;
    setBusy(true);
    const today = new Date().toISOString().slice(0, 10);
    let ok = 0;
    let err = 0;
    /* Ảnh chụp vị trí kệ TRƯỚC khi ghi, để hoàn tác trả lại đúng chỗ cũ. */
    const snapshot = [];
    try {
      const shelfRes = await api.stockPlacements().catch(() => null);
      const shelfNow = shelfRes?.placements ?? {};
      const next = [...lines];
      for (let index = 0; index < next.length; index += 1) {
        const line = next[index];
        if (line.status !== 'ok') {
          err += 1;
          continue;
        }
        const keep = line.cells.map((cell) => cell.loc);
        /* Ảnh chụp lấy từ bảng thật tại thời điểm bấm Áp dụng, không dùng bản đọc lúc chọn file. */
        const before = placementsFrom(shelfNow, line.row).filter((item) => item.loc);
        const rowKey = `${line.row.matNo}|${line.row.matLot}|${line.row.wh}`;
        if (!snapshot.some((item) => item.key === rowKey)) {
          snapshot.push({
            key: rowKey,
            mat: line.row.matNo,
            lot: line.row.matLot,
            st: line.row.wh,
            wh: line.wh,
            matName: line.row.matName || '',
            unit: line.row.unit || '',
            doc: line.row.doc || '',
            docKind: line.row.docKind || '',
            qty: round2(line.row.qty),
            usd: Number(line.row.usd) || 0,
            cells: before.map((item) => ({ loc: item.loc, qty: round2(item.qty) })),
          });
        }
        try {
          /* Lô đang nằm ô khác mà file không còn khai thì bỏ khỏi ô đó trước.
             Xoá theo mã + lô + kho thực (không theo entry_key) để không xoá lô khác. */
          for (const old of before) {
            if (!keep.includes(old.loc)) {
              await api.stockUnplace({ mat: line.row.matNo, lot: line.row.matLot, st: line.row.wh, loc: old.loc });
            }
          }
          for (const cell of line.cells) {
            await api.placeOnShelf(line.wh, cell.loc, [entryOfLine(line, cell)], today);
            /* Có nhập % thì đặt mức đầy của ô luôn (hiện trên sơ đồ kho). */
            if (cell.fill !== null && cell.fill !== undefined) {
              await api.setSlotFill(frameOfLoc(cell.loc) || line.wh, cell.loc, cell.fill);
            }
          }
          next[index] = { ...line, status: 'done' };
          ok += 1;
        } catch (error) {
          next[index] = { ...line, status: 'err', why: error?.message || t('stock.up.err.write') };
          err += 1;
        }
        setLines([...next]);
      }
    } finally {
      setBusy(false);
      if (ok > 0) onDone({ ok, err, snapshot, keepOpen: err > 0 });
    }
  };

  const okCount = lines.filter((line) => line.status === 'ok').length;

  return (
    <div className="stk-sheet wide">
      <div className="stk-sheet-head">
        <div>
          <h3>{t('stock.up.title')}</h3>
          <em>{t('stock.up.sub')}</em>
        </div>
        <button type="button" className="btn-icon" onClick={onClose} aria-label={t('stock.close')} title={t('stock.close')}>
          <X size={15} />
        </button>
      </div>

      <div className="stk-sheet-body">
        <div className="stk-up-row">
          <button
            type="button"
            className="stk-drop"
            data-drag={dragging}
            onClick={() => inputRef.current?.click()}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              readFile(event.dataTransfer.files?.[0]);
            }}
          >
            <FileSpreadsheet size={22} />
            <b>{t('stock.up.drop')}</b>
            <em>{t(HINT_KEY)}</em>
          </button>
          <input
            ref={inputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="stk-file"
            onChange={(event) => {
              readFile(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
          <div className="stk-up-side">
            <button
              type="button"
              className="stk-btn"
              onClick={async () => {
                const all = await ensureRows().catch(() => []);
                downloadTemplate(all.map((row) => ({ row, placements: [] })));
              }}
            >
              <FileSpreadsheet size={13} />
              {t('stock.up.tpl')}
            </button>
            {fileName && (
              <button type="button" className="stk-btn ghost" onClick={() => inputRef.current?.click()}>
                {t('stock.up.repick')}
              </button>
            )}
            <em className="stk-up-file">
              {fileName ? t('stock.up.picked', { name: fileName, n: formatNumber(lines.length) }) : ''}
            </em>
          </div>
        </div>

        {readError && (
          <div className="stk-up-empty err">
            <AlertTriangle size={16} />
            {' '}
            {t(readError)}
          </div>
        )}

        {!readError && fileName && lines.length === 0 && (
          <div className="stk-up-empty">
            <Inbox size={16} />
            {' '}
            {t('stock.up.emptyFile')}
          </div>
        )}

        {lines.length > 0 && (
          <div className="stk-up-sum">
            <b className="stk-up-pre">{t('stock.up.preview')}</b>
            <span className="add">+ {formatNumber(addCells)} {t('stock.up.cells')}</span>
            <span className="del">− {formatNumber(delCells)} {t('stock.up.cells')}</span>
            {errCount > 0 && <span className="err">{formatNumber(errCount)} {t('stock.up.errRows')}</span>}
          </div>
        )}

        {lines.length > 0 && (
          <div className="stk-up-table-wrap">
            <table className="stk-up-table">
              <thead>
                <tr>
                  <th scope="col">{t('stock.up.col.line')}</th>
                  <th scope="col">{t('db.col.matNo')}</th>
                  <th scope="col">{t('db.col.matLot')}</th>
                  <th scope="col">{t('stock.col.whReal')}</th>
                  <th scope="col">{t('stock.up.col.diff')}</th>
                  <th scope="col">{t('stock.up.col.result')}</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => (
                  <tr key={`${line.no}-${line.lot}-${line.loc}`} className={line.status === 'err' ? 'err' : 'ok'}>
                    <td className="num">{formatNumber(line.no)}</td>
                    <td><MatCode code={line.mat || '—'} /></td>
                    <td><span className="stk-lot">{line.lot || '—'}</span></td>
                    <td>
                      <span className="stk-wh" data-wh={line.wh}>
                        {WH_FRAMES.includes(line.wh) ? line.wh : (line.wh || '—')}
                      </span>
                    </td>
                    <td>
                      <div className="stk-up-diff">
                        {line.cells?.map((cell) => (
                          <span className="stk-loc add" key={`a-${cell.loc}`}>
                            {cell.loc}
                            <i className="stk-loc-qty">{formatNumber(cell.qty)}</i>
                            {cell.fill !== null && cell.fill !== undefined ? <i className="stk-loc-pct">{cell.fill}%</i> : null}
                          </span>
                        ))}
                        {line.dels?.map((cell) => (
                          <span className="stk-loc del" key={`d-${cell.loc}`}>
                            {cell.loc}
                          </span>
                        ))}
                        {!line.cells?.length && !line.dels?.length && (
                          <span className="stk-loc none">{line.loc || t('stock.loc.none')}</span>
                        )}
                      </div>
                    </td>
                    <td>
                      {line.status === 'err' ? (
                        <span className="stk-res err" title={line.why ? t(line.why) : ''}>
                          <AlertTriangle size={12} />
                          {line.why && line.why.startsWith('stock.') ? t(line.why) : (line.why || '—')}
                        </span>
                      ) : (
                        <span className="stk-res ok">
                          <Check size={12} />
                          {line.status === 'done' ? t('stock.up.doneRow') : t('stock.up.ok')}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="stk-sheet-foot">
        <em className="stk-sheet-hint">{t('stock.up.note')}</em>
        <button type="button" className="stk-btn" onClick={onClose}>{t('stock.cancel')}</button>
        <button
          type="button"
          className="stk-btn primary"
          disabled={busy || okCount === 0}
          onClick={apply}
        >
          {busy ? <Loader2 size={13} className="spin" /> : <Check size={13} />}
          {busy ? t('stock.up.applying') : t('stock.up.apply', { n: formatNumber(okLines.filter((line) => line.status === 'ok').length) })}
        </button>
      </div>
    </div>
  );
}
