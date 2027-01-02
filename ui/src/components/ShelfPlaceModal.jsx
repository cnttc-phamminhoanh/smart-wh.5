import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, LayoutGrid, Minus, PackagePlus, Plus, ScanLine, Sparkles, StickyNote, X } from 'lucide-react';

import { api } from '../api.js';
import DatePicker from './DatePicker.jsx';
import ScanQrModal from './ScanQrModal.jsx';
import { useI18n } from '../lib/i18n.jsx';
import { errKey } from '../lib/err.js';
import { formatNumber } from '../lib/format.js';
import { materialsText, WAREHOUSES, warehouseLabel, warehouseOfLoc } from '../lib/warehouse.js';

/** Giống trang kho: nhãn dãy nằm bên trái (<= cột này) là làn trái. */
const LANE_SPLIT = 16;

/**
 * Sơ đồ + dãy kệ của từng kho, giữ lại sau khi hộp thoại đóng.
 * Đổi tab Kho F3 / Kho F10 thì vẽ ngay từ đây rồi mới làm mới ngầm,
 * không phải nhìn màn hình "đang tải" mỗi lần bấm.
 */
const WH_CACHE = new Map();

/**
 * Chia một tổng số lượng cho nhiều ô: các ô bằng nhau, phần lẻ dồn cho các ô đầu
 * để cộng lại vẫn đúng bằng tổng ban đầu (không bị nhân lên khi xếp nhiều ô).
 * Tổng là số nguyên thì chia ra số nguyên (857 / 3 → 286, 286, 285) cho dễ đếm hàng;
 * tổng có phần thập phân (vải tính bằng mét…) thì giữ 3 số lẻ.
 */
const evenSplit = (total, count) => {
  const n = Math.max(1, count);
  const value = Number(total) || 0;
  if (!value) return Array(n).fill(0);
  const round3 = (num) => Math.round(num * 1000) / 1000;
  if (!Number.isInteger(value)) {
    const share = round3(value / n);
    const out = Array(n).fill(share);
    out[n - 1] = round3(value - share * (n - 1));
    return out;
  }
  const base = Math.floor(value / n);
  const extra = value - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
};

const shortLoc = (loc) => String(loc ?? '').replace(/^GIF(?:3|10)-/, '');

const round3 = (num) => Math.round((Number(num) || 0) * 1000) / 1000;

/** Số đã lên kệ của dòng PO (máy chủ tính sẵn, gồm mọi ô kệ). */
const placedOfRow = (row) => Number(row?.placed_qty) || 0;

/**
 * Tổng số hàng cần lên kệ của một dòng PO (làm mốc gợi ý và mốc chặn):
 *   - PO ĐÃ có số tạm nhập (hàng về ghi nhận tạm) → lấy ĐÚNG số tạm nhập, không lấy số đặt
 *     (hàng về 300 / đặt 1.000 thì chỉ được xếp 300; phần còn lại xếp tiếp đợt sau).
 *   - PO CHƯA có tạm nhập → lấy số lượng đặt của PO.
 *   - Dòng không có cả hai (dữ liệu thiếu) → null: không chặn.
 */
const tempOfRow = (row) => round3(Number(row?.temp_rcv_qty) || 0);

/** Mốc để xếp lấy từ đâu: 'temp' = số tạm nhập, 'ordered' = số đặt, null = không có gì. */
const baseKindOf = (row) => {
  if (tempOfRow(row) > 0) return 'temp';
  if ((Number(row?.po_qty) || 0) > 0) return 'ordered';
  return null;
};

const baseOfRow = (row) => {
  const received = tempOfRow(row);
  if (received > 0) return received;
  const ordered = Number(row?.po_qty) || 0;
  if (ordered > 0) return ordered;
  const own = Number(row?.qty ?? row?.stock_qty ?? 0) || 0;
  return own > 0 ? round3(own) : null;
};

/** Số được phép lên kệ LẦN NÀY = mốc (tạm nhập hoặc số đặt) − số đã lên kệ các đợt trước. */
const capOfRow = (row) => {
  const base = baseOfRow(row);
  if (base === null) return null;
  const left = round3(base - placedOfRow(row));
  return left > 0 ? left : 0;
};
/* Khoá một dòng trên kệ: số PO | ID | mã hàng. Dòng tồn kho theo lô gửi kèm số lô
   nên cùng một PO + mã hàng ở hai lô / hai kho vẫn là hai khoá khác nhau. */
const shelfKeyOf = (row) => `${row.po_no}|${row.po_id}|${row.mat_no}${row.mat_lot ? `|${row.mat_lot}` : ''}`;
/* Chọn đơn vị trước, rồi mới nhập số lượng: cuộn hay thùng. */
const UNITS = ['roll', 'box'];
/**
 * Đơn vị gợi ý sẵn theo mã NPL: M3 và M6 đóng thùng, các mã còn lại tính theo cuộn.
 * Chỉ là gợi ý — người dùng vẫn bấm đổi được.
 */
const defaultUnitFor = (row) => (/^M[36]/i.test(String(row?.mat_no ?? '').trim()) ? 'box' : 'roll');
/* Bảng màu hay dùng — chỉ lưu mã màu, hiển thị đổi theo ngôn ngữ đang xem. */
const COLORS = [
  { key: 'white', hex: '#ffffff' },
  { key: 'cream', hex: '#f2e7d0' },
  { key: 'gray', hex: '#b9bec6' },
  { key: 'black', hex: '#33343a' },
  { key: 'red', hex: '#d9534f' },
  { key: 'pink', hex: '#ec7fa9' },
  { key: 'orange', hex: '#ef8f3c' },
  { key: 'yellow', hex: '#e5c02f' },
  { key: 'green', hex: '#48a96a' },
  { key: 'blue', hex: '#4a86d8' },
  { key: 'purple', hex: '#9a6ce0' },
  { key: 'brown', hex: '#8a5a3b' },
];

/**
 * Danh sách chọn ô cho từng PO — <select> gốc không style được danh sách xổ xuống,
 * nên vẽ menu riêng (định vị theo nút, không bị khung cuộn cắt mất).
 */
