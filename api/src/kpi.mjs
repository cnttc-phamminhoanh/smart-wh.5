import { biQuery, biQueryAll, query } from './db.mjs';
import {
  DUE_WEEK_LOTS_SQL, EARLY_LOTS_SQL, FAIL_PANEL_SQL, KPI_SUMMARY_SQL, goodsNameSql,
} from './sql-text.mjs';
import { getStockSummary } from './dashboard-stock.mjs';
import { WAREHOUSES, allLocCodes } from './warehouse.mjs';

/**
 * Sáu con số thẻ KPI trên dashboard quản lý kho.
 *
 * Tính bằng đúng câu SQL tổng hợp của khách (KPI_SUMMARY_SQL) — chạy một lần trên máy chủ
 * BI vì ở đó có bảng bi_stock và linked server [rds] trỏ về ERP:
 *  - empty    : ô kệ trống (tổng ô kệ theo sơ đồ F3 + F10 − số ô đang có hàng)
 *  - stock    : tổng giá trị tồn kho 101 (USD, mọi nhóm hàng, 4 năm gần nhất)
 *  - early    : giá trị lô về sớm ≥ 3 ngày trong 6 tháng gần nhất
 *  - aged     : phần tồn đã nằm kho hơn 30 ngày
 *  - fail     : số lô IQC FAIL (kho 154 + snapshot tháng trước)
 *  - incoming : số lô dự kiến về trong 7 ngày tới
 *
 * Bảng chi tiết khi bấm thẻ (getKpiDetail) lấy CÙNG nguồn với từng con số ở trên
 * (tồn kho → bi_stock, giao sớm / sắp về → phiếu mua hàng, fail → 154 + snapshot),
 * nên tổng của bảng luôn bằng số trên thẻ.
 */

export const KPI_KINDS = ['stock', 'early', 'aged', 'fail', 'incoming'];

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;
const num = (value) => Math.round((Number(value) || 0) * 100) / 100;

const isoDate = (value) => {
  if (!value) return '';
  if (typeof value === 'string') return value.slice(0, 10);
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return '';
  const pad = (v) => String(v).padStart(2, '0');
  return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
};

/** Tổng số ô kệ đếm theo sơ đồ kho thật (F3 + F10) — sơ đồ là nguồn đúng, không dùng số cứng. */
const totalSlots = () => WAREHOUSES.reduce((sum, wh) => sum + allLocCodes(wh).size, 0);

/** Số ô kệ đang có hàng của từng kho (wh_placements). Lỗi thì coi như chưa ghi nhận. */
const usedSlotsByWarehouse = async () => {
  try {
    const rows = await query(`
      SELECT warehouse, COUNT(DISTINCT loc) AS used
      FROM swh.wh_placements WITH (NOLOCK)
      WHERE qty > 0
      GROUP BY warehouse`);
    const map = new Map();
    rows.forEach((row) => map.set(String(row.warehouse ?? '').toUpperCase(), Number(row.used) || 0));
    return map;
  } catch {
    return new Map();
  }
};

/** Sáu con số trên thẻ KPI, lấy từ câu SQL tổng hợp của khách. */
export const getKpiSummary = async () => {
  const [rows, used, stockRows] = await Promise.all([
    biQuery(KPI_SUMMARY_SQL),
    usedSlotsByWarehouse(),
    /* Bảng "Chi tiết tồn kho" (kho 101 + 122 + 154, 5 năm, mọi nhóm hàng) đã nằm trong
       bộ nhớ: dùng luôn để hai con số tiền trên thẻ khớp từng xu với tổng của bảng. */
    getStockSummary({ timeoutMs: 30000 }).then((summary) => summary.rows).catch(() => null),
  ]);
  const row = rows[0] ?? {};
  const occupied = Number(row.occupied_slots ?? 0);
  const fromTable = Array.isArray(stockRows) && stockRows.length
    ? {
      stock: round2(stockRows.reduce((sum, item) => sum + (Number(item.usd) || 0), 0)),
      aged: round2(stockRows.reduce(
        (sum, item) => sum + (item.aged ? (Number(item.usd) || 0) : 0),
        0,
      )),
      lots: stockRows.length,
    }
    : null;
  return {
    empty: Math.max(0, totalSlots() - occupied),
    /* Từng kho: tổng ô kệ theo sơ đồ + số ô đang có hàng, để thẻ theo dõi được riêng F3 / F10. */
    slots: WAREHOUSES.map((code) => ({
      code,
      total: allLocCodes(code).size,
      used: used.get(String(code).toUpperCase()) ?? 0,
    })),
    occupied,
    /* Giá trị tồn kho: ưu tiên số cộng từ bảng chi tiết (gồm kho 154), không có thì lấy SQL tổng hợp. */
    stock: fromTable ? fromTable.stock : round2(row.stock_usd),
    early: round2(row.early_usd),
    aged: fromTable ? fromTable.aged : round2(row.stock_usd_over_1m),
    fail: Number(row.fail_lot_count ?? 0),
    incoming: Number(row.due_week_lot_count ?? 0),
    stockLots: fromTable ? fromTable.lots : null,
  };
};

