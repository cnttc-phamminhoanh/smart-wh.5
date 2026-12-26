import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Printer, QrCode, RotateCw } from 'lucide-react';

import { api } from '../api.js';
import { GRID_PRESETS, LABEL_CSS, buildGrid, labelHtml, pageHtml } from '../lib/qr.js';
import { formatNumber } from '../lib/format.js';
import { useI18n } from '../lib/i18n.jsx';

/** Các kho đang có sơ đồ — trùng danh sách bên API. */
const WH_ORDER = ['F3', 'F7', 'F10'];

/** Tên miền dùng khi in từ máy dev (localhost không dùng được trên điện thoại thật). */
const PUBLIC_BASE = 'https://swhwarehouse.dpdns.org';
const BASE_KEY = 'swh.qrBase';

/** Kích thước tờ A4 (mm) quy ra px để canh bản xem trước cho vừa khung. */
const PX_PER_MM = 96 / 25.4;
const PAPER_PX = { w: 210 * PX_PER_MM, h: 297 * PX_PER_MM };

/** Số tờ gom lại rồi mới chèn vào cửa sổ in: chèn từng tờ thì trình duyệt vẽ lại quá nhiều. */
const PRINT_CHUNK_PAGES = 4;

const DEFAULT_BASE = () => {
  try {
    const saved = localStorage.getItem(BASE_KEY);
    if (saved) return saved;
  } catch { /* trình duyệt chặn localStorage thì bỏ qua */ }
  const origin = globalThis.location?.origin ?? '';
  return /^https?:$/.test(globalThis.location?.protocol ?? '') ? origin : PUBLIC_BASE;
};

/** Địa chỉ in trên mã có dùng được từ điện thoại khác không. */
const baseLooksLocal = (base) => /localhost|127\.0\.0\.1|0\.0\.0\.0|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|10\./i.test(base);

/**
 * Một tem trên bản xem trước. Dùng lại đúng hàm sinh tem của bản in (labelHtml + LABEL_CSS)
 * nên nhìn ở đây thế nào thì in ra thế ấy, không có chuyện lệch nhau.
 */
function LabelPreview({ label, grid, base }) {
  const html = useMemo(() => labelHtml({ ...label, grid, base }), [label, grid, base]);
  return <div className="qrp-lb-wrap" dangerouslySetInnerHTML={{ __html: html }} />;
}

/**
 * Ô số vừa gõ được vừa bấm tăng/giảm: giữ riêng chuỗi đang gõ nên gõ dở ("1", "1.", "")
 * không bị ghi đè; chỉ chốt giá trị (làm tròn theo bước, kẹp trong khoảng) khi rời ô.
 */
