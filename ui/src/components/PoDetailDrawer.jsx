import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  X, Copy, ClipboardCheck, Boxes, CalendarDays, ChevronDown, Check, History,
  AlertTriangle, Scale, Warehouse,
} from 'lucide-react';

import StatusBadge from './StatusBadge.jsx';
import { api } from '../api.js';
import { shelfKeyOf } from '../lib/shelf.js';
import MatCode from './MatCode.jsx';
import {
  formatNumber,
  formatDate,
  formatDateTime,
  formatPercent,
  formatUsd,
  gapLabel,
  gapTone,
  gapNote,
} from '../lib/format.js';
import { useI18n } from '../lib/i18n.jsx';

/** Số lượng kèm đơn vị tính ngay sau số (PCS, M, KG…), đơn vị nhỏ và nhạt hơn. */
const formatQty = (qty, unit) => (
  <>
    {formatNumber(qty)}
    {unit ? <i className="pd-unit">{unit}</i> : null}
  </>
);

/** Số lô hiện sẵn trước khi phải bấm "xem tất cả". */
const LOT_PREVIEW = 6;

function Field({ label, value, mono = false }) {
  const empty = value === null || value === undefined || value === '' || value === '–';
  return (
    <div className="pd-field">
      <span className="pd-field-key">{label}</span>
      <span className={['pd-field-val', mono ? 'is-mono' : '', empty ? 'is-empty' : ''].filter(Boolean).join(' ')}>
        {empty ? '–' : value}
      </span>
    </div>
  );
}

