/**
 * Màn hình "Cập nhật vị trí tồn kho": danh sách lô CHƯA gán kệ, chọn lô để lên kệ,
 * tải file Excel/CSV lên để gán ô kệ hàng loạt (xem trước → áp dụng → hoàn tác).
 *
 * Phần đã tách riêng cho dễ đọc:
 * - `lib/stock-file.js`   — đọc/ghi file + các hàm thuần (không React)
 * - `stock/LotDetail.jsx` — chi tiết một lô (bấm vào dòng)
 * - `stock/BulkSheet.jsx` — panel tải file lên + bảng xem trước
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BellRing,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Download,
  FileSpreadsheet,
  Inbox,
  Loader2,
  RefreshCw,
  Search,
  Undo2,
  Warehouse,
  X,
} from 'lucide-react';

import { api } from '../api.js';
import { formatDate, formatNumber, formatUsd } from '../lib/format.js';
import { useI18n, whLabel as whNameOf } from '../lib/i18n.jsx';
import { useGuest } from '../lib/guest.jsx';
import { whLabel } from '../lib/warehouse.js';
import {
  DOC_KIND_KEY,
  downloadStockFile,
  entryOfSnapshot,
  frameOfLoc,
  framesOfLots,
  placeRowOf,
  placementsFrom,
  whPairs,
} from '../lib/stock-file.js';
import MatCode from './MatCode.jsx';
import ShelfPlaceModal from './ShelfPlaceModal.jsx';
import BulkSheet from './stock/BulkSheet.jsx';
import NotifPanel from './stock/NotifPanel.jsx';
import LotDetail from './stock/LotDetail.jsx';

const PAGE_SIZE = 50;

/** PO gốc trùng số phiếu (hoặc rỗng) thì không hiện lại — số phiếu đã chính là PO. */
const sameAsDoc = (row) => {
  const origin = String(row?.poOrigin || '').trim().toUpperCase();
  const doc = String(row?.doc || '').split('/')[0].trim().toUpperCase();
  return !origin || !doc || origin === doc || origin.startsWith(`${doc}/`);
};

