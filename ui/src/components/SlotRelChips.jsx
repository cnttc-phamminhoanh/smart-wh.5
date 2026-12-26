import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api } from '../api.js';
import { useI18n } from '../lib/i18n.jsx';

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
 * Những ô kệ KHÁC đang giữ đúng (mã hàng + số lô) của ô này, gộp theo ô và bỏ chính ô đang mở.
 * Trả về { list, loading } — list: [{ wh, loc, qty, unit }]
 */
function useRelatedSlots(items, currentWh, currentLoc) {
  const sig = pairsKey(items);
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const pairs = sig
      ? sig.split(';').map((item) => {
        const [mat, lot] = item.split('|');
        return { mat, lot };
      })
      : [];
    if (pairs.length === 0) {
      setList([]);
      return undefined;
    }
    let alive = true;
    setLoading(true);
    Promise.all(pairs.map((pair) => api.lotSlots(pair).catch(() => null)))
      .then((results) => {
        if (!alive) return;
        const merged = new Map();
        results.forEach((data) => {
          (data?.items || []).forEach((row) => {
            const key = `${row.wh}|${row.loc}`;
            if (row.wh === currentWh && row.loc === currentLoc) return;
            const slot = merged.get(key) || { wh: row.wh, loc: row.loc, qty: 0, unit: '' };
            slot.qty += Number(row.qty) || 0;
            if (!slot.unit && row.unit) slot.unit = row.unit;
            merged.set(key, slot);
          });
        });
        setList([...merged.values()].sort((a, b) => String(a.loc).localeCompare(String(b.loc))));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [sig, currentWh, currentLoc]);

  return { list, loading };
}

/**
 * Dải các ô kệ LIÊN QUAN (cùng mã hàng + số lô) nằm ngay dưới tên ô ở tiêu đề.
 * Chỉ liệt kê ô khác — ô đang mở đã là tiêu đề nên không lặp lại.
 * Một hàng cuộn ngang (không xuống dòng nên tiêu đề không cao/thấp khi đổi ô);
 * bấm một ô = đổi nội dung ngay trong khung này (ô vừa xem sẽ hiện lại trong dải để quay về);
 * hai nút ‹ › để lướt dải qua lại khi có nhiều ô.
 */
export function RelChips({ items, wh, loc, onOpen }) {
  const { t } = useI18n();
  const { list } = useRelatedSlots(items, wh, loc);
  const total = useMemo(() => list.reduce((sum, slot) => sum + slot.qty, 0), [list]);
  const stripRef = useRef(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  const syncEdges = useCallback(() => {
    const strip = stripRef.current;
    if (!strip) return;
    setEdges({
      left: strip.scrollLeft > 2,
      right: strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 2,
    });
  }, []);

  useEffect(() => {
    syncEdges();
    stripRef.current?.scrollTo({ left: 0 });
  }, [list.length, syncEdges]);

  if (!onOpen || list.length === 0) return null;

  const slide = (delta) => {
    stripRef.current?.scrollBy({ left: delta * 150, behavior: 'smooth' });
  };

  return (
    <div className="whd-rel" title={t('wh.relHint')}>
      <button
        type="button"
        className="whd-rel-nav"
        onClick={() => slide(-1)}
        disabled={!edges.left}
        aria-label={t('wh.relPrev')}
        title={t('wh.relPrev')}
      >
        <ChevronLeft size={12} />
      </button>
      <div className="whd-rel-strip" ref={stripRef} onScroll={syncEdges}>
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
      <button
        type="button"
        className="whd-rel-nav"
        onClick={() => slide(1)}
        disabled={!edges.right}
        aria-label={t('wh.relNext')}
        title={t('wh.relNext')}
      >
        <ChevronRight size={12} />
      </button>
    </div>
  );
}
