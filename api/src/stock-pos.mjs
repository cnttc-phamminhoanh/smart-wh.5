import { biQuery, query as erpQuery } from './db.mjs';
import { placedCellIndex } from './warehouse.mjs';
import { STOCK_POS_SQL } from './sql-stock-pos.mjs';
<<<<<<< HEAD
import { readCache, writeCache } from './cache-disk.mjs';
=======
import { sqlData } from './data-mode.mjs';
import { demoStore } from './demo-store.mjs';
>>>>>>> 8ea3ade24130d77342c37703b6c11bd3816b18a3

/**
 * Dữ liệu cho bảng "Cập nhật vị trí tồn kho".
 *
 * Vì sao có lớp đệm trong bộ nhớ:
 * - Câu SQL phải hỏi ERP 3 nguồn chứng từ cho ~5.000 mã hàng qua linked server,
 *   mỗi lần gọi ~0,25–0,6 giây → cả bảng ~35–55 giây. Không thể chạy lại mỗi lần
 *   người dùng gõ tìm hay chuyển trang.
 * - Giữ kết quả 10 phút; hết hạn thì trả bản đang có ngay và làm mới ngầm phía sau.
 * - Máy chủ vừa bật thì nạp trước (warmPositions) để lần mở đầu tiên có số.
 * - Bản tính xong còn được ghi xuống ổ đĩa: máy chủ chạy lại là đọc ra dùng ngay,
 *   người mở bảng đầu tiên không phải chờ trọn 20–30 giây truy vấn ERP.
 */
const TTL = 10 * 60 * 1000;
const FAIL_TTL = 60 * 1000;
const DISK_KEY = 'stock-positions';

let cache = { at: 0, rows: null, totals: null, running: null, failAt: 0, error: null };

/* Vừa nạp máy chủ: lấy bản đã lưu lần chạy trước làm số sẵn dùng. */
{
  const saved = readCache(DISK_KEY);
  if (saved?.payload?.rows?.length) {
    cache = { ...cache, at: saved.at, rows: saved.payload.rows, totals: saved.payload.totals ?? null };
  }
}

const pad = (value) => String(value).padStart(2, '0');

/* Cột ngày SQL Server trả về theo UTC — đọc bằng getUTC* để ra đúng ngày. */
const toDay = (value) => {
  if (!value) return '';
  if (typeof value === 'string') return value.slice(0, 10);
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return '';
  return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
};

const toNumber = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const normalize = (row) => ({
  matNo: String(row.mat_no ?? ''),
  matName: String(row.mat_name ?? ''),
  style: String(row.style ?? ''),
  matLot: String(row.mat_lot ?? ''),
  /* Kho: "101,107" + tên kho tương ứng, giao diện hiện mã và tên trong cùng một ô. */
  wh: String(row.whs ?? ''),
  whName: String(row.wh_name ?? ''),
  whCount: toNumber(row.wh_count),
  qty: toNumber(row.qty),
  unit: String(row.unit ?? ''),
  matKind: String(row.loai_hang ?? ''),
  usd: toNumber(row.usd),
  /* Số phiếu dạng "POV251222049/1" (số phiếu / số dòng) + loại phiếu để giao diện gắn nhãn. */
  doc: String(row.so_phieu ?? ''),
  docKind: String(row.phieu_kind ?? ''),
  /* Lý do nhập (chỉ phiếu nhập khác mới có): hàng hoàn thành trả lại kho, QA/QC trả, sửa mã hàng... */
  reason: String(row.ly_do ?? '').replace(/\s+/g, ' ').trim(),
  /* Ngày nhập kho (phiếu nhập kho / nhập khác; không có phiếu thì ngày PO). */
  whDate: toDay(row.ngay_nhap),
  supplier: String(row.nha_cung_cap ?? ''),
  poOrigin: String(row.po_goc ?? '').replace(/\s+/g, ' ').trim(),
});

/* Mới nhất lên trước, rồi tới giá trị giảm dần — giống thứ tự câu SQL. */
const byNewest = (a, b) => {
  if (a.whDate !== b.whDate) return a.whDate < b.whDate ? 1 : -1;
  if (a.usd !== b.usd) return b.usd - a.usd;
  if (a.matNo !== b.matNo) return a.matNo < b.matNo ? -1 : 1;
  return a.matLot < b.matLot ? -1 : a.matLot > b.matLot ? 1 : 0;
};

