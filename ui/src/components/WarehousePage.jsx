import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRightLeft, Boxes, ChevronDown, ClipboardCheck, Expand, RefreshCw, Search, Shrink, Trash2, X,
} from 'lucide-react';

import { api } from '../api.js';
import { useI18n } from '../lib/i18n.jsx';
import useAutoRefresh from '../lib/useAutoRefresh.js';
import { formatDate, formatNumber, formatUsd } from '../lib/format.js';
import RequestInboundModal from './RequestInboundModal.jsx';
import SettingsModal from './SettingsModal.jsx';
import ShelfMoveModal from './ShelfMoveModal.jsx';
import { RelChips } from './SlotRelChips.jsx';
import { cachedWh, invalidateWh, loadWh } from '../lib/slotCache.js';
import {
  colorHex, colorKeys, colorLabel, materialsText, WAREHOUSES, warehouseLabel, warehouseOfLoc, whLabel,
} from '../lib/warehouse.js';

/** Cột nhãn dãy nằm bên trái (<= cột này) là làn trái, bên phải là làn phải. */
const LANE_SPLIT = 16;
/** Khu G xếp mấy kệ một hàng trong làn — để cả sơ đồ vừa một màn hình, không sinh thanh cuộn. */
const G_ROW = 5;
/** Mức đầy: xanh lá → vàng → cam → đỏ. */
const fillLevel = (pct) => {
  if (pct >= 85) return 'full';
  if (pct >= 65) return 'high';
  if (pct >= 40) return 'mid';
  return 'low';
};

/** Bỏ dấu cách / gạch nối: gõ "a5313" hay "a5 3 13" vẫn ra "GIF3-A5-3-13". */
const squashText = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** So hai bảng "ô → danh sách PO" nhưng chỉ trên các ô của dãy đang xét. */
const sameOwnSlots = (own, a, b) => {
  if (a === b) return true;
  if (!a || !b) return false;
  return own.every((cell) => a[cell.loc] === b[cell.loc]);
};

/** Như trên, cho bảng "ô → % đầy" (0 và không có đều tính là 0). */
const sameOwnFill = (own, a, b) => {
  if (a === b) return true;
  if (!a || !b) return false;
  return own.every((cell) => (a[cell.loc] ?? 0) === (b[cell.loc] ?? 0));
};

/**
 * Thân một kệ: tách riêng và memo hoá để khi mở/đóng kệ (hoặc mở tất cả)
 * React không phải tạo lại hàng nghìn nút ô — đây là chỗ gây giật trước đây.
 */