function SlotSelect({ value, options, onChange, ariaLabel, variant = 'field' }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const btnRef = useRef(null);
  const menuRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const el = btnRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      // Menu luôn đủ rộng để đọc "số ô + mã ô", nút nhỏ cỡ nào cũng vậy.
      const width = Math.max(r.width, 176);
      const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
      const up = window.innerHeight - r.bottom < 190 && r.top > 200;
      setPos({
        left,
        width,
        top: up ? undefined : r.bottom + 4,
        bottom: up ? window.innerHeight - r.top + 4 : undefined,
      });
    }
    const onDown = (event) => {
      if (btnRef.current?.contains(event.target)) return;
      if (menuRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const close = () => setOpen(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const current = options.find((opt) => opt.value === value) ?? options[0];
  const adding = variant === 'add';
  return (
    <>
      <button
        type="button"
        ref={btnRef}
        className={adding ? 'pk-slotsel is-add' : 'pk-slotsel'}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={adding && !options.length ? t('wh.noFreeSlotHint') : ariaLabel}
        disabled={adding && !options.length}
        onClick={() => setOpen((v) => !v)}
      >
        {adding ? (
          <>
            <Plus size={11} />
            <span>{options.length ? t('wh.addSlotShort') : t('wh.noFreeSlot')}</span>
          </>
        ) : (
          <>
            <b className="pk-slotsel-no">{current?.no ?? 1}</b>
            <span className="pk-slotsel-loc">{current?.loc}</span>
            <ChevronDown size={11} className="pk-slotsel-chev" />
          </>
        )}
      </button>
      {open && pos && createPortal(
        <div
          className="pk-slotmenu"
          ref={menuRef}
          role="listbox"
          aria-label={ariaLabel}
          style={{
            left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom,
          }}
        >
          {options.map((opt) => (
            <button
              type="button"
              role="option"
              aria-selected={opt.value === value}
              key={opt.value}
              className="pk-slotopt"
              data-active={opt.value === value}
              onClick={() => {
                onChange(opt.value);
                setOpen(false);
              }}
            >
              <b className="pk-slotopt-no">{opt.no}</b>
              <span className="pk-slotopt-loc">{opt.loc}</span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

/**
 * Hộp thoại "Lên kệ kho F3" — chọn bằng sơ đồ.
 * Người quản lý tự ước lượng số ô cần dùng, hệ thống gợi ý ô trống đúng khu nguyên liệu;
 * bấm vào ô khác trên sơ đồ để đổi nếu thấy gợi ý chưa hợp.
 */
export default function ShelfPlaceModal({ items, frames, defaultWh = 'F3', initialLoc = '', initialLocs = [], onClose, onDone, onConfigureRacks, requireRacks = true, slotOnly = false, warn = '' }) {
  const { t, lang } = useI18n();
  /**
   * Các ô đã quét từ trước khi mở hộp (một hoặc nhiều ô). Hàng nhiều thì chia một PO
   * ra 2–3 ô, nên phải giữ nguyên cả danh sách chứ không chỉ ô đầu tiên.
   */
  const seedLocs = useMemo(() => {
    const list = (Array.isArray(initialLocs) ? initialLocs : []).filter(Boolean);
    if (list.length) return list;
    return initialLoc ? [initialLoc] : [];
  }, [initialLocs, initialLoc]);
  /** Kho đang xếp hàng lên: F3 hoặc F10 — đổi kho thì chọn lại ô từ đầu. */
  const [wh, setWh] = useState(() => {
    /* Ô vừa quét tem là chắc chắn nhất: mở đúng kho của ô đó. */
    const fromScan = warehouseOfLoc(seedLocs[0] ?? '');
    if (fromScan) return fromScan;
    const fromShelf = warehouseOfLoc(items.find((row) => row.shelf_loc)?.shelf_loc);
    return fromShelf || defaultWh || 'F3';
  });
  const [data, setData] = useState(null);
  /* Tab kho: mặc định đủ F3/F7/F10; trang tồn kho truyền `frames` để chỉ mở đúng
     những kho mà lô đang nằm trong (ví dụ kho 306 → F7 và F10). */
  const whList = useMemo(
    () => (frames?.length ? WAREHOUSES.filter((code) => frames.includes(code)) : WAREHOUSES),
    [frames],
  );
  /* Bản mới nhất của danh sách kho, để effect bên dưới đọc mà không phải phụ thuộc
     vào `whList` (mảng này đổi identity mỗi lần trang cha render → nạp lại vô ích). */
  const whListRef = useRef(whList);
  whListRef.current = whList;
  const [need, setNeed] = useState(items.length || 1);
  /**
   * Vào hộp này bằng cách quét tem thì các ô đã do người dùng chọn rồi: không mở ô tăng/giảm
   * "số ô kệ cần dùng" nữa (quét 2 ô là 2 ô), cũng không mời quét thêm. Ai muốn hệ thống
   * gợi ý thêm ô thì bấm "Đổi số ô" để mở lại.
   */
  const fromScan = seedLocs.length > 0;
  const [needManual, setNeedManual] = useState(false);
  const needLocked = fromScan && !needManual;
  const [picked, setPicked] = useState([]);
  /** Người dùng đã tự đổi ô chưa (đổi rồi thì bỏ chip "ô hệ thống gợi ý"). */
  const [touched, setTouched] = useState(false);
  /** PO thứ mấy → ô nào người dùng tự chỉ định (không có thì xếp tự động). */
  const [fixedLoc, setFixedLoc] = useState({});
  /** PO thứ mấy → các ô cộng thêm (một PO có thể cần nhiều ô nếu hàng về nhiều). */
  const [extraSlots, setExtraSlots] = useState({});
  /** PO thứ mấy → số cuộn / số thùng / màu sắc / ghi chú người dùng nhập. */
  const [details, setDetails] = useState({});
  /**
   * PO thứ mấy → { ô kệ: số lượng của riêng ô đó }.
   * Hệ thống chia đều tổng cho các ô trước, người dùng sửa lại từng ô nếu thấy chưa hợp.
   */
  const [slotQty, setSlotQty] = useState({});
  /** Chữ ký (tổng + danh sách ô) lần chia gần nhất, để không ghi đè số người dùng đã sửa. */
  const splitSig = useRef({});

  /** Ghi một phần thông tin chi tiết của PO (đơn vị / số lượng / màu / ghi chú). */
  const setDetail = (index, patch) => {
    setDetails((current) => ({
      ...current,
      [index]: {
        unit: defaultUnitFor(items[index]), qty: '', colors: [], note: '',
        ...(current[index] ?? {}),
        ...patch,
      },
    }));
  };

  /** Ô "Số lượng": mặc định 0, người dùng tự sửa nếu cần. Chỉ nhận số nguyên. */
  const qtyOf = (index) => details[index]?.qty ?? '0';

  /** Nút − / + đổi số lượng theo 1 đơn vị, không cho xuống dưới 0. */
  const stepQty = (index, delta) => {
    const raw = Number(qtyOf(index) || 0);
    const next = Math.max(0, Math.round((Number.isFinite(raw) ? raw : 0) + delta));
    setDetail(index, { qty: String(next) });
  };

  /** Số lượng riêng của một ô trong cùng một PO. */
  const slotQtyOf = (index, loc) => slotQty[index]?.[loc] ?? '';
  const setSlotQtyOf = (index, loc, value) => {
    const clean = String(value).replace(/[^0-9.]/g, '');
    setSlotQty((current) => ({ ...current, [index]: { ...(current[index] ?? {}), [loc]: clean } }));
  };

  /** Cộng số đã chia của các ô thuộc một PO — để đối chiếu với tổng người dùng nhập. */
  const splitSum = (index, locs) => locs.reduce((sum, loc) => sum + (Number(slotQtyOf(index, loc)) || 0), 0);
  /** Dãy kệ người dùng khai báo trong mục tài khoản — gợi ý sẽ ưu tiên các dãy này. */
  const [myRacks, setMyRacks] = useState([]);
  const [openRacks, setOpenRacks] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /* Quét tem ngay trong hộp "Lên kệ": mở camera, quét một hoặc nhiều ô thì đổi ô đích sang các ô đó. */
  const [scanOpen, setScanOpen] = useState(false);
  const [scanLocs, setScanLocs] = useState([]);
  /** Bộ ô đã quét được áp vào danh sách chưa — tránh áp lại mỗi lần sơ đồ làm mới. */
  const scanApplied = useRef('');
  /**
   * Sau khi xếp hàng xong: bước đặt mức độ đầy cho từng ô vừa xếp.
   * null = chưa tới bước này; người dùng đặt ngay hoặc bấm "Để sau".
   */
  const [fillStep, setFillStep] = useState(null);
  /* Ngay len ke thuc te: mac dinh hom nay; doi sang ngay khac neu o ke duoc giu truoc. */
  const [placedOn, setPlacedOn] = useState(() => {
    const now = new Date();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 10);
  });
  const [ready, setReady] = useState(false);
  const [boot, setBoot] = useState(false);
  /**
   * `true` = sơ đồ đang dùng là bản vừa lấy từ máy chủ ở lần mở này.
   * Bản lưu trong bộ nhớ (WH_CACHE) có thể đã cũ — thiếu hàng vừa xếp và thiếu
   * mức đầy vừa đặt, nên chỉ được vẽ để nhìn, KHÔNG được dùng để gợi ý ô.
   */
  const [fresh, setFresh] = useState(false);
  /**
   * Ô đang chọn nháy cùng một nhịp: mỗi lần danh sách ô thay đổi thì cho tất cả
   * ô khởi động lại animation trong cùng một khung hình, nên không bị lệch pha.
   */
  const mapRef = useRef(null);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    /* Đổi kho thì bỏ hết ô của kho cũ, chọn lại từ đầu cho khỏi lẫn. */
    setPicked([]);
    setFixedLoc({});
    setExtraSlots({});
    setTouched(false);
    setOpenRacks(new Set());
    /* Cho phép gợi ý ô trống chạy lại theo sơ đồ của kho mới. */
    setReady(false);
    setFresh(false);
    /* Kho đã từng mở: vẽ ngay bằng bản trong bộ nhớ, không hiện màn hình chờ. */
    const cached = WH_CACHE.get(wh);
    if (cached) {
      setMyRacks(cached.racks);
      setData(cached.layout);
      setBoot(true);
    } else {
      setData(null);
      setBoot(false);
    }
    // Lấy sơ đồ kho và cấu hình "dãy kệ tôi quản lý" cùng lúc, để lần gợi ý đầu tiên đã tính đến cấu hình.
    Promise.all([
      api.warehouse(wh, controller.signal),
      api.myRacks(wh, controller.signal).catch(() => ({ racks: [] })),
    ])
      .then(([layout, mine]) => {
        if (!alive) return;
        const racks = mine?.racks ?? [];
        WH_CACHE.set(wh, { layout, racks });
        setMyRacks(racks);
        setData(layout);
        setBoot(true);
        setFresh(true);
        /* Kho còn lại nạp sẵn ngầm để lần chuyển tab sau là tức thì. */
        const other = whListRef.current.find((code) => code !== wh);
        if (other && !WH_CACHE.has(other)) {
          Promise.all([api.warehouse(other), api.myRacks(other).catch(() => ({ racks: [] }))])
            .then(([layout2, mine2]) => {
              WH_CACHE.set(other, { layout: layout2, racks: mine2?.racks ?? [] });
            })
            .catch(() => {});
        }
      })
      .catch((err) => {
        if (!alive || err.name === 'AbortError') return;
        setError(t(errKey(err, 'stock.error')));
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [wh]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const slots = useMemo(() => data?.slots ?? {}, [data]);
  const fillMap = useMemo(() => data?.fill ?? {}, [data]);
  /** % đầy đã đo của ô; 0 = chưa đo. */
  const pctOf = (loc) => Number(fillMap[loc] ?? 0) || 0;
  /**
   * Ô đã có hàng vẫn xếp thêm được, miễn là còn chỗ (mức đầy < 100%).
   * Chỉ ô kín 100% MỚI bị khoá, và chỉ khi ô đó thật sự đang có hàng:
   * dấu % còn sót ở một ô trống (dữ liệu cũ) không được phép làm mờ ô —
   * đó chính là lỗi "ô trống mà bị khoá, gợi ý nhảy sang ô khác".
   */
  const hasGoods = (loc) => (slots[loc] ?? []).length > 0;
  const isFull = (loc) => pctOf(loc) >= 100 && hasGoods(loc);
  /* Bản SQL chưa chạy script 14 thì chưa lưu được ngày lên kệ — khoá ô chọn ngày lại. */
  const dateReady = data?.dateReady !== false;
  const map = data?.layout?.map ?? null;
  /**
   * Chỉ hiện khu/kệ người dùng đã khai báo trong Cài đặt → Dãy kệ.
   * Chưa khai báo gì thì không vẽ sơ đồ, mà nhắc đi cấu hình trước.
   */
  const allowedRacks = useMemo(() => {
    const set = new Set(myRacks);
    /* Trang tồn kho mở sơ đồ cho mọi dãy: thủ kho chưa khai báo "Dãy kệ" vẫn thấy được ô. */
    if (!requireRacks) (map?.racks ?? []).forEach((rack) => set.add(rack.code));
    /* Ô vừa quét tem có thể nằm ở dãy người dùng không khai báo (mượn tạm hàng xóm):
       vẫn mở dãy đó ra để chọn được đúng ô vừa quét. */
    const wants = [...seedLocs, ...scanLocs].filter(Boolean).map((loc) => String(loc).toUpperCase());
    if (wants.length) {
      (map?.cells ?? []).forEach((cell) => {
        if (wants.includes(String(cell.loc).toUpperCase())) set.add(cell.rack);
      });
    }
    return set;
  }, [myRacks, seedLocs, scanLocs, map, requireRacks]);
  const needConfig = boot && allowedRacks.size === 0;
  const cells = useMemo(
    () => (map?.cells ?? []).filter((cell) => allowedRacks.has(cell.rack)),
    [map, allowedRacks],
  );
  const racks = useMemo(
    () => (map?.racks ?? []).filter((rack) => allowedRacks.has(rack.code)),
    [map, allowedRacks],
  );
  const zones = useMemo(() => {
    const list = data?.layout?.zones ?? [];
    return list.filter((zone) => racks.some((rack) => rack.zone === zone.code));
  }, [data, racks]);

  /** Ô của từng dãy, xếp theo tầng rồi theo số ô. */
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

  /**
   * Số ô còn xếp được = mọi ô chưa kín 100%, kể cả ô đang có hàng dở.
   * Hệ thống ưu tiên dồn hàng vào ô đã có đúng mã NPL này, nên "còn bao nhiêu ô"
   * phải tính cả các ô đó, không chỉ ô trống hoàn toàn.
   */
  const openCount = useMemo(
    () => cells.reduce((total, cell) => ((Number(fillMap[cell.loc] ?? 0) >= 100
      && (slots[cell.loc] ?? []).length > 0) ? total : total + 1), 0),
    [cells, fillMap, slots],
  );

  /** Mã NPL đang xếp — để nhận ra ô nào đã có sẵn đúng mã đó. */
  const myMats = useMemo(
    () => new Set(items.map((row) => String(row.mat_no ?? '').trim()).filter(Boolean)),
    [items],
  );

  /** Ô đang có hàng và trong đó có đúng mã NPL đang xếp (ô "cùng mã"). */
  const sameMatCells = useMemo(() => {
    const bag = new Set();
    Object.entries(slots).forEach(([loc, list]) => {
      if (list.some((entry) => myMats.has(String(entry.mat_no ?? '').trim()))) bag.add(loc);
    });
    return bag;
  }, [slots, myMats]);

  /** Để tra vị trí ô trên sơ đồ (hàng r, cột c) khi cần sắp thứ tự ô. */
  const cellAt = useMemo(() => {
    const bag = new Map();
    cells.forEach((cell) => bag.set(cell.loc, cell));
    return bag;
  }, [cells]);

  /**
   * Thứ tự ô theo số kệ in trên ô: kệ D14-1-1 là #1, rồi D14-1-2, D14-1-3...
   * (không theo thứ tự bấm, nên bỏ chọn rồi chọn lại thì số thứ tự không bị đảo).
   */
  const sortPicked = (list) => list.slice().sort((a, b) => {
    const one = cellAt.get(a);
    const two = cellAt.get(b);
    if (!one || !two) return 0;
    return (one.r - two.r) || (one.slot - two.slot);
  });

  /** Khu nào khớp tên nguyên liệu nhất thì gợi ý trước. */
  const zoneOrder = useMemo(() => {
    const text = items.map((row) => String(row.mat_name ?? '')).join(' ').toLowerCase();
    let hint = 'D';
    if (/\bfr\b|fire|chịu lửa|阻燃/.test(text)) hint = 'C';
    else if (/\bbo\b|rib|gân|罗纹|螺纹/.test(text)) hint = 'B';
    else if (/vải|fabric|thun|布|面料/.test(text)) hint = 'A';
    const all = [];
    racks.forEach((rack) => {
      if (!all.includes(rack.zone)) all.push(rack.zone);
    });
    const order = all.filter((zone) => zone !== 'G');
    if (all.includes('G')) order.push('G');
    const first = order.includes(hint) ? hint : (order[0] ?? hint);
    return [first, ...order.filter((zone) => zone !== first)];
  }, [items, racks]);

  /** Dãy nào đang để đúng mã hàng này thì ưu tiên dồn vào đó. */
  const rackScore = useMemo(() => {
    const mine = new Set(items.map((row) => String(row.mat_no ?? '')));
    const score = new Map();
    byRack.forEach((list, code) => {
      const hit = list.some((cell) => (slots[cell.loc] ?? []).some((entry) => mine.has(String(entry.mat_no ?? ''))));
      if (hit) score.set(code, 1);
    });
    return score;
  }, [byRack, slots, items]);

  /**
   * Gợi ý n ô: ưu tiên dãy kệ người dùng khai báo, rồi đúng khu.
   * Thứ tự chọn ô:
   *  1. Ô còn chỗ và ĐÃ CÓ ĐÚNG MÃ NPL này — dồn hàng mới vào chỗ hàng cũ cho dễ tìm;
   *  2. Ô còn trống hoàn toàn.
   * Ô kín 100% và ô đang chứa mã NPL khác thì không gợi ý.
   */
  const suggest = (n, exclude) => {
    if (!cells.length || n <= 0) return [];
    const ordered = [];
    const push = (rack) => {
      if (rack && !ordered.includes(rack)) ordered.push(rack);
    };
    // Dãy mình quản lý đứng trước, đúng thứ tự đã chọn trong mục tài khoản.
    myRacks.forEach((code) => push(racks.find((rack) => rack.code === code)));
    zoneOrder.forEach((zone) => {
      const list = racks.filter((rack) => rack.zone === zone)
        .sort((a, b) => ((rackScore.get(b.code) ?? 0) - (rackScore.get(a.code) ?? 0)) || (a.label.r - b.label.r));
      list.forEach(push);
    });
    racks.forEach(push);

    const out = [];
    /* Lượt 1 = ô cùng mã, lượt 2 = ô trống; vẫn đi theo thứ tự dãy kệ ở trên. */
    const take = (accept) => {
      for (const rack of ordered) {
        for (const cell of byRack.get(rack.code) ?? []) {
          if (out.length >= n) return true;
          if (pctOf(cell.loc) >= 100 && (slots[cell.loc] ?? []).length > 0) continue;
          if (exclude && exclude.has(cell.loc)) continue;
          if (out.includes(cell.loc)) continue;
          if (!accept(cell)) continue;
          out.push(cell.loc);
        }
      }
      return false;
    };
    take((cell) => sameMatCells.has(cell.loc));
    take((cell) => !(slots[cell.loc] ?? []).length);
    return sortPicked(out);
  };

  // Có dữ liệu + cấu hình dãy kệ lần đầu → gợi ý ngay theo số PO đang chọn.
  /**
   * Chỉ gợi ý khi sơ đồ đã là bản mới lấy từ máy chủ (`fresh`).
   * Nếu gợi ý bằng bản trong bộ nhớ thì ô vừa đặt kín 100% (hoặc vừa xếp hàng)
   * vẫn bị hệ thống chọn và nháy, dù đã hết chỗ.
   */
  useEffect(() => {
    if (ready || !boot || !fresh || !cells.length) return;
    if (touched) return;
    /* Người dùng đã quét tem một hoặc nhiều ô cụ thể: xếp vào đúng các ô đó,
       không gợi ý ô khác. Ô nào đã kín 100% thì bỏ ra; bỏ hết thì mới gợi ý tự động. */
    const asked = seedLocs
      .map((loc) => cells.find((cell) => String(cell.loc).toUpperCase() === String(loc).toUpperCase()))
      .filter(Boolean)
      .filter((cell) => !isFull(cell.loc));
    if (asked.length) {
      applyTargets(asked);
      return;
    }
    const first = Math.max(1, Math.min(need, openCount || need));
    const list = suggest(first);
    setPicked(list);
    setNeed(first);
    setOpenRacks(new Set(pickedOf(list)));
    setReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boot, fresh, cells.length, ready]);

  /**
   * Quét tem trong lúc đang xếp hàng: các ô vừa quét thành ô đích.
   * Phải chờ sơ đồ của kho chứa các ô đó nạp xong (`fresh`) rồi mới áp — nếu không
   * ô chưa có trong danh sách và sẽ bị bỏ qua, người dùng thấy "quét mà không ăn".
   */
  useEffect(() => {
    if (!scanLocs.length || !fresh || !cells.length) return;
    const signature = scanLocs.join('|');
    if (scanApplied.current === signature) return;
    const hits = scanLocs
      .map((loc) => cells.find((cell) => String(cell.loc).toUpperCase() === String(loc).toUpperCase()))
      .filter(Boolean);
    if (!hits.length) return;
    scanApplied.current = signature;
    const usable = hits.filter((cell) => !isFull(cell.loc));
    const full = hits.filter((cell) => isFull(cell.loc));
    /* Cả loạt đều kín 100%: không xếp thêm được, nói rõ để người dùng quét ô khác. */
    if (!usable.length) {
      setError(t('wh.scanFull', { loc: full.map((cell) => shortLoc(cell.loc)).join(', ') }));
      return;
    }
    applyTargets(usable.map((cell) => ({ loc: cell.loc })));
    setOpenRacks((current) => new Set([...current, ...usable.map((cell) => cell.rack)]));
    setError(full.length ? t('wh.scanFullSkipped', { loc: full.map((cell) => shortLoc(cell.loc)).join(', ') }) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanLocs, fresh, cells]);

  /**
   * Nhận các ô vừa quét làm ô đích.
   * Mỗi PO một ô; ô còn dư dồn cho PO cuối để chia số lượng ra nhiều ô
   * (hàng nhiều thì một PO nằm 2–3 ô, số lượng tự chia đều, sửa lại được từng ô).
   */
  function applyTargets(list) {
    const locs = (list ?? []).map((cell) => cell.loc ?? cell).filter(Boolean);
    if (!locs.length) return;
    const rows = Math.max(1, items.length);
    const fixed = {};
    locs.slice(0, rows).forEach((loc, index) => { fixed[index] = loc; });
    const extra = locs.slice(rows);
    setFixedLoc(fixed);
    setExtraSlots(extra.length ? { [rows - 1]: extra } : {});
    setPicked(locs);
    setNeed(locs.length);
    setTouched(true);
    setReady(true);
  }

  /** Quét xong: đổi kho nếu các ô nằm ở kho khác, còn lại để effect phía trên áp vào. */
  const scanPick = (locs) => {
    setScanOpen(false);
    const list = (Array.isArray(locs) ? locs : [locs]).map((loc) => String(loc ?? '')).filter(Boolean);
    if (!list.length) return;
    const targetWh = warehouseOfLoc(list[0]);
    if (targetWh && targetWh !== wh) setWh(targetWh);
    setScanLocs(list);
  };

  /** Dãy chứa các ô đang chọn. */
  function pickedOf(list) {
    const set = new Set();
    list.forEach((loc) => {
      const cell = cells.find((item) => item.loc === loc);
      if (cell) set.add(cell.rack);
    });
    return set;
  }

  // Ô vừa chọn nằm ở dãy nào thì mở dãy đó ra cho thấy.
  useEffect(() => {
    if (!picked.length) return;
    setOpenRacks((current) => {
      const next = new Set(current);
      picked.forEach((loc) => {
        const cell = cells.find((item) => item.loc === loc);
        if (cell) next.add(cell.rack);
      });
      return next.size === current.size ? current : next;
    });
  }, [picked, cells]);

  /**
   * Tăng/giảm "số ô kệ cần dùng" mà KHÔNG làm mất các ô đã đặt tay:
   * - tăng: giữ nguyên ô đang chọn, chỉ thêm ô trống mới vào cuối;
   * - giảm: bỏ những ô cuối, ưu tiên bỏ ô không gán cho PO nào.
   */
  const changeNeed = (value) => {
    const total = Math.max(0, Math.min(value, openCount || value));
    const current = picked;
    if (total === current.length) {
      setNeed(total);
      return;
    }
    let next;
    if (total > current.length) {
      const more = suggest(total - current.length, new Set(current));
      next = sortPicked([...current, ...more]);
    } else {
      const used = new Set(Object.values(fixedLoc));
      Object.values(extraSlots).forEach((list) => list.forEach((loc) => used.add(loc)));
      const drop = new Set();
      for (let i = current.length - 1; i >= 0 && current.length - drop.size > total; i -= 1) {
        if (!used.has(current[i])) drop.add(current[i]);
      }
      for (let i = current.length - 1; i >= 0 && current.length - drop.size > total; i -= 1) {
        drop.add(current[i]);
      }
      next = current.filter((loc) => !drop.has(loc));
    }
    setNeed(next.length);
    setPicked(next);
    const keep = new Set(next);
    // Chỉ dọn các chỉ định trỏ tới ô vừa bị bỏ, giữ nguyên phần còn lại.
    setFixedLoc((bag) => {
      const copy = {};
      Object.entries(bag).forEach(([key, loc]) => { if (keep.has(loc)) copy[key] = loc; });
      return copy;
    });
    setExtraSlots((bag) => {
      const copy = {};
      Object.entries(bag).forEach(([key, list]) => {
        const left = list.filter((loc) => keep.has(loc));
        if (left.length) copy[key] = left;
      });
      return copy;
    });
    setOpenRacks((opens) => new Set([...opens, ...pickedOf(next)]));
    setError('');
  };

  /** Nút "Gợi ý lại": bỏ hết chỉ định tay và lấy bộ ô mới. */
  const resuggest = () => {
    const total = Math.max(1, need || items.length || 1);
    const next = suggest(total);
    if (!next.length) return;
    setPicked(next);
    setNeed(next.length);
    setFixedLoc({});
    setExtraSlots({});
    setOpenRacks((opens) => new Set([...opens, ...pickedOf(next)]));
    setTouched(false);
    setError('');
  };

  const toggleRack = (code) => {
    setOpenRacks((current) => {
      const next = new Set(current);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  const toggleSlot = (loc) => {
    if (busy) return;
    if (isFull(loc)) {
      setError(t('wh.slotFull', { loc: shortLoc(loc) }));
      return;
    }
    setError('');
    setTouched(true);
    if (picked.includes(loc)) {
      const next = picked.filter((item) => item !== loc);
      setPicked(next);
      // Ô bị bỏ thì cũng bỏ khỏi danh sách ô cộng thêm của các PO.
      setExtraSlots((current) => {
        const copy = {};
        Object.entries(current).forEach(([key, list]) => {
          const kept = list.filter((item) => item !== loc);
          if (kept.length) copy[key] = kept;
        });
        return copy;
      });
      // Bỏ ô thì số ô cần dùng giảm theo, bỏ hết thì về 0.
      setNeed(next.length);
      return;
    }
    // Ô mới bấm thêm thì xếp vào cuối danh sách, để số thứ tự các ô cũ không nhảy.
    const next = [...picked, loc];
    setPicked(next);
    setNeed(next.length);
  };

  /**
   * Bỏ một ô cộng thêm của PO. Với 1 PO các ô thừa chính là các ô đã chọn nên
   * bỏ chip là bỏ luôn ô khỏi danh sách; nhiều PO mới chỉ gỡ khỏi danh sách ô cộng thêm.
   */
  const removeExtraSlot = (index, loc) => {
    setTouched(true);
    if (isSingle) {
      toggleSlot(loc);
      return;
    }
    setExtraSlots((current) => {
      const kept = (current[index] ?? []).filter((item) => item !== loc);
      const copy = { ...current };
      if (kept.length) copy[index] = kept;
      else delete copy[index];
      return copy;
    });
  };

  useEffect(() => {
    const el = mapRef.current;
    if (!el) return undefined;
    el.dataset.sync = 'off';
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => { delete el.dataset.sync; });
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [picked]);

  /**
   * PO thứ i nằm ở ô thứ mấy.
   * Mặc định: xếp lần lượt, thiếu ô thì dồn vào ô cuối; người dùng chỉ định tay thì theo chỉ định.
   */
  const assignment = useMemo(() => {
    if (!picked.length) return items.map(() => -1);
    return items.map((_, index) => {
      const fixed = fixedLoc[index];
      if (fixed) {
        const at = picked.indexOf(fixed);
        if (at >= 0) return at;
      }
      return Math.min(index, picked.length - 1);
    });
  }, [items, picked, fixedLoc]);

  /** Chỉ có 1 PO: mọi ô đã chọn đều dành cho PO này, tự chia số lượng ra hết các ô. */
  const isSingle = items.length === 1;

  /** Mỗi PO dùng những ô nào: ô chính (dropdown) + các ô cộng thêm. */
  const locLists = useMemo(() => items.map((_, index) => {
    /* 1 PO: dùng hết số ô đã chọn — không bắt người dùng thêm ô tay cho từng ô thừa. */
    if (isSingle) return [...picked];
    const base = assignment[index];
    const baseLoc = base >= 0 ? picked[base] : null;
    const list = baseLoc ? [baseLoc] : [];
    (extraSlots[index] ?? []).forEach((loc) => {
      if (picked.includes(loc) && !list.includes(loc)) list.push(loc);
    });
    return list;
  }), [items, assignment, picked, extraSlots, isSingle]);

  /**
   * Chia đều số lượng ĐẶT CỦA PO cho các ô của cùng một PO (điền sẵn để người dùng đổi nếu cần).
   * Chỉ chia lại khi số PO hoặc danh sách ô thay đổi — sửa tay từng ô thì giữ nguyên.
   */
  useEffect(() => {
    setSlotQty((current) => {
      const next = { ...current };
      let changed = false;
      items.forEach((row, index) => {
        const locs = locLists[index] ?? [];
        if (!locs.length) return;
        /* Điền sẵn ĐÚNG phần còn phải lên kệ (đặt − đã lên kệ, chặn theo hàng thực về),
           không phải toàn bộ số lượng đặt: hàng về nhiều đợt thì mỗi đợt chỉ xếp phần mới về. */
        const total = capOfRow(row) ?? 0;
        const sig = `${total}|${locs.join('>')}`;
        if (splitSig.current[index] === sig) return;
        splitSig.current[index] = sig;
        const shares = evenSplit(total, locs.length);
        next[index] = {};
        locs.forEach((loc, i) => {
          next[index][loc] = shares[i] ? String(shares[i]) : '';
        });
        changed = true;
      });
      return changed ? next : current;
    });
  }, [items, locLists]);

  const perSlot = useMemo(() => {
    const bag = new Map();
    locLists.forEach((list, index) => {
      list.forEach((loc) => {
        if (!bag.has(loc)) bag.set(loc, []);
        bag.get(loc).push(index + 1);
      });
    });
    return bag;
  }, [locLists]);

  /** Ô đã chọn nhưng chưa PO nào dùng, và ô đông PO nhất. */
  const slotStats = useMemo(() => {
    let used = 0;
    let fullest = 0;
    picked.forEach((loc) => {
      const count = (perSlot.get(loc) ?? []).length;
      if (count) used += 1;
      fullest = Math.max(fullest, count);
    });
    return { used, fullest, spare: picked.length - used };
  }, [picked, perSlot]);

  /** Ô đang bị nhiều PO dùng chung — ghi rõ ngay dưới sơ đồ để không phải đoán. */
  const shareLines = picked
    .map((loc, slotIndex) => ({ loc, no: slotIndex + 1, count: (perSlot.get(loc) ?? []).length }))
    .filter((item) => item.count > 1);

  /** Ô đã chọn mà trong đó đã có hàng sẵn — nhắc để biết là đang xếp thêm, không phải ô trống. */
  const stockLines = picked
    .map((loc, slotIndex) => ({ loc, no: slotIndex + 1, n: (slots[loc] ?? []).length, pct: pctOf(loc) }))
    .filter((item) => item.n > 0);

  /** PO đã lên kệ hết phần hàng đã về: chưa xếp tiếp được cho tới đợt hàng sau. */
  const blockedRows = items.filter((row, index) => (locLists[index] ?? []).length > 0
    && capOfRow(row) === 0);

  /** PO nào đang nằm sẵn ở (những) ô nào — để dọn ô cũ khi chuyển sang ô mới. */
  const oldLocsOf = useMemo(() => {
    const index = new Map();
    Object.entries(slots).forEach(([loc, list]) => {
      list.forEach((entry) => {
        if (!index.has(entry.key)) index.set(entry.key, []);
        const arr = index.get(entry.key);
        if (!arr.includes(loc)) arr.push(loc);
      });
    });
    return index;
  }, [slots]);

  const submit = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    setError('');
    try {
      /* Số lượng lên kệ lần này phải > 0 và không vượt phần còn phải lên kệ của PO
         (hàng về nhiều đợt: mỗi đợt chỉ xếp phần vừa về, phần thiếu vẫn để xếp tiếp sau). */
      const bad = [];
      const eqBad = [];
      const nothing = [];
      items.forEach((row, index) => {
        const locs = locLists[index] ?? [];
        if (!locs.length) return;
        const cap = capOfRow(row);
        /* Đã lên kệ hết phần hàng đã về: nói rõ để không tưởng là nhập sai. */
        if (cap === 0) { nothing.push(row.po_no); return; }
        const sum = round3(splitSum(index, locs));
        /* Cập nhật vị trí TỒN KHO: lượng tồn đang có bao nhiêu thì phải xếp đủ bấy nhiêu
           vào các ô đã chọn — tổng các ô BẰNG đúng số tồn (nhập ít hơn là làm mất một phần
           tồn, nhập nhiều hơn là tự tạo tồn ảo). Lên kệ theo PO thì chỉ cần không vượt phần
           còn thiếu, vì hàng về nhiều đợt là bình thường. */
        const exact = slotOnly && cap !== null;
        if (!(sum > 0)
          || (cap !== null && sum > cap + 0.0005)
          || (exact && sum < cap - 0.0005)) {
          if (exact) {
            /* Dòng tồn kho: nhắc theo mã hàng + lô (dễ nhận ra hơn số phiếu nhập kho). */
            const label = [row.mat_no, row.mat_lot || row.lot].filter(Boolean).join(' · ') || row.po_no;
            eqBad.push(`${label}: ${formatNumber(sum)} / ${formatNumber(cap)}`);
          } else bad.push(`${row.po_no}: ${formatNumber(sum)} / ${formatNumber(cap ?? 0)}`);
        }
      });
      if (nothing.length) {
        setError(t('wh.placeNothingLeft', { list: nothing.join(' · ') }));
        return;
      }
      if (eqBad.length) {
        setError(t('wh.placeEqErr', { detail: eqBad.join(' · ') }));
        return;
      }
      if (bad.length) {
        setError(t('wh.placeCapErr', { detail: bad.join(' · ') }));
        return;
      }
      const groups = new Map();
      items.forEach((row, index) => {
        const detail = details[index] ?? {};
        const locs = locLists[index];
        const key = shelfKeyOf(row);
        /* Chia phần CÒN PHẢI LÊN KỆ cho các ô (không phải toàn bộ số lượng đặt). */
        const poShares = evenSplit(capOfRow(row) ?? 0, locs.length);
        locs.forEach((loc, at) => {
          if (!groups.has(loc)) groups.set(loc, []);
          /* Ô này đã được điền sẵn phần gợi ý; người dùng đổi thì lấy số đã đổi. */
          const own = slotQtyOf(index, loc);
          const typed = String(own).trim() !== '' ? Number(String(own).replace(',', '.')) : poShares[at];
          /* Ô đích đã có sẵn đúng PO này (đợt hàng trước) thì CỘNG DỒN, không ghi đè —
             số nhập ở đây là "lên kệ lần này", hàng cũ vẫn nằm nguyên trong ô.
             Riêng "Cập nhật vị trí tồn kho" là ĐẶT LẠI vị trí cho lượng tồn đang có:
             ô đích ghi đúng số người dùng nhập, cộng dồn sẽ làm tồn bị nhân đôi. */
          const already = Number((slots[loc] ?? []).find((item) => item.key === key)?.qty) || 0;
          const qty = round3(slotOnly ? Number(typed) || 0 : (Number(typed) || 0) + already);
          /* Cuộn / thùng / màu / ghi chú là ghi chú riêng của người dùng, không phải số
             lượng chia cho ô: ghi giống nhau ở mọi ô để mở ô nào cũng thấy cùng thông tin. */
          const noteQty = String(detail.qty ?? '').trim();
          const unitOfRow = detail.unit ?? defaultUnitFor(row);
          /* Giá trị tiền ghi theo phần số lượng của ô, không lặp lại toàn bộ PO ở mọi ô. */
          const unitPri = Number(row.usd_pri) || 0;
          const amt = unitPri && Number(qty) ? Number((Number(qty) * unitPri).toFixed(2)) : '';
          groups.get(loc).push({
            key: shelfKeyOf(row),
            po_no: row.po_no,
            po_id: row.po_id,
            mat_no: row.mat_no,
            mat_name: row.mat_name,
            /* Tồn kho theo lô gửi kèm số lô + kho thật để bảng tồn đọc lại được. */
            lot: row.mat_lot || row.lot || '',
            st_no: row.st_no || '',
            /* Chứng từ nhập kho + giá trị tiền: bảng vị trí kệ lưu 4 cột này. */
            pn_no: row.pn_no || '',
            pn_id: row.pn_id ?? '',
            usd_pri: unitPri || '',
            usd_amt: amt,
            qty,
            unit: row.unit ?? row.po_unit_no ?? '',
            /* Chỉ một trong hai cột được ghi, tuỳ người dùng chọn cuộn hay thùng. */
            rolls: unitOfRow !== 'box' ? noteQty : '',
            boxes: unitOfRow === 'box' ? noteQty : '',
            /* Một PO có thể có nhiều màu (ví dụ vải in 2 màu): lưu thành "red,blue". */
            color: (detail.colors ?? []).join(','),
            note: detail.note ?? '',
          });
        });
      });
      let added = 0;
      const locs = [...groups.keys()];
      /* KHÔNG dọn ô cũ: hàng về nhiều đợt thì một PO nằm nhiều ô là bình thường (đợt trước
         ở ô A, đợt này xếp thêm vào ô A hoặc ô B). Muốn dời hẳn sang ô khác thì dùng
         nút "Chuyển ô kệ" trong chi tiết ô — ở đó có chọn số lượng chuyển. */
      for (const loc of locs) {
        const result = await api.placeOnShelf(wh, loc, groups.get(loc), placedOn);
        added += result?.added ?? groups.get(loc).length;
      }
      /* Cập nhật vị trí tồn kho: lô đã được đặt lại vào ô mới thì gỡ khỏi ô cũ mà lần này
         không chọn, nếu không cùng một lượng tồn sẽ nằm ở hai ô và bị đếm hai lần. */
      if (slotOnly) {
        const stale = [];
        items.forEach((row, index) => {
          const keep = locLists[index] ?? [];
          (oldLocsOf.get(shelfKeyOf(row)) ?? []).forEach((loc) => {
            if (!keep.includes(loc)) stale.push([loc, shelfKeyOf(row)]);
          });
        });
        for (const [loc, key] of stale) {
          await api.removeFromShelfSlot(wh, loc, [key]);
        }
      }
      /* Xếp hàng tồn vào ô là xong việc: không mở bước đặt mức độ đầy của kệ. */
      if (slotOnly) {
        onDone({ added, loc: locs.map(shortLoc).join(', '), locs, deferred: false });
        return;
      }
      /* Xếp xong thì sang bước đặt mức độ đầy cho từng ô vừa xếp (đặt ngay hoặc để sau).
         Ô đã có mức đầy thì lấy lại đúng số cũ; ô mới để 0 để thủ kho tự nhập, KHÔNG
         mặc định 100% — mặc định 100% là ô bị khoá, lần sau không xếp thêm được. */
      setFillStep({
        locs,
        added,
        poCount: items.length,
        pct: Object.fromEntries(locs.map((loc) => [loc, pctOf(loc)])),
      });
    } catch (err) {
      setError(t(errKey(err, 'stock.error')));
    } finally {
      setBusy(false);
    }
  };

  /**
   * Đóng hộp thoại sau khi xếp xong.
   * `deferred` = người dùng chọn "Để sau": còn phải đặt mức độ đầy nên quay về sơ đồ mở đúng ô.
   * Đã lưu mức độ đầy rồi thì không mở lại bảng đặt % nữa.
   */
  const closeAfterPlace = (deferred = false) => {
    if (!fillStep) return;
    onDone({
      added: fillStep.added,
      loc: fillStep.locs.map(shortLoc).join(', '),
      locs: fillStep.locs,
      deferred: Boolean(deferred),
    });
  };

  /** Đổi % của một ô trong bước đặt mức độ đầy. */
  const changeFillPct = (loc, value) => {
    const pct = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    setFillStep((current) => (current
      ? { ...current, pct: { ...current.pct, [loc]: pct } }
      : current));
  };

  /**
   * Ghi mức đầy vừa lưu vào sơ đồ đang giữ trong bộ nhớ, để lần mở sau
   * không đọc phải bản cũ (ô đã kín 100% vẫn bị gợi ý).
   */
  const applyFill = (locs) => {
    const saved = {};
    locs.forEach((loc) => { saved[loc] = fillStep.pct[loc] ?? 0; });
    const patch = (layout) => (layout
      ? { ...layout, fill: { ...(layout.fill ?? {}), ...saved } }
      : layout);
    setData((current) => patch(current));
    const entry = WH_CACHE.get(wh);
    if (entry?.layout) WH_CACHE.set(wh, { ...entry, layout: patch(entry.layout) });
  };

  /** Lưu mức độ đầy cho tất cả ô vừa xếp rồi đóng. */
  const saveFillStep = async () => {
    if (!fillStep || busy) return;
    setBusy(true);
    setError('');
    try {
      for (const loc of fillStep.locs) {
        await api.setSlotFill(wh, loc, fillStep.pct[loc] ?? 0);
      }
      applyFill(fillStep.locs);
      setBusy(false);
      closeAfterPlace(false);
    } catch (err) {
      setError(t(errKey(err, 'stock.error')));
      setBusy(false);
    }
  };

  const renderRack = (rack) => {
    const own = byRack.get(rack.code) ?? [];
    const isOpen = openRacks.has(rack.code);
    const used = own.filter((cell) => (slots[cell.loc]?.length ?? 0) > 0).length;
    const layers = [...new Set(own.map((cell) => cell.layer))].sort((a, b) => a - b);
    const perLayer = layers.reduce((max, layer) => Math.max(max, own.filter((cell) => cell.layer === layer).length), 1);
    /** Số ô mỗi hàng: dãy khai báo `perRow` (kho F7: 20 ô thành 2 hàng 10 ô) thì theo khai báo. */
    const perRow = rack.perRow ? Math.min(rack.perRow, perLayer) : perLayer;
    const pickedHere = own.filter((cell) => picked.includes(cell.loc)).length;
    /**
     * `rtl` = hướng đánh số ô bên trong kệ (theo dữ liệu `dir`).
     * `mirror` = soi gương cả hàng kệ theo làn (làn phải: mã kệ dồn sang phải) — F3 theo làn như Excel.
     */
    const laneRight = rack.label.c > LANE_SPLIT;
    const rtl = rack.dir ? rack.dir === 'rtl' : laneRight;
    const mirror = wh === 'F3' ? laneRight : rtl;
    return (
      <section key={rack.code} className="wp-rack" data-zone={rack.zone} data-open={isOpen} data-hot={pickedHere > 0}>
        <button type="button" className="wp-rack-head" data-rtl={mirror} aria-expanded={isOpen} onClick={() => toggleRack(rack.code)} title={materialsText(rack, lang)}>
          <span className="wp-bar" />
          <b className="wp-code">{rack.code}</b>
          <span className="wp-meta">{own.length - used} {t('wh.free')}</span>
          <span className="wp-track" aria-hidden="true"><i style={{ width: `${own.length ? Math.round((used / own.length) * 100) : 0}%` }} /></span>
          <span className="wp-count" data-full={used === own.length && used > 0}>{used}/{own.length}</span>
          <ChevronDown size={13} className="wp-chev" />
        </button>

        {isOpen && (
          <div className="wp-rack-body">
            {layers.map((layer) => (
              /* Dãy một tầng (kho F7) thì bỏ nhãn tầng, để ô rộng hơn. */
              <div className="wp-row" key={layer} data-rtl={mirror} data-single={layers.length === 1}>
                {layers.length > 1 && <span className="wp-lv">{t('wh.layerShort', { n: layer })}</span>}
                <div className="wp-slots" style={{ '--n': perRow }}>
                  {own.filter((cell) => cell.layer === layer).slice().sort((a, b) => (
                    rtl ? b.slot - a.slot : a.slot - b.slot
                  )).map((cell) => {
                    const bag = slots[cell.loc] ?? [];
                    const index = picked.indexOf(cell.loc);
                    const holders = perSlot.get(cell.loc) ?? [];
                    const pct = pctOf(cell.loc);
                    const full = isFull(cell.loc);
                    return (
                      <button
                        key={cell.loc}
                        type="button"
                        className="wp-slot"
                        data-used={bag.length > 0}
                        data-full={full}
                        data-pick={index >= 0}
                        data-spare={index >= 0 && !holders.length}
                        data-share={holders.length > 1}
                        data-pos={holders.length}
                        title={index >= 0
                          ? `${cell.loc} · ${t('wh.slotWord')} #${index + 1}${holders.length ? ` · ${holders.length} PO: ${items.filter((_, i) => holders.includes(i + 1)).map((row) => row.po_no).join(', ')}` : ''}${pct > 0 ? ` · ${pct}%` : ''}`
                          : (bag.length
                            ? `${cell.loc} · ${bag.map((entry) => entry.po_no).join(', ')}${pct > 0 ? ` · ${full ? t('wh.slotPctFull') : t('wh.slotPct', { pct })}` : ''}`
                            : `${cell.loc} · ${pct > 0 ? (full ? t('wh.slotPctFull') : t('wh.slotPct', { pct })) : t('wh.free')}`)}
                        onClick={() => toggleSlot(cell.loc)}
                      >
                        {index >= 0 ? (
                          <>
                            <b className="wp-slot-ord">{index + 1}</b>
                            <span className="wp-slot-pos">
                              {(holders.length > 3
                                ? [holders.slice(0, Math.ceil(holders.length / 2)), holders.slice(Math.ceil(holders.length / 2))]
                                : [holders]
                              ).map((group, row) => (
                                <span key={row}>{group.length ? group.join('-') : '–'}</span>
                              ))}
                            </span>
                          </>
                        ) : cell.slot}
                        {index < 0 && bag.length > 0 && <i>{bag.length}</i>}
                        {/* Ô đã đặt mức đầy thì ghi % ngay trên ô, kể cả ô chưa có dòng hàng nào
                            (ô bị khoá vì đầy 100% mà trống hàng vẫn phải nhìn ra được). */}
                        {pct > 0 && <span className="wp-cap">{pct}%</span>}
                        {/* Điện thoại: ô quá nhỏ, chữ % đè lên số thứ tự ô nên thay bằng
                            thanh đầy mảnh ở đáy ô (số % chính xác vẫn có trong tooltip). */}
                        {pct > 0 && <span className="wp-slot-gauge" style={{ '--pct': pct }} aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <div className="wp-rack-foot">
              {materialsText(rack, lang)}
            </div>
          </div>
        )}
      </section>
    );
  };

  const lane = (rack) => (rack.label.c <= LANE_SPLIT ? 'left' : 'right');
  /**
   * Hộp thoại xếp kệ xếp các dãy thành một cột dọc (không đủ chỗ để hai làn nằm cạnh nhau),
   * nên gom theo khu: mỗi khu in tên đúng một lần, các dãy của khu đó liệt kê liền mạch
   * (làn này trước, làn đối diện sau, mỗi làn theo số hàng).
   * Nhờ vậy khu D (D1–D18) không còn bị chẻ thành hai khối trùng tên.
   */
  const byRow = (list) => [...list].sort((a, b) => a.label.r - b.label.r);
  const ordered = zoneOrder.flatMap((zone) => {
    const inZone = racks.filter((rack) => rack.zone === zone);
    return [
      ...byRow(inZone.filter((rack) => lane(rack) === 'left')),
      ...byRow(inZone.filter((rack) => lane(rack) === 'right')),
    ];
  });

  const zoneLabel = (code) => {
    const zone = zones.find((item) => item.code === code);
    return zone ? warehouseLabel(zone, lang) : code;
  };

  /** Một cột dãy kệ, mỗi khu mở đầu bằng "mã khu + tên khu". */
  const renderLane = (list) => {
    const out = [];
    let lastZone = '';
    list.forEach((rack) => {
      if (rack.zone !== lastZone) {
        lastZone = rack.zone;
        out.push(
          <div className="wp-group" key={`group-${rack.zone}`} data-zone={rack.zone}>
            <b>{rack.zone}</b>
            <span>{zoneLabel(rack.zone)}</span>
          </div>,
        );
      }
      out.push(renderRack(rack));
    });
    return out;
  };

  /* Bước 2: xếp xong rồi thì cả hộp thoại chỉ còn việc đặt mức độ đầy cho từng ô vừa xếp. */
  if (fillStep) {
    return (
      <div className="po-modal-root" role="presentation">
        <div className="po-modal-backdrop" onClick={() => closeAfterPlace(true)} />
        <div className="place-modal pk-fillstep" role="dialog" aria-modal="true" aria-label={t('wh.fillStepTitle')}>
          <div className="pk-fillstep-head">
            <span className="pk-step-badge">{t('wh.fillStepBadge')}</span>
            <h3>{t('wh.fillStepTitle')}</h3>
            <p>{t('wh.fillStepHint')}</p>
            <em className="pk-fillstep-sum">{t('wh.fillStepDone', { n: fillStep.poCount, m: fillStep.locs.length })}</em>
          </div>
          <div className="pk-fillstep-list">
            {fillStep.locs.map((loc) => (
              <div className="pk-fillstep-row" key={loc}>
                <span className="pk-fillstep-loc" title={loc}>{shortLoc(loc)}</span>
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="5"
                  value={fillStep.pct[loc] ?? 0}
                  aria-label={`${shortLoc(loc)} · ${t('wh.fillTitle')}`}
                  onChange={(event) => changeFillPct(loc, event.target.value)}
                />
                <b className="pk-fillstep-val">{fillStep.pct[loc] ?? 0}%</b>
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="1"
                  className="pk-fillstep-num"
                  value={fillStep.pct[loc] ?? 0}
                  aria-label={`${shortLoc(loc)} · ${t('wh.fillTitle')}`}
                  onChange={(event) => changeFillPct(loc, event.target.value)}
                />
                <span className="pk-fillstep-ticks">
                  {[0, 25, 50, 75, 100].map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      className="pk-fillstep-tick"
                      data-on={String((fillStep.pct[loc] ?? 0) === pct)}
                      onClick={() => changeFillPct(loc, pct)}
                    >
                      {pct}
                    </button>
                  ))}
                </span>
              </div>
            ))}
          </div>
          <div className="pk-fillstep-foot">
            {error && <em className="pk-error">{error}</em>}
            <button type="button" className="btn btn-ghost" onClick={() => closeAfterPlace(true)}>
              {t('wh.fillLater')}
            </button>
            <button type="button" className="btn btn-primary" onClick={saveFillStep} disabled={busy}>
              {busy ? t('wh.saving') : t('wh.fillSave')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  /* Có dòng đã nằm một phần trên kệ ⇒ đây là lần xếp tiếp (PO chưa về đủ), không phải
     lần lên kệ đầu tiên — dùng để đổi tiêu đề/nhãn cho khỏi lẫn. */
  const repeatPlace = !slotOnly && items.some((row) => Number(row?.placed_qty) > 0);

  return (
    <div className="po-modal-root" role="presentation">
      <div className="po-modal-backdrop" onClick={onClose} />
      <div className="place-modal is-wide" role="dialog" aria-modal="true" aria-label={t(slotOnly ? 'wh.titleLoc' : (repeatPlace ? 'wh.titleAgain' : 'wh.title'), { wh })}>
        <div className="group-head">
          <div>
            <span className="pk-step-badge">{t('wh.step1Badge')}</span>
            {/* Hàng đã có một phần trên kệ (lên kệ lần 2 trở đi): nói ngay để không lẫn
                với lần xếp đầu tiên. */}
            {repeatPlace && (
              <span className="pk-step-badge is-again" title={t('wh.againTip')}>
                {t('wh.againBadge')}
              </span>
            )}
            <h2>{t(slotOnly ? 'wh.titleLoc' : (repeatPlace ? 'wh.titleAgain' : 'wh.title'), { wh })}</h2>
            <em className="pk-step-sub">{t(repeatPlace ? 'wh.step1SubAgain' : 'wh.step1Sub')}</em>
          </div>
          <div className="pk-whs" role="group" aria-label={t('wh.whPick')} title={t('wh.whPick')}>
            {whList.map((code) => (
              <button
                key={code}
                type="button"
                className="pk-wh"
                data-on={wh === code}
                aria-pressed={wh === code}
                onClick={() => setWh(code)}
              >
                {t('wh.whName', { wh: code })}
              </button>
            ))}
          </div>
          <button type="button" className="btn-icon" onClick={onClose} aria-label={t('wh.cancel')} title={t('wh.cancel')}>
            <X size={16} />
          </button>
        </div>

        {needConfig && (
          <div className="pk-need-racks">
            <b>{t('wh.needRacksTitle')}</b>
            <span>{t('wh.needRacksSub')}</span>
            <button type="button" className="btn btn-primary" onClick={onConfigureRacks}>
              <LayoutGrid size={14} />
              {t('wh.needRacksOpen')}
            </button>
          </div>
        )}

        {!needConfig && (
        <>
        <div className="pk-top">
          <div className="pk-need">
            {needLocked ? (
              /* Ô đã chọn bằng mã quét: hiện đúng số ô đó, không cho bấm tăng/giảm. */
              <span className="pk-need-lock">
                <Check size={13} />
                {t('wh.needScanned', { n: need })}
                <button type="button" className="pk-need-edit" onClick={() => setNeedManual(true)}>
                  {t('wh.needEdit')}
                </button>
              </span>
            ) : (
              <>
                <span className="pk-need-label">{t('wh.needSlots')}</span>
                <div className="pk-stepper">
                  <button type="button" onClick={() => changeNeed(need - 1)} disabled={need <= 0} aria-label="-">
                    <Minus size={13} />
                  </button>
                  <b>{need}</b>
                  <button type="button" onClick={() => changeNeed(need + 1)} disabled={need >= openCount} aria-label="+">
                    <Plus size={13} />
                  </button>
                </div>
              </>
            )}
            <span className="pk-sep" aria-hidden="true" />
            <DatePicker
              value={placedOn}
              onChange={setPlacedOn}
              label={t('wh.placeDate')}
              hint={t('wh.placeDateHint')}
              offHint={t('wh.placeDateOff')}
              locked={!dateReady}
              lockedText={t('wh.placeDateLocked')}
              reservedText={t('wh.reserved')}
            />
          </div>
          <div className="pk-top-right">
            {/* Đã quét tem rồi thì không mời quét lại, cũng không gợi ý bộ ô khác — sẽ đè
                lên đúng những ô vừa quét. */}
            {!needLocked && (
              <button
                type="button"
                className="btn btn-ghost pk-scan"
                onClick={() => setScanOpen(true)}
                title={t('wh.scanBinTip')}
              >
                <ScanLine size={13} />
                <span>{t('wh.scanBin')}</span>
              </button>
            )}
            {!needLocked && (
              <button type="button" className="btn btn-ghost pk-again" onClick={resuggest}>
                <Sparkles size={13} />
                {t('wh.suggestAgain')}
              </button>
            )}
            <span className="pk-free">{t('wh.freeLeft', { n: formatNumber(openCount) })}</span>
          </div>
        </div>

        <div className="pk-body">
          <aside className="pk-side">
            <div className="pk-picked-block">
              <div className="pk-picked-head">{t('wh.pickedSlots', { n: picked.length })}</div>
              <div className="pk-chips">
                {picked.map((loc, index) => (
                  <span className="pk-chip" key={loc}>
                    <b>{index + 1}</b>
                    {shortLoc(loc)}
                    <button type="button" onClick={() => toggleSlot(loc)} aria-label={t('wh.remove')} title={t('wh.remove')}>
                      <X size={11} />
                    </button>
                  </span>
                ))}
                {!picked.length && <span className="pk-empty">{t('wh.noSlotPicked')}</span>}
              </div>
              {picked.length > 0 && !touched && (
                <span className="pk-auto-note">
                  <i aria-hidden="true" />
                  {t('wh.autoNote')}
                </span>
              )}
            </div>

            <div className="pk-side-head">{t('wh.picked', { n: items.length })}</div>
            <div className="pk-side-list">
              {items.map((row, index) => {
                const at = assignment[index];
                const locs = locLists[index];
                const oldList = oldLocsOf.get(shelfKeyOf(row)) ?? [];
                const oldLoc = oldList[0];
                const moved = oldList.some((loc) => !locs.includes(loc));
                const added = locs.slice(1).sort((a, b) => picked.indexOf(a) - picked.indexOf(b));
                const freeChoices = picked
                  .map((item, slotIndex) => ({
                    value: slotIndex, no: slotIndex + 1, loc: shortLoc(item), raw: item,
                  }))
                  .filter((opt) => !locs.includes(opt.raw));
                return (
                  <div
                    className="pk-po"
                    key={`${row.po_no}-${row.po_id}-${row.mat_no}-${row.mat_lot ?? ''}-${row.st_no ?? ''}-${index}`}
                    data-no={index + 1}
                    data-move={Boolean(moved)}
                  >
                    <div className="pk-po-top">
                      <b>{row.po_no}</b>
                      {row.po_id != null && <span className="pk-po-id">ID {row.po_id}</span>}
                      {locs.length > 0 && (
                        /* Góc phải trên: chỉ nói đang đặt vào mấy ô; mã ô xem ở ô "#" bên dưới. */
                        <span className="pk-po-loc" title={locs.map(shortLoc).join(', ')}>
                          {`${locs.length} ${t('wh.slotWord')}`}
                        </span>
                      )}
                    </div>
                    <div className="pk-po-sub">
                      <span className="pk-po-mat">{row.mat_no}</span>
                      {row.mat_lot ? (
                        <span className="pk-po-lot">
                          {t('stock.col.lot')} {row.mat_lot}
                          {row.st_no ? ` · ${t('stock.whWord')} ${row.st_no}` : ''}
                        </span>
                      ) : null}
                    </div>
                    <span className="pk-po-name">{row.mat_name}</span>
                    <span className="pk-po-qty">
                      {/* Dòng tồn kho (Cập nhật vị trí tồn kho) thì con số này là SỐ LƯỢNG TỒN,
                          không phải số lượng đặt của PO — ghi đúng tên để không hiểu nhầm.
                          Dòng PO: mốc để xếp là số TẠM NHẬP nếu đã có (hàng về bao nhiêu xếp
                          bấy nhiêu), chưa có tạm nhập mới lấy số đặt. Đã lên kệ một phần thì
                          hiện số CÒN PHẢI XẾP. */}
                      {slotOnly ? (
                        <>
                          {t('wh.stockQty')}: <b>{formatNumber(row.po_qty)}</b>
                        </>
                      ) : Number(row.placed_qty) > 0 ? (
                        <>
                          {t('wh.poLeft')}:{' '}
                          <b>{formatNumber(capOfRow(row))}</b>
                          {baseKindOf(row) && (
                            <i className="pk-po-base">
                              {' '}
                              {t(baseKindOf(row) === 'temp' ? 'wh.baseTemp' : 'wh.baseOrdered', { n: formatNumber(baseOfRow(row)) })}
                            </i>
                          )}
                        </>
                      ) : Number(row.temp_rcv_qty) > 0 ? (
                        <>
                          {t('wh.tempRcvQty')}: <b>{formatNumber(row.temp_rcv_qty)}</b>
                        </>
                      ) : (
                        <>
                          {t('wh.poQty')}: <b>{formatNumber(row.po_qty)}</b>
                        </>
                      )}
                      {row.po_unit_no ? <i>{row.po_unit_no}</i> : null}
                    </span>
                    {picked.length > 0 && (
                      <div className="pk-po-slot">
                        <span>{t('wh.slotFor')}</span>
                        <SlotSelect
                          value={at}
                          ariaLabel={t('wh.slotFor')}
                          options={picked.map((item, slotIndex) => ({
                            value: slotIndex,
                            no: slotIndex + 1,
                            loc: shortLoc(item),
                          }))}
                          onChange={(slotIndex) => {
                            const next = picked[slotIndex];
                            setTouched(true);
                            setFixedLoc((current) => {
                              const copy = { ...current };
                              if (next) copy[index] = next;
                              else delete copy[index];
                              return copy;
                            });
                          }}
                        />
                        {added.map((extra) => (
                          <span
                            className="pk-po-chip"
                            key={extra}
                            /* Số tròn = ô thứ mấy trong đợt xếp này, khớp với số trên sơ đồ kho. */
                            title={t('wh.slotNoTip', { n: picked.indexOf(extra) + 1 })}
                          >
                            <b className="pk-po-chip-no">{picked.indexOf(extra) + 1}</b>
                            {shortLoc(extra)}
                            <button
                              type="button"
                              aria-label={t('wh.remove')}
                              onClick={() => removeExtraSlot(index, extra)}
                            >
                              <X size={9} />
                            </button>
                          </span>
                        ))}
                        <SlotSelect
                          variant="add"
                          value={-1}
                          ariaLabel={t('wh.addSlot')}
                          options={freeChoices}
                          onChange={(slotIndex) => {
                            const extra = picked[slotIndex];
                            if (!extra) return;
                            setTouched(true);
                            setExtraSlots((current) => {
                              const list = current[index] ?? [];
                              if (list.includes(extra)) return current;
                              return { ...current, [index]: [...list, extra] };
                            });
                          }}
                        />
                      </div>
                    )}
                    {/* Hai chế độ dùng chung khối này:
                        · Lên kệ thường: hỏi "số lượng lên kệ lần này" của PO còn thiếu.
                        · Cập nhật vị trí tồn kho (slotOnly): hỏi "số lượng mỗi ô" để chia
                          đúng lượng hàng đang tồn (ví dụ tồn 10, xếp 6 vào ô này 4 vào ô kia). */}
                    {picked.length > 0 && (() => {
                      const detail = details[index] ?? {};
                      const unit = detail.unit ?? defaultUnitFor(items[index]);
                      const locs = locLists[index] ?? [];
                      const row = items[index];
                      const cap = capOfRow(row);
                      const placedQty = placedOfRow(row);
                      /* Đơn vị của SỐ LƯỢNG (YD, KG, PCS…) — khác `unit` là đơn vị đóng gói ghi chú. */
                      const qtyUnit = String(row.po_unit_no || row.unit || '').trim();
                      const sum = round3(splitSum(index, locs));
                      return (
                        <div className="pk-po-detail">
                          {/* Khu 1: số lượng lên kệ LẦN NÀY (một ô hay nhiều ô đều nhập được).
                              Hàng về nhiều đợt: mỗi đợt nhập đúng phần vừa về, phần còn lại
                              vẫn nằm trong "PO chưa về đủ" để xếp tiếp. */}
                          {locs.length > 0 && cap === 0 && (
                            <div className="pk-split">
                              <div className="pk-split-head">
                                <b>{t('wh.placeQtyNow')}</b>
                              </div>
                              <p className="pk-split-none">
                                {t('wh.placeNothingLeft', { list: row.po_no })}
                              </p>
                            </div>
                          )}
                          {locs.length > 0 && cap !== 0 && (
                            <div className="pk-split">
                              <div className="pk-split-head">
                                <b>{slotOnly ? t('wh.qtyPerCell') : t('wh.placeQtyNow')}</b>
                                {!slotOnly && placedQty > 0 && (
                                  <i>{t('wh.placeAlready', {
                                    placed: formatNumber(placedQty),
                                    total: formatNumber(baseOfRow(row) ?? 0),
                                  })}
                                  </i>
                                )}
                              </div>
                              <div className="pk-split-rows">
                                {locs.map((loc) => (
                                  <label className="pk-split-row" key={loc}>
                                    <span className="pk-split-loc" title={loc}>{shortLoc(loc)}</span>
                                    <input
                                      value={slotQtyOf(index, loc)}
                                      inputMode="decimal"
                                      placeholder={t('wh.detailDash')}
                                      aria-label={`${shortLoc(loc)} · ${t('wh.qty')}`}
                                      onChange={(event) => setSlotQtyOf(index, loc, event.target.value)}
                                    />
                                    {/* Đơn vị của số lượng (YD, KG, PCS…) — người dùng biết mình
                                        đang nhập theo đơn vị nào, khỏi phải nhìn sang thẻ PO. */}
                                    {qtyUnit && <span className="pk-split-unit">{qtyUnit}</span>}
                                  </label>
                                ))}
                              </div>
                              {cap > 0 && (() => {
                                /* Tồn kho: tổng các ô phải BẰNG số tồn; lên kệ PO: chỉ cần ≤ phần còn thiếu. */
                                const exact = slotOnly;
                                const badSum = !(sum > 0) || sum > cap + 0.0005 || (exact && sum < cap - 0.0005);
                                const diff = round3(cap - sum);
                                return (
                                  <div className="pk-split-sum" data-bad={badSum}>
                                    {exact
                                      ? t('wh.splitSumEq', { sum: formatNumber(sum), total: formatNumber(cap) })
                                      : t('wh.splitSum', { sum: formatNumber(sum), total: formatNumber(cap) })}
                                    {qtyUnit ? ` ${qtyUnit}` : ''}
                                    {exact && diff > 0.0005 && (
                                      <em className="pk-split-diff">{t('wh.splitShort', { diff: formatNumber(diff) })}</em>
                                    )}
                                    {exact && diff < -0.0005 && (
                                      <em className="pk-split-diff">{t('wh.splitOver', { diff: formatNumber(-diff) })}</em>
                                    )}
                                  </div>
                                );
                              })()}
                            </div>
                          )}
                          {/* Khu 2: ghi chú riêng của người dùng — không dùng để chia số lượng */}
                          <div className="pk-notes">
                            <div className="pk-notes-hint" title={t('wh.notesTip')}>
                              <StickyNote size={10} />
                              <b>{t('wh.notesTitle')}</b>
                            </div>
                            {/* Cuộn / thùng + số lượng là ghi chú của lần LÊN KỆ theo PO;
                                xếp hàng tồn kho (slotOnly) đã có ô "số lượng mỗi ô" nên bỏ đi
                                để không phải nhập hai lần cùng một thứ. */}
                            {!slotOnly && (
                            <div className="pk-detail-row">
                              <div className="pk-unit" role="group" aria-label={t('wh.unit')}>
                                {UNITS.map((item) => (
                                  <button
                                    type="button"
                                    key={item}
                                    data-on={unit === item}
                                    aria-pressed={unit === item}
                                    onClick={() => setDetail(index, { unit: item })}
                                  >
                                    {t(item === 'roll' ? 'wh.unitRoll' : 'wh.unitBox')}
                                  </button>
                                ))}
                              </div>
                              <div className="pk-amount">
                                <button type="button" onClick={() => stepQty(index, -1)} aria-label="-">
                                  <Minus size={11} />
                                </button>
                                <input
                                  value={qtyOf(index)}
                                  inputMode="numeric"
                                  placeholder={t('wh.detailDash')}
                                  aria-label={t('wh.qty')}
                                  onChange={(event) => setDetail(index, { qty: String(event.target.value).replace(/[^0-9].*$/s, '') })}
                                />
                                <button type="button" onClick={() => stepQty(index, 1)} aria-label="+">
                                  <Plus size={11} />
                                </button>
                              </div>
                            </div>
                            )}
                            <div className="pk-colors">
                              <span className="pk-detail-label" title={t('wh.colorMulti')}>{t('wh.color')}</span>
                              <div className="pk-color-list" role="group" aria-label={t('wh.color')} title={t('wh.colorMulti')}>
                                {COLORS.map((item) => {
                                  const chosen = (detail.colors ?? []).includes(item.key);
                                  return (
                                    <button
                                      type="button"
                                      key={item.key}
                                      className="pk-color"
                                      data-on={chosen}
                                      style={{ '--c': item.hex }}
                                      title={t(`wh.colorName.${item.key}`)}
                                      aria-label={t(`wh.colorName.${item.key}`)}
                                      aria-pressed={chosen}
                                      /* Bấm là bật/tắt màu đó — chọn được nhiều màu cùng lúc. */
                                      onClick={() => {
                                        const now = detail.colors ?? [];
                                        setDetail(index, {
                                          colors: chosen ? now.filter((key) => key !== item.key) : [...now, item.key],
                                        });
                                      }}
                                    />
                                  );
                                })}
                              </div>
                            </div>
                            <label className="pk-note">
                              <span className="pk-detail-label">{t('wh.note')}</span>
                              <input
                                value={detail.note ?? ''}
                                placeholder={t('wh.notePh')}
                                aria-label={t('wh.note')}
                                onChange={(event) => setDetail(index, { note: event.target.value })}
                              />
                            </label>
                          </div>
                        </div>
                      );
                    })()}
                    {moved && oldLoc && (
                      <span className="pk-po-old">{t('wh.willMove', { loc: shortLoc(oldLoc) })}</span>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>

          <div className="pk-map" ref={mapRef}>
            {shareLines.length > 0 && (
              <div className="pk-map-share">
                {shareLines.map((item) => (
                  <span className="pk-map-share-item" key={item.loc}>
                    <b>{item.no}</b>
                    {shortLoc(item.loc)} · {t('wh.shareLine', { n: item.count })}
                  </span>
                ))}
              </div>
            )}
            {stockLines.length > 0 && (
              <div className="pk-map-share" data-kind="stock">
                {stockLines.map((item) => (
                  <span className="pk-map-share-item" key={item.loc}>
                    <b>{item.no}</b>
                    {shortLoc(item.loc)} · {t('wh.slotHasStock', { n: item.n })}
                    {item.pct > 0 ? ` · ${t('wh.slotPct', { pct: item.pct })}` : ''}
                  </span>
                ))}
              </div>
            )}
            {!map && <div className="wh-empty">{t('wh.loading')}</div>}
            {map && (
              <div className="wp-lanes" data-wh={wh} data-single="true">
                <div className="wp-lane">
                  <div className="wp-lane-list">{renderLane(ordered)}</div>
                </div>
              </div>
            )}
          </div>
        </div>
        </>
        )}

        <div className="place-foot">
          <div className="place-foot-btns">
            {slotStats.fullest > 1 && (
              <em className="pk-warn">
                {t('wh.sharedSlots', { n: items.length, m: slotStats.used, k: slotStats.fullest })}
              </em>
            )}
            {slotStats.spare > 0 && (
              <em className="pk-note">{t('wh.spareSlots', { n: slotStats.spare })}</em>
            )}
            {error && <em className="pk-error">{error}</em>}
            {/* Nhắc trước khi xếp: vài dòng đã tick bị bỏ ra vì đã xếp kệ đủ. */}
            {warn && <em className="pk-note">{warn}</em>}
            <button type="button" className="btn btn-ghost" onClick={onClose}>{t('wh.cancel')}</button>
            {!needConfig && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={submit}
                disabled={!picked.length || busy || blockedRows.length > 0}
                title={blockedRows.length ? t('wh.placeNothingLeft', { list: blockedRows.map((row) => row.po_no).join(' · ') }) : undefined}
              >
                <PackagePlus size={14} />
                {busy
                  ? t('wh.saving')
                  : t(slotOnly ? 'wh.confirmLoc' : (repeatPlace ? 'wh.confirmAgain' : 'wh.confirm'))}
              </button>
            )}
          </div>
        </div>
      </div>

      {scanOpen && <ScanQrModal onClose={() => setScanOpen(false)} onPick={scanPick} />}
    </div>
  );
}