/* Danh sách chi tiết (giao sớm / sắp về / fail) tốn 1–3 giây mỗi lần chạy,
   giữ 5 phút trong bộ nhớ để bấm qua lại giữa các thẻ không phải chờ. */
const LIST_TTL = 5 * 60 * 1000;
const lists = new Map();

const getList = (key, loader) => {
  const hit = lists.get(key);
  if (hit?.value && Date.now() - hit.at < LIST_TTL) return Promise.resolve(hit.value);
  if (hit?.running) return hit.running;
  const running = loader().then((value) => {
    lists.set(key, { at: Date.now(), value, running: null });
    return value;
  }).catch((error) => {
    lists.set(key, { at: 0, value: hit?.value ?? null, running: null });
    throw error;
  });
  lists.set(key, { at: hit?.at ?? 0, value: hit?.value ?? null, running });
  return running;
};

const loadEarly = async () => {
  const raw = await query(EARLY_LOTS_SQL);
  return raw.map((row) => ({
    style: row.style ?? '',
    matNo: row.mat_no ?? '',
    matName: '',
    poNo: row.po_no ?? '',
    /* Ngày PMC yêu cầu (pur_plan2.req_date) — khác ngày NCC hẹn giao ở cột dueDate. */
    pmcDate: isoDate(row.pmc_date),
    dueDate: isoDate(row.due_date),
    rcvDate: isoDate(row.rcv_date),
    qty: num(row.qty),
    unit: row.unit_no ?? '',
    amount: round2(row.amount),
    /* Giữ số chưa làm tròn để tổng của bảng khớp từng xu với số trên thẻ. */
    amountRaw: Number(row.amount) || 0,
    earlyDays: row.gap_days === null || row.gap_days === undefined
      ? null
      : Math.max(0, -Number(row.gap_days)),
  }));
};

const loadIncoming = async () => {
  const raw = await query(DUE_WEEK_LOTS_SQL);
  return raw.map((row) => ({
    matNo: row.mat_no ?? '',
    matName: '',
    poNo: row.po_no ?? '',
    dueDate: isoDate(row.due_date),
    qty: num(row.qty),
    unit: row.unit_no ?? '',
  }));
};

/* Danh sách giao sớm / sắp về không join bas_goods (chậm); tên hàng của 50 dòng đang
   hiện được tra riêng ở đây rồi nhớ lại 30 phút. */
const nameCache = new Map();
const NAME_TTL = 30 * 60 * 1000;

const fillNames = async (rows) => {
  const missing = [...new Set(rows.filter((row) => !row.matName).map((row) => row.matNo))];
  if (!missing.length) return rows;
  const stale = missing.filter((code) => {
    const hit = nameCache.get(code);
    return !hit || Date.now() - hit.at > NAME_TTL;
  });
  if (stale.length) {
    try {
      const found = await query(goodsNameSql(stale));
      found.forEach((row) => {
        nameCache.set(String(row.mat_no ?? ''), { at: Date.now(), name: String(row.mat_name ?? '') });
      });
    } catch {
      /* Tra tên lỗi thì để trống, không làm hỏng bảng chi tiết. */
    }
    stale.forEach((code) => {
      if (!nameCache.has(code)) nameCache.set(code, { at: Date.now(), name: '' });
    });
  }
  rows.forEach((row) => {
    if (!row.matName) row.matName = nameCache.get(row.matNo)?.name ?? '';
  });
  return rows;
};

