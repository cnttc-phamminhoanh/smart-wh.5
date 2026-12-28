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
import { errKey } from '../../lib/err.js';
import MatCode from '../MatCode.jsx';

const HINT_KEY = 'stock.up.hint2';

/** "1.260 PCS" — dùng trong câu báo lỗi số lượng để người dùng biết mức tối đa. */
const qtyText = (qty, unit) => `${formatNumber(qty)}${unit ? ` ${unit}` : ''}`;

/*
 * Chạy song song có giới hạn: mỗi dòng trong file là một việc, tối đa `limit` việc
 * cùng lúc. Ghi lần lượt từng ô như trước thì file vài trăm dòng chạy rất lâu, còn
 * thả hết cùng lúc thì dễ nghẽn SQL Server — 5 là mức đủ nhanh mà vẫn an toàn.
 */
const runPool = async (items, limit, worker) => {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index]);
    }
  });
  await Promise.all(runners);
};

/*
 * Chờ đọc file / chờ ghi: các chấm nhỏ nở ra từ tâm như pháo hoa. 12 chấm chia đều
 * 12 hướng (--a), lệch nhịp 3 đợt (--d) để nhìn như pháo nổ liên tục chứ không phải 1 vòng xoay.
 */
const DotBurst = () => (
  <span className="stk-burst" aria-hidden="true">
    {Array.from({ length: 12 }, (_, index) => (
      <i key={index} style={{ '--a': `${index * 30}deg`, '--d': `${(index % 3) * 0.14}s` }} />
    ))}
    <b />
  </span>
);

