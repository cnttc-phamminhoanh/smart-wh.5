import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRightLeft, ChevronDown, LayoutGrid, Search, Warehouse, X } from 'lucide-react';

import { api } from '../api.js';
import { useI18n } from '../lib/i18n.jsx';
import { formatNumber } from '../lib/format.js';
import { warehouseLabel } from '../lib/warehouse.js';

/** "GIF3-A1-1-1" → "A1-1-1": trong hộp thoại chỉ cần phần đọc được. */
const shortLoc = (loc) => String(loc ?? '').replace(/^GIF(?:3|10)-/, '');
/** Bỏ dấu cách / gạch nối để gõ "b1213" vẫn ra "B1-2-13". */
const squash = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Hộp thoại "Chuyển ô kệ" — chọn ô đích trên sơ đồ thu nhỏ, giống cách "Lên kệ" chọn ô.
 *
 * Sơ đồ lấy luôn từ dữ liệu trang kho đã tải (`layout`) nên mở ra là thấy ngay.
 * Mỗi dãy thu gọn lại được; gõ mã ô vào ô tìm kiếm là sơ đồ tự mở dãy và nhảy tới ô đó.
 * Máy chủ chỉ đổi ô của dòng PO, nên số lượng / số lô / ghi chú vẫn nguyên.
 */