/*
 * Thẻ "tổng giá trị tồn kho": 6 mức tuổi tồn đúng câu SQL của khách (số ngày tính từ ngày
 * nhập kho chính thức, lô chưa có phiếu nhận thì lấy ngày nhập kho trong sổ tồn):
 *   > 365 ngày → đặc biệt chú ý, 90–365 → đáng lo ngại, 30–90 → chú ý giải quyết,
 *   15–30 → cảnh báo bất thường, 7–15 → gần đến hạn xuất, dưới 7 → bình thường.
 * Mỗi ô là một mã M (M1–M6) × mức tuổi × năm nhập kho, để giao diện vẽ đúng như báo cáo BI.
 */
const STOCK_STATUS_KEYS = ['over365', 'd90', 'd30', 'd15', 'd7', 'normal'];
const STOCK_MAT_KEYS = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6'];

const stockStatusOf = (days) => {
  const value = days === null || days === undefined ? 0 : Number(days) || 0;
  if (value > 365) return 'over365';
  if (value >= 90) return 'd90';
  if (value >= 30) return 'd30';
  if (value >= 15) return 'd15';
  if (value >= 7) return 'd7';
  return 'normal';
};

const stockMatOf = (matNo) => {
  const head = String(matNo ?? '').slice(0, 2).toUpperCase();
  return STOCK_MAT_KEYS.includes(head) ? head : '';
};

/**
 * Biểu đồ thẻ tồn kho: mã M × mức tuổi tồn × năm, kèm phần "mã khác" (ngoài M1–M6) để
 * tổng biểu đồ + mã khác = tổng của bảng chi tiết, người dùng cộng tay không thấy lệch.
 * Cộng từ chính các ô đã làm tròn 2 số lẻ, giống cách làm của biểu đồ giao sớm.
 */