const totalsOf = (rows) => {
  let qty = 0;
  let usd = 0;
  rows.forEach((row) => {
    qty += row.qty;
    usd += row.usd;
  });
  return { lots: rows.length, qty, usd: Math.round(usd * 100) / 100 };
};

/**
 * Nhóm mã hàng (bas_goods_type) → danh sách mã thuộc nhóm, để bảng "Cập nhật vị trí
 * tồn kho" chỉ hiện hàng trong nhóm mà tài khoản đã đăng ký. Một nhóm có thể vài nghìn
 * mã (F11 ≈ 6.800) nên cache lại 10 phút, không hỏi ERP mỗi lần chuyển trang.
 */
const groupCache = new Map();

const matsOfGroups = async (groups) => {
  const key = groups.join(',');
  const hit = groupCache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.mats;
  const list = groups.map((code) => `'${String(code).replace(/'/g, "''")}'`).join(', ');
  const rows = await erpQuery(`
    SELECT g.goods_no AS mat
    FROM bas_goods g WITH (NOLOCK)
    WHERE g.goods_type IN (${list})`);
  const mats = new Set((rows ?? [])
    .map((row) => String(row.mat ?? '').trim().toUpperCase())
    .filter(Boolean));
  groupCache.set(key, { at: Date.now(), mats });
  return mats;
};

const fetchRows = async () => {
  const raw = await biQuery(STOCK_POS_SQL);
  const rows = (raw ?? []).map(normalize).sort(byNewest);
  return { rows, totals: totalsOf(rows) };
};

/** Nạp mới (hoặc nạp lại). Gọi trùng thì dùng chung một lượt. */
export const refreshPositions = () => {
  if (cache.running) return cache.running;
  if (cache.failAt && Date.now() - cache.failAt < FAIL_TTL) {
    return Promise.reject(cache.error ?? new Error('stock positions query failed'));
  }
  cache.running = fetchRows()
    .then(({ rows, totals }) => {
      cache = { at: Date.now(), rows, totals, running: null, failAt: 0, error: null };
      writeCache(DISK_KEY, { rows, totals });
      return rows;
    })
    .catch((error) => {
      cache = { ...cache, running: null, failAt: Date.now(), error };
      throw error;
    });
  return cache.running;
};

/* Chờ tối đa để lần mở đầu tiên không treo vô hạn; quá hạn thì trả lỗi để giao diện báo "thử lại". */
const waitFor = (promise, timeoutMs) => {
  if (!timeoutMs) return promise;
  let timer = null;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Hết thời gian chờ máy chủ tồn kho')), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise.finally(() => clearTimeout(timer)), limit]);
};

const ensureCache = async ({ timeoutMs } = {}) => {
  if (cache.rows) {
    if (Date.now() - cache.at > TTL) refreshPositions().catch(() => {});
    return cache;
  }
  await waitFor(refreshPositions(), timeoutMs);
  return cache;
};

/**
 * Khoá dò vị trí kệ của một dòng — trùng đúng quy ước lúc xếp kệ
 * (`phiếu|id phiếu|mã hàng|lô`, thiếu lô thì bỏ phần lô).
 */
const entryKeysOfRow = (row) => {
  const [no, id] = String(row.doc || '').split('/');
  const mat = String(row.matNo || '');
  const lot = String(row.matLot || '').trim();
  const head = `${no || mat}|${id ?? ''}|${mat}`;
  return lot ? [`${head}|${lot}`, head] : [head];
};

/**
 * Kho ERP → khu kệ thật (F3/F7/F10). Một kho có thể nằm ở 2 khu.
 * Dùng cho bộ lọc F3/F10/F7 trên thanh công cụ.
 */
const FRAMES_OF_WH = {
  101: ['F3', 'F10'],
  102: ['F10'],
  122: ['F3', 'F10'],
  154: ['F3', 'F10'],
  306: ['F7', 'F10'],
};