export default function ShelfMoveModal({
  entry, fromLoc, wh = 'F3', layout = null, racks: myRacksReady = null, onClose, onMoved, onConfigureRacks,
}) {
  const { t, lang } = useI18n();
  /* Trang kho đã tải sẵn sơ đồ thì truyền vào; mở từ danh sách PO (không có sơ đồ trong tay)
     thì hộp thoại tự tải — để mở từ đâu cũng thấy ô ngay, không phải vào kho trước. */
  const [ownMap, setOwnMap] = useState(null);
  const map = layout ?? ownMap;
  useEffect(() => {
    if (layout) return undefined;
    let alive = true;
    const controller = new AbortController();
    setOwnMap(null);
    api.warehouse(wh, controller.signal)
      .then((result) => {
        if (alive) setOwnMap(result ?? null);
      })
      .catch((err) => {
        if (alive && err.name !== 'AbortError') setOwnMap({});
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [layout, wh]);

  const [mine, setMine] = useState(() => (Array.isArray(myRacksReady) ? myRacksReady : null));
  const [error, setError] = useState('');
  const [target, setTarget] = useState('');
  /* Số lượng chuyển: mặc định là toàn bộ số đang nằm trong ô, sửa được để chuyển một phần. */
  const [qty, setQty] = useState(() => (entry?.qty != null ? String(entry.qty) : ''));
  const moveQty = useMemo(() => {
    const typed = Number(String(qty).replace(',', '.'));
    const total = Number(entry?.qty) || 0;
    if (!Number.isFinite(typed) || typed <= 0) return 0;
    return Math.min(typed, total);
  }, [qty, entry]);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState('');
  const [hoverInfo, setHoverInfo] = useState('');
  const [busy, setBusy] = useState(false);
  /* Phạm vi xem: chỉ các dãy mình quản lý, hay toàn bộ dãy trong kho.
     Toàn bộ dãy dùng cho trường hợp mượn tạm một ô của dãy khác. */
  const [scope, setScope] = useState('mine');
  /* Dãy nào đang mở. Mặc định mở sẵn dãy chứa PO đang chuyển. */
  const [openRacks, setOpenRacks] = useState(() => {
    const cell = (map?.layout?.map?.cells ?? []).find((item) => item.loc === fromLoc);
    return new Set(cell?.rack ? [cell.rack] : []);
  });
  const mapRef = useRef(null);

  /* Sơ đồ về muộn (tự tải khi mở từ danh sách PO): mở dãy đang chứa ô nguồn để thấy ngay
     hàng xóm của nó, không phải tự bấm mở dãy rồi mới chọn được ô đích. */
  useEffect(() => {
    const cell = (map?.layout?.map?.cells ?? []).find((item) => item.loc === fromLoc);
    if (!cell?.rack) return;
    setOpenRacks((current) => (current.size ? current : new Set([cell.rack])));
  }, [map, fromLoc]);

  useEffect(() => {
    /* Trang kho đã tải sẵn danh sách dãy của tôi thì dùng luôn — hộp thoại hiện đủ ô
       ngay từ khung hình đầu, không có màn "đang tải" rồi giật khi dữ liệu về. */
    if (Array.isArray(myRacksReady)) {
      setMine(myRacksReady);
      return undefined;
    }
    let alive = true;
    const controller = new AbortController();
    setMine(null);
    api.myRacks(wh, controller.signal)
      .then((result) => {
        if (alive) setMine(result?.racks ?? []);
      })
      .catch((err) => {
        if (alive && err.name !== 'AbortError') setMine([]);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [wh, myRacksReady]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const slots = useMemo(() => map?.slots ?? {}, [map]);
  const fill = useMemo(() => map?.fill ?? {}, [map]);
  const zones = useMemo(() => map?.layout?.zones ?? [], [map]);
  const allowed = useMemo(() => new Set(mine ?? []), [mine]);
  const ready = mine !== null;
  /* Chưa chọn dãy nào thì mở sẵn chế độ xem tất cả, để vẫn chuyển được hàng. */
  const noMine = ready && allowed.size === 0;
  const viewAll = scope === 'all' || noMine;
  const matNo = entry?.mat_no ?? '';

  /** Ô nhận được: không phải ô hiện tại và chưa bị đánh dấu đầy 100%. */
  const isOpenCell = (loc) => loc !== fromLoc && Number(fill[loc] ?? 0) < 100;

  /** Các dãy đang hiện, kèm ô đã xếp theo tầng — đúng thứ tự ngoài kho. */
  const racks = useMemo(() => {
    const cells = (map?.layout?.map?.cells ?? [])
      .filter((cell) => viewAll || allowed.has(cell.rack));
    const bag = new Map();
    cells.forEach((cell) => {
      const list = bag.get(cell.rack);
      if (list) list.push(cell);
      else bag.set(cell.rack, [cell]);
    });
    const meta = new Map((map?.layout?.map?.racks ?? []).map((rack) => [rack.code, rack]));
    return [...bag.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
      .map(([code, list]) => {
        const rack = meta.get(code) ?? { code, zone: '' };
        const layers = [...new Set(list.map((cell) => cell.layer))].sort((a, b) => a - b);
        const used = list.filter((cell) => (slots[cell.loc] ?? []).length).length;
        return {
          code,
          zone: rack.zone,
          /* Số ô mỗi hàng do sơ đồ khai báo (kho F7: 10 ô/hàng); không khai báo thì để trống. */
          perRow: rack.perRow ?? null,
          /* Dãy của người khác: chỉ để mượn tạm, hiện nhãn cho khỏi nhầm. */
          foreign: !allowed.has(code),
          used,
          total: list.length,
          rows: layers.map((layer) => ({
            layer,
            cells: list.filter((cell) => cell.layer === layer)
              .sort((a, b) => (rack.dir === 'rtl' ? b.slot - a.slot : a.slot - b.slot)),
          })),
        };
      });
  }, [map, allowed, slots, viewAll]);

  const freeCount = useMemo(
    () => racks.reduce((sum, rack) => sum + rack.rows.reduce(
      (n, row) => n + row.cells.filter((cell) => isOpenCell(cell.loc)).length, 0,
    ), 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [racks, fill],
  );

  /** Gợi ý: ô cùng mã NPL trước, rồi ô gần ô cũ nhất. */
  const hints = useMemo(() => {
    const from = (map?.layout?.map?.cells ?? []).find((cell) => cell.loc === fromLoc);
    const pool = racks.flatMap((rack) => rack.rows.flatMap((row) => row.cells
      .filter((cell) => isOpenCell(cell.loc))
      .map((cell) => ({ ...cell }))));
    const distance = (cell) => (
      (from && cell.rack !== from.rack ? 8 : 0)
      + Math.abs((cell.layer ?? 0) - (from?.layer ?? 0))
      + Math.abs((cell.slot ?? 0) - (from?.slot ?? 0)) * 0.5
    );
    const nearest = (list, take) => list.slice().sort((a, b) => distance(a) - distance(b)).slice(0, take);
    const same = pool.filter((cell) => matNo && (slots[cell.loc] ?? []).some((item) => item.mat_no === matNo));
    const empty = pool.filter((cell) => !(slots[cell.loc] ?? []).length);
    return [
      ...nearest(same, 2).map((cell) => ({ loc: cell.loc, kind: 'same' })),
      ...nearest(empty, 2).map((cell) => ({ loc: cell.loc, kind: 'free' })),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [racks, fill, slots, matNo, fromLoc, map]);

  const openRack = (code) => {
    if (!code) return;
    setOpenRacks((current) => (current.has(code) ? current : new Set([...current, code])));
  };

  const toggleRack = (code) => {
    setOpenRacks((current) => {
      const next = new Set(current);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  /** Bấm gợi ý: chọn ô và mở dãy của ô đó (việc cuộn do effect bên dưới lo). */
  const pick = (loc) => {
    setError('');
    setTarget(loc);
    const cell = (map?.layout?.map?.cells ?? []).find((item) => item.loc === loc);
    openRack(cell?.rack);
  };

  /* Cuộn tới ô vừa chọn / vừa tìm thấy — chạy sau khi dãy đã mở nên ô chắc chắn có trong DOM. */
  useEffect(() => {
    const loc = found || target;
    if (!loc) return;
    mapRef.current?.querySelector(`[data-loc="${loc}"]`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [found, target, openRacks]);

  /**
   * Ô tìm kiếm: gõ mã ô (đủ 2 ký tự) là mở đúng dãy và nhảy tới ô khớp đầu tiên.
   * Không bấm chọn — chỉ đưa tới đúng chỗ để người dùng tự quyết định.
   */
  const onSearch = (text) => {
    setQuery(text);
    setError('');
    const needle = squash(text);
    if (needle.length < 2) {
      setFound('');
      return;
    }
    let hit = null;
    racks.some((rack) => {
      const cell = rack.rows.flatMap((row) => row.cells)
        .find((item) => squash(item.loc).includes(needle) || squash(shortLoc(item.loc)).includes(needle));
      if (cell) hit = cell;
      return Boolean(cell);
    });
    if (!hit) {
      setFound('');
      return;
    }
    setFound(hit.loc);
    openRack(hit.rack);
  };

  const submit = async () => {
    if (!target || busy) return;
    const total = Number(entry?.qty) || 0;
    if (!(moveQty > 0)) {
      setError(t('wh.moveQtyErr', { n: formatNumber(total), unit: entry?.unit ?? '' }));
      return;
    }
    setBusy(true);
    setError('');
    try {
      /* Chuyển đủ thì gửi "cả dòng" như trước; chuyển một phần thì gửi kèm số lượng. */
      const partial = moveQty < total - 0.0005;
      const result = await api.moveOnShelf(wh, fromLoc, target, entry.key, partial ? moveQty : null);
      onMoved?.(result, target);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const zoneLabel = (code) => {
    const zone = zones.find((item) => item.code === code);
    return zone ? warehouseLabel(zone, lang) : '';
  };

  /* Chữ khi rê chuột: ô nào cũng phải nói rõ vì sao bấm được hay không. */
  const cellTitle = (cell, pct, full, bag) => {
    const head = shortLoc(cell.loc);
    if (cell.loc === fromLoc) return `${head} · ${t('wh.moveFromCell')}`;
    if (full) return `${head} · ${pct}% · ${t('wh.moveFullCell')}`;
    if (bag.length) return `${head} · ${pct}% · ${bag.length} PO`;
    return `${head} · ${t('wh.free')}`;
  };

  const searchMiss = squash(query).length >= 2 && !found;

  return (
    <div className="po-modal-root mvm-root" role="presentation">
      <div className="po-modal-backdrop" onClick={onClose} />
      <div className="place-modal mvm-modal" role="dialog" aria-modal="true" aria-label={t('wh.moveTitle')}>
        <header className="mvm-head">
          <div className="mvm-head-main">
            <h2>{t('wh.moveTitle')}</h2>
            <em>
              {entry?.po_no}
              {entry?.po_id != null ? ` · ID ${entry.po_id}` : ''}
              {' · '}
              {entry?.mat_no}
              {entry?.qty != null ? ` · ${formatNumber(entry.qty)} ${entry.unit ?? ''}` : ''}
            </em>
          </div>
          <button type="button" className="mvm-close" onClick={onClose} aria-label={t('wh.close')} title={t('wh.close')}>
            <X size={14} />
          </button>
        </header>

        {noMine && (
          <div className="mvm-need">
            <div className="pk-need-racks">
              <b>{t('wh.needRacksTitle')}</b>
              <span>{t('wh.needRacksSub')}</span>
              <button type="button" className="btn btn-primary" onClick={onConfigureRacks}>
                <LayoutGrid size={14} />
                {t('wh.needRacksOpen')}
              </button>
            </div>
          </div>
        )}

        <div className="mvm-pick">
          <span className="mvm-side">
            <em>{t('wh.moveFrom')}</em>
            <code>{shortLoc(fromLoc)}</code>
            <span className="mvm-mat" title={entry?.mat_name}>{entry?.mat_name}</span>
          </span>
          <span className="mvm-arrow" aria-hidden="true">→</span>
          <span className="mvm-side is-target" data-on={Boolean(target)}>
            <em>{t('wh.moveTo')}</em>
            {target
              ? <code key={target}>{shortLoc(target)}</code>
              : <span className="mvm-ask">{t('wh.movePickHint')}</span>}
          </span>
          <span className="mvm-free">{t('wh.moveFree', { n: formatNumber(freeCount) })}</span>
        </div>

        <div className="mvm-qty">
          <span className="mvm-qty-field">
            <span className="mvm-qty-key">{t('wh.moveQty')}</span>
            <input
              value={qty}
              inputMode="decimal"
              aria-label={t('wh.moveQty')}
              onChange={(event) => {
                setQty(String(event.target.value).replace(/[^\d.,]/g, '').slice(0, 12));
                setError('');
              }}
            />
            {entry?.unit && <em>{entry.unit}</em>}
          </span>
          <button
            type="button"
            className="mvm-all"
            onClick={() => {
              setQty(String(Number(entry?.qty) || 0));
              setError('');
            }}
            title={t('wh.moveQtyAllBtn')}
          >
            {t('wh.moveQtyAllBtn')}
          </button>
          <i className="mvm-qty-note">
            {Number(entry?.qty) > 0 && moveQty < Number(entry.qty) - 0.0005
              ? t('wh.moveQtyLeft', { n: formatNumber(Number(entry.qty) - moveQty) })
              : t('wh.moveQtyAll', { n: formatNumber(Number(entry?.qty) || 0) })}
          </i>
        </div>

        <div className="mvm-scope">
          <button
            type="button"
            className="mvm-scope-bt"
            data-on={!viewAll}
            aria-pressed={!viewAll}
            onClick={() => setScope('mine')}
          >
            <LayoutGrid size={11} />
            {t('wh.moveScopeMine')}
          </button>
          <button
            type="button"
            className="mvm-scope-bt"
            data-on={viewAll}
            aria-pressed={viewAll}
            onClick={() => setScope('all')}
          >
            <Warehouse size={11} />
            {t('wh.moveScopeAll')}
          </button>
        </div>

        <div className="mvm-find">
          <span className="mvm-search">
            <Search size={13} />
            <input
              type="text"
              value={query}
              placeholder={t('wh.moveSearchPh')}
              spellCheck={false}
              onChange={(event) => onSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && found) {
                  event.preventDefault();
                  pick(found);
                }
              }}
            />
            {query && (
              <button
                type="button"
                className="mvm-clear"
                aria-label={t('wh.cancel')}
                onClick={() => onSearch('')}
              >
                <X size={12} />
              </button>
            )}
          </span>
          {searchMiss && <em className="mvm-miss">{t('wh.moveNotFound')}</em>}
          {hints.length > 0 && (
            <span className="mvm-hints">
              <em>{t('wh.moveHints')}</em>
              {hints.map(({ loc, kind }) => (
                <button
                  key={loc}
                  type="button"
                  className="mvm-hint"
                  data-kind={kind}
                  data-on={target === loc}
                  title={kind === 'same' ? t('wh.moveSameMat') : t('wh.moveFreeSlot')}
                  onClick={() => pick(loc)}
                >
                  {shortLoc(loc)}
                </button>
              ))}
            </span>
          )}
        </div>

        <div className="mvm-map" ref={mapRef}>
          {!ready && <div className="mvm-wait">{t('wh.loading')}</div>}
          {ready && racks.length === 0 && <div className="wh-empty">{t('wh.noResult')}</div>}
          {racks.map((rack) => {
            const isOpen = openRacks.has(rack.code);
            return (
              <section className="mvm-rack" key={rack.code} data-rack={rack.code} data-open={isOpen}>
                <button
                  type="button"
                  className="mvm-rack-head"
                  aria-expanded={isOpen}
                  onClick={() => toggleRack(rack.code)}
                >
                  <b>{rack.code}</b>
                  {rack.zone && <span>{zoneLabel(rack.zone)}</span>}
                  {rack.foreign && <i className="mvm-foreign">{t('wh.moveForeign')}</i>}
                  <i>{rack.used}/{rack.total}</i>
                  <ChevronDown size={12} className="mvm-chev" />
                </button>
                {isOpen && rack.rows.map((row) => (
                  <div className="mvm-row" key={`${rack.code}-${row.layer}`} data-single={rack.rows.length === 1}>
                    {rack.rows.length > 1 && <span className="mvm-lv">{t('wh.layerShort', { n: row.layer })}</span>}
                    <div
                      className="mvm-slots"
                      data-per={rack.perRow || undefined}
                      style={rack.perRow ? { '--per': rack.perRow } : undefined}
                    >
                      {row.cells.map((cell) => {
                        const bag = slots[cell.loc] ?? [];
                        const pct = bag.length ? Number(fill[cell.loc] ?? 0) : 0;
                        const full = Number(fill[cell.loc] ?? 0) >= 100;
                        const same = Boolean(matNo) && bag.some((item) => item.mat_no === matNo);
                        const isFrom = cell.loc === fromLoc;
                        const disabled = isFrom || full;
                        return (
                          <button
                            key={cell.loc}
                            type="button"
                            className="mvm-slot"
                            data-loc={cell.loc}
                            data-state={isFrom ? 'from' : (full ? 'full' : (same ? 'same' : 'free'))}
                            data-on={target === cell.loc}
                            data-found={found === cell.loc || undefined}
                            /* Không dùng `disabled` của trình duyệt: nút bị khoá sẽ không nhận
                               sự kiện rê chuột, nên ô đang chứa PO sẽ "im lặng" khi hover. */
                            data-off={disabled || undefined}
                            aria-disabled={disabled || undefined}
                            title={cellTitle(cell, pct, full, bag)}
                            onMouseEnter={() => setHoverInfo(cellTitle(cell, pct, full, bag))}
                            onFocus={() => setHoverInfo(cellTitle(cell, pct, full, bag))}
                            onMouseLeave={() => setHoverInfo('')}
                            onBlur={() => setHoverInfo('')}
                            onClick={() => { if (!disabled) pick(cell.loc); }}
                          >
                            {cell.slot}
                            {bag.length > 1 && <i>{bag.length}</i>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </section>
            );
          })}
        </div>

        <footer className="mvm-foot">
          {error
            ? <em className="mvm-err">{error}</em>
            : hoverInfo && <em className="mvm-hover">{hoverInfo}</em>}
          <button type="button" className="mvm-btn" onClick={onClose}>{t('wh.cancel')}</button>
          <button
            type="button"
            className="mvm-btn is-primary"
            onClick={submit}
            disabled={!target || busy || !ready}
          >
            <ArrowRightLeft size={13} />
            {busy ? t('wh.saving') : t('wh.moveConfirm')}
          </button>
        </footer>
      </div>
    </div>
  );
}