const stockPanelOf = (rows) => {
  const cells = new Map();
  /* Tách tiếp theo kho đang giữ lô — giao diện xổ xuống dưới từng dòng mã M (mã · tên kho). */
  const whCells = new Map();
  const years = new Set();
  let rawTotal = 0;
  rows.forEach((row) => {
    const money = Number(row.usd) || 0;
    rawTotal += money;
    /* Mã ngoài M1–M6 vẫn có tuổi tồn nên vẫn xếp vào biểu đồ, gom vào một hàng "other":
       nhờ vậy cộng mọi ô trong biểu đồ ra đúng tổng tiền của bảng chi tiết. */
    const mat = stockMatOf(row.matNo) || 'other';
    const bucket = stockStatusOf(row.days);
    const year = Number(String(row.whDate ?? '').slice(0, 4)) || 0;
    if (year) years.add(year);
    const key = `${mat}|${bucket}|${year}`;
    const cell = cells.get(key) ?? { mat, bucket, year, lots: 0, amount: 0 };
    cell.lots += 1;
    cell.amount += money;
    cells.set(key, cell);
    const st = String(row.wh ?? '').trim();
    if (st && mat !== 'other') {
      const whKey = `${mat}|${bucket}|${st}`;
      const whCell = whCells.get(whKey) ?? { mat, bucket, st, lots: 0, amount: 0 };
      whCell.lots += 1;
      whCell.amount += money;
      whCells.set(whKey, whCell);
    }
  });

  const rounded = [...cells.values()]
    .map((cell) => ({ ...cell, amount: round2(cell.amount) }))
    .sort((a, b) => ((STOCK_MAT_KEYS.indexOf(a.mat) + 1 || 99) - (STOCK_MAT_KEYS.indexOf(b.mat) + 1 || 99))
      || (STOCK_STATUS_KEYS.indexOf(a.bucket) - STOCK_STATUS_KEYS.indexOf(b.bucket))
      || b.year - a.year);

  const mats = STOCK_MAT_KEYS.map((mat) => ({ mat, lots: 0, amount: 0 }));
  const matAt = new Map(mats.map((item) => [item.mat, item]));
  const buckets = STOCK_STATUS_KEYS.map((key) => ({ key, lots: 0, amount: 0 }));
  const bucketAt = new Map(buckets.map((item) => [item.key, item]));
  const other = { lots: 0, amount: 0 };
  let lots = 0;
  let amount = 0;
  rounded.forEach((cell) => {
    if (cell.mat === 'other') {
      other.lots += cell.lots;
      other.amount = round2(other.amount + cell.amount);
      return;
    }
    const mat = matAt.get(cell.mat);
    const bucket = bucketAt.get(cell.bucket);
    if (mat) {
      mat.lots += cell.lots;
      mat.amount = round2(mat.amount + cell.amount);
    }
    if (bucket) {
      bucket.lots += cell.lots;
      bucket.amount = round2(bucket.amount + cell.amount);
    }
    lots += cell.lots;
    amount = round2(amount + cell.amount);
  });

  /* Làm tròn từng ô có thể lệch vài xu so với tổng thật: dồn phần lệch vào ô "mã khác" lớn
     nhất, để cộng mọi ô trong biểu đồ ra đúng tổng tiền của bảng chi tiết. */
  const drift = round2(round2(rawTotal) - round2(amount + other.amount));
  if (drift) {
    const target = rounded.filter((cell) => cell.mat === 'other').sort((a, b) => b.amount - a.amount)[0];
    if (target) {
      target.amount = round2(target.amount + drift);
      other.amount = round2(other.amount + drift);
    }
  }

  /* Tổng theo (mã M × mức tuổi) đã làm tròn — mốc để các dòng con theo kho cộng lại khớp
     đúng số đang hiện trên dòng mã M, không lệch vài xu. */
  const pairAt = new Map();
  rounded.forEach((cell) => {
    const key = `${cell.mat}|${cell.bucket}`;
    pairAt.set(key, round2((pairAt.get(key) ?? 0) + cell.amount));
  });
  const whList = [...whCells.values()].map((cell) => ({ ...cell, amount: round2(cell.amount) }));
  const whByPair = new Map();
  whList.forEach((cell) => {
    const key = `${cell.mat}|${cell.bucket}`;
    whByPair.set(key, [...(whByPair.get(key) ?? []), cell]);
  });
  whByPair.forEach((list, key) => {
    const gap = round2((pairAt.get(key) ?? 0) - list.reduce((sum, cell) => sum + cell.amount, 0));
    if (!gap) return;
    const biggest = [...list].sort((a, b) => b.amount - a.amount)[0];
    biggest.amount = round2(biggest.amount + gap);
  });
  const matRank = (mat) => (STOCK_MAT_KEYS.includes(mat) ? STOCK_MAT_KEYS.indexOf(mat) : STOCK_MAT_KEYS.length);
  whList.sort((a, b) => (matRank(a.mat) - matRank(b.mat))
    || (STOCK_STATUS_KEYS.indexOf(a.bucket) - STOCK_STATUS_KEYS.indexOf(b.bucket))
    || (a.st < b.st ? -1 : a.st > b.st ? 1 : 0));

  return {
    mats,
    buckets,
    years: [...years].sort((a, b) => b - a),
    cells: rounded,
    /* Từng dòng mã M xổ xuống theo kho: 1 dòng = 1 kho của mã M trong mức tuổi tồn đó. */
    whCells: whList,
    /* "other" = mã ngoài M1–M6. Tổng biểu đồ = amount (M1–M6) + other.amount, đúng bằng
       tổng tiền của bảng chi tiết, người dùng cộng tay không thấy lệch. */
    other,
    lots,
    amount,
    total: round2(amount + other.amount),
  };
};

/* Thứ tự nhóm tuổi tồn kho của hàng lỗi — dùng khoá dịch ở giao diện. */
const AGE_KEYS = { 1: 'over3m', 2: 'm1to3', 3: 'over15d', 4: 'under15d', 5: 'total' };

/*
 * Thẻ "giá trị lô giao sớm": thống kê theo TỪNG MÃ M (M1–M6) và 4 mức giao sớm:
 * dưới 7 ngày (3–6), 7–10, 11–15, trên 15. Cận trên thuộc nhóm dưới, nên mỗi lô
 * chỉ nằm đúng một nhóm: 10 ngày → 7–10, 15 ngày → 11–15 (nhãn vẫn ghi 10–15).
 * M1–M3 = hàng may mặc, M4–M6 = hàng đồ chơi — chỉ dùng để gom tiêu đề nhóm.
 */
