import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Printer, QrCode, RotateCw } from 'lucide-react';

import { api } from '../api.js';
import { LABEL_CSS, LABEL_PRESETS, WH_TONES, labelHtml, pageHtml, presetById } from '../lib/qr.js';
import { formatNumber } from '../lib/format.js';
import { useI18n } from '../lib/i18n.jsx';

/** Các kho đang có sơ đồ — trùng danh sách bên API. */
const WH_ORDER = ['F3', 'F7', 'F10'];

/** Kích thước tờ A4 (mm) quy ra px để canh bản xem trước cho vừa khung. */
const PX_PER_MM = 96 / 25.4;
const PAPER_PX = { w: 210 * PX_PER_MM, h: 297 * PX_PER_MM };

/**
 * Một tem trên bản xem trước. Dùng lại đúng hàm sinh tem của bản in (labelHtml + LABEL_CSS)
 * nên nhìn ở đây thế nào thì in ra thế ấy, không có chuyện lệch nhau.
 */
function LabelPreview({ label, size, qr }) {
  const html = useMemo(() => labelHtml({ ...label, size, qr }), [label, size, qr]);
  return <div className="qrp-lb-wrap" dangerouslySetInnerHTML={{ __html: html }} />;
}

/**
 * Quản lý & in nhãn QR cho từng ô kệ (chỉ quản trị).
 *
 * Chọn kho → chọn dãy (hoặc tất cả) → chọn cỡ tem, xem trước đúng một tờ A4 rồi in.
 */
export default function QrCodePage({ active = true }) {
  const { t } = useI18n();
  const [sheets, setSheets] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [wh, setWh] = useState('F3');
  /* Dãy đang chọn: rỗng = in cả kho. */
  const [picked, setPicked] = useState([]);
  const [presetId, setPresetId] = useState('sau');
  const [pageNo, setPageNo] = useState(1);
  const [progress, setProgress] = useState(null);
  const [actionSlot, setActionSlot] = useState(null);
  const holderRef = useRef(null);
  const [scale, setScale] = useState(0.5);

  useEffect(() => {
    setActionSlot(document.getElementById('swh-header-slot'));
  }, []);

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
  const preset = presetById(presetId);
  const tone = WH_TONES[wh] ?? '#7c5cff';

  /** Danh sách tem của phạm vi đang chọn, đúng thứ tự đi dán (dãy → tầng → ô). */
  const labels = useMemo(() => {
    if (!sheet) return [];
    const list = [];
    sheet.racks.forEach((rack) => {
      if (picked.length && !picked.includes(rack.code)) return;
      rack.cells.forEach((cell) => {
        list.push({ loc: cell.loc, tone });
      });
    });
    return list;
  }, [sheet, picked, tone]);

  const perPage = preset.perPage;
  const pages = Math.max(1, Math.ceil(labels.length / perPage));
  const safePage = Math.min(pageNo, pages);

  useEffect(() => {
    setPageNo(1);
  }, [wh, presetId, picked]);

  const pageLabels = useMemo(
    () => labels.slice((safePage - 1) * perPage, safePage * perPage),
    [labels, safePage, perPage],
  );

  /* Thu phóng bản xem trước cho vừa CẢ bề ngang và chiều cao khung: tờ A4 thật rộng 210mm,
     cao 297mm. Đo khung cha (khung này rộng đúng bằng tờ giấy đã thu nhỏ nên không tự đo được). */
  useEffect(() => {
    const holder = holderRef.current?.parentElement;
    if (!holder) return undefined;
    const apply = () => {
      const width = holder.clientWidth || 0;
      if (!width) return;
      const height = Math.min(window.innerHeight * 0.72, 860);
      const fit = Math.min((width - 2) / PAPER_PX.w, (height - 2) / PAPER_PX.h);
      setScale(Math.max(0.15, Math.min(1, fit)));
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(holder);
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
   * theo từng tờ. Nhờ vậy thấy tờ đầu hiện ra ngay chứ không phải chờ sinh xong cả nghìn tem.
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
      + `${LABEL_CSS}</style></head><body><div id="qrp-out"></div>`
      + `<div id="qrp-wait">${t('qr.printing')}</div></body></html>`);
    win.document.close();

    const out = win.document.getElementById('qrp-out');
    const wait = win.document.getElementById('qrp-wait');
    setProgress({ done: 0, total: labels.length });
    try {
      let made = 0;
      for (let start = 0; start < labels.length; start += perPage) {
        const chunk = labels.slice(start, start + perPage);
        const last = start + perPage >= labels.length;
        out.insertAdjacentHTML('beforeend', pageHtml(chunk, preset, last));
        made += 1;
        if (made % 10 === 0) {
          if (wait) wait.textContent = t('qr.printingPct', { pct: Math.round(((start + perPage) / labels.length) * 100) });
          setProgress({ done: Math.min(start + perPage, labels.length), total: labels.length });
          // Nhường 1 nhịp để trình duyệt kịp vẽ trang vừa thêm.
          await new Promise((resolve) => { setTimeout(resolve, 0); });
        }
      }
      if (wait) wait.remove();
      win.focus();
      setTimeout(() => { win.print(); }, 350);
    } catch (err) {
      setError(err.message || t('qr.printFail'));
      win.close();
    } finally {
      setProgress(null);
    }
  };

  const refresh = () => load(undefined, false);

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
          <span className="qrp-sum">
            <i>{formatNumber(labels.length)}</i> {t('qr.statCells')}
            <span className="qrp-dot" />
            <i>{perPage}</i> {t('qr.statPerSheet')}
            <span className="qrp-dot" />
            <i>{formatNumber(pages)}</i> {t('qr.statSheets')}
          </span>
          <button
            type="button"
            className="qrp-print"
            onClick={print}
            disabled={!labels.length || Boolean(progress)}
          >
            <Printer size={14} />
            {progress ? t('qr.printingPct', { pct: Math.round((progress.done / Math.max(1, progress.total)) * 100) }) : t('qr.print')}
          </button>
        </div>

        {error && <div className="qrp-error">{error}</div>}

        <div className="qrp-row">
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

        <div className="qrp-row">
          <span className="qrp-label">{t('qr.size')}</span>
          <div className="qrp-seg">
            {LABEL_PRESETS.map((item) => (
              <button
                key={item.id}
                type="button"
                data-on={presetId === item.id}
                onClick={() => setPresetId(item.id)}
                title={`${t(`qr.size.${item.id}`)} · ${item.w} × ${item.h} mm`}
              >
                {t(`qr.size.${item.id}`)}
              </button>
            ))}
          </div>
        </div>

        <div className="qrp-row is-racks">
          <span className="qrp-label">
            {t('qr.racks')}
            <em>{t('qr.racksPicked', { n: picked.length || (sheet?.racks.length ?? 0) })}</em>
          </span>
          <div className="qrp-racks">
            <button
              type="button"
              className="qrp-rack is-all"
              data-on={picked.length === 0}
              onClick={() => setPicked([])}
            >
              {t('qr.allRacks')}
            </button>
            {(sheet?.racks ?? []).map((rack) => (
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
          </div>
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
                '--cols': preset.cols,
                '--w': `${preset.w}mm`,
                '--h': `${preset.h}mm`,
                '--gap': `${preset.gap}mm`,
                '--qr': `${preset.qr}mm`,
              }}
            >
              {pageLabels.map((label) => (
                <LabelPreview key={label.loc} label={label} size={preset.id} qr={preset.qr} />
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
