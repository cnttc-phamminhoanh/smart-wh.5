import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../lib/i18n.jsx';
import { primeWh } from '../lib/slotCache.js';

/** Gom các cặp (mã hàng, số lô) đang có trong ô — mỗi cặp hỏi máy chủ một lần. */
const pairsKey = (items) => {
  const seen = new Set();
  items.forEach((entry) => {
    const mat = String(entry.mat_no || '').trim();
    const lot = String(entry.lot || '').trim();
    if (mat && lot) seen.add(`${mat}|${lot}`);
  });
  return [...seen].slice(0, 8).join(';');
};

/**
 * Nhớ kết quả theo bộ (mã hàng + số lô) trong bộ nhớ trang.
 * Nhờ vậy đóng khung rồi bấm lại cùng một ô kệ: dải ô cùng lô hiện ra NGAY,
 * không còn cảnh trống trơn rồi mới đầy lên làm tiêu đề khung nhảy (giật).
 */
const REL_CACHE = new Map();
const CACHE_TTL = 60 * 1000;
const EMPTY = [];

/** Gộp nhiều lần trả về thành danh sách ô, mỗi ô cộng dồn số lượng. */
const mergeRows = (results) => {
  const merged = new Map();
  results.forEach((data) => {
    (data?.items || []).forEach((row) => {
      const key = `${row.wh}|${row.loc}`;
      const slot = merged.get(key) || { wh: row.wh, loc: row.loc, qty: 0, unit: '' };
      slot.qty += Number(row.qty) || 0;
      if (!slot.unit && row.unit) slot.unit = row.unit;
      merged.set(key, slot);
    });
  });
  return [...merged.values()].sort((a, b) => String(a.loc).localeCompare(String(b.loc)));
};

/**
 * Những ô kệ KHÁC đang giữ đúng (mã hàng + số lô) của ô này, gộp theo ô và bỏ chính ô đang mở.
 * Trả về { list } — list: [{ wh, loc, qty, unit }]
 */
function useRelatedSlots(items, currentWh, currentLoc) {
  const sig = pairsKey(items);
  const [, setVersion] = useState(0);

  // Đọc cache ngay trong lúc vẽ: mở lại ô đã xem thì dải hiện tức thì, không nhảy.
  const rows = REL_CACHE.get(sig)?.items || EMPTY;
  const list = useMemo(
    () => rows.filter((row) => !(row.wh === currentWh && row.loc === currentLoc)),
    [rows, currentWh, currentLoc],
  );

  useEffect(() => {
    if (!sig) return undefined;
    const fresh = REL_CACHE.get(sig);
    if (fresh && Date.now() - fresh.at < CACHE_TTL) return undefined;

    const pairs = sig.split(';').map((item) => {
      const [mat, lot] = item.split('|');
      return { mat, lot };
    });
    let alive = true;
    Promise.all(pairs.map((pair) => api.lotSlots(pair).catch(() => null)))
      .then((results) => {
        if (!alive) return;
        REL_CACHE.set(sig, { at: Date.now(), items: mergeRows(results) });
        setVersion((v) => v + 1);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [sig]);

  return { list };
}

/**
 * Dải các ô kệ LIÊN QUAN (cùng mã hàng + số lô) nằm ngay dưới tên ô ở tiêu đề.
 * Chỉ liệt kê ô khác — ô đang mở đã là tiêu đề nên không lặp lại.
 * Một hàng vuốt ngang, không có nút mũi tên (dải cũ nhìn rối, nút bé khó bấm trên điện thoại);
 * bấm một ô = đổi nội dung ngay trong khung này.
 */
export function RelChips({ items, wh, loc, onOpen }) {
  const { t } = useI18n();
  const { list } = useRelatedSlots(items, wh, loc);
  const total = useMemo(() => list.reduce((sum, slot) => sum + slot.qty, 0), [list]);

  /* Nạp trước dữ liệu kho của các ô trong dải: bấm chip là nội dung đã sẵn, không phải chờ
     (chờ = khung chi tiết đổi kích thước = mắt thấy giật). */
  useEffect(() => {
    const whs = [...new Set(list.map((slot) => slot.wh))].slice(0, 3);
    whs.forEach((w) => primeWh(w));
  }, [list]);

  if (!onOpen || list.length === 0) return null;

  return (
    <div className="whd-rel" title={t('wh.relHint')}>
      <span className="whd-rel-label">{t('wh.relLabel')}</span>
      <div className="whd-rel-strip">
        {list.map((slot) => (
          <button
            key={`${slot.wh}|${slot.loc}`}
            type="button"
            className="whd-rel-chip"
            onClick={() => onOpen({ wh: slot.wh, loc: slot.loc })}
            title={`${slot.loc} · ${slot.qty} / ${total} ${slot.unit || ''}`.trim()}
          >
            {slot.loc}
          </button>
        ))}
      </div>
    </div>
  );
}