const EARLY_MAT_KEYS = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6'];
const EARLY_BUCKET_KEYS = ['lt7', '7to10', '10to15', 'gt15'];
const EARLY_GROUP_HEAD = { garment: ['M1', 'M2', 'M3'], toy: ['M4', 'M5', 'M6'] };

const earlyMatOf = (matNo) => {
  const head = String(matNo ?? '').slice(0, 2).toUpperCase();
  return EARLY_MAT_KEYS.includes(head) ? head : '';
};

const earlyGroupOf = (matNo) => {
  const head = earlyMatOf(matNo);
  if (!head) return '';
  return EARLY_GROUP_HEAD.garment.includes(head) ? 'garment' : 'toy';
};

const earlyBucketOf = (days) => {
  const value = Number(days) || 0;
  if (value < 7) return 'lt7';
  if (value <= 10) return '7to10';
  if (value <= 15) return '10to15';
  return 'gt15';
};

/**
 * Biểu đồ thẻ giao sớm: mỗi mã M một hàng, 4 cột mức sớm, kèm dòng tổng.
 * `cells` = số lô + giá trị của từng ô (mã M × mức sớm) để giao diện vẽ bảng màu.
 */
const earlyPanelOf = (rows) => {
  const matAt = new Map(EARLY_MAT_KEYS.map((mat) => [
    mat, { mat, group: earlyGroupOf(mat), lots: 0, amount: 0 },
  ]));
  const mats = EARLY_MAT_KEYS.map((mat) => matAt.get(mat));
  const buckets = EARLY_BUCKET_KEYS.map((key) => ({ key, lots: 0, amount: 0 }));
  const bucketAt = new Map(buckets.map((bucket) => [bucket.key, bucket]));
  const groups = ['garment', 'toy'].map((group) => ({ group, lots: 0, amount: 0 }));
  const groupAt = new Map(groups.map((group) => [group.group, group]));
  /* ô = mã M × mức sớm */
  const cells = new Map();
  let lots = 0;
  let amount = 0;
  rows.forEach((row) => {
    const mat = matAt.get(earlyMatOf(row.matNo));
    const bucket = bucketAt.get(earlyBucketOf(row.earlyDays));
    if (!mat || !bucket) return;
    const money = Number(row.amountRaw ?? row.amount) || 0;
    const key = `${mat.mat}|${bucket.key}`;
    const cell = cells.get(key) ?? { mat: mat.mat, bucket: bucket.key, lots: 0, amount: 0 };
    cell.lots += 1;
    cell.amount += money;
    cells.set(key, cell);
    mat.lots += 1;
    mat.amount += money;
    bucket.lots += 1;
    bucket.amount += money;
    const group = groupAt.get(mat.group);
    if (group) {
      group.lots += 1;
      group.amount += money;
    }
    lots += 1;
    amount += money;
  });
  const rounded = [...cells.values()]
    .map((cell) => ({ ...cell, amount: round2(cell.amount) }))
    .sort((a, b) => (EARLY_MAT_KEYS.indexOf(a.mat) - EARLY_MAT_KEYS.indexOf(b.mat))
      || (EARLY_BUCKET_KEYS.indexOf(a.bucket) - EARLY_BUCKET_KEYS.indexOf(b.bucket)));
  /* Cộng lại từ chính các ô đã làm tròn: số tổng trên thẻ luôn bằng đúng tổng các mã M
   * (nếu cộng từ số thô rồi mới làm tròn thì lệch 1–2 xu, người dùng cộng tay sẽ thấy sai). */
  mats.forEach((mat) => { mat.lots = 0; mat.amount = 0; });
  buckets.forEach((bucket) => { bucket.lots = 0; bucket.amount = 0; });
  groups.forEach((group) => { group.lots = 0; group.amount = 0; });
  let sumLots = 0;
  let sumAmount = 0;
  rounded.forEach((cell) => {
    const mat = matAt.get(cell.mat);
    const bucket = bucketAt.get(cell.bucket);
    mat.lots += cell.lots;
    mat.amount = round2(mat.amount + cell.amount);
    bucket.lots += cell.lots;
    bucket.amount = round2(bucket.amount + cell.amount);
    const group = groupAt.get(mat.group);
    if (group) {
      group.lots += cell.lots;
      group.amount = round2(group.amount + cell.amount);
    }
    sumLots += cell.lots;
    sumAmount = round2(sumAmount + cell.amount);
  });
  lots = sumLots;
  amount = sumAmount;
  return { mats, buckets, groups, cells: rounded, lots, amount: round2(amount) };
};

