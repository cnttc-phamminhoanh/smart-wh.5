import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api, clearCountCache } from './api.js';
import { shelfKeyOf } from './lib/shelf.js';
import { WAREHOUSES, warehouseOfLoc } from './lib/warehouse.js';
import { useI18n } from './lib/i18n.jsx';
import useAutoRefresh from './lib/useAutoRefresh.js';
import AppHeader from './components/AppHeader.jsx';
import ToastHost, { toast } from './components/Toast.jsx';
import FilterBar from './components/FilterBar.jsx';
import StatsBar from './components/StatsBar.jsx';
import PoTable from './components/PoTable.jsx';
import PoDetailDrawer from './components/PoDetailDrawer.jsx';
import SettingsModal from './components/SettingsModal.jsx';
import ChangePasswordModal from './components/ChangePasswordModal.jsx';
import ShelfPlaceModal from './components/ShelfPlaceModal.jsx';
import ShelfMoveModal from './components/ShelfMoveModal.jsx';
import PlacementHistoryModal from './components/PlacementHistoryModal.jsx';
import WarehousePage from './components/WarehousePage.jsx';
import DashboardPage from './components/DashboardPage.jsx';
import UsersPage from './components/UsersPage.jsx';
import QrCodePage from './components/QrCodePage.jsx';
import ScanQrModal from './components/ScanQrModal.jsx';
import StockUpdateModal from './components/StockUpdateModal.jsx';
import IssuePage from './components/IssuePage.jsx';