const RackBody = memo(function RackBody({
  rack, own, rtl, mirror, slots, fill, matchedLocs, openLoc, flashLocs, onPick, lang,
}) {
  const { t } = useI18n();
  const layers = useMemo(
    () => [...new Set(own.map((cell) => cell.layer))].sort((a, b) => a - b),
    [own],
  );
  const perLayer = useMemo(() => layers.reduce((max, layer) => (
    Math.max(max, own.filter((cell) => cell.layer === layer).length)
  ), 1), [layers, own]);
  /** Số ô mỗi hàng: dãy khai báo `perRow` (kho F7: 20 ô bày thành 2 hàng 10 ô) thì theo khai báo. */
  const perRow = rack.perRow ? Math.min(rack.perRow, perLayer) : perLayer;
  /* Ô vừa xếp xong trên trang kho — khoanh sáng cho dễ nhìn ra. */
  const flashSet = useMemo(() => new Set(flashLocs ?? []), [flashLocs]);
  return (
    <>
      {layers.map((layer) => (
        /* mirror = soi gương cả hàng (nhãn tầng sang phải) theo LÀN, không theo hướng đánh số ô.
           Dãy chỉ có một tầng (kho F7) thì không in nhãn tầng nữa — đằng nào cũng chỉ một hàng. */
        <div className="wp-row" key={layer} data-rtl={mirror} data-single={layers.length === 1}>
          {layers.length > 1 && <span className="wp-lv">{t('wh.layerShort', { n: layer })}</span>}
          <div className="wp-slots" style={{ '--n': perRow }}>
            {own.filter((cell) => cell.layer === layer).slice().sort((a, b) => (
              rtl ? b.slot - a.slot : a.slot - b.slot
            )).map((cell) => {
              const bag = slots[cell.loc] ?? [];
              const hasGoods = bag.length > 0;
              // Ô trống thì luôn xám; chỉ ô có hàng mới hiện % đầy.
              const pct = hasGoods ? (fill[cell.loc] ?? 0) : 0;
              return (
                <button
                  key={cell.loc}
                  type="button"
                  className="wp-slot"
                  data-used={hasGoods}
                  data-hit={matchedLocs.has(cell.loc)}
                  data-loc={cell.loc}
                  data-open={cell.loc === openLoc}
                  data-flash={flashSet.has(cell.loc)}
                  data-fill={pct > 0}
                  data-level={fillLevel(pct)}
                  title={pct > 0 ? `${cell.loc} · ${pct}%` : cell.loc}
                  onClick={() => onPick(cell.loc)}
                >
                  <b className="wp-n">{cell.slot}</b>
                  {/* Mức đầy kiểu "pin": thanh nhỏ ở đáy ô, đầy dần theo % đã đo */}
                  {pct > 0 && <span className="wp-gauge" style={{ '--pct': pct }} aria-hidden="true" />}
                  {bag.length > 1 && <i>{bag.length}</i>}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      <div className="wp-rack-foot">
        {materialsText(rack, lang)}
      </div>
    </>
  );
}, (a, b) => (
  a.rack === b.rack
  && a.own === b.own
  && a.rtl === b.rtl
  && a.mirror === b.mirror
  /* So từng ô của dãy này thôi: lưu % đầy hay bỏ một PO chỉ làm đúng dãy đó vẽ lại,
     không kéo cả sơ đồ nghìn ô vẽ lại (nguyên nhân popup bị giật). */
  && sameOwnSlots(a.own, a.slots, b.slots)
  && sameOwnFill(a.own, a.fill, b.fill)
  && a.matchedLocs === b.matchedLocs
  && a.openLoc === b.openLoc
  && a.flashLocs === b.flashLocs
  && a.lang === b.lang
));

const EMPTY_CELLS = [];

/**
 * Chức năng "Yêu cầu nhập kho chính thức" CHƯA hoàn thiện: nút luôn ở trạng thái khoá
 * (tối/xám) cho tới khi làm xong luồng gửi + duyệt. Làm xong thì đổi thành `true`
 * để nút mở theo điều kiện kiểm hàng như bên dưới.
 */
const INBOUND_READY = false;

/**
 * Hộp "ô kệ" tách riêng khỏi trang kho: kéo thanh % đầy chỉ vẽ lại đúng hộp này,
 * không phải vẽ lại cả sơ đồ nghìn ô (mỗi bước kéo trước đây tốn ~70ms → thấy giật).
 */
const SlotDrawer = memo(function SlotDrawer({
  loc, cell, items, wh, filled, busy, inboundOk, today,
  onClose, onRemove, onMove, onSave, onRequestInbound, onOpenPeek,
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(filled);
  /** PO đang chờ xác nhận xoá (bấm thùng rác lần đầu chỉ hỏi lại). */
  const [armed, setArmed] = useState('');
  const saveTimer = useRef(0);
  const armTimer = useRef(0);

  useEffect(() => setDraft(filled), [filled]);
  useEffect(() => () => {
    clearTimeout(saveTimer.current);
    clearTimeout(armTimer.current);
  }, []);

  /* Xem từng lần lên kệ của MỘT dòng PO trong ô này. Trước đây dòng chỉ hiện số tổng và
     một ngày của lần nào đó — nhìn không biết hàng vào ô mấy lần, mỗi lần bao nhiêu. */
  /* Nhiều dòng có thể mở cùng lúc: người dùng so sánh được các đợt của nhiều PO. */
  const [openKeys, setOpenKeys] = useState(() => new Set());
  /** key → { loading, items, ready } — đọc lại theo nhu cầu, giữ trong hộp thoại. */
  const [histOf, setHistOf] = useState({});

  const toggleHist = (key) => {
    setOpenKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    if (histOf[key]) return;
    setHistOf((current) => ({ ...current, [key]: { loading: true, items: [], ready: true } }));
    api
      .placementLog(key)
      .then((result) => {
        setHistOf((current) => ({
          ...current,
          [key]: {
            loading: false,
            items: Array.isArray(result?.items) ? result.items : [],
            ready: result?.ready !== false,
          },
        }));
      })
      .catch(() => {
        setHistOf((current) => ({ ...current, [key]: { loading: false, items: [], ready: false } }));
      });
  };

  /* Dòng đi lên kệ TỪ DANH SÁCH TỒN KHO (máy chủ trả cờ `stock`, đọc từ add_flag = 3 / pn_no):
     trạng thái là "Tồn kho" và khoá VĨNH VIỄN nút yêu cầu nhập kho — kể cả sau này mở nút.
     Chỉ những PO còn lại mới gửi được. */
  const pending = items.filter((entry) => !entry.stock);
  const stockCount = items.length - pending.length;
  const allInspected = pending.length > 0 && pending.every((entry) => entry.inspect_state === 'done');
  const notInspected = pending.filter((entry) => entry.inspect_state !== 'done').length;

  /** Đổi % đầy: hiện ngay, chỉ ghi database sau khi ngừng kéo 0,4 giây. */
  const changeFill = (pct) => {
    const value = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    setDraft(value);
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => onSave(loc, value), 400);
  };

  /** Lên đạn nút xoá: 4 giây không bấm lại thì tự tắt. */
  const armRemove = (key) => {
    clearTimeout(armTimer.current);
    setArmed(key);
    armTimer.current = setTimeout(() => setArmed(''), 4000);
  };

  const level = draft ? fillLevel(draft) : 'none';

  return (
    <aside className="wh-drawer whd" role="dialog" aria-modal="true" aria-label={loc}>
      <header className="whd-head">
        <div className="whd-head-main">
          {/* Tên ô đọc đúng như trên sơ đồ kho, dưới là một dòng nhỏ giải thích */}
          <div className="whd-name-row">
            <code className="whd-code" key={loc}>{loc}</code>
            <span className="whd-tag">{items.length} PO</span>
            {items.length > 0 && (
              <span className="whd-tag is-fill" data-level={level}>
                {draft}% {t('wh.fillShort')}
              </span>
            )}
          </div>
          <span className="whd-sub">
            {t('wh.kWh')} {wh}
            <i>·</i>
            {t('wh.kRack')} {cell?.rack ?? '—'}
            <i>·</i>
            {t('wh.kLayer')} {cell?.layer ?? '—'}
            <i>·</i>
            {t('wh.kSlot')} {cell?.slot ?? '—'}
          </span>
          {/* Các ô kệ khác đang giữ cùng lô — bấm là xem chi tiết ô đó ngay bên trong. */}
          <RelChips items={items} wh={wh} loc={loc} onOpen={onOpenPeek} />
        </div>
        <button
          type="button"
          className="whd-tool"
          onClick={onClose}
          aria-label={t('wh.close')}
          title={t('wh.close')}
        >
          <X size={15} />
        </button>
      </header>

      <div className="whd-body">
        {/* Mức đầy: chỉ ô đang có hàng mới cần đo. Kéo là lưu luôn. */}
        {items.length > 0 && (
          <div className="whd-fill" data-level={level}>
            <div className="whd-fill-head">
              <span>{t('wh.fillTitle')}</span>
              <b>{draft}%</b>
            </div>
            <input
              type="range"
              min="0"
              max="100"
              step="5"
              value={draft}
              style={{ '--pct': `${draft}%` }}
              aria-label={t('wh.fillTitle')}
              onChange={(event) => changeFill(event.target.value)}
            />
            <div className="whd-fill-ticks">
              {[0, 25, 50, 75, 100].map((value) => (
                <button
                  key={value}
                  type="button"
                  className="whd-tick"
                  data-on={draft === value}
                  onClick={() => changeFill(value)}
                >
                  {value}%
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="whd-list">
          {items.length === 0 && (
            <div className="whd-empty">
              <span className="whd-empty-ic"><Boxes size={18} /></span>
              <b>{t('wh.slotEmpty')}</b>
              <span className="whd-empty-hint">{t('wh.slotEmptyHint')}</span>
            </div>
          )}
          {items.map((entry) => (
            <div
              className="whd-item"
              key={entry.key}
              style={entry.color && colorHex(entry.color) ? { '--sw': colorHex(entry.color) } : undefined}
            >
              {/* Hai nhóm con: dòng 1 = số PO + #ID + ngày (ngày ghim phải), dòng 2 = lô + kho.
                  Trên máy tính hai nhóm "tan" vào một hàng (display:contents); trên điện thoại
                  mỗi nhóm thành một hàng riêng nên ngày không bị đẩy xuống một mình. */}
              <div className="whd-item-top">
                <span className="whd-top-main">
                  <span className="whd-po">{entry.po_no}</span>
                  {/* Số ID in kiểu #123 cho gọn, không kèm chữ "ID" — đọc nhanh hơn trên điện thoại. */}
                  {entry.po_id != null && <span className="whd-id">#{entry.po_id}</span>}
                  {/* Ngày lên kệ chỉ đúng khi dòng được xếp MỘT lần. Xếp nhiều đợt thì
                      bảng wh_placements chỉ còn ngày của lần ghi cuối — hiện "3 lần"
                      và để người dùng mở mũi tên xem từng đợt cho khỏi sai. */}
                  {entry.times > 1 ? (
                    <span className="whd-date is-times" title={t('wh.timesTitle')}>
                      {entry.times} {t('wh.logUnit')}
                    </span>
                  ) : entry.on ? (
                    <span className="whd-date" data-future={entry.on > today}>{formatDate(entry.on)}</span>
                  ) : null}
                </span>
                <span className="whd-top-loc">
                  {/* Số lô nằm ngay trên dòng đầu, theo thứ tự: số PO → ID → lô → kho. */}
                  {entry.lot && <span className="whd-lot" title={t('wh.lotHint')}>{entry.lot}</span>}
                  {/* Kho ERP của dòng hàng (101/122/154/306) — mỗi PO có thể nằm kho khác nhau. */}
                  {entry.st_no && (
                    <span className="whd-wh" title={t('wh.stNoHint')}>
                      {t('wh.kWh')} {whLabel(entry.st_no, t)}
                    </span>
                  )}
                  {/* Mở danh sách các lần lên kệ của dòng này (mỗi lần một số lượng, một ngày). */}
                  <button
                    type="button"
                    className="whd-expand"
                    data-on={openKeys.has(entry.key)}
                    aria-expanded={openKeys.has(entry.key)}
                    title={t('wh.timesTitle')}
                    aria-label={t('wh.timesTitle')}
                    onClick={() => toggleHist(entry.key)}
                  >
                    <ChevronDown size={11} />
                  </button>
                </span>
              </div>

              <div className="whd-mat">
                <span className="whd-matno">{entry.mat_no}</span>
                <span className="whd-matname" title={entry.mat_name}>{entry.mat_name}</span>
              </div>

              {/* Hàng 1: số lượng đặt · số lượng trên ô · giá trị tiền · trạng thái kiểm của PO */}
              <div className="whd-chips">
                {/* Luôn hiện ô "số lượng đặt": PO thuộc loại đơn chưa có trong pur_order2
                    thì ghi "–" để người xem biết là thiếu dữ liệu, không phải bị ẩn. */}
                <span className="whd-chip">
                  <em>{entry.stock ? t('wh.stockQty') : t('wh.poQty')}</em>
                  {entry.stock
                    ? (entry.stock_qty == null
                      ? '–'
                      : `${formatNumber(entry.stock_qty)} ${entry.unit}`)
                    : entry.po_qty == null
                      ? '–'
                      : `${formatNumber(entry.po_qty)} ${entry.po_unit || entry.unit}`}
                </span>
                {entry.qty != null && (
                  <span className="whd-chip is-slot">
                    <em>{t('wh.qtyInSlot')}</em>
                    {formatNumber(entry.qty)} {entry.unit}
                  </span>
                )}
                <span className="whd-chip is-amt" title={t('wh.amtHint')}>
                  <em>{t('wh.amt')}</em>
                  {entry.usd_amt ? formatUsd(entry.usd_amt) : '–'}
                </span>
                {/* Hàng lên kệ từ danh sách tồn kho thì trạng thái là "Tồn kho"; còn lại hiện trạng thái kiểm. */}
                {entry.stock ? (
                  <span className="wh-inspect" data-state="stock" title={t('wh.stockHint')}>
                    {t('wh.stockStatus')}
                  </span>
                ) : entry.inspect_state && (
                  <span
                    className="wh-inspect"
                    data-state={entry.inspect_state}
                    title={t(`inspect.${entry.inspect_state}Hint`)}
                  >
                    {t(`inspect.${entry.inspect_state}`)}
                    {entry.inspect_at && (
                      <i className="wh-inspect-date">{formatDate(String(entry.inspect_at).slice(0, 10))}</i>
                    )}
                  </span>
                )}
              </div>

              {/* Hàng 2: quy cách đóng gói + màu + ghi chú (số lô đã nằm ở dòng đầu) */}
              {(entry.rolls != null || entry.boxes != null || colorLabel(entry.color, t)
                || entry.note) && (
                <div className="whd-chips is-meta">
                  {entry.rolls != null && (
                    <span className="whd-chip is-note">{t('wh.unitRollShort')} {formatNumber(entry.rolls)}</span>
                  )}
                  {entry.boxes != null && (
                    <span className="whd-chip is-note">{t('wh.unitBoxShort')} {formatNumber(entry.boxes)}</span>
                  )}
                  {colorLabel(entry.color, t) && (
                    <span className="whd-chip is-note">
                      {colorKeys(entry.color).map((key) => (
                        <i key={key} className="whd-dot" style={{ background: colorHex(key) || '#e6dcf4' }} />
                      ))}
                      {colorLabel(entry.color, t)}
                    </span>
                  )}
                  {entry.note && <span className="whd-chip is-note is-long">{entry.note}</span>}
                </div>
              )}

              {/* Từng lần lên kệ của dòng này: ngày · số lượng · từ ô nào sang (nếu là chuyển ô). */}
              {openKeys.has(entry.key) && (
                <div className="whd-hist">
                  {histOf[entry.key]?.loading && <div className="whd-hist-empty">{t('data.loading')}</div>}
                  {histOf[entry.key]?.ready === false && (
                    <div className="whd-hist-empty">{t('history.off')}</div>
                  )}
                  {histOf[entry.key] && !histOf[entry.key].loading
                    && histOf[entry.key].ready !== false
                    && histOf[entry.key].items.length === 0 && (
                    <div className="whd-hist-empty">{t('wh.timesEmpty')}</div>
                  )}
                  {(histOf[entry.key]?.items ?? []).map((log) => (
                    <div className="whd-hist-row" data-kind={log.kind} key={log.id ?? `${log.at}-${log.kind}`}>
                      <span className="whd-hist-kind">{t(`wh.log.${log.kind}`)}</span>
                      <span className="whd-hist-qty">{formatNumber(log.qty)} {entry.unit}</span>
                      <span className="whd-hist-loc">
                        {log.kind === 'move' && log.moved_to ? `${log.loc} → ${log.moved_to}` : log.loc}
                      </span>
                      <span className="whd-hist-at">
                        {formatDate(String(log.placed_on ?? log.at ?? '').slice(0, 10))}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Hai thao tác trên PO nằm ở CUỐI thẻ, canh phải — trước đây để ở dòng đầu
                  nên chen vào số PO/số lô, trên điện thoại nhìn rất chật. */}
              <div className="whd-item-foot">
                {/* Chuyển PO sang ô kệ khác — hiện chỉ mở giao diện chọn ô đích. */}
                <button
                  type="button"
                  className="whd-act"
                  onClick={() => onMove(entry)}
                  disabled={busy}
                  title={t('wh.moveBtn')}
                  aria-label={t('wh.moveBtn')}
                >
                  <ArrowRightLeft size={12} />
                  <span className="whd-act-t">{t('wh.moveShort')}</span>
                </button>
                {/* Bỏ PO khỏi kệ: bấm lần đầu nút CHUYỂN ĐỎ (không đổi chữ — đổi chữ làm
                    nút co giãn, nhìn như UI giật), dòng gợi ý ở chân hộp nhắc bấm lần nữa. */}
                <button
                  type="button"
                  className="whd-act is-danger"
                  data-armed={armed === entry.key}
                  onClick={() => {
                    if (armed === entry.key) {
                      clearTimeout(armTimer.current);
                      setArmed('');
                      onRemove(entry.key);
                    } else {
                      armRemove(entry.key);
                    }
                  }}
                  disabled={busy}
                  title={t('wh.removeOne')}
                  aria-label={t('wh.removeOne')}
                  aria-pressed={armed === entry.key}
                >
                  <Trash2 size={12} />
                  <span className="whd-act-t">{t('wh.removeShort')}</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Gửi yêu cầu nhập kho chính thức cho đúng các PO đang nằm trong ô này.
          PO đã có phiếu nhập kho (trạng thái "Tồn kho") bị loại khỏi danh sách gửi.
          Chức năng chưa hoàn thiện nên nút luôn khoá (INBOUND_READY = false). */}
      {items.length > 0 && (
        <footer className="whd-foot">
          {armed ? (
            <span className="whd-foot-hint is-armed">
              <Trash2 size={11} />
              {t('wh.removeConfirmHint')}
            </span>
          ) : (
            <span className="whd-foot-hint">
              {inboundOk || (!pending.length
                ? t('inbound.allStock')
                : !INBOUND_READY
                  ? t('inbound.pending')
                  : allInspected
                    ? t('inbound.sub')
                    : t('inbound.bySlot', { n: notInspected }))}
            </span>
          )}
          <button
            type="button"
            className="whd-btn is-primary"
            onClick={() => onRequestInbound(pending.map((entry) => ({ ...entry, loc })))}
            disabled={!INBOUND_READY || !allInspected}
            title={!pending.length
              ? t('inbound.allStockHint')
              : !INBOUND_READY
                ? t('inbound.pendingHint')
                : allInspected ? t('inbound.sub') : t('inbound.blocked')}
          >
            <ClipboardCheck size={13} />
            {t('inbound.title')}
            {stockCount > 0 && pending.length > 0 && (
              <i className="whd-btn-skip">{t('inbound.skipStock', { n: stockCount })}</i>
            )}
          </button>
        </footer>
      )}
    </aside>
  );
});

/** Ô kệ của một mã ô (GIF3-D1-1-1 / F7-1-1-1) — dùng cho ô mở lồng khi không có sơ đồ của khu đó. */
const cellOfLoc = (loc) => {
  const parts = String(loc || '').split('-');
  return parts.length >= 4
    ? { rack: parts[1], layer: parts[2], slot: parts[3] }
    : null;
};

/**
 * Chi tiết một ô kệ KHÁC, hiện ĐÈ NỘI DUNG vào đúng khung chi tiết đang mở (không mở thêm
 * lớp/trang mới). Vẫn là giao diện chi tiết ô (mức đầy, danh sách PO, chuyển/xoá, yêu cầu
 * nhập kho), tự tải dữ liệu của khu chứa ô đó, có nút quay lại ô trước.
 */
const PeekSlot = memo(function PeekSlot({
  wh, loc, today, onBack, onClose, onOpenPeek, onChanged, onRequestInbound,
}) {
  const key = `${wh}|${loc}`;
  /* Lấy đúng ô + mức đầy từ dữ liệu sơ đồ của kho chứa nó (ô có thể thuộc kho khác kho đang mở). */
  const snapOf = (data, at) => ({
    list: Array.isArray(data?.slots?.[at]) ? data.slots[at] : [],
    fill: Number(data?.fill?.[at]) || 0,
  });

  /* Đọc bộ nhớ ngay trong lúc vẽ: bấm sang ô cùng lô đã xem thì nội dung có sẵn tức thì,
     không còn cảnh "khung trống rồi phình ra" làm giật. */
  const [state, setState] = useState(() => {
    const snap = cachedWh(wh) ? snapOf(cachedWh(wh), loc) : null;
    return { key, items: snap ? snap.list : null, filled: snap ? snap.fill : 0 };
  });
  if (state.key !== key) {
    const snap = cachedWh(wh) ? snapOf(cachedWh(wh), loc) : null;
    setState({ key, items: snap ? snap.list : null, filled: snap ? snap.fill : 0 });
  }
  const { items, filled } = state;
  const [busy, setBusy] = useState(false);

  const apply = useCallback((snap) => {
    setState((prev) => ({ ...prev, items: snap.list, filled: snap.fill }));
  }, []);

  useEffect(() => {
    let alive = true;
    setBusy(false);
    loadWh(wh)
      .then((data) => { if (alive) apply(snapOf(data, loc)); })
      .catch(() => {});
    return () => { alive = false; };
  }, [wh, loc, apply]);

  /* Đọc lại sau khi ghi lỗi: trả khung về đúng dữ liệu thật thay vì số vừa đoán. */
  const reload = useCallback(async () => {
    const data = await loadWh(wh, { force: true });
    apply(snapOf(data, loc));
  }, [wh, loc, apply]);

  const saveFill = useCallback(async (locCode, pct) => {
    setState((prev) => ({ ...prev, filled: pct }));
    try {
      await api.setSlotFill(wh, locCode, pct);
      invalidateWh(wh);
    } catch {
      reload();
    }
  }, [wh, reload]);

  const removeOne = useCallback(async (locCode, key2) => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await api.removeFromShelfSlot(wh, locCode, [key2]);
      const left = result.items ?? [];
      invalidateWh(wh);
      apply({ list: left, fill: filled });
      if (left.length === 0) onBack();
      onChanged?.();
    } catch {
      reload();
    } finally {
      setBusy(false);
    }
  }, [wh, busy, filled, reload, apply, onBack, onChanged]);

  if (items === null) {
    /* Khung chờ phải cùng khuôn với khung thật: trước đây chỉ hiện một thanh tiêu đề
       rồi phình ra khi tải xong, nên mỗi lần bấm ô liên quan là một cú giật. */
    return (
      <aside className="whd wh-drawer is-loading" role="dialog" aria-modal="true" aria-label={loc}>
        <header className="whd-head">
          <div className="whd-head-main">
            <div className="whd-name-row">
              <code className="whd-code">{loc}</code>
              <span className="whd-tag">…</span>
            </div>
          </div>
        </header>
        <div className="whd-body">
          <div className="whd-skeleton" aria-hidden="true">
            <i /><i /><i />
          </div>
        </div>
      </aside>
    );
  }

  return (
    <SlotDrawer
      loc={loc}
      cell={cellOfLoc(loc)}
      items={items}
      wh={wh}
      filled={filled}
      busy={busy}
      inboundOk=""
      today={today}
      onClose={onClose}
      onSave={saveFill}
      onRemove={(key) => removeOne(loc, key)}
      onOpenPeek={onOpenPeek}
      onRequestInbound={onRequestInbound}
    />
  );
});

/**
 * Trang kho F3 — bản "card" vẽ theo đúng sơ đồ ngoài kho: hai làn kệ đối diện nhau,
 * khu G (kệ sắt dự phòng) nằm dưới. Mỗi dãy là một thẻ, bấm để mở ra xem từng ô,
 * bấm lần nữa để thu gọn cho gọn trang. Không phóng to / thu nhỏ.
 */
function WarehousePage({ reloadKey = 0, active = true, dataMode = 'db', focus = null, onChanged = null }) {  /* Hom nay (theo may nguoi dung) de biet o nao chi dang giu truoc cho hang chua ve. */
  const todayIso = (() => {
    const now = new Date();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 10);
  })();
  const { t, lang } = useI18n();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  /** Kho đang xem: F3 (kho thường) hoặc F10 (kho mới). */
  const [wh, setWh] = useState('F3');
  const [query, setQuery] = useState('');
  const [openLoc, setOpenLoc] = useState('');
  /**
   * Ô vừa được xếp hàng xong, khoanh sáng vài giây để người dùng nhìn ra chỗ vừa xếp.
   * Không mở ngăn kéo của ô đó — bảng đặt % đã có riêng ở bước 2 của hộp thoại xếp kệ.
   */
  const [flashLocs, setFlashLocs] = useState([]);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const [openRacks, setOpenRacks] = useState(() => new Set());
  /** Khu đang lọc ('' = xem tất cả). Bấm lại vào chip để bỏ lọc. */
  const [zoneFilter, setZoneFilter] = useState('');
  /** Đang mở hộp gửi yêu cầu nhập kho chính thức cho các PO trong ô kệ. */
  const [inboundItems, setInboundItems] = useState(null);
  /** Thông báo ngắn sau khi gửi yêu cầu thành công. */
  const [inboundOk, setInboundOk] = useState('');
  /**
   * PO đang dời sang ô khác: `{ entry, from }` (null = đóng).
   * Chọn ô đích trong hộp thoại riêng, giống cách "Lên kệ" chọn ô.
   */
  const [movePick, setMovePick] = useState(null);
  /** Mở hộp Cài đặt → Dãy kệ (khi hộp thoại chuyển ô báo chưa chọn dãy nào). */
  const [rackSettings, setRackSettings] = useState(false);
  /**
   * Dãy kệ của tôi, tải sẵn MỘT lần cho mỗi kho.
   * Hộp thoại "Chuyển ô kệ" cần danh sách này để dựng sơ đồ; tải sẵn ở đây thì mở hộp
   * là thấy đủ ô ngay, không phải hiện "đang tải" rồi giật một cái khi dữ liệu về.
   */
  const [myRacks, setMyRacks] = useState(null);
  /** Chỉ đổi state khi danh sách thật sự khác — tránh vẽ lại cả trang kho vô ích. */
  const applyMyRacks = useCallback((next) => {
    setMyRacks((prev) => {
      const list = Array.isArray(next) ? next : [];
      if (Array.isArray(prev) && prev.length === list.length && prev.every((v, i) => v === list[i])) return prev;
      return list;
    });
  }, []);
  const planRef = useRef(null);
  /** Sơ đồ kho nào đã tải rồi — đổi tab F3/F10 qua lại thì hiện ngay, không phải chờ. */
  const cacheRef = useRef(new Map());
  /** Dãy kệ đã từng mở: chỉ dãy đó mới dựng các ô bên trong, đóng lại vẫn giữ để không dựng lại. */
  const seenRef = useRef(new Set());
  /* Tự làm mới ngầm thì không bật lớp "đang tải" để sơ đồ không chớp */
  const silentRef = useRef(false);
  // Chỗ trống trên thanh tiêu đề (cạnh nút ngôn ngữ) để gắn nút "Tải lại".
  const [actionSlot, setActionSlot] = useState(null);
  useEffect(() => {
    setActionSlot(document.getElementById('swh-header-slot'));
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    /** Đã có bản tải trước đó thì hiện luôn rồi cập nhật ngầm — đổi tab không phải đợi. */
    const cached = cacheRef.current.get(wh);
    if (cached) setData(cached);
    const silent = silentRef.current || Boolean(cached);
    silentRef.current = false;
    if (!silent) setLoading(true);
    api.warehouse(wh, controller.signal)
      .then((result) => {
        /* Bấm sang kho khác trong lúc chờ: kết quả cũ về muộn không được ghi đè kho mới. */
        if (controller.signal.aborted) return;
        cacheRef.current.set(wh, result);
        setData(result);
      })
      .catch((err) => {
        if (err.name !== 'AbortError') setError(err.message);
      })
      .finally(() => {
        if (!silent && !controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [tick, reloadKey, dataMode, wh]);

  /** Lưới an toàn: nếu sơ đồ đang hiện không phải kho đang chọn thì tải lại kho đó. */
  useEffect(() => {
    if (data?.warehouse && wh && data.warehouse !== wh) setTick((value) => value + 1);
  }, [data, wh]);

  /* Dãy kệ của tôi: tải sẵn cùng lúc với sơ đồ kho để hộp thoại chuyển ô mở ra là đủ dữ liệu. */
  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    api.myRacks(wh, controller.signal)
      .then((result) => {
        if (alive) applyMyRacks(result?.racks);
      })
      .catch(() => {
        if (alive) applyMyRacks([]);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [wh, tick, applyMyRacks]);

  /** Tải sẵn kho còn lại để lần đầu bấm sang tab kia cũng không phải chờ. */
  useEffect(() => {
    if (!data?.layout?.map) return;
    WAREHOUSES
      .filter((code) => code !== wh && !cacheRef.current.has(code))
      .forEach((code) => {
        api.warehouse(code)
          .then((result) => cacheRef.current.set(code, result))
          .catch(() => {});
      });
  }, [data, wh]);

  /** Đổi kho thì đóng hết ô đang mở, bỏ lọc khu và ô đang xem cho khỏi lẫn của kho cũ. */
  useEffect(() => {
    setOpenRacks(new Set());
    setOpenLoc('');
    setZoneFilter('');
    setQuery('');
    setError('');
  }, [wh]);

  /** Bấm đổi kho: có sẵn sơ đồ thì hiện ngay; chưa có thì xoá sơ đồ cũ, hiện "đang tải". */
  const switchWh = (code) => {
    if (code === wh) return;
    const cached = cacheRef.current.get(code);
    setData(cached ?? null);
    setWh(code);
  };

  /* Ai đó xếp/gỡ hàng ở máy khác thì sơ đồ tự cập nhật; chỉ chạy khi đang mở trang kho. */
  useAutoRefresh(() => {
    silentRef.current = true;
    setTick((value) => value + 1);
  }, { intervalMs: 60000, enabled: active });

  useEffect(() => {
    if (!openLoc) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') setOpenLoc('');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openLoc]);

  /**
   * Sau khi xếp hàng xong, trang chủ chuyển sang đây kèm `focus = { loc, n }`:
   * mở đúng dãy kệ, mở ngăn kéo của ô đó để người dùng đặt luôn mức đầy.
   * `n` tăng mỗi lần xếp nên xếp lại cùng một ô vẫn mở lại được.
   */
  const handledFocus = useRef('');
  useEffect(() => {
    if (!focus?.loc) return;
    // Ô của kho nào thì mở đúng kho đó trước (GIF10-… → F10).
    const targetWh = warehouseOfLoc(focus.loc);
    if (targetWh && targetWh !== wh) {
      setWh(targetWh);
      return;
    }
    if (!data) return;
    const token = `${focus.loc}#${focus.n ?? 0}`;
    if (handledFocus.current === token) return;
    handledFocus.current = token;
    const cell = (data.layout?.map?.cells ?? []).find((item) => item.loc === focus.loc);
    if (cell) setOpenRacks((current) => new Set([...current, cell.rack]));
    /* Chỉ khoanh sáng ô, KHÔNG mở ngăn kéo: người dùng vừa bấm "Để sau" ở hộp thoại xếp kệ,
       mà ngăn kéo cũng là bảng đặt % đầy — mở ra nữa thành hai popup liền nhau. */
    setOpenLoc('');
    setFlashLocs((focus.locs ?? [focus.loc]).filter(Boolean));
    requestAnimationFrame(() => {
      if (cell) document.getElementById(`wp-rack-${cell.rack}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }, [focus, data, wh]);

  /* Các ô vừa xếp chỉ khoanh sáng một lúc rồi trả lại màu bình thường. */
  useEffect(() => {
    if (!flashLocs.length) return undefined;
    const timer = setTimeout(() => setFlashLocs([]), 6000);
    return () => clearTimeout(timer);
  }, [flashLocs]);


  const slots = useMemo(() => data?.slots ?? {}, [data]);
  const fill = useMemo(() => data?.fill ?? {}, [data]);
  /* Sơ đồ trong tab này vẫn vẽ đủ mọi dãy của kho. Việc chỉ hiện dãy mình quản lý
     chỉ áp dụng bên trong hộp thoại "Chuyển ô kệ" (ShelfMoveModal). */
  const map = useMemo(() => data?.layout?.map ?? null, [data]);
  const cells = useMemo(() => map?.cells ?? [], [map]);
  const zones = useMemo(() => data?.layout?.zones ?? [], [data]);

  /** Ô của từng dãy, xếp sẵn theo tầng rồi theo số ô. */
  const byRack = useMemo(() => {
    const bag = new Map();
    cells.forEach((cell) => {
      const list = bag.get(cell.rack);
      if (list) list.push(cell);
      else bag.set(cell.rack, [cell]);
    });
    bag.forEach((list) => list.sort((a, b) => (a.layer - b.layer) || (a.slot - b.slot)));
    return bag;
  }, [cells]);

  /** Chia dãy về hai làn như ngoài kho — khu G nằm luôn trong làn theo đúng cột của nó. */
  const layout = useMemo(() => {
    const racks = (map?.racks ?? []).filter((rack) => !zoneFilter || rack.zone === zoneFilter);
    const lane = (rack) => (rack.label.c <= LANE_SPLIT ? 'left' : 'right');
    const gLeft = racks.filter((rack) => rack.zone === 'G' && lane(rack) === 'left')
      .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
    const gRight = racks.filter((rack) => rack.zone === 'G' && lane(rack) === 'right')
      .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
    const plainLeft = racks.filter((rack) => rack.zone !== 'G' && lane(rack) === 'left')
      .sort((a, b) => a.label.r - b.label.r);
    const plainRight = racks.filter((rack) => rack.zone !== 'G' && lane(rack) === 'right')
      .sort((a, b) => a.label.r - b.label.r);
    /**
     * Hai mặt của cùng một "giá đôi" quay ra hai lối đi nên phải đứng ngang hàng nhau.
     * Làn nào thiếu mặt kệ ở một hàng (ví dụ C5/C6 không có kệ đối diện vì khu B chỉ
     * có B1–B4) thì chèn một khoảng trống đúng bằng chiều cao một kệ, để các dãy
     * phía dưới không bị đẩy lệch hàng so với bên kia.
     */
    const rowOf = (item) => (item.gap ? item.r : item.label.r);
    const padLane = (own, other) => {
      if (!own.length || !other.length) return own;
      const have = new Set(own.map((rack) => rack.label.r));
      const first = own[0].label.r;
      const last = own[own.length - 1].label.r;
      const holes = [...new Set(other
        .map((rack) => rack.label.r)
        .filter((r) => r > first && r < last && !have.has(r)))];
      if (!holes.length) return own;
      return [...own, ...holes.map((r) => ({ gap: true, r }))].sort((a, b) => rowOf(a) - rowOf(b));
    };
    const left = [...padLane(plainLeft, plainRight), ...gLeft];
    const right = [...padLane(plainRight, plainLeft), ...gRight];
    /**
     * Khu G xếp G_ROW kệ một hàng, và một hàng có thể nằm gọn trong một làn.
     * Gom nhóm đúng y như lúc vẽ (theo từng làn, mỗi hàng G_ROW kệ) để bấm nút
     * trên đường ray là mở/đóng cả hàng, không phải mở lẻ một kệ.
     */
    const gRows = new Map();
    [gLeft, gRight].forEach((list) => {
      for (let i = 0; i < list.length; i += G_ROW) {
        const codes = list.slice(i, i + G_ROW).map((rack) => rack.code);
        codes.forEach((code) => gRows.set(code, codes));
      }
    });
    return { left, right, gRows };
  }, [map, zoneFilter]);

  /** Nhóm kệ G theo hàng — dùng chung cho nút đường ray, ô tìm thấy và thẻ chi tiết. */
  const gRows = layout.gRows;

  const cellByLoc = useMemo(() => {
    const index = new Map();
    cells.forEach((cell) => index.set(cell.loc, cell));
    return index;
  }, [cells]);

  const usedCount = useMemo(
    () => cells.reduce((total, cell) => (slots[cell.loc]?.length ? total + 1 : total), 0),
    [cells, slots],
  );

  /* Tổng giá trị hàng đang nằm trên kệ (USD): server cộng sẵn theo cột usd_amt,
     máy khách cộng lại từ các dòng đang có để số khớp ngay sau khi lên kệ / bỏ hàng. */
  const shelfValue = useMemo(() => {
    const sum = Object.values(slots).reduce(
      (total, list) => total + (Array.isArray(list)
        ? list.reduce((sub, entry) => sub + (Number(entry?.usd_amt) || 0), 0)
        : 0),
      0,
    );
    if (sum > 0) return sum;
    return Number(data?.stats?.value) || 0;
  }, [slots, data]);

  const needle = query.trim().toLowerCase();
  const flat = squashText(needle);
  /** Gõ kèm tiền tố kho ("gif3-…") thì bỏ đi, còn lại so với mã ô rút gọn. */
  const needleBare = needle.replace(/^gif3[\s-]*/, '');
  const matches = useMemo(() => {
    if (!needle) return [];
    /** So khớp: ưu tiên chuỗi nguyên văn, sau đó tới bản bỏ dấu cách / gạch nối. */
    const flatOk = (text, full = text) => {
      const raw = String(text ?? '').toLowerCase();
      const whole = String(full ?? '').toLowerCase();
      if (raw.includes(needleBare) || whole.includes(needleBare)) return true;
      return flat.length >= 2 && (squashText(raw).includes(flat) || squashText(whole).includes(flat));
    };
    const hits = new Map();
    // 1) Theo mã ô — tìm được cả ô trống. Gõ "A3-3-12", "a3 3 12" hay "gif3a3312" đều ra.
    // So với mã rút gọn (bỏ "GIF3-" / "GIF10-") để gõ "g" chỉ ra khu G, không phải mọi ô.
    cells.forEach((cell) => {
      const short = cell.loc.replace(/^gif(?:3|10)-/i, '');
      if (flatOk(short)) {
        hits.set(cell.loc, { loc: cell.loc, list: slots[cell.loc] ?? [], hit: null });
      }
    });
    // 2) Theo số PO / mã NPL / tên NPL.
    Object.entries(slots).forEach(([loc, list]) => {
      const found = list.find((entry) => [entry.po_no, entry.mat_no, entry.mat_name]
        .some((value) => flatOk(String(value ?? ''))));
      if (!found) return;
      hits.set(loc, { loc, list, hit: found });
    });
    return [...hits.values()].sort((a, b) => a.loc.localeCompare(b.loc));
  }, [needle, needleBare, flat, slots, cells]);
  const matchedLocs = useMemo(() => new Set(matches.map((hit) => hit.loc)), [matches]);

  // Tìm ra ô nào thì tự mở dãy kệ chứa ô đó (khu G mở cả hàng).
  useEffect(() => {
    if (!matchedLocs.size) return;
    setOpenRacks((current) => {
      const next = new Set(current);
      matchedLocs.forEach((loc) => {
        const cell = cellByLoc.get(loc);
        if (cell) (gRows.get(cell.rack) ?? [cell.rack]).forEach((code) => next.add(code));
      });
      return next.size === current.size ? current : next;
    });
  }, [matchedLocs, cellByLoc, gRows]);

  // Tìm ra ô thì cuộn tới ô đầu tiên để thấy ngay ô nháy vàng (chờ kệ mở xong mới cuộn).
  useEffect(() => {
    const first = matches[0]?.loc;
    if (!needle || !first) return undefined;
    const timer = setTimeout(() => {
      const el = planRef.current?.querySelector(`[data-loc="${first}"]`);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 320);
    return () => clearTimeout(timer);
  }, [needle, matches]);

  // Mỗi lần gõ thêm một chữ: nháy lại viền các ô vừa tìm được (CSS chỉ chạy khi ô mới xuất hiện).
  useEffect(() => {
    const root = planRef.current;
    if (!needle || !root) return undefined;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    const timer = setTimeout(() => {
      root.querySelectorAll('.wp-slot[data-hit="true"]').forEach((el) => {
        el.animate(
          [
            { boxShadow: '0 0 0 2px rgba(240, 165, 30, 0.9)', backgroundColor: '#fff1cd' },
            { boxShadow: '0 0 0 8px rgba(240, 165, 30, 0.08)', backgroundColor: '#fffbf2' },
            { boxShadow: '0 0 0 2px rgba(240, 165, 30, 0.9)', backgroundColor: '#fff1cd' },
          ],
          { duration: 820, iterations: 3, easing: 'ease-in-out' },
        );
      });
    }, 70);
    return () => clearTimeout(timer);
  }, [needle, matches]);

  const animTimer = useRef(0);
  /** Chỉ kệ vừa bấm tay mới chạy hiệu ứng mở; mở hàng loạt thì bỏ qua để khỏi nhấp nháy. */
  const [animRack, setAnimRack] = useState('');

  const toggleRack = (code) => {
    const group = gRows.get(code) ?? [code];
    const willOpen = !group.every((item) => openRacks.has(item));
    setOpenRacks((current) => {
      const next = new Set(current);
      group.forEach((item) => (willOpen ? next.add(item) : next.delete(item)));
      return next;
    });
    clearTimeout(animTimer.current);
    setAnimRack(willOpen ? code : '');
    if (willOpen) animTimer.current = setTimeout(() => setAnimRack(''), 240);
  };

  /** Mở/đóng tất cả: bấm lại khi đã đúng trạng thái thì không làm gì (tránh giật). */
  const bulkOpen = (codes, open) => {
    const target = open ? codes : [];
    const same = openRacks.size === target.length && target.every((code) => openRacks.has(code));
    if (same) return;
    clearTimeout(animTimer.current);
    setAnimRack('');
    setOpenRacks(new Set(target));
  };

  const expandAll = () => bulkOpen((map?.racks ?? []).map((rack) => rack.code), true);
  const collapseAll = () => bulkOpen([], false);

  const openItems = useMemo(
    () => (openLoc ? (slots[openLoc] ?? []) : []),
    [openLoc, slots],
  );
  const openCell = openLoc ? cellByLoc.get(openLoc) : null;

  /* Ô kệ cùng lô: bấm là đổi nội dung ngay trong khung chi tiết đang mở (ngăn xếp ô đã xem,
     phần tử cuối là ô đang hiện). Không mở thêm lớp/trang mới. */
  const [peeks, setPeeks] = useState([]);
  const peekTop = peeks.length ? peeks[peeks.length - 1] : null;
  useEffect(() => setPeeks([]), [openLoc, wh]);
  const popPeek = useCallback(() => setPeeks((prev) => prev.slice(0, -1)), []);
  const closeAll = useCallback(() => {
    setPeeks([]);
    setOpenLoc('');
  }, []);
  const goPeek = useCallback((target) => {
    const key = `${target.wh}|${target.loc}`;
    const baseKey = `${wh}|${openLoc}`;
    setPeeks((prev) => {
      /* Bấm lại đúng ô đang mở ở khung gốc thì quay về khung gốc. */
      if (key === baseKey) return [];
      const at = prev.findIndex((peek) => `${peek.wh}|${peek.loc}` === key);
      if (at >= 0) return prev.slice(0, at + 1);
      const last = prev[prev.length - 1];
      if (last && `${last.wh}|${last.loc}` === key) return prev;
      return [...prev, target];
    });
  }, [wh, openLoc]);

  /** Mở hộp gửi yêu cầu nhập kho chính thức cho đúng các PO đang nằm trong ô. */
  const requestInbound = useCallback((list) => {
    setInboundOk('');
    setInboundItems(list);
  }, []);

  /**
   * Báo trang PO biết dữ liệu vừa đổi (đếm lại "PO đã lên kệ", tải lại danh sách).
   * GỘP các lần bấm liên tiếp thành MỘT lần tải: trước đây mỗi cú bỏ kệ / chuyển ô là một
   * lần tải lại cả danh sách PO + sơ đồ kho, bấm nhanh vài cái là cả trang đứng hình.
   */
  const changedTimer = useRef(0);
  const notifyChanged = useCallback(() => {
    if (!onChanged) return;
    clearTimeout(changedTimer.current);
    changedTimer.current = setTimeout(() => onChanged(), 700);
  }, [onChanged]);
  useEffect(() => () => clearTimeout(changedTimer.current), []);

  const removeOne = async (loc, key) => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await api.removeFromShelfSlot(wh, loc, [key]);
      setData((current) => {
        if (!current) return current;
        const next = { ...current.slots };
        const nextFill = { ...(current.fill ?? {}) };
        invalidateWh(wh);
        if ((result.items ?? []).length) next[loc] = result.items;
        else {
          delete next[loc];
          // Ô hết hàng thì bỏ luôn phần trăm đầy (backend cũng xoá).
          delete nextFill[loc];
        }
        return { ...current, slots: next, fill: nextFill, stats: result.warehouse ?? current.stats };
      });
      if (!(result.items ?? []).length) setOpenLoc('');
      /* Báo cho trang PO biết dữ liệu vừa đổi để đếm lại "PO đã lên kệ" và tải lại danh sách. */
      notifyChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const pickSlot = useCallback((loc) => setOpenLoc(loc), []);

  /** Mở hộp "Chuyển ô kệ" cho một PO; chọn ô đích trong hộp thoại đó. */
  const openMove = useCallback((entry, fromLoc) => {
    if (!entry?.key || !fromLoc) return;
    setMovePick({ entry, from: fromLoc });
    setOpenLoc('');
    /* Cập nhật ngầm danh sách dãy của tôi (phòng khi vừa đổi cấu hình kệ).
       Hộp thoại đã có sẵn bản cũ nên vẫn mở đủ ô ngay, không phải chờ. */
    api.myRacks(wh)
      .then((result) => applyMyRacks(result?.racks))
      .catch(() => {});
  }, [wh, applyMyRacks]);

  /** Dời xong: cập nhật sơ đồ, khoanh ô mới rồi mở ngăn kéo ô đó. */
  const movedDone = useCallback((result, toLoc) => {
    const fromLoc = result?.from ?? '';
    /* Dời PO xong thì bản nhớ của kho này đã cũ, bỏ đi để lần mở sau đọc số mới. */
    invalidateWh(wh);
    setData((current) => {
      if (!current) return current;
      const next = { ...current.slots };
      const nextFill = { ...(current.fill ?? {}) };
      if (fromLoc) {
        if ((result?.fromItems ?? []).length) next[fromLoc] = result.fromItems;
        else {
          delete next[fromLoc];
          // Ô cũ trống thì bỏ mức đầy, đừng để một ô không còn hàng mà bị khoá.
          delete nextFill[fromLoc];
        }
      }
      if ((result?.toItems ?? []).length) next[toLoc] = result.toItems;
      return { ...current, slots: next, fill: nextFill, stats: result?.warehouse ?? current.stats };
    });
    setMovePick(null);
    setFlashLocs([toLoc]);
    const cell = cellByLoc.get(toLoc);
    if (cell) setOpenRacks((current) => new Set([...current, cell.rack]));
    setOpenLoc(toLoc);
    notifyChanged();
  }, [wh, cellByLoc, notifyChanged]);
  /** Lưu mức đầy của ô đang mở (hộp thoại tự chờ 0,4s sau lần kéo cuối rồi mới gọi). */
  const saveFill = useCallback(async (loc, pct) => {
    if (!loc) return;
    try {
      await api.setSlotFill(wh, loc, pct);
      invalidateWh(wh);
      setData((current) => {
        if (!current) return current;
        const next = { ...(current.fill ?? {}) };
        if (pct > 0) next[loc] = pct;
        else delete next[loc];
        return { ...current, fill: next };
      });
    } catch (err) {
      setError(err.message);
    }
  }, [wh]);

  const renderRack = (rack, showChev = true) => {
    const own = byRack.get(rack.code) ?? EMPTY_CELLS;
    const isOpen = openRacks.has(rack.code);
    /**
     * Chỉ dựng các ô bên trong với dãy đã từng mở. Sơ đồ có hàng nghìn ô, dựng hết
     * một lượt là nguyên nhân chính khiến mở trang / đổi kho phải chờ.
     */
    if (isOpen) seenRef.current.add(rack.code);
    const showBody = isOpen || seenRef.current.has(rack.code);
    /**
     * Hai thứ khác nhau, đừng dùng lẫn:
     * - `rtl`  = hướng đánh số ô bên trong kệ (theo dữ liệu `dir`, giống file Excel).
     * - `mirror` = soi gương cả hàng kệ theo LÀN: làn phải thì mã kệ + số ô dồn sang phải.
     *   F3 dùng làn để soi gương (giống cách vẽ trong Excel); F10 giữ như cũ.
     */
    const laneRight = rack.label.c > LANE_SPLIT;
    const rtl = rack.dir ? rack.dir === 'rtl' : laneRight;
    const mirror = wh === 'F3' ? laneRight : rtl;
    const used = own.filter((cell) => (slots[cell.loc]?.length ?? 0) > 0).length;
    const pct = own.length ? Math.round((used / own.length) * 100) : 0;
    /* Chỉ dãy chứa ô đang mở mới nhận openLoc, các dãy khác nhận '' — nhờ vậy mở/đóng
       popup không làm cả sơ đồ vẽ lại (mỗi lần vẽ lại nghìn ô là một nhịp giật). */
    const myOpenLoc = openLoc && own.some((cell) => cell.loc === openLoc) ? openLoc : '';
    return (
      <section
        key={rack.code}
        className="wp-rack"
        data-zone={rack.zone}
        data-open={isOpen}
        data-chev={showChev}
        data-anim={animRack === rack.code ? 'true' : undefined}
        id={`wp-rack-${rack.code}`}
      >
        <button
          type="button"
          className="wp-rack-head"
          data-rtl={mirror}
          aria-expanded={isOpen}
          onClick={() => toggleRack(rack.code)}
          title={materialsText(rack, lang)}
        >
          <span className="wp-bar" />
          <b className="wp-code">{rack.code}</b>
          <span className="wp-meta">{t('wh.rackSlots', { n: own.length })}</span>
          <span className="wp-track" aria-hidden="true"><i style={{ width: `${pct}%` }} /></span>
          <span className="wp-count" data-full={used === own.length && used > 0}>{used}/{own.length}</span>
          {showChev && <ChevronDown size={13} className="wp-chev" />}
        </button>

        {/* Dãy từng mở thì giữ sẵn phần thân để đóng/mở chỉ là chuyển chiều cao → mượt */}
        {showBody && (
          <div className="wp-rack-body is-anim" data-open={isOpen} inert={!isOpen || undefined}>
            <div className="wp-rack-body-in">
              <RackBody
                rack={rack}
                own={own}
                rtl={rtl}
                mirror={mirror}
                slots={slots}
                fill={fill}
                matchedLocs={matchedLocs}
                openLoc={myOpenLoc}
                flashLocs={flashLocs}
                onPick={pickSlot}
                lang={lang}
              />
            </div>
          </div>
        )}
      </section>
    );
  };

  const zoneLabel = (code) => {
    const zone = zones.find((item) => item.code === code);
    return zone ? warehouseLabel(zone, lang) : code;
  };

  /**
   * Một làn kệ: cột nút tròn bên cạnh (1 nút mỗi kệ) nối với nhau bằng đường mảnh.
   * Nhãn khu: làn trái "A Khu vải thường" (mã trước), làn phải soi gương "Khu vải FR C".
   */
  const renderLane = (racks, side) => {
    const out = [];
    const mirrored = side === 'right';
    let lastZone = '';
    /**
     * Một khu có thể nằm ở cả hai làn (ví dụ D15–D18 một bên, D1–D14 bên đối diện).
     * Nhãn khu chỉ in một lần; làn còn lại ghi "tiếp" cho biết vẫn là khu đó,
     * không in lại tên khu làm người xem tưởng có hai khu khác nhau.
     */
    const pushGroupHead = (zone) => {
      out.push(<span className="wp-rail-slot" key={`rs-${side}-${zone}`} />);
      out.push(
        <div className="wp-group" key={`group-${side}-${zone}`} data-zone={zone} data-mirror={mirrored}>
          {mirrored ? (
            <>
              <span>{zoneLabel(zone)}</span>
              <b>{zone}</b>
            </>
          ) : (
            <>
              <b>{zone}</b>
              <span>{zoneLabel(zone)}</span>
            </>
          )}
        </div>,
      );
    };
    let i = 0;
    while (i < racks.length) {
      const rack = racks[i];
      /** Hàng trống để bù chỗ thiếu mặt kệ — giữ hai làn thẳng hàng nhau. */
      if (rack.gap) {
        out.push(<span className="wp-rail-slot" key={`rail-gap-${rack.r}`} />);
        out.push(<div className="wp-gap" key={`gap-${rack.r}`} />);
        i += 1;
        continue;
      }
      if (rack.zone !== lastZone) {
        lastZone = rack.zone;
        pushGroupHead(rack.zone);
      }
      /** Khu G: 3 kệ một hàng cho gọn (không sinh thanh cuộn), vẫn nằm trên đường ray. */
      if (rack.zone === 'G') {
        const chunk = [];
        while (i < racks.length && racks[i].zone === 'G' && chunk.length < G_ROW) {
          chunk.push(racks[i]);
          i += 1;
        }
        const codes = chunk.map((item) => item.code);
        const rowOpen = codes.every((code) => openRacks.has(code));
        out.push(
          <span className="wp-rail-slot" key={`rail-${codes[0]}`}>
            <button
              type="button"
              className="wp-rail-btn"
              data-open={rowOpen}
              title={`${codes[0]}–${codes[codes.length - 1]} · ${t(rowOpen ? 'wh.collapseAll' : 'wh.expandAll')}`}
              aria-label={`${codes[0]}–${codes[codes.length - 1]}`}
              aria-expanded={rowOpen}
              onClick={() => toggleRack(codes[0])}
            >
              <ChevronDown size={11} />
            </button>
          </span>,
        );
        out.push(
          <div className="wp-g-row" key={`grow-${codes[0]}`}>
            {chunk.map((item) => renderRack(item, false))}
          </div>,
        );
        continue;
      }
      const isOpen = openRacks.has(rack.code);
      out.push(
        <span className="wp-rail-slot" key={`rail-${rack.code}`}>
          <button
            type="button"
            className="wp-rail-btn"
            data-open={isOpen}
            title={`${rack.code} · ${t(isOpen ? 'wh.collapseAll' : 'wh.expandAll')}`}
            aria-label={`${rack.code} · ${t(isOpen ? 'wh.collapseAll' : 'wh.expandAll')}`}
            aria-expanded={isOpen}
            onClick={() => toggleRack(rack.code)}
          >
            <ChevronDown size={11} />
          </button>
        </span>,
      );
      out.push(renderRack(rack, false));
      i += 1;
    }
    return out;
  };

  return (
    <div className="wh-page wh-page-cards">
      {active && actionSlot && createPortal(
        <div className="db-head-actions">
          <button
            type="button"
            className="wh-zbtn is-text"
            title={t('wh.refreshHint')}
            data-spin={loading}
            onClick={() => setTick((value) => value + 1)}
            disabled={loading}
          >
            <RefreshCw size={13} />
            {t('wh.refresh')}
          </button>
        </div>,
        actionSlot,
      )}
      <div className="wh-toolbar">
        {/* Chọn kho: F3 là kho đang chạy, F10 là kho mới — mỗi kho có sơ đồ riêng. */}
        <div className="wh-whs" role="group" aria-label={t('wh.whPick')} title={t('wh.whPick')}>
          {WAREHOUSES.map((code) => (
            <button
              key={code}
              type="button"
              className="wh-wh"
              data-on={wh === code}
              aria-pressed={wh === code}
              onClick={() => switchWh(code)}
            >
              {t('wh.whName', { wh: code })}
            </button>
          ))}
        </div>
        <div className="wh-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={query}
            placeholder={t('wh.searchPh')}
            aria-label={t('wh.searchPh')}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button type="button" className="wh-search-x" onClick={() => setQuery('')} aria-label={t('wh.clearSearch')}>
              <X size={12} />
            </button>
          )}
        </div>
        <div className="wh-zones">
          {zones.map((item) => (
            <button
              key={item.code}
              type="button"
              className="wh-zone"
              data-zone={item.code}
              data-on={zoneFilter === item.code}
              aria-pressed={zoneFilter === item.code}
              title={zoneFilter === item.code ? t('wh.zoneClear') : t('wh.zonePick')}
              onClick={() => {
                // Bấm lần nữa vào khu đang chọn = xem lại tất cả.
                setZoneFilter(zoneFilter === item.code ? '' : item.code);
              }}
            >
              <b>{item.code}</b>
              <span>{warehouseLabel(item, lang)}</span>
            </button>
          ))}
        </div>
      </div>

      {error && <div className="wh-error">{error}</div>}

      {/* Thống kê + chú giải màu + nút mở/đóng tất cả + tải lại, gọn trong một hàng */}
      <div className="wp-hint">
        <div className="wh-stats is-inline">
          <span className="wh-stat"><b>{formatNumber(cells.length)}</b> {t('wh.statSlots')}</span>
          <span className="wh-stat is-used"><b>{formatNumber(usedCount)}</b> {t('wh.statUsed')}</span>
          <span className="wh-stat is-free"><b>{formatNumber(cells.length - usedCount)}</b> {t('wh.statFree')}</span>
          {/* Tổng giá trị hàng đang nằm trên kệ: cộng cột usd_amt của mọi PO trên mọi ô. */}
          <span className="wh-stat is-value" title={t('wh.statValueHint')}>
            <b>{formatUsd(shelfValue)}</b> {t('wh.statValue')}
          </span>
        </div>
        <span className="wh-legend">
          <span><i data-kind="free" />{t('wh.free')}</span>
          <span><i data-kind="used" />{t('wh.usedLegend')}</span>
          <span><i data-kind="hit" />{t('wh.hitLegend')}</span>
          <span className="wh-legend-fill">
            <em>{t('wh.fillLegend')}</em>
            <i data-fill="low" title={t('wh.fillLow')} />
            <i data-fill="mid" title={t('wh.fillMid')} />
            <i data-fill="high" title={t('wh.fillHigh')} />
            <i data-fill="full" title={t('wh.fillFull')} />
          </span>
        </span>
        <span className="wp-hint-actions">
          <button type="button" className="wh-zbtn is-text" onClick={expandAll}>
            <Expand size={13} />
            {t('wh.expandAll')}
          </button>
          <button type="button" className="wh-zbtn is-text" onClick={collapseAll}>
            <Shrink size={13} />
            {t('wh.collapseAll')}
          </button>
        </span>
      </div>

      {needle && (
        <div className="wh-results">
          <div className="wh-results-head">{t('wh.resultCount', { n: matches.length })}</div>
          <div className="wh-results-list">
            {matches.slice(0, 40).map(({ loc, list, hit }) => (
              <button
                key={loc}
                type="button"
                className="wh-result"
                onClick={() => {
                  setOpenLoc(loc);
                  const cell = cellByLoc.get(loc);
                  if (cell) {
                    const codes = gRows.get(cell.rack) ?? [cell.rack];
                    setOpenRacks((current) => {
                      const next = new Set(current);
                      codes.forEach((code) => next.add(code));
                      return next;
                    });
                    document.getElementById(`wp-rack-${cell.rack}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                  }
                }}
              >
                <code>{loc}</code>
                {/* Tìm theo mã ô thì chưa có "hit"; ô có hàng vẫn phải hiện số PO, không phải "ô trống". */}
                <span className="wh-result-po">{hit?.po_no ?? list[0]?.po_no ?? t('wh.slotEmptyShort')}</span>
                <span className="wh-result-name">{hit?.mat_name ?? list[0]?.mat_name ?? ''}</span>
                <span className="wh-result-count">{list.length > 0 ? `${list.length} PO` : ''}</span>
              </button>
            ))}
            {matches.length === 0 && <div className="wh-empty">{t('wh.noResult')}</div>}
          </div>
        </div>
      )}

      <div
        className="wp-plan"
        role="region"
        aria-label={t('wh.pageTitle', { wh })}
        ref={planRef}
      >
        {!map && <div className="wh-empty">{loading ? t('wh.loading') : t('wh.noResult')}</div>}

        {map && (
          <>
            <div className="wp-lanes" data-wh={wh} data-single={!layout.left.length || !layout.right.length}>
              {layout.left.length > 0 && (
                <div className="wp-lane">
                  <div className="wp-lane-list">{renderLane(layout.left, 'left')}</div>
                </div>
              )}
              {layout.left.length > 0 && layout.right.length > 0 && (
                <div className="wp-aisle" aria-hidden="true">
                  <span />
                </div>
              )}
              {layout.right.length > 0 && (
                <div className="wp-lane" data-side="right">
                  <div className="wp-lane-list">{renderLane(layout.right, 'right')}</div>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {openLoc && (
        <>
          <div className="wh-drawer-backdrop" onClick={closeAll} />
          {/* Chỉ MỘT khung chi tiết: bấm ô kệ cùng lô thì nội dung đổi ngay trong khung này,
              không mở thêm lớp/trang mới. Nút ← quay về ô trước đó. */}
          {peekTop ? (
            <PeekSlot
              wh={peekTop.wh}
              loc={peekTop.loc}
              today={todayIso}
              onBack={popPeek}
              onClose={closeAll}
              onOpenPeek={goPeek}
              onChanged={notifyChanged}
              onRequestInbound={requestInbound}
            />
          ) : (
            <SlotDrawer
              key={openLoc}
              loc={openLoc}
              cell={openCell}
              items={openItems}
              wh={wh}
              filled={fill[openLoc] ?? 0}
              busy={busy}
              inboundOk={inboundOk}
              today={todayIso}
              onClose={closeAll}
              onRemove={(key) => removeOne(openLoc, key)}
              onMove={(entry) => openMove(entry, openLoc)}
              onSave={saveFill}
              onRequestInbound={requestInbound}
              onOpenPeek={goPeek}
            />
          )}
        </>
      )}

      {/* Dời PO sang ô khác: hộp thoại có sơ đồ nhỏ, giống cách "Lên kệ" chọn ô */}
      {movePick && (
        <ShelfMoveModal
          entry={movePick.entry}
          fromLoc={movePick.from}
          wh={wh}
          layout={data}
          racks={myRacks}
          onClose={() => setMovePick(null)}
          onMoved={movedDone}
          onConfigureRacks={() => {
            setMovePick(null);
            setRackSettings(true);
          }}
        />
      )}

      {rackSettings && (
        <SettingsModal
          tab="racks"
          groups={[]}
          racks={[]}
          onSaveGroups={() => {}}
          onSaveRacks={() => {}}
          onClose={() => setRackSettings(false)}
        />
      )}


      {inboundItems && (
        <RequestInboundModal
          items={inboundItems}
          onClose={() => setInboundItems(null)}
          onSent={(result) => {
            setInboundItems(null);
            setInboundOk(t('inbound.sent', { n: result?.recipients?.length ?? 0 }));
          }}
        />
      )}
    </div>
  );
}

/* Sơ đồ kho giữ nguyên trong DOM khi chuyển tab: bọc memo để đổi bộ lọc bên danh sách PO
   không phải vẽ lại toàn bộ hàng nghìn ô. */
export default memo(WarehousePage);