/* Thứ tự nhóm tuổi tồn kho của hàng lỗi — dùng khoá dịch ở giao diện. */

/*
 * 6 nhóm giải pháp xử lý hàng lỗi: giao diện dịch theo khoá nên mỗi ngôn ngữ hiện đúng
 * tên của mình, không phải đọc chuỗi "Anh / Trung" gộp sẵn trong database.
 * Thứ tự này khớp đúng VALUES trong FAIL_PANEL_SQL.
 */
const PLAN_KEYS = { 1: 'aod', 2: 'rework', 3: 'replaced', 4: 'return', 5: 'scrap', 6: 'none' };

/* Từ khoá nhận diện nhóm giải pháp của từng lô — giữ y như điều kiện LIKE trong SQL. */
const SOLUTION_MATCHERS = [
  ['aod', /aod/i],
  ['rework', /rework/i],
  ['replaced', /replaced/i],
  ['return', /return to vendor/i],
  ['scrap', /scrap/i],
  ['none', /not yet/i],
];
const solutionKeyOf = (text) => {
  const value = String(text ?? '').trim();
  if (!value) return 'none';
  const hit = SOLUTION_MATCHERS.find(([, pattern]) => pattern.test(value));
  return hit ? hit[0] : '';
};

/**
 * Bảng + biểu đồ của thẻ "Số lô hàng lỗi chưa xử lý" — đúng câu SQL mới của khách (kho 154):
 * kế hoạch xử lý theo từng giải pháp, cảnh báo tuổi tồn kho, và danh sách chi tiết từng lô.
 * Một câu SQL trả 4 bảng nên phần nặng (đọc phiếu nhận bên ERP) chỉ chạy một lần.
 */
const loadFailPanel = async () => {
  const [planSet, ageSet, detailSet, countSet] = await biQueryAll(FAIL_PANEL_SQL);
  return {
    /* Tổng số lô lấy từ chính câu SQL này để thẻ, biểu đồ và bảng luôn bằng nhau. */
    total: Number(countSet?.[0]?.lots ?? 0),
    noSolution: Number(countSet?.[0]?.no_solution ?? 0),
    plan: (planSet ?? []).map((row) => ({
      sortNo: Number(row.sort_no) || 0,
      key: PLAN_KEYS[Number(row.sort_no)] ?? '',
      solution: String(row.solution ?? ''),
      lots: Number(row.so_lo) || 0,
    })),
    age: (ageSet ?? []).map((row) => ({
      sortNo: Number(row.sort_no) || 0,
      key: AGE_KEYS[Number(row.sort_no)] ?? '',
      lots: Number(row.so_lo) || 0,
    })),
    rows: (detailSet ?? []).map((row) => ({
      item: String(row.goods_name ?? ''),
      matNo: String(row.goods_no ?? ''),
      matLot: String(row.made_lot ?? ''),
      date: isoDate(row.stock_date),
      age: row.age === null || row.age === undefined ? null : Number(row.age),
      qty: num(row.qty),
      unit: String(row.unit_no ?? ''),
      usd: round2(row.end_usd),
      solution: String(row.solution ?? ''),
      solutionKey: solutionKeyOf(row.solution),
      style: String(row.cust_style ?? ''),
      buyer: String(row.cust_name ?? ''),
      category: String(row.effect_no ?? ''),
    })),
  };
};

/** Bảng lô lỗi giữ 5 phút trong bộ nhớ, bấm mở/đóng liên tục không phải chờ máy chủ. */
export const getFailPanel = () => getList('fail-panel', loadFailPanel);