export default function PoListPage({
  user,
  mode,
  onModeChange,
  onLogout,
  initialScanLoc = '',
}) {
  const { t, setPrimaryLang } = useI18n();
  const [groups, setGroups] = useState([]);
  /* Cấu hình nhóm mã + dãy kệ dùng chung một hộp thoại: settings = null | 'groups' | 'racks' */
  const [settings, setSettings] = useState(null);
  const [myRacks, setMyRacks] = useState([]);
  // Không tự mở hộp thoại đổi mật khẩu khi vừa đăng nhập — người dùng tự vào menu tài khoản để đổi.
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [typeText, setTypeText] = useState('');
  const [keyword, setKeyword] = useState('');
  const [applied, setApplied] = useState({
    q: '',
    type: '',
    ncc: 'all',
    page: 1,
    pageSize: 50,
    sortBy: 'mat_no',
    sortDir: 'asc',
    shelf: false,
    short: false,
  });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState(null);
  const [forceAll, setForceAll] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [issueCount, setIssueCount] = useState(0);
  /* Lần làm mới ngầm riêng của bảng PO: không kéo theo trang kho / dashboard đang ẩn */
  const [softToken, setSoftToken] = useState(0);
  const requestId = useRef(0);
  /* Làm mới ngầm (tự động / quay lại tab) không bật trạng thái "đang tải" để bảng không nhấp nháy */
  const silentRef = useRef(false);

  // Kệ PO: danh sách khoá PO người dùng tự chọn + các dòng đang tick trên bảng.
  // Chọn dòng lưu kèm dữ liệu dòng (Map khoá → dòng) để tick ở nhiều trang vẫn lên kệ đủ.
  const [shelfKeys, setShelfKeys] = useState([]);
  const shelfLocs = useMemo(() => new Map(), []);
  const [selected, setSelected] = useState(() => new Map());
  const [shelfBusy, setShelfBusy] = useState(false);
  /* Phản hồi thao tác (lên kệ / bỏ khỏi kệ / chuyển ô / quét tem): toast trượt ra góc
     phải dưới rồi tự tắt — thay cho dòng chữ cũ nằm trong bảng. */
  const notify = useCallback((text, options) => { if (text) toast(text, options); }, []);
  const notifyWarn = useCallback((text) => { if (text) toast(text, { kind: 'warn' }); }, []);
  const [dataModeBusy, setDataModeBusy] = useState(false);
  const [dataModeError, setDataModeError] = useState('');
  const [placeItems, setPlaceItems] = useState(null);
  /* Nhắc trong hộp lên kệ: "bỏ N dòng đã xếp đủ" khi tick nhiều dòng ở tab chưa về đủ. */
  const [placeWarn, setPlaceWarn] = useState('');
  /* "Đổi ô kệ" cho dòng đã nằm trên kệ: mở đúng hộp chuyển ô (không mở hộp lên kệ).
     moveAsk = { entry, fromLoc, wh } — entry dựng từ dòng PO + số đang nằm trong ô. */
  const [moveAsk, setMoveAsk] = useState(null);
  /* Hộp riêng "Lịch sử lên kệ" của tài khoản (mở từ menu tài khoản). */
  const [historyOpen, setHistoryOpen] = useState(false);
  /* Quét mã ô kệ: `scanOpen` mở máy ảnh, `targetLocs` là các ô đã quét — mọi lần "Lên kệ"
     tiếp theo sẽ xếp vào đúng các ô này thay vì để hệ thống tự gợi ý. Quét được nhiều ô
     một lần: hàng nhiều thì chia một PO ra 2–3 ô. */
  const [scanOpen, setScanOpen] = useState(false);
  const [targetLocs, setTargetLocs] = useState([]);
  /* Trang nổi "Cập nhật tồn kho": mở từ nút cạnh tiêu đề danh sách PO. */
  const [stockOpen, setStockOpen] = useState(false);
  /* Tab cần mở sẵn trong cửa "Thông báo kho" (bấm thông báo trên header thì vào đúng tab). */
  const [stockModalTab, setStockModalTab] = useState('');
  /* Số việc tồn kho đang chờ: chọn ô kệ để trừ tồn / khai kho cho lô đã lên kệ. */
  const [stockNotif, setStockNotif] = useState({ ded: 0, st: 0 });
  /* Sau khi xếp hàng xong: chuyển sang sơ đồ kho và mở đúng ô vừa xếp để đặt mức đầy. */
  const [focus, setFocus] = useState(null);
  const [view, setView] = useState('db');
  /* Tab đã mở thì giữ luôn trong DOM (chỉ ẩn đi) để chuyển qua lại không phải tải lại dữ liệu → hết giật */
  const [openedViews, setOpenedViews] = useState(() => new Set(['db']));
  const shelfKeyLookup = useMemo(() => new Set(shelfKeys), [shelfKeys]);
  /* Mã NPL của dòng đang tick đầu tiên — các dòng khác mã sẽ bị khoá chọn. */
  const lockedMat = useMemo(() => [...selected.values()][0]?.mat_no ?? '', [selected]);

  useEffect(() => {
    setOpenedViews((prev) => (prev.has(view) ? prev : new Set(prev).add(view)));
  }, [view]);

  // Nhóm mã đã cấu hình cho tài khoản này (quyết định phạm vi danh sách PO).
  useEffect(() => {
    const controller = new AbortController();
    api.myGroups(controller.signal)
      .then((result) => setGroups(result.groups ?? []))
      .catch(() => setGroups([]));
    return () => controller.abort();
  }, [reloadToken]);

  /* Trước đây màn hình này tải thêm "kệ PO của tôi" (/api/me/shelf) để vẽ nhãn ô kệ và tab
     "PO đã lên kệ". Tab đó đã chuyển sang mục Tài khoản (đọc bảng lịch sử riêng), nhãn ô kệ
     thì máy chủ gửi kèm từng dòng (shelf_loc), nên bỏ lần gọi nặng này cho danh sách nhẹ hơn. */

  // Dãy kệ tài khoản tự khai báo là mình quản lý (dùng cho gợi ý ô trống).
  useEffect(() => {
    const controller = new AbortController();
    api.myRacks('F3', controller.signal)
      .then((result) => setMyRacks(result.racks ?? []))
      .catch(() => setMyRacks([]));
    return () => controller.abort();
  }, [reloadToken]);

  /* Quét tem bằng camera điện thoại (ngoài app): đường dẫn trên tem có `?o=<mã ô>`.
     App đọc sẵn mã đó rồi truyền vào đây, việc còn lại là kiểm tra ô có thật trong sơ đồ
     không, chọn làm ô đích và mở thẳng danh sách PO — nếu không mở danh sách thì người quét
     chỉ thấy trang tổng quan và tưởng quét không ăn. */
  useEffect(() => {
    if (!initialScanLoc) return undefined;
    let alive = true;
    api.locInfo(initialScanLoc)
      .then((info) => {
        if (!alive) return;
        /* Mở danh sách PO trước cả khi biết ô có thật hay không: mã sai thì người quét vẫn
           thấy thông báo ngay trên danh sách, không phải ngồi ở trang tổng quan đoán mò. */
        setView('list');
        /* Ô có mã đúng dạng nhưng không nằm trong sơ đồ: máy chủ vẫn trả về, chỉ thiếu dãy. */
        if (!info?.loc || !info.rack) {
          notifyWarn(t('scan.deepBad', { loc: initialScanLoc }));
          return;
        }
        setTargetLocs([info]);
        notify(t('scan.deepOk', { loc: info.loc }));
      })
      .catch(() => {
        if (!alive) return;
        setView('list');
        notifyWarn(t('scan.deepBad', { loc: initialScanLoc }));
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialScanLoc]);

  /* Số phiếu phát liệu CHỜ DUYỆT (chưa xem) hiện trên tab. Duyệt làm bên ERP nên app
     chỉ báo "có phiếu mới chưa xem"; cùng một phép đếm (new) với nút "Chờ duyệt" trong
     trang phát liệu — hết lệch số giữa header và trang. */
  useEffect(() => {
    const controller = new AbortController();
    const tick = () => {
      api.issuesSummary(controller.signal)
        .then((result) => setIssueCount(result?.new ?? 0))
        .catch(() => null);
    };
    tick();
    const timer = setInterval(tick, 60000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [reloadToken]);

  /* Số báo đỏ trên chuông: hỏi server gọn mỗi 30 giây + khi quay lại tab. "Đã xem" lưu
     theo TÀI KHOẢN trên server nên máy khác trình duyệt khác của cùng tài khoản thấy
     đúng số này, không phụ thuộc máy đang dùng. */
  const [inboundNotif, setInboundNotif] = useState({ total: 0, unread: 0 });
  const [boardSignal, setBoardSignal] = useState(0);
  const refreshNotices = useCallback(() => {
    clearCountCache();
    api.noticeSummary()
      .then((result) => {
        setInboundNotif({
          total: Number(result?.inbound?.total) || 0,
          unread: Number(result?.inbound?.unread) || 0,
        });
        if (result?.issues) setIssueCount(Number(result.issues.new) || 0);
      })
      .catch(() => null);
  }, []);
  useEffect(() => {
    if (user?.role === 'guest') return undefined;
    const onFocus = () => refreshNotices();
    onFocus();
    const timer = setInterval(onFocus, 30000);
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [user?.role, reloadToken, refreshNotices]);

  /* Trang phát liệu vừa đổi trạng thái phiếu (mở xem) → số trên tab cập nhật ngay. */
  const applyIssueSummary = useCallback((summary) => {
    if (!summary) { refreshNotices(); return; }
    setIssueCount(Number(summary.new) || 0);
  }, [refreshNotices]);

  /* Việc tồn kho đang chờ thủ kho xử lý: đếm sẵn để hộp thông báo trên header cũng báo.
     Làm mới mỗi phút, khi quay lại cửa sổ, và NGAY SAU KHI ĐÓNG trang tồn kho (vừa xử lý xong).
     Không đếm lại lúc mở hộp hay lúc chuyển tab: mở hộp thì bản thân hộp đã đếm,
     chuyển tab không làm số việc thay đổi — trước đây mỗi lần như vậy lại bắn thêm
     2–3 lượt hỏi máy chủ, khiến giao diện khựng lại. */
  const stockWasOpen = useRef(false);
  useEffect(() => {
    if (user?.role === 'guest') return undefined;
    const controller = new AbortController();
    const tick = () => {
      Promise.all([
        api.stockDeductTasks(controller.signal).catch(() => null),
        api.stockStTasks(controller.signal).catch(() => null),
      ]).then(([ded, st]) => {
        if (controller.signal.aborted) return;
        setStockNotif({ ded: Number(ded?.total) || 0, st: Number(st?.total) || 0 });
      });
    };
    const justClosed = stockWasOpen.current && !stockOpen;
    stockWasOpen.current = stockOpen;
    if (!stockOpen || justClosed) tick();
    const timer = setInterval(tick, 60000);
    const onFocus = () => tick();
    window.addEventListener('focus', onFocus);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [user?.role, reloadToken, stockOpen]);

  useEffect(() => {
    const controller = new AbortController();
    const current = ++requestId.current;
    const silent = silentRef.current;
    silentRef.current = false;

    if (!silent) setLoading(true);
    setError('');

    api.poList(applied, controller.signal)
      .then((result) => {
        if (current !== requestId.current) return;
        setData(result);
      })
      .catch((err) => {
        if (controller.signal.aborted || err.name === 'AbortError') return;
        if (err.status === 401) {
          onLogout();
          return;
        }
        if (current === requestId.current) setError(err.message);
      })
      .finally(() => {
        /* Luôn tắt cờ tải của lượt MỚI NHẤT, kể cả lượt làm mới ngầm (silent).
           Trước đây lượt ngầm không tắt cờ: nếu nó cắt ngang một lượt tải thường
           (vừa đổi bộ lọc, vừa quay lại tab) thì bảng bị kẹt ở trạng thái đang tải
           và mờ đi mãi cho tới khi tải lại trang. */
        if (current === requestId.current) setLoading(false);
      });

    return () => controller.abort();
  }, [applied, reloadToken, softToken, onLogout]);

  /* Dữ liệu ERP có thêm dòng mới thì tự hiện, không phải bấm "Tải lại":
     quay lại tab/cửa sổ là làm mới ngay, đang xem thì 30 giây làm mới một lần. */
  const softReload = useCallback(() => {
    silentRef.current = true;
    setSoftToken((value) => value + 1);
  }, []);
  useAutoRefresh(softReload, { intervalMs: 30000, enabled: view === 'list' });

  // Ô trên cùng: lọc theo Loại NPL, xét toàn bộ dữ liệu (không giới hạn 30 ngày).
  const searchType = useCallback((value) => {
    setTypeText(value);
    setApplied((current) => ({ ...current, type: value, page: 1 }));
  }, []);

  const clearType = useCallback(() => {
    setTypeText('');
    setApplied((current) => ({ ...current, type: '', page: 1 }));
  }, []);

  // Ô trong bảng: tìm PO / mã hàng / Item Type / nhóm mã, chỉ trong 30 ngày gần nhất.
  const searchKeyword = useCallback((value) => {
    setKeyword(value);
    setApplied((current) => ({ ...current, q: value, page: 1 }));
  }, []);

  const clearKeyword = useCallback(() => {
    setKeyword('');
    setApplied((current) => ({ ...current, q: '', page: 1 }));
  }, []);

  // Chip cạnh tiêu đề: lọc theo ngày NCC trả lời (Hôm nay / Ngày mai / Trễ 1–2 tuần / Sắp tới 1–2 tuần).
  const changeNcc = useCallback((ncc) => {
    setApplied((current) => ({ ...current, ncc: ncc || 'all', page: 1 }));
  }, []);

  const saveGroups = (next) => {
    setGroups(next);
    setSettings(null);
    setApplied((current) => ({ ...current, page: 1 }));
    setReloadToken((value) => value + 1);
  };

  /** `wh` = kho vừa lưu dãy kệ (mỗi kho giữ danh sách riêng). */
  const saveRacks = (next, wh = 'F3') => {
    if (wh === 'F3') setMyRacks(next);
    setSettings(null);
  };

  const sort = useCallback((key) => {
    setApplied((current) => ({
      ...current,
      page: 1,
      sortBy: key,
      sortDir: current.sortBy === key && current.sortDir === 'asc' ? 'desc' : 'asc',
    }));
  }, []);

  const changePage = useCallback((page) => {
    setApplied((current) => ({ ...current, page: Math.max(1, page) }));
  }, []);

  const changePageSize = useCallback((pageSize) => {
    setApplied((current) => ({ ...current, pageSize, page: 1 }));
  }, []);

  /* ------------------------------ Kệ PO ------------------------------ */

  const toggleSelect = useCallback((key, row) => {
    setSelected((current) => {
      const next = new Map(current);
      if (next.has(key)) {
        next.delete(key);
        return next;
      }
      /* Chỉ gom nhiều PO của cùng một mã NPL: dòng khác mã thì không nhận. */
      const first = [...current.values()][0];
      if (first && first.mat_no !== row.mat_no) return current;
      next.set(key, row);
      return next;
    });
  }, []);

  /* Chọn cả trang cũng chỉ áp cho các dòng cùng mã NPL với dòng đang tick. */
  const toggleSelectPage = useCallback((rows, allPicked) => {
    setSelected((current) => {
      const next = new Map(current);
      const first = [...current.values()][0];
      const mat = first?.mat_no ?? '';
      const lines = mat ? rows.filter((row) => row.mat_no === mat) : rows;
      lines.forEach((row) => {
        const key = shelfKeyOf(row);
        if (allPicked) next.delete(key);
        else next.set(key, row);
      });
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelected(new Map()), []);

  /* Giữ nguyên tham chiếu các hàm điều hướng: trang kho / dashboard nằm sẵn trong DOM và
     được bọc memo, nhờ vậy đổi bộ lọc PO không kéo theo vẽ lại sơ đồ kho, biểu đồ. */
  const showWarehouse = useCallback(() => setView('wh'), []);
  const showList = useCallback(() => setView('list'), []);
  const showDashboard = useCallback(() => setView('db'), []);
  const showIssues = useCallback(() => setView('issue'), []);
  const showQr = useCallback(() => setView('qr'), []);
  const warehouseChanged = useCallback(() => setReloadToken((value) => value + 1), []);

  const toggleShelfMode = useCallback(() => {
    setSelected(new Map());
    /* Hai nút này là hai chế độ xem khác nhau: bật "PO đã lên kệ" thì tắt "chưa đủ số lượng",
       nếu không danh sách bị ghép cả hai điều kiện và thường ra rỗng. */
    setApplied((current) => ({ ...current, shelf: !current.shelf, short: false, page: 1 }));
  }, []);

  /* Lọc "PO chưa về đủ số lượng": số tạm nhập < số lượng đặt. Bật cái này thì tắt "đã lên kệ". */
  const toggleShortage = useCallback(() => {
    setSelected(new Map());
    setApplied((current) => ({ ...current, short: !current.short, shelf: false, page: 1 }));
  }, []);

  /**
   * Nút dưới bảng là "Lên kệ" hay "Đổi ô kệ" tuỳ dòng đang tick:
   * - Một dòng đã nằm trên kệ → mở hộp "Chuyển ô kệ" của đúng ô đang chứa PO đó.
   * - Còn lại (chưa lên kệ, hoặc tick nhiều dòng, hoặc đang ở tab "PO chưa về đủ")
   *   → mở hộp "Lên kệ" cho tất cả các dòng đang tick, mỗi dòng xếp phần còn thiếu.
   *   Tick nhiều dòng mà báo "chỉ chuyển 1 PO" là khó hiểu: người dùng đang muốn xếp hàng,
   *   không phải sửa vị trí của từng ô.
   */
  const addToShelf = useCallback(async () => {
    const rows = [...selected.values()].filter(Boolean);
    if (!rows.length || shelfBusy) return;
    const onShelf = (row) => Boolean(row?.shelf_loc) || shelfLocs.has(shelfKeyOf(row));
    if (rows.length > 1 || applied.short || !rows.every(onShelf)) {
      /* Dòng đã xếp hết phần đã về mà vẫn còn trong danh sách (ví dụ PO chưa về đủ nhưng
         đã lên kệ đủ số đặt) thì bỏ khỏi lần xếp này — nếu không, một dòng "không còn gì
         để lên kệ" sẽ khoá luôn nút xác nhận của cả nhóm. */
      const placeable = rows.filter((row) => {
        /* Mốc để xếp: có tạm nhập thì lấy tạm nhập, không có mới lấy số đặt (giống hộp lên kệ). */
        const temp = Number(row?.temp_rcv_qty) || 0;
        const base = temp > 0 ? temp : (Number(row?.po_qty) || 0);
        const placed = Number(row?.placed_qty) || 0;
        return base <= 0 || base - placed > 0.0005;
      });
      if (!placeable.length) {
        notifyWarn(t('shelf.nothingLeft'));
        return;
      }
      /* Nói rõ dòng nào bị bỏ để người dùng không tưởng hệ thống nuốt mất dòng đã tick. */
      setPlaceWarn(placeable.length < rows.length
        ? t('shelf.someDone', { n: rows.length - placeable.length })
        : '');
      setPlaceItems(placeable);
      return;
    }
    /* Một dòng đã trên kệ: lấy đúng ô + số đang nằm trong ô để mở hộp chuyển ô. */
    const row = rows[0];
    const key = shelfKeyOf(row);
    setShelfBusy(true);
    try {
      const result = await api.slotsOf(key);
      const slots = Array.isArray(result?.slots) ? result.slots : [];
      const slot = slots[0];
      if (!slot?.loc) {
        notifyWarn(t('shelf.moveNoSlot'));
        return;
      }
      setMoveAsk({
        entry: {
          key,
          po_no: row.po_no,
          po_id: row.po_id,
          mat_no: row.mat_no,
          mat_name: row.mat_name,
          qty: Number(slot.qty) || 0,
          unit: slot.unit || row.unit || '',
        },
        fromLoc: slot.loc,
        wh: warehouseOfLoc(slot.loc) || 'F3',
      });
    } catch {
      notifyWarn(t('shelf.moveNoSlot'));
    } finally {
      setShelfBusy(false);
    }
  }, [selected, shelfBusy, shelfLocs, applied.short, t, notifyWarn]);

  /**
   * Xếp xong: cập nhật danh sách.
   * Chọn "Để sau" (chưa đặt mức độ đầy) thì nhảy sang sơ đồ mở đúng ô để đặt;
   * đã đặt xong rồi thì ở lại danh sách PO, không mở lại bảng đặt % lần nữa.
   */
  const placed = (result) => {
    setPlaceItems(null);
    setPlaceWarn('');
    setSelected(new Map());
    /* Ô đích đã dùng xong: bỏ đi để lần "Lên kệ" sau không bị dính ô cũ. */
    setTargetLocs([]);
    notify(t('wh.done', { n: result.added, loc: result.loc }));
    setReloadToken((value) => value + 1);
    const first = result?.locs?.[0];
    if (result?.deferred && first) {
      setFocus({ loc: first, locs: result.locs ?? [first], n: Date.now() });
      setView('wh');
    }
  };

  /**
   * Quét xong một hoặc nhiều ô kệ.
   * - Đã tick PO từ trước: mở luôn hộp "Lên kệ" với các ô vừa quét làm ô đích.
   * - Chưa tick: giữ các ô đó làm ô đích rồi nhắc tick PO — đúng thứ tự "quét trước,
   *   chọn PO sau" mà người dùng muốn.
   */
  const pickedLoc = useCallback((locs, list) => {
    setScanOpen(false);
    const found = (Array.isArray(list) && list.length ? list : (locs ?? []).map((loc) => ({ loc }))).filter((item) => item?.loc);
    setTargetLocs(found);
    setView('list');
    const rows = [...selected.values()].filter(Boolean);
    if (rows.length && !shelfBusy) { setPlaceWarn(''); setPlaceItems(rows); }
    else if (found.length) notify(t('scan.tickHint'));
  }, [selected, shelfBusy, t, notify]);

  /** Bỏ một ô đã quét khỏi danh sách ô đích. */
  const removeTarget = useCallback((loc) => {
    setTargetLocs((current) => current.filter((item) => item.loc !== loc));
  }, []);

  /** Mã các ô đích, giữ nguyên mảng giữa các lần vẽ để hộp "Lên kệ" không tính lại sơ đồ. */
  const targetLocKeys = useMemo(() => targetLocs.map((item) => item.loc), [targetLocs]);

  /** Đặt ngôn ngữ chính: lưu theo tài khoản để lần đăng nhập sau mở đúng ngôn ngữ. */
  const savePrimaryLang = useCallback(async (code) => {
    setPrimaryLang(code);
    try {
      await api.saveMyLang(code);
    } catch {
      /* lưu server lỗi thì vẫn giữ lựa chọn trên máy này */
    }
  }, [setPrimaryLang]);

  /**
   * Một PO có thể nằm trên kệ của kho F3 hoặc F10, nên khi bỏ khỏi kệ phải gỡ đúng kho
   * mà PO đó đang nằm. Không tra được vị trí thì gỡ ở cả hai kho cho chắc.
   */
  const warehousesOfKey = useCallback((key) => {
    const info = shelfLocs.get(key);
    const locs = [info?.loc, ...(info?.slots ?? []).map((slot) => slot.loc)].filter(Boolean);
    const found = [...new Set(locs.map(warehouseOfLoc).filter(Boolean))];
    return found.length ? found : WAREHOUSES;
  }, [shelfLocs]);

  const removeFromShelf = useCallback(async () => {
    const keys = [...selected.keys()];
    if (!keys.length || shelfBusy) return;
    setShelfBusy(true);
    try {
      /* Gom theo kho để mỗi kho chỉ gọi một lần. */
      const byWh = new Map();
      keys.forEach((key) => {
        warehousesOfKey(key).forEach((wh) => {
          if (!byWh.has(wh)) byWh.set(wh, []);
          byWh.get(wh).push(key);
        });
      });
      for (const [wh, list] of byWh) {
        await api.removeFromShelfSlot(wh, '', list);
      }
      const result = await api.saveShelf({ remove: keys });
      setShelfKeys((result.items ?? []).map((item) => item.key));
      setSelected(new Map());
      notify(t('shelf.removed', { n: result.removed ?? keys.length }));
      setReloadToken((value) => value + 1);
    } catch {
      notifyWarn(t('shelf.saveFailed'));
    } finally {
      setShelfBusy(false);
    }
  }, [selected, shelfBusy, warehousesOfKey, t, notify, notifyWarn]);

  /* Bật/tắt dữ liệu mẫu: đổi tại chỗ, giữ nguyên tab và bộ lọc đang xem — không tải lại cả trang */
  const toggleDataMode = async () => {
    if (dataModeBusy) return;
    const next = mode === 'demo' ? 'db' : 'demo';
    setDataModeBusy(true);
    setDataModeError('');
    try {
      const result = await api.adminSetDataMode(next);
      onModeChange?.(result?.mode ?? next);
      // Nạp lại bảng PO từ nguồn mới ở chế độ ngầm: bảng cũ giữ nguyên cho tới khi có dữ liệu mới
      setDetail(null);
      setSelected(new Map());
      setApplied((current) => (current.page === 1 ? current : { ...current, page: 1 }));
      silentRef.current = true;
      setSoftToken((value) => value + 1);
    } catch (error) {
      setDataModeError(error?.message || t('data.failed'));
    } finally {
      setDataModeBusy(false);
    }
  };

  /* Các hàm dưới đây truyền cho bảng PO: giữ tham chiếu cố định để mở/đóng "Chi tiết PO"
     không kéo cả bảng vẽ lại (nguyên nhân bảng bị giật khi đóng mở chi tiết). */
  const openStock = useCallback(() => setStockOpen(true), []);
  const openScan = useCallback(() => setScanOpen(true), []);
  const toggleAll = useCallback(() => setForceAll((value) => !value), []);
  const retryList = useCallback(() => setReloadToken((value) => value + 1), []);
  const clearTargetLocs = useCallback(() => setTargetLocs([]), []);

  return (
    <div className="shell">
      <div className="page">
        <AppHeader
          user={user}
          mode={mode}
          section={{
            wh: 'warehouse',
            db: 'dashboard',
            users: 'users',
            qr: 'qr',
            issue: 'issue',
          }[view] ?? 'list'}
          groupCount={groups.length}
          shelfCount={shelfLocs.size}
          rackCount={myRacks.length}
          issueCount={issueCount}
          inboundNotif={inboundNotif}
          stockNotif={stockNotif}
          onOpenInbound={() => {
            /* Về trang Tổng quan (hộp Luồng nhập kho nằm ở đó) rồi ra hiệu mở hộp. */
            showDashboard();
            setBoardSignal((value) => value + 1);
          }}
          onRequestsChange={refreshNotices}
          onOpenStockNotif={(tab) => {
            setStockModalTab(tab || '');
            setStockOpen(true);
          }}
          onOpenWarehouse={showWarehouse}
          onOpenList={showList}
          onOpenIssues={showIssues}
          onOpenDashboard={showDashboard}
          onOpenQr={showQr}
          onOpenUsers={() => setView('users')}
          onOpenGroups={() => setSettings('groups')}
          onOpenRacks={() => setSettings('racks')}
          onOpenHistory={() => setHistoryOpen(true)}
          onChangePassword={() => setPasswordOpen(true)}
          onScan={() => setScanOpen(true)}
          onPickLang={savePrimaryLang}
          onToggleDataMode={toggleDataMode}
          dataModeBusy={dataModeBusy}
          dataModeError={dataModeError}
          onLogout={onLogout}
        />

        {/* Nút quét mã đã chuyển vào AppHeader để hiện ở mọi tab; hộp quét vẫn nằm ở đây. */}

        <div className="app-view" hidden={view !== 'list'}>
          <FilterBar
            value={typeText}
            onSearch={searchType}
            onClear={clearType}
            groups={groups}
          />

          <StatsBar stats={data?.stats} loading={loading && !data} />

          <PoTable
            data={data}
            loading={loading}
            error={error}
            applied={applied}
            groups={groups}
            forceAll={forceAll}
            shortage={Boolean(applied.short)}
            onToggleShortage={toggleShortage}
            keyword={keyword}
            onSearchKeyword={searchKeyword}
            onClearKeyword={clearKeyword}
            onNcc={changeNcc}
            onOpenStock={openStock}
            onScan={openScan}
            onToggleAll={toggleAll}
            onSort={sort}
            onRow={setDetail}
            onPage={changePage}
            onPageSize={changePageSize}
            onRetry={retryList}
            onClearSearch={clearKeyword}
            mode={data?.mode ?? mode}
            selected={selected}
            lockedMat={lockedMat}
            shelfKeys={shelfKeyLookup}
            shelfLocs={shelfLocs}
            shelfCount={shelfKeys.length}
            shortageCount={data?.shortageTotal ?? 0}
            shelfMode={Boolean(applied.shelf)}
            shelfBusy={shelfBusy}
            onToggleSelect={toggleSelect}
            onToggleSelectPage={toggleSelectPage}
            onShelfAdd={addToShelf}
            onShelfRemove={removeFromShelf}
            onClearSelection={clearSelection}
            onToggleShelfMode={toggleShelfMode}
            targetLocs={targetLocs}
            onRemoveTarget={removeTarget}
            onClearTarget={clearTargetLocs}
            readOnly={user?.role === 'guest'}
          />
        </div>

        {openedViews.has('wh') && (
          <div className="app-view" hidden={view !== 'wh'}>
            <WarehousePage
              reloadKey={reloadToken}
              active={view === 'wh'}
              dataMode={mode}
              focus={focus}
              onChanged={warehouseChanged}
            />
          </div>
        )}

        {openedViews.has('db') && (
          <div className="app-view" hidden={view !== 'db'}>
            <DashboardPage
              onOpenWarehouse={showWarehouse}
              active={view === 'db'}
              dataMode={mode}
              boardSignal={boardSignal}
              onInboundUnreadChange={refreshNotices}
            />
          </div>
        )}

        {user?.role === 'admin' && openedViews.has('users') && (
          <div className="app-view" hidden={view !== 'users'}>
            <UsersPage user={user} active={view === 'users'} />
          </div>
        )}

        {user?.role === 'admin' && openedViews.has('qr') && (
          <div className="app-view" hidden={view !== 'qr'}>
            <QrCodePage active={view === 'qr'} />
          </div>
        )}

        {openedViews.has('issue') && (
          <div className="app-view" hidden={view !== 'issue'}>
            <IssuePage active={view === 'issue'} onSummary={applyIssueSummary} />
          </div>
        )}
      </div>

      {placeItems && (
        <ShelfPlaceModal
          items={placeItems}
          initialLocs={targetLocKeys}
          warn={placeWarn}
          onClose={() => { setPlaceItems(null); setPlaceWarn(''); }}
          onDone={placed}
          /* Chưa khai báo dãy kệ: đóng hộp lên kệ, mở thẳng mục Cài đặt → Dãy kệ */
          onConfigureRacks={() => {
            setPlaceItems(null);
            setSettings('racks');
          }}
        />
      )}

      {/* Bấm "Xếp lại / đổi ô kệ" cho dòng đã trên kệ: mở đúng hộp chuyển ô, không mở hộp lên kệ. */}
      {moveAsk && (
        <ShelfMoveModal
          entry={moveAsk.entry}
          fromLoc={moveAsk.fromLoc}
          wh={moveAsk.wh}
          racks={myRacks}
          onClose={() => setMoveAsk(null)}
          onConfigureRacks={() => {
            setMoveAsk(null);
            setSettings('racks');
          }}
          onMoved={() => {
            setMoveAsk(null);
            setSelected(new Map());
            notify(t('shelf.moved'));
            setReloadToken((value) => value + 1);
          }}
        />
      )}

      {historyOpen && <PlacementHistoryModal onClose={() => setHistoryOpen(false)} />}

      {scanOpen && <ScanQrModal onClose={() => setScanOpen(false)} onPick={pickedLoc} />}

      {/* Tồn kho: trang nổi trên nền danh sách PO, đóng bằng X / Esc là quay lại danh sách. */}
      {stockOpen && (
        <StockUpdateModal
          initialNotifTab={stockModalTab}
          onClose={() => {
            setStockOpen(false);
            setStockModalTab('');
          }}
          onConfigureRacks={() => {
            setStockOpen(false);
            setSettings('racks');
          }}
        />
      )}

      {detail && (
        <PoDetailDrawer
          row={detail}
          onClose={() => setDetail(null)}
          onPutaway={(row) => {
            /* Đóng chi tiết rồi mở hộp chọn ô kệ kho F3, giống nút "Lên kệ" ngoài danh sách */
            setDetail(null);
            setPlaceWarn('');
            setPlaceItems([row]);
          }}
        />
      )}
      {settings && (
        <SettingsModal
          tab={settings}
          groups={groups}
          racks={myRacks}
          onSaveGroups={saveGroups}
          onSaveRacks={saveRacks}
          onClose={() => setSettings(null)}
        />
      )}
      {passwordOpen && <ChangePasswordModal onClose={() => setPasswordOpen(false)} />}

      {/* Thông báo nhanh của các thao tác kho (trượt ra góc phải dưới, tự tắt). */}
      <ToastHost />
    </div>
  );
}