export default function PoDetailDrawer({ row, onClose, onPutaway }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [putawayHint, setPutawayHint] = useState(false);
  /* null = đang tải, [] = chưa lên kệ */
  const [slots, setSlots] = useState(null);
  /* Lịch sử từng lần xếp: mỗi đợt một dòng (ngày, ô, số lượng). */
  const [logRows, setLogRows] = useState(null);
  /* Bảng lịch sử chưa tạo trên máy chủ thì ẩn hẳn khối này. */
  const [logReady, setLogReady] = useState(true);
  /* Số lô của dòng PO: { lots, count, qty } — lấy từ phiếu báo nhận hàng bên ERP. */
  const [lotsData, setLotsData] = useState(null);
  const [lotsOpen, setLotsOpen] = useState(false);
  const [tempsOpen, setTempsOpen] = useState(false);
  const slotKey = row ? shelfKeyOf(row) : '';

  /* Chiều cao cửa sổ được đo và ghim lại (thay vì để tự co giãn theo nội dung).
     Lý do: số lô / ô kệ / lịch sử về sau khi mở vài chục mili giây, nếu để chiều cao
     tự động thì hộp sẽ co rồi giãn — đúng cảm giác "giật" người dùng thấy. Ghim chiều
     cao + chuyển động mượt (CSS) thì hộp đứng yên, nội dung dài thì cuộn bên trong. */
  const pdRef = useRef(null);
  const innerRef = useRef(null);
  const [boxH, setBoxH] = useState(null);

  const measure = useCallback(() => {
    const pd = pdRef.current;
    const inner = innerRef.current;
    if (!pd || !inner) return;
    const head = pd.querySelector('.pd-head');
    const foot = pd.querySelector('.pd-foot');
    const body = pd.querySelector('.pd-body');
    if (!head || !foot || !body) return;
    const cs = getComputedStyle(body);
    const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const natural = head.offsetHeight + foot.offsetHeight + inner.offsetHeight + pad + 2;
    const max = Math.max(300, window.innerHeight - 32);
    setBoxH(Math.round(Math.min(natural, max)));
  }, []);

  /* Đo lại mỗi khi nội dung bên trong đổi kích thước (số lô về, danh sách dài ra…)
     và khi cửa sổ trình duyệt đổi kích thước. */
  useLayoutEffect(() => {
    const inner = innerRef.current;
    if (!inner) return undefined;
    measure();
    const ro = new ResizeObserver(() => measure());
    ro.observe(inner);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [measure]);

  useEffect(() => {
    if (!row) return undefined;
    setBoxH(null);
  }, [row]);

  useEffect(() => {
    if (!slotKey) return undefined;
    let alive = true;
    setSlots(null);
    setLogRows(null);
    api
      .slotsOf(slotKey)
      .then((result) => {
        if (alive) setSlots(Array.isArray(result?.slots) ? result.slots : []);
      })
      .catch(() => {
        if (alive) setSlots([]);
      });
    api
      .placementLog(slotKey)
      .then((result) => {
        if (!alive) return;
        setLogRows(Array.isArray(result?.items) ? result.items : []);
        setLogReady(result?.ready !== false);
      })
      .catch(() => {
        if (alive) setLogRows([]);
      });
    return () => {
      alive = false;
    };
  }, [slotKey]);

  useEffect(() => {
    if (!row?.po_no || !row?.mat_no) return undefined;
    let alive = true;
    setLotsData(null);
    setLotsOpen(false);
    setTempsOpen(false);
    api
      .lotsOf({ po_no: row.po_no, mat_no: row.mat_no })
      .then((result) => {
        if (!alive) return;
        setLotsData({
          lots: Array.isArray(result?.lots) ? result.lots : [],
          count: Number(result?.count) || 0,
          qty: Number(result?.qty) || 0,
          temps: Array.isArray(result?.temps) ? result.temps : [],
        });
      })
      .catch(() => {
        if (alive) setLotsData({ lots: [], count: 0, qty: 0, temps: [] });
      });
    return () => {
      alive = false;
    };
  }, [row?.po_no, row?.mat_no]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  useEffect(() => {
    setCopied(false);
    setPutawayHint(false);
  }, [row]);

  if (!row) return null;

  const poQty = Number(row.po_qty ?? 0);
  const received = Number(row.temp_rcv_qty ?? 0);
  const percent = poQty > 0 ? Math.min(Math.round((received / poQty) * 100), 100) : 0;
  const failValue = Number(row.r_total_fail_qty ?? 0);
  /* Số đã lên kệ (máy chủ gắn sẵn) + tỉ lệ so với số đặt. */
  const placedQty = Number(row.placed_qty ?? 0);
  const placedPercent = poQty > 0 ? Math.min(Math.round((placedQty / poQty) * 100), 100) : 0;
  const allFailZero = Number(row.total_fail_qty ?? 0) === 0
    && Number(row.fail_foc_qty ?? 0) === 0
    && Number(row.r_fail_qty ?? 0) === 0
    && Number(row.r_fail_foc_qty ?? 0) === 0;
  /* Đã kiểm = có hàng thực sự về (có số lượng tạm nhập hoặc có phiếu tạm nhập).
     Chưa về thì mọi chỉ số lỗi đều 0 một cách vô nghĩa — không được kết luận "không lỗi". */
  const inspected = received > 0 || (lotsData?.temps?.length ?? 0) > 0;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(row.po_no);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const lots = lotsData?.lots ?? [];
  const lotShown = lotsOpen ? lots : lots.slice(0, LOT_PREVIEW);
  const temps = lotsData?.temps ?? [];
  const tempShown = tempsOpen ? temps : temps.slice(0, LOT_PREVIEW);

  return (
    <div className="po-modal-root" role="dialog" aria-modal="true" aria-label={t('drawer.aria', { po: row.po_no })}>
      <div className="po-modal-backdrop" onClick={onClose} aria-hidden="true" />

      <div className="pd" ref={pdRef} style={boxH ? { height: `${boxH}px` } : undefined}>
        <header className="pd-head">
          <div className="pd-head-main">
            <span className="pd-eyebrow">{t('drawer.eyebrow')}</span>
            <h3 className="pd-no">{row.po_no}</h3>
            <div className="pd-head-tags">
              <span className="pd-idtag">ID #{row.po_id}</span>
              <StatusBadge
                status={row.status_po}
                iqc={row.iqc_result}
                qcPending={row.qc_pending}
              />
            </div>
          </div>
          <div className="pd-head-tools">
            <button
              type="button"
              className="pd-tool"
              onClick={copy}
              title={copied ? t('drawer.copied') : t('drawer.copy')}
              aria-label={copied ? t('drawer.copied') : t('drawer.copy')}
            >
              {copied ? <ClipboardCheck size={14} /> : <Copy size={14} />}
            </button>
            <button type="button" className="pd-tool" onClick={onClose} aria-label={t('drawer.closeAria')} title={t('drawer.close')}>
              <X size={15} />
            </button>
          </div>
        </header>

        <div className="pd-body">
          <div className="pd-inner" ref={innerRef}>
          <section className="pd-hero">
            <h4 className="pd-hero-name">{row.mat_name || '—'}</h4>
            <div className="pd-hero-meta">
              <MatCode code={row.mat_no} />
              <span className="pd-type">{row.mat_type || '—'}</span>
              {row.mat_type_desc ? <span className="pd-type-desc">{row.mat_type_desc}</span> : null}
            </div>
          </section>

          {/* 3 con số chính, tất cả đều là SỐ LƯỢNG của dòng PO: đặt / đã tạm nhập / đã lên kệ.
              Số lỗi không còn nằm ở đây — nó cùng họ với "% lỗi" nên đã gom xuống thẻ
              "Chất lượng hàng về" ngay dưới, để mọi chỉ số lỗi nằm cạnh nhau. */}
          <div className="pd-kpis">
            <div className="pd-kpi">
              <span className="pd-kpi-key">{t('col.qty')}</span>
              <b className="pd-kpi-val">{formatQty(row.po_qty, row.po_unit_no)}</b>
            </div>
            <div className="pd-kpi">
              <span className="pd-kpi-key">{t('drawer.onShelf')}</span>
              <b className="pd-kpi-val">{formatQty(placedQty, row.po_unit_no)}</b>
              <span className="pd-kpi-sub">{placedPercent}% {t('drawer.ofPo')}</span>
            </div>
            <div className="pd-kpi">
              <span className="pd-kpi-key">{t('drawer.notOnShelf')}</span>
              <b className="pd-kpi-val">{formatQty(Math.max(poQty - placedQty, 0), row.po_unit_no)}</b>
            </div>
          </div>

          {/* Chất lượng: 4 chỉ số lỗi nằm chung một thẻ, cùng kiểu trình bày.
              Trước đây "SL lỗi" đứng riêng trên hàng KPI còn "% lỗi hàng nhập", "% lỗi FOC"…
              trôi xuống cuối hộp thành một hàng chip rời — nhìn rời rạc, không so sánh được. */}
          <section className="pd-card pd-quality">
            <div className="pd-card-head">
              <h5>
                <AlertTriangle size={12} />
                {t('drawer.quality')}
              </h5>
              {/* "Không có hàng lỗi" chỉ được nói khi hàng đã thực sự về và đã kiểm.
                  Hàng chưa về (chưa có đơn tạm nhập, chưa nhận) thì ghi rõ là chưa kiểm,
                  để người xem không tưởng hàng đã kiểm mà không lỗi. */}
              {!inspected ? (
                <span className="pd-muted-tag">{t('drawer.notInspected')}</span>
              ) : allFailZero ? (
                <span className="pd-ok">{t('drawer.noFail')}</span>
              ) : null}
            </div>
            <div className="pd-q">
              <div className="pd-q-item" data-tone={failValue > 0 ? 'bad' : undefined}>
                <span className="pd-q-key">{t('col.failQty')}</span>
                <b className="pd-q-val">{formatNumber(row.total_fail_qty || 0)}</b>
                <span className="pd-q-sub">{formatPercent(row.r_total_fail_qty)} {t('drawer.overPo')}</span>
              </div>
              <div className="pd-q-item" data-tone={Number(row.fail_foc_qty) > 0 ? 'bad' : undefined}>
                <span className="pd-q-key">{t('col.failFocQty')}</span>
                <b className="pd-q-val">{formatNumber(row.fail_foc_qty || 0)}</b>
                <span className="pd-q-sub">{t('drawer.focUnit')}</span>
              </div>
              <div className="pd-q-item">
                <span className="pd-q-key">{t('col.failPctRcv')}</span>
                <b className="pd-q-val">{formatPercent(row.r_fail_qty)}</b>
                <span className="pd-q-sub">{t('drawer.overRcv')}</span>
              </div>
              <div className="pd-q-item">
                <span className="pd-q-key">{t('col.failPctFoc')}</span>
                <b className="pd-q-val">{formatPercent(row.r_fail_foc_qty)}</b>
                <span className="pd-q-sub">{t('drawer.overFoc')}</span>
              </div>
            </div>
          </section>

          {/* Đơn tạm nhập: một khối bảng có cột nhãn cố định nên mọi con số xếp thẳng hàng.
              Ba hàng: SL tạm nhập · Số lô · Phiếu. Tiền nằm góc phải tiêu đề.
              Không lặp lại tổng số lượng — hàng đầu đã có. */}
          <section className="pd-card pd-temps">
            <div className="pd-card-head">
              <h5>
                <Boxes size={12} />
                {t('drawer.temps')}
              </h5>
              {lotsData && Number(row.temp_rcv_usd) > 0 ? (
                <span className="pd-money">
                  <i>{t('drawer.value')}</i>
                  <b>{formatUsd(row.temp_rcv_usd)}</b>
                </span>
              ) : null}
            </div>

            {lotsData === null ? (
              <span className="pd-empty">{t('data.loading')}</span>
            ) : (
              <div className="pd-tg">
                {/* Tổng tạm nhập: bằng đúng tổng các phiếu bên dưới, nên khi chỉ có MỘT
                    phiếu thì không in lại số lượng ở dòng phiếu (tránh đọc hai lần một số). */}
                <div className="pd-tg-row">
                  <span className="pd-tg-key">{t('col.tempRcvQty')}</span>
                  <div className="pd-tg-main is-line">
                    <b className="pd-tg-val">{formatQty(received, row.temp_rcv_unit_no)}</b>
                    <span className="pd-tg-pct">
                      {temps.length > 1 ? `${temps.length} ${t('drawer.slipsUnit')} · ` : ''}
                      {percent}% {t('drawer.ofPo')}
                    </span>
                  </div>
                </div>

                <div className="pd-tg-row">
                  <span className="pd-tg-key">{t('drawer.slips')}</span>
                  <div className="pd-tg-main">
                    {temps.length === 0 ? (
                      <span className="pd-sub-note">{t('drawer.tempNone')}</span>
                    ) : (
                      <>
                        <div className="pd-receipts" data-open={tempsOpen}>
                          {tempShown.map((item) => (
                            <div className="pd-receipt" key={item.no}>
                              <span className="pd-receipt-no">{item.no}</span>
                              {item.done ? (
                                <span className="pd-receipt-ok" title={t('drawer.tempChecked')}>
                                  <Check size={10} />
                                </span>
                              ) : null}
                              {temps.length > 1 ? (
                                <span className="pd-receipt-qty">{formatNumber(item.qty)}<i>{item.unit}</i></span>
                              ) : null}
                              {item.at ? <span className="pd-receipt-at">{formatDate(item.at)}</span> : null}
                            </div>
                          ))}
                        </div>
                        {temps.length > LOT_PREVIEW && (
                          <button type="button" className="pd-lot-more" onClick={() => setTempsOpen((v) => !v)}>
                            <ChevronDown size={12} data-open={tempsOpen} />
                            {tempsOpen ? t('drawer.lotLess') : t('drawer.lotMore', { n: temps.length - LOT_PREVIEW })}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div className="pd-tg-row">
                  <span className="pd-tg-key">{t('drawer.lots')}</span>
                  <div className="pd-tg-main">
                    {lots.length === 0 ? (
                      <span className="pd-sub-note">{t('drawer.lotNoneShort')}</span>
                    ) : (
                      <>
                        <div className="pd-lotchips">
                          {lotShown.map((item) => (
                            <span
                              className="pd-lotchip"
                              key={item.lot}
                              data-on={item.checked || undefined}
                              title={[
                                item.lot,
                                item.at ? formatDate(item.at) : '',
                                item.checked ? t('drawer.lotChecked') : '',
                              ].filter(Boolean).join(' · ')}
                            >
                              <b>{item.lot}</b>
                              <i>{formatNumber(item.qty)}</i>
                              {item.checked ? <Check size={9} /> : null}
                            </span>
                          ))}
                        </div>
                        {lots.length > LOT_PREVIEW && (
                          <button type="button" className="pd-lot-more" onClick={() => setLotsOpen((v) => !v)}>
                            <ChevronDown size={12} data-open={lotsOpen} />
                            {lotsOpen ? t('drawer.lotLess') : t('drawer.lotMore', { n: lots.length - LOT_PREVIEW })}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}
          </section>

          <div className="pd-cols">
            <section className="pd-card">
              <div className="pd-card-head">
                <h5>
                  <CalendarDays size={12} />
                  {t('drawer.dates')}
                </h5>
              </div>
              <div className="pd-fields">
                <Field label={t('col.poDate')} value={formatDate(row.po_date)} />
                <Field label={t('col.tempRcvDate')} value={formatDateTime(row.temp_rcv_date)} />
                <Field label={t('col.supplierDate')} value={formatDate(row.su_reply_date)} />
                <Field label={t('col.pmcDate')} value={formatDate(row.pmc_date)} />
              </div>
            </section>

            <section className="pd-card">
              <div className="pd-card-head">
                <h5>
                  <Scale size={12} />
                  {t('drawer.gapTitle')}
                </h5>
              </div>
              <div className="pd-gaps">
                {[
                  { id: 'su', label: t('col.gap'), value: row.late_date, kind: 'su', received: Boolean(row.temp_rcv_date) },
                  { id: 'pmc', label: t('col.pmcGap'), value: row.gap_pmc_date, kind: 'pmc', received: true },
                ].map((gap) => (
                  <div className="pd-gap" key={gap.id}>
                    <span className="pd-gap-key">{gap.label}</span>
                    <span className="pd-gap-pill" data-tone={gapTone(gap.value)}>{gapLabel(gap.value)}</span>
                    <span className="pd-gap-note">{gapNote(gap.value, { kind: gap.kind, received: gap.received }) || '—'}</span>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* Ô kệ và lịch sử lên kệ nằm cạnh nhau trên màn hình rộng: cùng nói về "hàng đang
              ở đâu", xếp 2 cột để bớt khoảng trống và bớt chiều cao. */}
          <div className="pd-cols">
            <section className="pd-card">
              <div className="pd-card-head">
                <h5>
                  <Warehouse size={12} />
                  {t('wh.slotsTitle')}
                </h5>
                {slots && slots.length > 0 && (
                  <span className="pd-count">{slots.length} {t('wh.slotUnit')}</span>
                )}
              </div>
              {slots === null ? (
                <span className="pd-empty">{t('data.loading')}</span>
              ) : slots.length === 0 ? (
                <span className="pd-empty">{t('wh.noSlot')}</span>
              ) : (
                <div className="pd-slot-list">
                  {[...slots]
                    .sort((a, b) => ((a.on || '') <= (b.on || '') ? -1 : 1))
                    .map((slot) => {
                      const future = slot.on > new Date().toISOString().slice(0, 10);
                      return (
                        <div className="pd-slot" key={slot.loc}>
                          <span className="pd-slot-loc">{slot.loc}</span>
                          {/* Số lượng đang nằm trên ô. Ngày để ở cột lịch sử bên cạnh —
                              một ô có thể được xếp nhiều lần nên in một ngày ở đây là sai. */}
                          <span className="pd-slot-qty">
                            {formatNumber(slot.qty)}
                            {row.po_unit_no ? <i>{row.po_unit_no}</i> : null}
                          </span>
                          {future && <span className="pd-slot-note">{t('wh.reservedNote')}</span>}
                        </div>
                      );
                    })}
                </div>
              )}
            </section>

            <section className="pd-card">
              <div className="pd-card-head">
                <h5>
                  <History size={12} />
                  {t('wh.logTitle')}
                </h5>
                {logRows && logRows.length > 0 && (
                  <span className="pd-count">{logRows.length} {t('wh.logUnit')}</span>
                )}
              </div>
              {!logReady ? (
                <span className="pd-empty">{t('history.off')}</span>
              ) : logRows === null ? (
                <span className="pd-empty">{t('data.loading')}</span>
              ) : logRows.length === 0 ? (
                <span className="pd-empty">{t('drawer.noLog')}</span>
              ) : (
                <div className="pd-log-list">
                  {logRows.map((item, index) => (
                    <div className="pd-log" data-kind={item.kind} key={`${item.at || ''}-${index}`}>
                      <span className="pd-log-kind">{t(`wh.log.${item.kind}`)}</span>
                      <span className="pd-log-qty">{formatNumber(item.qty)}</span>
                      <span className="pd-log-loc">
                        {item.kind === 'move' && item.moved_to
                          ? `${item.loc} → ${item.moved_to}`
                          : item.loc}
                      </span>
                      <span className="pd-log-at">
                        {formatDate(item.placed_on || item.at)}
                        {item.placed_by ? <i>{item.placed_by}</i> : null}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Các chỉ số phụ đã gom vào thẻ "Chất lượng hàng về" ở trên. */}
          </div>
        </div>

        <footer className="pd-foot">
          {putawayHint && <span className="pd-foot-hint">{t('putaway.pending')}</span>}
          <span className="pd-foot-spacer" />
          <button type="button" className="pd-btn" onClick={onClose}>{t('drawer.close')}</button>
          <button
            type="button"
            className="pd-btn is-primary"
            onClick={() => {
              if (onPutaway) {
                onPutaway(row);
                return;
              }
              setPutawayHint(true);
              setTimeout(() => setPutawayHint(false), 2600);
            }}
          >
            <Boxes size={14} />
            {/* Đã có một phần trên kệ: nút nói rõ đây là lần xếp tiếp, không phải lần đầu. */}
            {t(Number(row?.placed_qty) > 0 ? 'putaway.buttonAgain' : 'putaway.button')}
          </button>
        </footer>
      </div>
    </div>
  );
}