const loadStockLots = async (timeoutMs) => {
  /* Dùng đúng nguồn của bảng "Chi tiết tồn kho" trên dashboard (kho 101 + 122 + 154,
     nhóm M1–M6, 5 năm) để thẻ, bảng chi tiết của thẻ và bảng trên dashboard ra cùng một số. */
  const { rows } = await getStockSummary({ timeoutMs });
  return rows.map((row) => ({
    style: row.style,
    matLot: row.matLot,
    matType: row.matType,
    matNo: row.matNo,
    matName: row.matName,
    /* Kho đang giữ lô (101 / 122 / 154) — bảng chi tiết hiện cột Kho, biểu đồ tách theo kho. */
    wh: String(row.wh ?? '').trim(),
    whDate: row.poWhDate,
    /* Năm nhập kho — dùng để tách từng năm trong biểu đồ tồn kho. */
    year: Number(String(row.poWhDate ?? '').slice(0, 4)) || 0,
    noPin: Boolean(row.noPin),
    days: row.days,
    aged: row.aged,
    qty: row.qty,
    usd: row.usd,
    unit: row.unit ?? '',
  }));
};

/**
 * Bảng chi tiết của một thẻ KPI.
 * Trả về cùng bộ khoá với cột mà giao diện khai báo cho từng loại thẻ.
 */
/**
 * Gom dữ liệu của một thẻ KPI thành danh sách dòng ĐÃ LỌC (chưa phân trang) + biểu đồ.
 * Bảng chi tiết và file Excel cùng dùng hàm này nên số liệu luôn khớp nhau.
 */
const resolveKpi = async ({
  kind = 'stock', q = '', group = '', bucket = '', mat = '', year = '', stockTimeoutMs,
} = {}) => {
  const wanted = KPI_KINDS.includes(kind) ? kind : 'stock';
  let rows = [];
  let panel = null;

  if (wanted === 'stock' || wanted === 'aged') {
    rows = await loadStockLots(stockTimeoutMs);
    /* Biểu đồ luôn tính trên toàn bộ lô tồn kho, không phụ thuộc ô tìm kiếm / ô đang bấm,
       để các cột không nhảy khi người dùng chọn qua lại. */
    if (wanted === 'stock') panel = stockPanelOf(rows);
    if (wanted === 'aged') rows = rows.filter((row) => row.aged);
  } else if (wanted === 'early') {
    rows = await getList('early', loadEarly);
    /* Biểu đồ luôn tính trên toàn bộ 6 tháng, không phụ thuộc ô tìm kiếm / nhóm đang lọc,
       để các cột không nhảy khi người dùng bấm qua lại. */
    panel = earlyPanelOf(rows);
  } else if (wanted === 'fail') {
    /* Thẻ lô lỗi có khung riêng (biểu đồ + 2 bảng); ở đây chỉ trả danh sách để không vỡ
       nếu còn chỗ gọi đường cũ. */
    rows = (await getFailPanel()).rows;
  } else {
    rows = await getList('incoming', loadIncoming);
  }

  const needle = String(q).trim().toLowerCase();
  let filtered = needle
    ? rows.filter((row) => [row.style, row.matNo, row.matName, row.matLot, row.poNo]
      .some((value) => String(value ?? '').toLowerCase().includes(needle)))
    : rows;

  /* Bấm vào một ô của biểu đồ giao sớm thì bảng chỉ còn đúng mã M + mức sớm đó. */
  if (wanted === 'early' && (group || bucket || mat)) {
    const wantedMat = EARLY_MAT_KEYS.includes(String(mat).toUpperCase()) ? String(mat).toUpperCase() : '';
    filtered = filtered.filter((row) => (
      (!group || earlyGroupOf(row.matNo) === group)
      && (!wantedMat || earlyMatOf(row.matNo) === wantedMat)
      && (!bucket || earlyBucketOf(row.earlyDays) === bucket)
    ));
  }

  /* Bấm vào biểu đồ tồn kho: lọc theo mã M (hoặc "other" = mã ngoài M1–M6), mức tuổi tồn
     và năm nhập kho của đúng ô đó. */
  if (wanted === 'stock' && (bucket || mat || year || group)) {
    const rawMat = String(mat ?? '').toLowerCase() === 'other' ? 'other' : stockMatOf(mat);
    const wantedYear = Number(year) || 0;
    const matKey = (no) => stockMatOf(no) || 'other';
    filtered = filtered.filter((row) => {
      if (rawMat && matKey(row.matNo) !== rawMat) return false;
      if (bucket && stockStatusOf(row.days) !== bucket) return false;
      if (wantedYear && row.year !== wantedYear) return false;
      if (group === 'garment' && !['M1', 'M2', 'M3'].includes(matKey(row.matNo))) return false;
      if (group === 'toy' && !['M4', 'M5', 'M6'].includes(matKey(row.matNo))) return false;
      return true;
    });
  }

  /* Tồn kho: lấy tổng từ chính các ô của biểu đồ đang được lọc, để số ở dòng tổng của bảng
     đúng bằng số trên ô / đầu cột người dùng vừa bấm (không lệch 1 xu do làm tròn). */
  let totalAmount = 0;
  if (wanted === 'stock') {
    const wantedMat = String(mat ?? '').toLowerCase() === 'other' ? 'other' : stockMatOf(mat);
    const wantedYear = Number(year) || 0;
    const groupMats = group === 'garment' ? ['M1', 'M2', 'M3'] : (group === 'toy' ? ['M4', 'M5', 'M6'] : null);
    totalAmount = round2((panel?.cells ?? [])
      .filter((cell) => (!wantedMat || cell.mat === wantedMat)
        && (!bucket || cell.bucket === bucket)
        && (!wantedYear || cell.year === wantedYear)
        && (!groupMats || groupMats.includes(cell.mat)))
      .reduce((sum, cell) => sum + cell.amount, 0));
  } else if (wanted === 'early') {
    totalAmount = round2(filtered.reduce((sum, row) => sum + (row.amountRaw ?? row.amount ?? 0), 0));
  } else if (wanted === 'aged') {
    totalAmount = round2(filtered.reduce((sum, row) => sum + (row.usd ?? 0), 0));
  }

  return { wanted, filtered, panel, totalAmount };
};