export default function BulkSheet({ loadAll, onClose, onDone }) {
  const { t } = useI18n();
  const [fileName, setFileName] = useState('');
  const [lines, setLines] = useState([]);
  const [readError, setReadError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const inputRef = useRef(null);
  const rowsRef = useRef([]);

  /* Bảng dòng tồn kho đầy đủ (không chỉ trang đang xem) để đối chiếu mã + lô. */
  const ensureRows = async () => {
    if (rowsRef.current.length) return rowsRef.current;
    const all = await loadAll();
    rowsRef.current = all;
    return all;
  };

  /*
   * Bản đồ ô đang có hàng + mức đầy từng khu kệ (F3/F7/F10) để xem trước biết
   * ô nào đã kín 100% và chưa chứa lô này — báo sớm thay vì để lúc ghi mới lỗi.
   */
  const loadLayouts = async () => {
    const slots = {};
    const fill = {};
    await Promise.all(WH_FRAMES.map(async (frame) => {
      try {
        const res = await api.warehouse(frame);
        slots[frame] = res?.slots ?? {};
        fill[frame] = res?.fill ?? {};
      } catch {
        slots[frame] = {};
        fill[frame] = {};
      }
    }));
    return { slots, fill };
  };

  const check = (parsed, all, shelfNow = {}, layouts = {}) => {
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
      if (!WH_FRAMES.includes(line.wh)) {
        return { ...base, row, status: 'err', why: 'stock.up.err.whBad', whyArgs: { val: line.wh } };
      }
      /* Kho ERP của lô (101/122/306…) chỉ nằm ở vài khu kệ — ghi rõ khu đúng để người dùng sửa. */
      const own = framesOfRow(row);
      const allowed = WH_FRAMES.filter((frame) => own.has(frame));
      if (!allowed.includes(line.wh)) {
        return {
          ...base,
          row,
          status: 'err',
          why: 'stock.up.err.frame',
          whyArgs: { wh: line.wh, ok: allowed.join(' / ') || '—' },
        };
      }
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
      else return { ...base, row, status: 'err', why: 'stock.up.err.qty', whyArgs: { max: qtyText(total, row.unit) } };
      const sum = round2(shares.reduce((acc, value) => acc + value, 0));
      if (sum <= 0 || sum > total + 0.01) {
        return { ...base, row, status: 'err', why: 'stock.up.err.qty', whyArgs: { max: qtyText(total, row.unit) } };
      }
      const pcts = pctsOf(line.fill);
      /* Ô đang nằm ở đó (theo bảng thật) — để bảng xem trước biết ô nào sẽ bị gỡ. */
      const olds = placementsFrom(shelfNow, row).filter((item) => item.loc);
      const keep = locs;
      /* Ô đã đánh dấu đầy 100% mà lô này chưa có sẵn trong ô đó → báo sớm ở xem trước.
         Giống luật máy chủ: ô kín 100% chỉ chặn hàng MỚI, lô đang nằm sẵn vẫn cập nhật được. */
      const incomingKey = entryOfLine({ ...line, row }, { qty: 0 }).key;
      const fullLocs = locs.filter((loc) => {
        if (Number(layouts.fill?.[line.wh]?.[loc] ?? 0) < 100) return false;
        const present = layouts.slots?.[line.wh]?.[loc] ?? [];
        return !present.some((entry) => entry?.key === incomingKey);
      });
      return {
        ...base,
        row,
        status: fullLocs.length ? 'warn' : 'ok',
        why: fullLocs.length ? 'stock.up.err.slotFull' : '',
        fullLocs,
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
    setReading(true);
    const name = String(file.name || '').toLowerCase();
    try {
      const all = await ensureRows();
      const [shelfRes, layouts] = await Promise.all([
        api.stockPlacements().catch(() => null),
        loadLayouts(),
      ]);
      const shelfNow = shelfRes?.placements ?? {};
      let parsed;
      if (name.endsWith('.csv') || name.endsWith('.txt')) {
        parsed = readCsv(await file.text());
      } else {
        parsed = linesFromMatrix(await readExcel(file));
      }
      setLines(check(parsed, all, shelfNow, layouts));
    } catch {
      setLines([]);
      setReadError('stock.up.readErr');
    } finally {
      setReading(false);
    }
  };

  /* Tổng hợp để hiện "xem trước": gán bao nhiêu ô, gỡ bao nhiêu ô, bao nhiêu dòng lỗi/cảnh báo. */
  const okLines = lines.filter((line) => line.status !== 'err');
  const errCount = lines.length - okLines.length;
  const warnCount = lines.filter((line) => line.status === 'warn').length;
  const addCells = okLines.reduce((acc, line) => acc + (line.status === 'done' ? 0 : line.cells.length), 0);
  const delCells = okLines.reduce((acc, line) => acc + (line.status === 'done' ? 0 : line.dels.length), 0);

  /*
   * Ghi thật: mỗi dòng hợp lệ là một việc, chạy song song tối đa 5 dòng cùng lúc
   * (trước đây ghi lần lượt từng ô nên file vài trăm dòng rất chậm).
   */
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
      const jobs = [];
      next.forEach((line, index) => {
        /* Dòng cảnh báo (ô đầy) vẫn cho bấm áp dụng để máy chủ chặn lại đúng luật;
           chỉ dòng lỗi cứng (thiếu mã/kho/ô, số lượng sai) mới bỏ qua không ghi. */
        if (line.status === 'err') {
          err += 1;
          return;
        }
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
        jobs.push({ index, line, before });
      });

      /* Gom cập nhật giao diện: file vài nghìn dòng mà setLines mỗi dòng thì React
         phải vẽ lại cả bảng liên tục, chậm hơn cả thời gian ghi vào database. */
      let flushTimer = null;
      const scheduleFlush = () => {
        if (flushTimer) return;
        flushTimer = setTimeout(() => {
          flushTimer = null;
          setLines([...next]);
        }, 200);
      };
      await runPool(jobs, 5, async ({ index, line, before }) => {
        const keep = line.cells.map((cell) => cell.loc);
        try {
          /* Lô đang nằm ô khác mà file không còn khai thì bỏ khỏi ô đó trước.
             Xoá theo mã + lô + kho thực (không theo entry_key) để không xoá lô khác. */
          for (const old of before) {
            if (!keep.includes(old.loc)) {
              await api.stockUnplace({ mat: line.row.matNo, lot: line.row.matLot, st: line.row.wh, loc: old.loc });
            }
          }
          /* Nhiều ô của cùng một lô thì ghi song song, khác ô nên không đụng nhau. */
          await Promise.all(line.cells.map(async (cell) => {
            await api.placeOnShelf(line.wh, cell.loc, [entryOfLine(line, cell)], today);
            /* Có nhập % thì đặt mức đầy của ô luôn (hiện trên sơ đồ kho). */
            if (cell.fill !== null && cell.fill !== undefined) {
              await api.setSlotFill(frameOfLoc(cell.loc) || line.wh, cell.loc, cell.fill);
            }
          }));
          next[index] = { ...line, status: 'done' };
          ok += 1;
        } catch (error) {
          const mapped = errKey(error, 'stock.up.err.write');
          next[index] = {
            ...line,
            status: 'err',
            why: mapped,
            whyArgs: mapped === 'stock.up.err.locUnknown' ? { wh: line.wh } : undefined,
          };
          err += 1;
        }
        scheduleFlush();
      });
      /* Chốt trạng thái cuối sau khi mọi dòng đã ghi xong. */
      if (flushTimer) clearTimeout(flushTimer);
      setLines([...next]);
    } finally {
      setBusy(false);
      if (ok > 0) onDone({ ok, err, snapshot, keepOpen: err > 0 });
    }
  };

  /* Bảng xem trước liệt kê TỪNG dòng (cả dòng lỗi) để thấy ngay dòng nào sai vì gì;
     dòng hợp lệ đứng trước, dòng lỗi ngay sau. */
  const validLines = lines.filter((line) => line.status !== 'err');
  const errLines = lines.filter((line) => line.status === 'err');
  /* Dòng hợp lệ + dòng cảnh báo đều được đưa vào áp dụng (máy chủ chặn ô đầy nếu cần). */
  const okCount = validLines.length;
  /* File xuất từ hệ thống có thể 6.500 dòng, vẽ hết thì trình duyệt đứng: chặn 500 dòng
     hợp lệ + 300 dòng lỗi. Số dòng hợp lệ vẫn được ghi đủ khi bấm Áp dụng. */
  const PREVIEW_MAX = 500;
  const ERR_MAX = 300;
  const previewLines = [...validLines.slice(0, PREVIEW_MAX), ...errLines.slice(0, ERR_MAX)];

  return (
    <div className="stk-sheet wide">
      {(reading || busy) && (
        <div className="stk-busy" role="status" aria-live="polite">
          <DotBurst />
          <em>{t(reading ? 'stock.up.reading' : 'stock.up.applying')}</em>
        </div>
      )}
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
            onClick={() => { if (!reading) inputRef.current?.click(); }}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              if (!reading) readFile(event.dataTransfer.files?.[0]);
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
              onClick={() => downloadTemplate()}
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
            {warnCount > 0 && <span className="warn">{formatNumber(warnCount)} {t('stock.up.warnRows')}</span>}
          </div>
        )}

        {previewLines.length > 0 && (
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
                {previewLines.map((line) => (
                  <tr key={`${line.no}-${line.lot}-${line.loc}`} className={line.status === 'err' ? 'err' : (line.status === 'warn' ? 'warn' : 'ok')}>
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
                          <span className={`stk-loc add${line.fullLocs?.includes(cell.loc) ? ' full' : ''}`} key={`a-${cell.loc}`}>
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
                        <span className="stk-res err">
                          <AlertTriangle size={12} />
                          {line.why && line.why.startsWith('stock.') ? t(line.why, line.whyArgs) : (line.why || '—')}
                        </span>
                      ) : line.status === 'warn' ? (
                        <span className="stk-res warn">
                          <AlertTriangle size={12} />
                          {line.why && line.why.startsWith('stock.') ? t(line.why, line.whyArgs) : (line.why || '—')}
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

        {validLines.length > PREVIEW_MAX && (
          <em className="stk-up-more">
            {t('stock.up.moreRows', { shown: formatNumber(PREVIEW_MAX), n: formatNumber(validLines.length) })}
          </em>
        )}

        {errLines.length > ERR_MAX && (
          <em className="stk-up-more">
            {t('stock.up.moreRows', { shown: formatNumber(ERR_MAX), n: formatNumber(errLines.length) })}
          </em>
        )}
      </div>

      <div className="stk-sheet-foot">
        <em className="stk-sheet-hint">{t('stock.up.note')}</em>
        <button type="button" className="stk-btn" onClick={onClose}>{t('stock.cancel')}</button>
        <button
          type="button"
          className="stk-btn primary"
          disabled={busy || reading || okCount === 0}
          onClick={apply}
        >
          {busy ? <Loader2 size={13} className="spin" /> : <Check size={13} />}
          {busy ? t('stock.up.applying') : t('stock.up.apply', { n: formatNumber(okCount) })}
        </button>
      </div>
    </div>
  );
}