function NumberBox({ label, value, min, max, step = 1, onSet }) {
  const [draft, setDraft] = useState(String(value));
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!editing) setDraft(String(value));
  }, [value, editing]);

  const commit = (raw) => {
    const n = Number(String(raw).replace(',', '.'));
    if (raw === '' || !Number.isFinite(n)) return value;
    const rounded = Math.round(n / step) * step;
    const clamped = Math.max(min, Math.min(max, Number(rounded.toFixed(2))));
    if (clamped !== value) onSet(clamped);
    return clamped;
  };

  const bump = (dir) => {
    const next = Math.max(min, Math.min(max, Number((value + dir * step).toFixed(2))));
    onSet(next);
    setDraft(String(next));
  };

  return (
    <div className="qrp-num">
      <span>{label}</span>
      <span className="qrp-num-ctl">
        <button type="button" onClick={() => bump(-1)} disabled={value <= min} aria-label={`${label} -`}>−</button>
        <input
          type="text"
          inputMode="decimal"
          value={draft}
          onFocus={() => setEditing(true)}
          onChange={(event) => {
            const raw = event.target.value;
            if (!/^\d*[.,]?\d*$/.test(raw)) return;
            setDraft(raw);
            commit(raw);
          }}
          onBlur={(event) => {
            setEditing(false);
            setDraft(String(commit(event.target.value)));
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
        />
        <button type="button" onClick={() => bump(1)} disabled={value >= max} aria-label={`${label} +`}>+</button>
      </span>
    </div>
  );
}

/**
 * Quản lý & in nhãn QR cho từng ô kệ (chỉ quản trị).
 *
 * Chọn kho → chọn dãy (hoặc tất cả) → chọn số cột / số hàng trên tờ A4 → xem trước rồi in.
 * Kích thước tem do số cột/hàng quyết định, nên muốn tem nhỏ in nhiều thì tăng số cột/hàng.
 */
export default function QrCodePage({ active = true }) {
  const { t } = useI18n();
  const [sheets, setSheets] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [wh, setWh] = useState('F3');
  /* Dãy đang chọn: rỗng = in cả kho. */
  const [picked, setPicked] = useState([]);
  const [cols, setCols] = useState(4);
  const [rows, setRows] = useState(6);
  /* Khoảng cách ngang và dọc chỉnh riêng. */
  const [gapX, setGapX] = useState(1);
  const [gapY, setGapY] = useState(1);
  const [base, setBase] = useState(DEFAULT_BASE);
  const [pageNo, setPageNo] = useState(1);
  const [progress, setProgress] = useState(null);
  const [actionSlot, setActionSlot] = useState(null);
  const holderRef = useRef(null);
  const [scale, setScale] = useState(0.5);

  useEffect(() => {
    setActionSlot(document.getElementById('swh-header-slot'));
  }, []);

  useEffect(() => {
    try { localStorage.setItem(BASE_KEY, base); } catch { /* bỏ qua */ }
  }, [base]);

  const load = useCallback((signal, silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    api.qrLabels(signal)
      .then((result) => setSheets(result.warehouses ?? []))
      .catch((err) => {
        if (err.name !== 'AbortError') setError(err.message);
      })
      .finally(() => {
        if (!silent) setLoading(false);
      });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const sheet = useMemo(
    () => sheets?.find((item) => item.wh === wh) ?? null,
    [sheets, wh],
  );
  const grid = useMemo(() => buildGrid({ cols, rows, gapX, gapY }), [cols, rows, gapX, gapY]);
  const baseLocal = baseLooksLocal(base.trim());

  /** Danh sách tem của phạm vi đang chọn, đúng thứ tự đi dán (dãy → tầng → ô). */
  const labels = useMemo(() => {
    if (!sheet) return [];
    const list = [];
    sheet.racks.forEach((rack) => {
      if (picked.length && !picked.includes(rack.code)) return;
      rack.cells.forEach((cell) => {
        list.push({ loc: cell.loc });
      });
    });
    return list;
  }, [sheet, picked]);

  /* Dãy gom theo chữ cái đầu (A, B, C…) để nhìn một cái là biết đang chọn dãy nào. */
  const rackGroups = useMemo(() => {
    const groups = new Map();
    (sheet?.racks ?? []).forEach((rack) => {
      const letter = (/^[A-Za-z]+/.exec(rack.code)?.[0] ?? '#').toUpperCase();
      if (!groups.has(letter)) groups.set(letter, []);
      groups.get(letter).push(rack);
    });
    return [...groups.entries()];
  }, [sheet]);

  const perPage = grid.perPage;
  const pages = Math.max(1, Math.ceil(labels.length / perPage));
  const safePage = Math.min(pageNo, pages);

  useEffect(() => {
    setPageNo(1);
  }, [wh, cols, rows, gapX, gapY, picked]);

  const pageLabels = useMemo(
    () => labels.slice((safePage - 1) * perPage, safePage * perPage),
    [labels, safePage, perPage],
  );

  /* Thu phóng bản xem trước cho vừa CẢ bề ngang và phần màn hình còn lại: tờ A4 thật rộng
     210mm, cao 297mm. Đo từ đúng mép trên của tờ tới đáy cửa sổ, trừ chỗ cho dòng ghi chú
     in ấn bên dưới — nhờ vậy cả khung xem trước nằm trọn, không bị cắt ở đáy. */
  useEffect(() => {
    const holder = holderRef.current;
    const stage = holder?.parentElement;
    if (!holder || !stage) return undefined;
    const apply = () => {
      const width = stage.clientWidth - 30;
      if (width <= 0) return;
      const room = window.innerHeight - holder.getBoundingClientRect().top - 54;
      /* Trần 600px: cao bằng phần điều khiển bên trái, nhờ vậy hai thẻ hai bên cân nhau và
         không thẻ nào bị bỏ trống một mảng lớn phía dưới. Tờ A4 vẫn đọc rõ từng ô. */
      const height = Math.max(220, Math.min(room, 600, window.innerHeight * 0.9));
      const fit = Math.min(width / PAPER_PX.w, height / PAPER_PX.h);
      setScale(Math.max(0.12, Math.min(1, fit)));
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(stage);
    window.addEventListener('resize', apply);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', apply);
    };
  }, []);

  const toggleRack = (code) => {
    setPicked((current) => (current.includes(code)
      ? current.filter((item) => item !== code)
      : [...current, code]));
  };

  /**
   * In: mở cửa sổ mới ngay khi bấm (để trình duyệt không chặn), rồi đổ tem vào cửa sổ đó
   * theo từng nhóm tờ. Nhờ vậy thấy tờ đầu hiện ra ngay chứ không phải chờ sinh xong cả nghìn tem.
   */
  const print = async () => {
    if (!labels.length || progress) return;
    const win = window.open('', '_blank');
    if (!win) {
      setError(t('qr.popupBlocked'));
      return;
    }
    const title = t('qr.docTitle', { wh });
    win.document.write(`<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>${title}</title>`
      + `<style>@page{size:A4;margin:0}html,body{margin:0;padding:0;background:#fff;`
      + '-webkit-print-color-adjust:exact;print-color-adjust:exact}'
      + '#qrp-wait{position:fixed;left:50%;top:16px;transform:translateX(-50%);padding:8px 16px;'
      + 'border-radius:99px;background:#241436;color:#fff;font:700 13px Arial;z-index:9}'
      + `${LABEL_CSS}`
      // Tờ in cao đúng 297mm nhưng làm tròn điểm ảnh hay đội lên vài phần mười mm,
      // đủ để sinh thêm một tờ trắng. Bớt 0,4mm cho chắc.
      + '#qrp-out .qrp-paper{height:296.6mm}'
      + '</style></head><body><div id="qrp-out"></div>'
      + `<div id="qrp-wait">${t('qr.printing')}</div></body></html>`);    win.document.close();

    const out = win.document.getElementById('qrp-out');
    const wait = win.document.getElementById('qrp-wait');
    setProgress({ done: 0, total: labels.length });
    try {
      let buffer = [];
      let pagesInBuffer = 0;
      const flush = () => {
        if (!buffer.length) return;
        out.insertAdjacentHTML('beforeend', buffer.join(''));
        buffer = [];
        pagesInBuffer = 0;
      };

      for (let start = 0; start < labels.length; start += perPage) {
        const chunk = labels.slice(start, start + perPage);
        const last = start + perPage >= labels.length;
        buffer.push(pageHtml(chunk, grid, base.trim(), last));
        pagesInBuffer += 1;
        if (pagesInBuffer >= PRINT_CHUNK_PAGES || last) {
          flush();
          const done = Math.min(start + perPage, labels.length);
          if (wait) wait.textContent = t('qr.printingPct', { pct: Math.round((done / labels.length) * 100) });
          setProgress({ done, total: labels.length });
          // Nhường 1 nhịp để trình duyệt kịp vẽ phần vừa thêm.
          await new Promise((resolve) => { setTimeout(resolve, 0); });
        }
      }
      flush();
      if (wait) wait.remove();
      win.focus();
      setTimeout(() => { win.print(); }, 250);
    } catch (err) {
      setError(err.message || t('qr.printFail'));
      win.close();
    } finally {
      setProgress(null);
    }
  };

  const refresh = () => load(undefined, false);
  const presetMatch = GRID_PRESETS.find((item) => item.cols === cols && item.rows === rows)?.id;

  return (
    <section className="qrp">
      <style>{LABEL_CSS}</style>

      {active && actionSlot && createPortal(
        <div className="db-head-actions">
          <button type="button" className="wh-zbtn is-text" onClick={refresh} disabled={loading} data-spin={loading}>
            <RotateCw size={13} />
            {t('qr.reload')}
          </button>
        </div>,
        actionSlot,
      )}

      <div className="qrp-panel">
        <div className="qrp-top">
          <b className="qrp-title"><QrCode size={15} />{t('qr.title')}</b>
        </div>

        <p className="qrp-sum">
          <i>{formatNumber(labels.length)}</i> {t('qr.statCells')}
          <span className="qrp-dot" />
          <i>{perPage}</i> {t('qr.statPerSheet')}
          <span className="qrp-dot" />
          <i>{formatNumber(pages)}</i> {t('qr.statSheets')}
          <span className="qrp-dot" />
          <i>{grid.w}×{grid.h}</i> mm
        </p>

        {error && <div className="qrp-error">{error}</div>}

        {/* Các nhóm điều khiển xếp dọc, nhãn ở trên ô: thẳng một mép trái, không lệch hàng. */}
        <div className="qrp-fields">
          <div className="qrp-field">
            <span className="qrp-label">{t('qr.wh')}</span>
            <div className="qrp-seg">
              {WH_ORDER.map((code) => (
                <button key={code} type="button" data-on={wh === code} onClick={() => setWh(code)}>
                  {code}
                  <b>{formatNumber(sheets?.find((item) => item.wh === code)?.total ?? 0)}</b>
                </button>
              ))}
            </div>
          </div>

          <div className="qrp-field">
            <span className="qrp-label">{t('qr.grid')}</span>
            <div className="qrp-seg">
              {GRID_PRESETS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-on={presetMatch === item.id}
                  onClick={() => { setCols(item.cols); setRows(item.rows); }}
                  title={`${item.cols} × ${item.rows} = ${item.cols * item.rows} ${t('qr.statPerSheet')}`}
                >
                  {item.cols}×{item.rows}
                </button>
              ))}
            </div>
          </div>

          <div className="qrp-field">
            <div className="qrp-count">
              <NumberBox label={t('qr.cols')} value={cols} min={1} max={10} step={1} onSet={setCols} />
              <NumberBox label={t('qr.rows')} value={rows} min={1} max={14} step={1} onSet={setRows} />
              <NumberBox label={t('qr.gapX')} value={gapX} min={0} max={10} step={0.5} onSet={setGapX} />
              <NumberBox label={t('qr.gapY')} value={gapY} min={0} max={10} step={0.5} onSet={setGapY} />
            </div>
          </div>

          <div className="qrp-field is-base">
            <span className="qrp-label">{t('qr.base')}</span>
            <div className="qrp-base">
              <input
                value={base}
                onChange={(event) => setBase(event.target.value)}
                placeholder={PUBLIC_BASE}
                spellCheck="false"
                autoComplete="off"
              />
              <button type="button" className="qrp-base-fix" onClick={() => setBase(PUBLIC_BASE)}>
                {t('qr.baseUse')}
              </button>
            </div>
          </div>
        </div>

        {baseLocal && (
          <div className="qrp-warn">
            {t('qr.baseWarn', { base: PUBLIC_BASE })}
          </div>
        )}

        {/* Dãy: mỗi chữ cái một hàng riêng, các ô trong hàng tự xuống dòng — dễ dò hơn. */}
        <div className="qrp-racks-block">
          <div className="qrp-racks-head">
            <span className="qrp-label">{t('qr.racks')}</span>
            <em>{t('qr.racksPicked', { n: picked.length || (sheet?.racks.length ?? 0) })}</em>
          </div>
          <div className="qrp-racks">
            <div className="qrp-rack-row">
              <button
                type="button"
                className="qrp-rack is-all"
                data-on={picked.length === 0}
                onClick={() => setPicked([])}
              >
                {t('qr.allRacks')}
              </button>
            </div>
            {rackGroups.map(([letter, list]) => (
              <div className="qrp-rack-row" key={letter}>
                <em>{letter}</em>
                <span className="qrp-rack-chips">
                  {list.map((rack) => (
                    <button
                      key={rack.code}
                      type="button"
                      className="qrp-rack"
                      data-on={picked.includes(rack.code)}
                      onClick={() => toggleRack(rack.code)}
                      title={`${rack.code} · ${formatNumber(rack.cells.length)} ${t('qr.cellsUnit')}`}
                    >
                      {rack.code}
                    </button>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Nút in nằm sát đáy thẻ, ngay trên dòng ghi chú in ấn. */}
        <div className="qrp-foot">
          <button
            type="button"
            className="qrp-print"
            onClick={print}
            disabled={!labels.length || Boolean(progress)}
          >
            <Printer size={15} />
            {progress ? t('qr.printingPct', { pct: Math.round((progress.done / Math.max(1, progress.total)) * 100) }) : t('qr.print')}
          </button>
          <p className="qrp-tip">{t('qr.tip')}</p>
        </div>
      </div>

      <div className="qrp-stage">
        <div className="qrp-stage-bar">
          <span className="qrp-stage-title">
            {t('qr.preview')}
            <em>{t('qr.previewPage', { n: safePage, total: pages })}</em>
          </span>
          <span className="qrp-pager">
            <button type="button" onClick={() => setPageNo(Math.max(1, safePage - 1))} disabled={safePage <= 1}>
              <ChevronLeft size={13} />
            </button>
            <b>{safePage} / {pages}</b>
            <button type="button" onClick={() => setPageNo(Math.min(pages, safePage + 1))} disabled={safePage >= pages}>
              <ChevronRight size={13} />
            </button>
          </span>
        </div>

        {loading && !sheet && <div className="qrp-loading">{t('qr.loading')}</div>}

        <div
          className="qrp-scale-box"
          ref={holderRef}
          style={{ height: PAPER_PX.h * scale, width: PAPER_PX.w * scale }}
        >
          <div
            className="qrp-paper"
            style={{ transform: `scale(${scale})`, width: PAPER_PX.w, height: PAPER_PX.h }}
          >
            <div
              className="qrp-grid"
              style={{
                '--cols': grid.cols,
                '--w': `${grid.w}mm`,
                '--h': `${grid.h}mm`,
                '--gapx': `${grid.gapX}mm`,
                '--gapy': `${grid.gapY}mm`,
                '--qr': `${grid.qr}mm`,
              }}
            >
              {pageLabels.map((label) => (
                <LabelPreview key={label.loc} label={label} grid={grid} base={base.trim()} />
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