/* Bỏ 2 khoá chỉ dùng để tính toán nội bộ khỏi dữ liệu gửi ra giao diện. */
const stripRow = (row) => {
  const copy = { ...row };
  delete copy.amountRaw;
  delete copy.aged;
  return copy;
};

/** Bảng chi tiết của một thẻ KPI, cắt theo trang cho nhẹ đường truyền. */
export const getKpiDetail = async ({
  kind = 'stock', q = '', page = 1, pageSize = 50, group = '', bucket = '', mat = '', year = '',
} = {}) => {
  const {
    wanted, filtered, panel, totalAmount,
  } = await resolveKpi({
    kind, q, group, bucket, mat, year,
  });

  const size = Math.min(Math.max(Number(pageSize) || 50, 10), 200);
  const total = filtered.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(Number(page) || 1, 1), pages);
  const offset = (current - 1) * size;

  const pageRows = filtered.slice(offset, offset + size);
  if (wanted === 'early' || wanted === 'incoming') await fillNames(pageRows);

  return {
    kind: wanted,
    total,
    pages,
    page: current,
    totalAmount,
    panel,
    rows: pageRows.map(stripRow),
  };
};

/**
 * Toàn bộ dòng của một thẻ KPI, không phân trang — dùng cho nút xuất Excel
 * để file tải về đúng những dòng đang xem (cùng bộ lọc với bảng trên màn hình).
 */
export const getKpiExportRows = async ({
  kind = 'stock', q = '', group = '', bucket = '', mat = '', year = '',
} = {}) => {
  const {
    wanted, filtered, totalAmount,
  } = await resolveKpi({
    /* Xuất file thì người dùng đang chờ file tải về, nên cho chờ máy chủ tồn kho lâu hơn
       hẳn mức 8 giây dùng cho bảng chi tiết trên màn hình. */
    kind, q, group, bucket, mat, year, stockTimeoutMs: 60000,
  });
  if (wanted === 'early' || wanted === 'incoming') await fillNames(filtered);
  /* Giữ nguyên số tiền chưa làm tròn (amountRaw) để cột tiền trong file Excel
     cộng lại đúng bằng dòng "Tổng" ở cuối, không lệch vài đồng do làm tròn từng dòng. */
  return { kind: wanted, totalAmount, rows: filtered };
};