const framesOfRow = (row) => {
  const out = new Set();
  String(row.wh ?? '').split(',').forEach((code) => {
    (FRAMES_OF_WH[code.trim()] ?? []).forEach((frame) => out.add(frame));
  });
  return out;
};

/** Các mã kho ERP của một dòng (một lô có thể nằm nhiều kho: "101,122"). */
const whCodesOf = (row) => String(row.wh ?? '')
  .split(',')
  .map((code) => code.trim())
  .filter(Boolean);

/** Danh sách kho đang có hàng trong tập đã lọc + số lô của từng kho. */
const whStatsOf = (rows) => {
  const byCode = new Map();
  rows.forEach((row) => {
    const name = String(row.whName ?? '').trim();
    whCodesOf(row).forEach((code) => {
      const item = byCode.get(code) ?? { code, name, lots: 0 };
      if (!item.name) item.name = name;
      item.lots += 1;
      byCode.set(code, item);
    });
  });
  return Array.from(byCode.values())
    .sort((a, b) => Number(a.code) - Number(b.code) || a.code.localeCompare(b.code));
};

/**
 * Đếm "đã gán kệ" / "chưa gán kệ" trên TOÀN BỘ tập đã lọc (không phải 1 trang),
 * để hai tab và các chip thống kê luôn khớp với bảng thật swh.wh_placements.
 */
const statsOf = (rows, index) => {
  let assigned = 0;
  const shelves = new Set();
  rows.forEach((row) => {
    const keys = entryKeysOfRow(row);
    let hit = null;
    for (let i = 0; i < keys.length && !hit; i += 1) hit = index.get(keys[i]) ?? null;
    if (!hit || !hit.size) return;
    assigned += 1;
    hit.forEach((loc) => shelves.add(loc));
  });
  return {
    lots: rows.length,
    assigned,
    unassigned: rows.length - assigned,
    shelves: shelves.size,
  };
};

/**
 * Bảng tồn kho ở chế độ dữ liệu mẫu: lọc + phân trang trên file mẫu theo đúng các tham
 * số giao diện gửi lên; chưa có bảng vị trí thật nên mọi lô đều tính là "chưa gán kệ".
 */
const demoPositions = async ({
  q = '', page = 1, pageSize = 50, tab = '', frames = '', whs = '', groups = [],
} = {}) => {
  const fields = ['matNo', 'matName', 'matLot', 'style', 'wh', 'whName', 'doc', 'reason', 'supplier', 'matKind'];
  const needle = String(q).trim().toLowerCase();
  let filtered = needle
    ? demoStore.allStockPositions()
        .filter((row) => fields.some((field) => String(row[field] ?? '').toLowerCase().includes(needle)))
    : demoStore.allStockPositions();

  const wantFrames = String(frames).split(',').map((item) => item.trim().toUpperCase()).filter(Boolean);
  if (wantFrames.length) {
    filtered = filtered.filter((row) => wantFrames.some((frame) => framesOfRow(row).has(frame)));
  }

  const wantGroups = groups.map((item) => String(item || '').trim().toUpperCase()).filter(Boolean);
  if (wantGroups.length) {
    filtered = filtered.filter((row) => {
      const mat = String(row.matNo || '').toUpperCase();
      return wantGroups.some((code) => mat.startsWith(code));
    });
  }

  const stats = statsOf(filtered, new Map());
  if (tab === 'assigned' || tab === 'unassigned') {
    filtered = filtered.filter(() => tab !== 'assigned');
  }

  const whStats = whStatsOf(filtered);
  const wantWhs = String(whs).split(',').map((item) => item.trim()).filter(Boolean);
  if (wantWhs.length) {
    const keep = new Set(wantWhs);
    filtered = filtered.filter((row) => whCodesOf(row).some((code) => keep.has(code)));
  }

  const size = Math.min(Math.max(Number(pageSize) || 50, 10), 200);
  const total = filtered.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(Number(page) || 1, 1), pages);
  const start = (current - 1) * size;
  return {
    source: 'demo',
    at: new Date().toISOString(),
    total,
    page: current,
    pages,
    pageSize: size,
    totals: totalsOf(filtered),
    stats,
    whStats,
    rows: filtered.slice(start, start + size),
  };
};