export default function StockUpdateModal({ onClose, onConfigureRacks, initialNotifTab = '' }) {
  const { t, lang } = useI18n();
  const guest = useGuest();
  const [term, setTerm] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [shelf, setShelf] = useState({});
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [nonce, setNonce] = useState(0);
  /* Danh sách này chỉ dùng để gán vị trí: luôn chỉ hiện các lô CHƯA gán kệ. */
  const tab = 'unassigned';
  /* Lọc theo mã kho ERP (101 / 122 / 154 / 306…): chọn nhiều kho trong một nút. */
  const [whs, setWhs] = useState(() => new Set());
  const [whOpen, setWhOpen] = useState(false);
  const [edits, setEdits] = useState({});
  const [selected, setSelected] = useState(() => new Set());
  const [panel, setPanel] = useState(() => (initialNotifTab ? { type: 'notif', tab: initialNotifTab } : null));
  /* Bấm vào dòng để xem chi tiết lô; tab "Đã gán kệ" chỉ hiển thị, không có nút thao tác. */
  const [detail, setDetail] = useState(null);
  const [toast, setToast] = useState('');
  /* Ảnh chụp vị trí kệ trước lần tải file gần nhất — đủ để trả lại đúng chỗ khi bấm "Hoàn tác". */
  const [undoState, setUndoState] = useState(null);
  const [undoBusy, setUndoBusy] = useState(false);
  /* Số việc "chờ chọn ô kệ để trừ tồn" — hiện thành badge trên nút thông báo. */
  const [deductCount, setDeductCount] = useState(0);
  /* Số việc "chọn ô kệ để nhận thêm tồn" — lô nằm nhiều ô, tồn tăng. */
  const [increaseCount, setIncreaseCount] = useState(0);
  /* Số lô "đã lên kệ nhưng chưa rõ kho" — chờ thủ kho khai ô × kho. */
  const [stCount, setStCount] = useState(0);
  const pageRef = useRef(null);
  const whBoxRef = useRef(null);

  /* Vị trí kệ thật (F3/F7/F10): nạp một lần, nạp lại khi bấm "Tải lại" để
     con số "Đã gán kệ" khớp với những gì thủ kho vừa xếp. */
  useEffect(() => {
    const controller = new AbortController();
    api.stockPlacements(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setShelf(res?.placements ?? {});
      })
      .catch(() => {});
    return () => controller.abort();
  }, [nonce]);

  /* Việc chờ chọn ô kệ (thông báo): đếm lại mỗi lần mở bảng hoặc bấm "Tải lại". */
  useEffect(() => {
    const controller = new AbortController();
    api.stockDeductTasks(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setDeductCount(Number(res?.total) || 0);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [nonce]);

  /* Tồn tăng mà lô đang ở nhiều ô: đếm cùng nhịp với các việc chờ khác. */
  useEffect(() => {
    const controller = new AbortController();
    api.stockIncreaseTasks(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setIncreaseCount(Number(res?.total) || 0);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [nonce]);

  /* Lô đã lên kệ mà chưa ghi kho: đếm cùng nhịp với việc chờ trừ tồn. */
  useEffect(() => {
    const controller = new AbortController();
    api.stockStTasks(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setStCount(Number(res?.total) || 0);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [nonce]);

  /* Gõ là tìm: chờ 350ms sau lần gõ cuối mới gọi, tránh bắn request mỗi ký tự. */
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(term.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [term]);

  /* Bộ lọc kho do MÁY CHỦ lọc để số dòng và dòng "Tổng" luôn khớp với lựa chọn. */
  const whList = useMemo(() => Array.from(whs).sort().join(','), [whs]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    api.stockPositions({ q: query, page, pageSize: PAGE_SIZE, tab, whs: whList }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((err) => {
        if (controller.signal.aborted || err?.name === 'AbortError') return;
        setError(err?.message || '');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [query, page, nonce, tab, whList]);

  /* Bấm ra ngoài hoặc Esc thì đóng danh sách kho. */
  useEffect(() => {
    if (!whOpen) return undefined;
    const onDown = (event) => {
      if (whBoxRef.current && !whBoxRef.current.contains(event.target)) setWhOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [whOpen]);

  /* Esc: đóng chi tiết trước, rồi bảng con, cuối cùng mới đóng cả trang. */
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      if (detail) {
        setDetail(null);
        return;
      }
      if (panel) {
        setPanel(null);
        return;
      }
      onClose();
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose, panel, detail]);

  /* Mỗi lần đổi trang / từ khoá thì đưa bảng về dòng đầu. */
  useEffect(() => {
    if (pageRef.current) pageRef.current.scrollTop = 0;
  }, [query, page, nonce]);

  useEffect(() => {
    if (!toast) return undefined;
    /* Có ảnh chụp để hoàn tác thì giữ thông báo lâu hơn (60s) cho kịp bấm "Hoàn tác". */
    const wait = undoState?.length ? 60000 : 4500;
    const timer = setTimeout(() => setToast(''), wait);
    return () => clearTimeout(timer);
  }, [toast, undoState]);

  const totals = data?.totals ?? {};
  /* Nhóm mã hàng tài khoản đã đăng ký (Cài đặt → nhóm mã). Máy chủ đã lọc sẵn,
     hiện lại 1 dòng cho biết vì sao danh sách chỉ có hàng trong nhóm đó. */
  const myGroups = data?.groups ?? [];
  const total = data?.total ?? 0;
  const pages = Math.max(1, data?.pages ?? 1);
  const current = data?.page ?? page;
  const firstLoad = loading && !data;

  /* Mỗi dòng bi_stock = một lô; danh sách kệ (đã sửa trên UI) nằm trong `edits`.
     Khoá phải kèm số chứng từ: cùng một mã hàng + lô + kho có thể có nhiều phiếu nhập,
     nếu trùng khoá React sẽ không gỡ được dòng cũ khi lọc (bảng bị chồng dòng). */
  const cards = useMemo(() => (data?.rows ?? []).map((row, index) => {
    const key = `${row.matNo}|${row.matLot}|${row.wh}|${row.doc}|${index}`;
    return { key, row, placements: edits[key] ?? placementsFrom(shelf, row) };
  }), [data, edits, shelf]);

  /* Máy chủ đã lọc khu kệ và chỉ trả lô chưa gán — bảng chỉ hiển thị đúng trang nhận được. */
  const shown = cards;
  const colCount = 8;

  const picked = useMemo(() => shown.filter((card) => selected.has(card.key)), [shown, selected]);

  /* Phân vùng theo mã hàng: mỗi lần lên kệ chỉ một mã, nên các dòng cùng mã nằm
     dưới một dải tiêu đề, giữa hai mã có đường kẻ phân tách (giống danh sách PO). */
  const groups = useMemo(() => {
    const order = [];
    const byMat = new Map();
    shown.forEach((card) => {
      const mat = String(card.row.matNo ?? '');
      let group = byMat.get(mat);
      if (!group) {
        group = { mat, rows: [] };
        byMat.set(mat, group);
        order.push(group);
      }
      group.rows.push(card);
    });
    return order;
  }, [shown]);

  /* Dòng của cùng một mã nằm liền nhau, giữa hai mã chỉ có một đường kẻ phân tách
     (giống danh sách PO) — không dùng dải tiêu đề riêng. */
  const rowsFlat = useMemo(
    () => groups.flatMap((group, groupIndex) => group.rows.map((card, rowIndex) => ({
      card,
      start: rowIndex === 0 && groupIndex > 0,
    }))),
    [groups],
  );

  const summary = t('stock.foot', {
    lots: formatNumber(totals.lots ?? total),
    usd: formatUsd(totals.usd ?? 0),
  });

  /** Một lần lên kệ chỉ một mã hàng: lấy các dòng cùng mã với dòng chọn đầu tiên. */
  const pickedMat = picked[0]?.row.matNo ?? '';
  const pickedSame = useMemo(
    () => picked.filter((card) => String(card.row.matNo ?? '') === String(pickedMat)),
    [picked, pickedMat],
  );
  const openAssignFor = (cards = []) => {
    if (!cards.length) return;
    setPanel({ type: 'assign', items: cards, skipped: 0 });
    /* Trước khi xếp kệ: đồng bộ tồn kho vào bảng vị trí kệ đúng như SP
       prod_update_stock_wh_app (lô mới thêm, lô có rồi cập nhật, lô hết tồn xoá).
       Lỗi (ví dụ tài khoản khách) thì bỏ qua, không chặn việc xếp kệ. */
    api.stockSync()
      .then(() => setNonce((value) => value + 1))
      .catch(() => {});
  };

  const openAssign = () => {
    if (!pickedSame.length) return;
    setPanel({ type: 'assign', items: pickedSame, skipped: picked.length - pickedSame.length });
    api.stockSync()
      .then(() => setNonce((value) => value + 1))
      .catch(() => {});
  };

  /* Đã chọn dòng của một mã hàng thì các mã khác bị khoá mờ — mỗi lần chỉ lên kệ 1 mã. */
  const matOf = (card) => String(card?.row?.matNo ?? '');
  const activeMat = picked.length ? matOf(picked[0]) : '';
  const isLocked = (card) => Boolean(activeMat) && matOf(card) !== activeMat;
  /* Ô chọn ở tiêu đề phản ánh đúng nhóm đang chọn (mã đang chọn, hoặc mã đầu bảng). */
  const matAllPicked = useMemo(() => {
    const mat = activeMat || matOf(rowsFlat[0]?.card);
    const same = shown.filter((card) => matOf(card) === mat);
    return same.length > 0 && same.every((card) => selected.has(card.key));
  }, [activeMat, shown, selected, rowsFlat]);

  const toggleOne = (key) => {
    const card = shown.find((item) => item.key === key);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
        return next;
      }
      /* Đang có mã khác được chọn thì không cho trộn thêm mã mới. */
      const first = shown.find((item) => next.has(item.key));
      if (card && first && matOf(first) !== matOf(card)) return next;
      next.add(key);
      return next;
    });
  };

  /* Ô chọn tất cả: chọn hết các dòng của CÙNG một mã (mã đang chọn, hoặc mã đầu bảng). */
  const toggleAll = () => {
    const mat = activeMat || matOf(rowsFlat[0]?.card);
    const same = shown.filter((card) => matOf(card) === mat);
    setSelected((prev) => {
      if (same.length && same.every((card) => prev.has(card.key))) return new Set();
      return new Set(same.map((card) => card.key));
    });
  };

  /* Lấy hết các dòng tồn kho. `withFilters` = tôn trọng bộ lọc kho đang xem (xuất file);
     bỏ trống thì lấy toàn bộ theo từ khoá — dùng để đối chiếu file upload. */
  const loadAllRows = async ({ withFilters = true } = {}) => {
    const size = 200;
    const opt = withFilters
      ? { q: query, pageSize: size, tab, whs: whList }
      : { q: query, pageSize: size };
    const first = await api.stockPositions({ ...opt, page: 1 });
    const totalPages = Math.max(1, first.pages ?? 1);
    const pageRows = [first.rows ?? []];
    let cursor = 2;
    const worker = async () => {
      while (cursor <= totalPages) {
        const index = cursor;
        cursor += 1;
        const next = await api.stockPositions({ ...opt, page: index });
        pageRows[index - 1] = next.rows ?? [];
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, Math.max(totalPages - 1, 1)) }, worker));
    return pageRows.flat();
  };

  /* Đối chiếu file upload: phải so với toàn bộ tồn kho, không phụ thuộc tab đang mở. */
  const loadAllForCheck = () => loadAllRows({ withFilters: false });

  /* Tải danh sách về: 1 dòng = 1 lô × 1 kho, 6 cột nhập liệu để trống ở cuối file. */
  const exportList = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const all = await loadAllRows();
      const allCards = all.map((row, index) => {
        const key = `${row.matNo}|${row.matLot}|${row.wh}|${row.doc}|${index}`;
        return { key, row, placements: edits[key] ?? placementsFrom(shelf, row) };
      });

      await downloadStockFile(allCards.map((card) => card.row), shelf);
      setToast(t('stock.export.toast', { n: formatNumber(allCards.length) }));
    } catch {
      setToast(t('stock.export.err'));
    } finally {
      setExporting(false);
    }
  };

  /* Upload xong: nạp lại vị trí kệ thật, bỏ các sửa tạm trên giao diện,
     và giữ ảnh chụp trước khi ghi để người dùng bấm "Hoàn tác" nếu lỡ tay. */
  const afterBulk = (res) => {
    /* Còn dòng lỗi thì giữ bảng lại để người dùng thấy dòng nào chưa ghi được. */
    if (!res?.keepOpen) setPanel(null);
    setSelected(new Set());
    setEdits({});
    setNonce((value) => value + 1);
    setUndoState(res?.snapshot?.length ? res.snapshot : null);
    setToast(t('stock.up.done', { ok: formatNumber(res?.ok ?? 0), err: formatNumber(res?.err ?? 0) }));
  };

  /** Hoàn tác lần tải file vừa rồi: bỏ các ô đã ghi, trả lô về đúng ô trước đó. */
  const runUndo = async () => {
    if (!undoState?.length || undoBusy) return;
    setUndoBusy(true);
    const today = new Date().toISOString().slice(0, 10);
    try {
      for (const snap of undoState) {
        /* Bỏ lô khỏi mọi ô hiện tại (loc rỗng = mọi ô) rồi trả lại các ô cũ. */
        await api.stockUnplace({ mat: snap.mat, lot: snap.lot, st: snap.st, loc: '' });
        for (const cell of snap.cells) {
          await api.placeOnShelf(frameOfLoc(cell.loc) || snap.wh, cell.loc, [entryOfSnapshot(snap, cell)], today);
        }
      }
      setUndoState(null);
      setNonce((value) => value + 1);
      setToast(t('stock.up.undoDone'));
    } catch {
      setToast(t('stock.up.undoFail'));
    } finally {
      setUndoBusy(false);
    }
  };

  return (
    <div className="stk-root" role="presentation">
      <div className="stk-backdrop" onClick={onClose} />

      <div className="stk-page" role="dialog" aria-modal="true" aria-label={t('stock.title')}>
        <div className="stk-head">
          <div className="stk-head-left">
            <h2>{t('stock.title2')}</h2>
            {myGroups.length > 0 && (
              <em className="stk-group-note">{t('stock.groupNote', { list: myGroups.join(', ') })}</em>
            )}
          </div>
          <div className="stk-head-right">
            <button
              type="button"
              className="btn-icon"
              onClick={onClose}
              aria-label={t('stock.close')}
              title={t('stock.close')}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="stk-toolbar">
          <label className="stk-search">
            <Search size={13} aria-hidden="true" />
            <input
              type="search"
              value={term}
              placeholder={t('stock.search')}
              aria-label={t('stock.search')}
              autoComplete="off"
              onChange={(event) => setTerm(event.target.value)}
            />
            {term && (
              <button
                type="button"
                className="stk-search-x"
                onClick={() => setTerm('')}
                aria-label={t('filter.clearInput')}
                title={t('filter.clearInput')}
              >
                <X size={11} />
              </button>
            )}
          </label>

          {/* Danh sách chỉ hiện các lô CHƯA gán vị trí kệ — không cần tab phân loại. */}

          {/* Lọc theo mã kho ERP: một nút mở danh sách các kho đang có hàng (101 / 122 / 154 / 306…). */}
          <div className="stk-whfilter" ref={whBoxRef}>
            <button
              type="button"
              className={whs.size ? 'stk-whtrig on' : 'stk-whtrig'}
              aria-haspopup="listbox"
              aria-expanded={whOpen}
              title={t('stock.whFilter')}
              onClick={() => setWhOpen((open) => !open)}
            >
              <Warehouse size={13} />
              {whs.size === 0 && t('stock.whAll')}
              {whs.size === 1 && whLabel(Array.from(whs)[0], t)}
              {whs.size > 1 && t('stock.whPicked', { n: formatNumber(whs.size) })}
              <ChevronDown size={12} className={whOpen ? 'stk-whcaret on' : 'stk-whcaret'} />
            </button>
            {whOpen && (
              <div className="stk-whmenu" role="listbox" aria-multiselectable="true" aria-label={t('stock.whFilter')}>
                <div className="stk-whmenu-head">
                  <span>{t('stock.whFilter')}</span>
                  <button
                    type="button"
                    className="stk-whmenu-clear"
                    onClick={() => {
                      setWhs(new Set());
                      setPage(1);
                      setSelected(new Set());
                    }}
                    disabled={whs.size === 0}
                  >
                    {t('stock.whClear')}
                  </button>
                </div>
                {(data?.whStats ?? []).map((item) => (
                  <label key={item.code} className={whs.has(item.code) ? 'stk-whopt on' : 'stk-whopt'}>
                    <input
                      type="checkbox"
                      checked={whs.has(item.code)}
                      onChange={() => {
                        setWhs((current) => {
                          const next = new Set(current);
                          if (next.has(item.code)) next.delete(item.code);
                          else next.add(item.code);
                          return next;
                        });
                        setPage(1);
                        setSelected(new Set());
                      }}
                    />
                    <b>{whLabel(item.code, t)}</b>
                    <i>{formatNumber(item.lots)}</i>
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="stk-toolbar-right">
            {/* Khách chỉ xem: không tải danh sách, cũng không nạp file lên. */}
            {!guest && (
              <button
                type="button"
                className="stk-btn"
                onClick={exportList}
                disabled={exporting || firstLoad}
                title={t('stock.act.export')}
              >
                {exporting ? <Loader2 size={13} className="spin" /> : <Download size={13} />}
                {exporting ? t('stock.export.busy') : t('stock.act.export')}
              </button>
            )}
            {deductCount + increaseCount + stCount > 0 && (
              <button
                type="button"
                className="stk-btn stk-btn-warn"
                onClick={() => setPanel({ type: 'notif' })}
                title={t('stock.notif.title')}
              >
                <BellRing size={13} />
                {t('stock.notif.btn')}
                <span className="stk-count">{deductCount + increaseCount + stCount}</span>
              </button>
            )}
            {!guest && (
              <button type="button" className="stk-btn" onClick={() => setPanel({ type: 'bulk' })}>
                <FileSpreadsheet size={13} />
                {t('stock.act.upload')}
              </button>
            )}
            <button
              type="button"
              className="view-toggle"
              onClick={() => setNonce((value) => value + 1)}
              disabled={loading}
              title={t('stock.reload')}
            >
              <RefreshCw size={13} />
              {t('stock.reload')}
            </button>
          </div>
        </div>

        <div className="stk-body" ref={pageRef}>
          {error && (
            <div className="stk-error">
              <span>{t('stock.error')}</span>
              <button
                type="button"
                className="page-btn"
                onClick={() => setNonce((value) => value + 1)}
              >
                <RefreshCw size={13} />
                {' '}
                {t('stock.retry')}
              </button>
            </div>
          )}

          <table className="stk-table">
            <thead>
              <tr>
                <th scope="col" className="stk-check-head">
                  <input
                    type="checkbox"
                    aria-label={t('stock.act.pickAll')}
                    checked={matAllPicked}
                    onChange={toggleAll}
                  />
                </th>
                <th scope="col">{t('db.col.matNoName')}</th>
                <th scope="col">{t('stock.col.lot')}</th>
                <th scope="col">{t('db.col.wh')}</th>
                <th scope="col" className="num-head">{t('stock.col.qtyUnit')}</th>
                <th scope="col" className="num-head">{t('db.col.amount')}</th>
                <th scope="col">{t('stock.col.whDate')}</th>
                <th scope="col">{t('stock.col.doc')}</th>
              </tr>
            </thead>
            <tbody>
              {firstLoad && (
                <tr>
                  <td colSpan={colCount} className="stk-empty">
                    <Loader2 size={15} className="spin" />
                    {' '}
                    {t('stock.loading')}
                  </td>
                </tr>
              )}

              {!firstLoad && !error && shown.length === 0 && (
                <tr>
                  <td colSpan={colCount} className="stk-empty">
                    <Inbox size={16} />
                    {' '}
                    {t('stock.empty')}
                  </td>
                </tr>
              )}

              {!firstLoad && rowsFlat.map(({ card, start }) => {
                const unset = card.placements.every((item) => !item.loc);
                const locked = isLocked(card);
                return (
                  <tr
                    key={card.key}
                    className={[
                      selected.has(card.key) ? 'on' : '',
                      unset ? 'no-loc' : '',
                      locked ? 'locked' : '',
                      start ? 'stk-mat-start' : '',
                    ].filter(Boolean).join(' ')}
                    onClick={() => (selected.size ? toggleOne(card.key) : setDetail(card))}
                  >
                        <td className="stk-check">
                          <input
                            type="checkbox"
                            aria-label={`${card.row.matLot || ''} ${card.row.matNo || ''}`.trim()}
                            checked={selected.has(card.key)}
                            disabled={locked}
                            onChange={() => toggleOne(card.key)}
                            onClick={(event) => event.stopPropagation()}
                          />
                        </td>
                        <td>
                          <div className="stk-item">
                            <MatCode code={card.row.matNo} />
                            <span className="stk-name" title={card.row.matName}>{card.row.matName || '—'}</span>
                          </div>
                        </td>
                        <td>
                          <span className="stk-lot">{card.row.matLot || '—'}</span>
                          {card.row.style ? <i className="stk-style">{card.row.style}</i> : null}
                        </td>
                        <td>
                          <span className="stk-whs">
                            {whPairs(card.row).map(({ code, name }, whIndex) => (
                              <span className="stk-wh" data-wh={code} key={`${code}-${whIndex}`}>
                                <b>{code}</b>
                                {name ? <i className="stk-wh-name">{whNameOf(t, code, name, lang)}</i> : null}
                              </span>
                            ))}
                          </span>
                        </td>
                        <td className="num">
                          <span className={Number(card.row.qty) ? 'stk-qty' : 'stk-qty dim'}>
                            {formatNumber(card.row.qty)}
                            {card.row.unit ? <i className="qty-unit">{card.row.unit}</i> : null}
                          </span>
                        </td>
                        <td className="num">
                          <span className="stk-usd">{formatUsd(card.row.usd)}</span>
                        </td>
                        <td>
                          <span className={card.row.whDate ? 'stk-date' : 'stk-date dim'}>
                            {formatDate(card.row.whDate)}
                          </span>
                        </td>
                        <td>
                          <div className="stk-doc">
                            {card.row.doc ? (
                              <>
                                <span className="stk-doc-no" title={`${card.row.docKind || ''} ${card.row.doc}`.trim()}>
                                  {card.row.doc}
                                </span>
                                {/* Nhãn loại phiếu để dưới số phiếu, chữ nhỏ và nhạt hơn cho khỏi tranh mắt. */}
                                {DOC_KIND_KEY[card.row.docKind] ? (
                                  <i className="stk-doc-kind" data-kind={card.row.docKind}>
                                    {t(DOC_KIND_KEY[card.row.docKind])}
                                  </i>
                                ) : null}
                              </>
                            ) : (
                              <span className="stk-doc-no dim">—</span>
                            )}
                            {card.row.reason ? <i className="stk-doc-why">{card.row.reason}</i> : null}
                            {/* PO gốc chỉ hiện khi KHÁC số phiếu — trùng thì thôi, vì số phiếu đã là PO. */}
                            {card.row.poOrigin && !sameAsDoc(card.row) ? (
                              <i className="stk-doc-po">{t('stock.doc.origin', { po: card.row.poOrigin })}</i>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {selected.size > 0 && (
          <div className="stk-selbar">
            <span className="stk-selbar-count">
              <Check size={13} />
              {t('stock.sel.count', { n: formatNumber(selected.size) })}
            </span>
            {picked.length > pickedSame.length && (
              <em className="stk-sel-hint">{t('stock.sel.oneMat', { mat: pickedMat, n: formatNumber(pickedSame.length) })}</em>
            )}
            <button
              type="button"
              className="stk-btn primary"
              onClick={openAssign}
            >
              {t('stock.act.assign')}
            </button>
            <button type="button" className="stk-btn ghost" onClick={() => setSelected(new Set())}>
              <Undo2 size={13} />
              {t('stock.act.clear')}
            </button>
          </div>
        )}

        <div className="stk-foot">
          <span className="stk-foot-sum">{summary}</span>
          <div className="stk-foot-right">
            <button
              type="button"
              className="page-btn"
              onClick={() => setPage(1)}
              disabled={current <= 1 || loading}
              aria-label={t('table.first')}
            >
              <ChevronsLeft size={14} />
            </button>
            <button
              type="button"
              className="page-btn"
              onClick={() => setPage(current - 1)}
              disabled={current <= 1 || loading}
              aria-label={t('table.prev')}
            >
              <ChevronLeft size={14} />
            </button>
            <span className="page-index">
              {t('table.pageIndex', { page: formatNumber(current), pages: formatNumber(pages) })}
            </span>
            <button
              type="button"
              className="page-btn"
              onClick={() => setPage(current + 1)}
              disabled={current >= pages || loading}
              aria-label={t('table.next')}
            >
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className="page-btn"
              onClick={() => setPage(pages)}
              disabled={current >= pages || loading}
              aria-label={t('table.last')}
            >
              <ChevronsRight size={14} />
            </button>
          </div>
        </div>

        {toast && (
          <div className="stk-toast" role="status">
            <CheckCircle2 size={15} />
            <span>{toast}</span>
            {undoState?.length ? (
              <button type="button" className="stk-undo" onClick={runUndo} disabled={undoBusy}>
                <Undo2 size={13} />
                {undoBusy ? t('stock.up.undoing') : t('stock.up.undo')}
              </button>
            ) : null}
          </div>
        )}

        {panel && (
          <div className="stk-sheet-root" role="presentation">
            <div className="stk-sheet-back" onClick={() => setPanel(null)} />
            {panel.type === 'notif' && (
              <NotifPanel
                dedCount={deductCount}
                incCount={increaseCount}
                stCount={stCount}
                initial={panel.tab}
                onClose={() => setPanel(null)}
                onDone={(res) => {
                  setPanel(null);
                  setNonce((value) => value + 1);
                  setToast(res?.deducted !== undefined
                    ? t('stock.ded.done', {
                      n: formatNumber(res?.deducted ?? 0),
                      c: formatNumber(res?.cells ?? 0),
                    })
                    : res?.added !== undefined
                      ? t('stock.inc.done', {
                        n: formatNumber(res?.added ?? 0),
                        c: formatNumber(res?.cells ?? 0),
                      })
                      : t('stock.stk.done', { n: formatNumber(res?.cells ?? 0) }));
                }}
              />
            )}
            {panel.type === 'bulk' && (
              <BulkSheet loadAll={loadAllForCheck} onClose={() => setPanel(null)} onDone={afterBulk} />
            )}
            {panel.type === 'assign' && (
              <div className="stk-place">
                <ShelfPlaceModal
                  items={(panel.items ?? []).map(placeRowOf)}
                  frames={framesOfLots(panel.items ?? [])}
                  defaultWh={framesOfLots(panel.items ?? [])[0]}
                  onClose={() => setPanel(null)}
                  onDone={(res) => {
                    setPanel(null);
                    setSelected(new Set());
                    /* Xếp xong thì nạp lại vị trí kệ thật để số "Đã gán kệ" đổi ngay. */
                    setNonce((value) => value + 1);
                    setToast(t('stock.shelf.done', { n: formatNumber(res?.added ?? 0), loc: res?.loc || '' }));
                  }}
                  onConfigureRacks={onConfigureRacks}
                />
              </div>
            )}
          </div>
        )}

        {detail && (
          <LotDetail
            card={detail}
            tab={tab}
            onClose={() => setDetail(null)}
            onPick={() => {
              const card = detail;
              setSelected(new Set([card.key]));
              setDetail(null);
            }}
            onAssign={() => {
              const card = detail;
              setDetail(null);
              setSelected(new Set([card.key]));
              openAssignFor([card]);
            }}
          />
        )}
      </div>
    </div>
  );
}