/**
 * Một trang của bảng: lọc theo từ khoá (mã, tên, lô, số phiếu, kho, lý do), theo khu kệ
 * (F3/F10/F7) và theo tab (đã gán kệ / chưa gán kệ) — TẤT CẢ ở máy chủ, để bấm tab
 * "Đã gán kệ" là thấy đủ số dòng như con số trên tab, không phụ thuộc trang đang xem.
 */
export const getStockPositions = async ({
  q = '', page = 1, pageSize = 50, tab = '', frames = '', whs = '', groups = [], timeoutMs = 90000,
} = {}) => {
  if (!sqlData()) return demoPositions({ q, page, pageSize, tab, frames, whs, groups });
  const { rows } = await ensureCache({ timeoutMs });
  const needle = String(q).trim().toLowerCase();
  const fields = ['matNo', 'matName', 'matLot', 'style', 'wh', 'whName', 'doc', 'reason', 'supplier', 'matKind'];
  let filtered = needle
    ? rows.filter((row) => fields.some((field) => String(row[field] ?? '').toLowerCase().includes(needle)))
    : rows;

  const wantFrames = String(frames).split(',').map((item) => item.trim().toUpperCase()).filter(Boolean);
  if (wantFrames.length) {
    filtered = filtered.filter((row) => {
      const own = framesOfRow(row);
      return wantFrames.some((frame) => own.has(frame));
    });
  }

  /* Nhóm mã hàng của tài khoản (bas_goods_type): chỉ giữ lô thuộc nhóm đã đăng ký.
     Mã chưa có trong bảng nhóm thì so theo tiền tố để không bị mất hàng oan. */
  const wantGroups = groups.map((item) => String(item || '').trim().toUpperCase()).filter(Boolean);
  if (wantGroups.length) {
    const mats = await matsOfGroups(wantGroups).catch(() => null);
    filtered = filtered.filter((row) => {
      const mat = String(row.matNo || '').toUpperCase();
      if (mats && mats.has(mat)) return true;
      return wantGroups.some((code) => mat.startsWith(code));
    });
  }

  /* Số trên tab tính trên tập đã lọc từ khoá + khu kệ (chưa lọc theo tab). */
  const index = await placedCellIndex().catch(() => new Map());
  const stats = statsOf(filtered, index);
  const isPlaced = (row) => {
    const keys = entryKeysOfRow(row);
    for (let i = 0; i < keys.length; i += 1) {
      const hit = index.get(keys[i]);
      if (hit && hit.size) return true;
    }
    return false;
  };

  if (tab === 'assigned' || tab === 'unassigned') {
    const want = tab === 'assigned';
    filtered = filtered.filter((row) => isPlaced(row) === want);
  }

  /* Số lô theo từng kho (101 / 122 / 154 / 306 …) là nguồn cho ô chọn kho trên thanh công cụ,
     nên chỉ tính SAU khi đã lọc nhóm mã hàng + trạng thái chưa gán kệ: kho nào không còn
     dòng nào trong bảng thì không hiện trong ô chọn. Tính trước bước lọc theo kho để
     con số không nhảy khi tick/bỏ tick. */
  const whStats = whStatsOf(filtered);

  const wantWhs = String(whs).split(',').map((item) => item.trim()).filter(Boolean);
  if (wantWhs.length) {
    const keep = new Set(wantWhs);
    filtered = filtered.filter((row) => whCodesOf(row).some((code) => keep.has(code)));
  }

  const size = Math.min(Math.max(Number(pageSize) || 50, 10), 200);
  const total = filtered.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(Number(page) || 1, 1), pages);
  const start = (current - 1) * size;
  return {
    source: 'erp',
    at: cache.at,
    total,
    page: current,
    pages,
    pageSize: size,
    totals: totalsOf(filtered),
    stats,
    whStats,
    rows: filtered.slice(start, start + size),
  };
};

/** Nạp trước sau khi máy chủ chạy để lần mở bảng đầu tiên không phải chờ 40–50 giây. */
export const warmPositions = () => refreshPositions().catch(() => {});
