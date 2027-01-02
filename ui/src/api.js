const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Lỗi tạm thời: máy chủ API đang khởi động lại / đường truyền bị ngắt.
// Gặp mấy lỗi này thì thử lại vài lần thay vì báo lỗi ngay cho người dùng.
const TRANSIENT_STATUS = new Set([502, 503, 504]);
const MAX_RETRY = 3;
const RETRY_DELAYS = [300, 700, 1400];

/* Thời gian chờ tối đa cho một yêu cầu. Trước đây không có giới hạn: máy chủ còn sống
   nhưng kẹt (ví dụ chờ database) thì trình duyệt chờ mãi, và cả trang "đứng" im lặng
   không báo gì. Nay quá hạn thì báo lỗi rõ ràng để người dùng biết mà thử lại.
   90 giây đủ rộng cho những câu SQL nặng nhất (máy chủ tự cắt ở 60 giây). */
const REQUEST_TIMEOUT_MS = 90000;

/** Gắn đồng hồ hết giờ vào yêu cầu, vẫn tôn trọng tín hiệu huỷ của người gọi. */
const timedSignal = (signal) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => {
    ctrl.abort(new DOMException('Hết thời gian chờ', 'TimeoutError'));
  }, REQUEST_TIMEOUT_MS);
  const forward = () => ctrl.abort(new DOMException('Đã huỷ', 'AbortError'));
  if (signal) {
    if (signal.aborted) forward();
    else signal.addEventListener('abort', forward, { once: true });
  }
  const done = () => {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', forward);
  };
  return { signal: ctrl.signal, done, reason: () => ctrl.signal.reason };
};

const request = async (path, options = {}, attempt = 0) => {
  const callerSignal = options.signal;
  const retryLater = async () => {
    await sleep(RETRY_DELAYS[Math.min(attempt, RETRY_DELAYS.length - 1)]);
    return request(path, options, attempt + 1);
  };

  const timed = timedSignal(callerSignal);
  let response;
  try {
    response = await fetch(path, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      ...options,
      signal: timed.signal,
    });
  } catch (error) {
    // Người dùng đổi bộ lọc / rời trang -> không thử lại.
    if (callerSignal?.aborted || error.name === 'AbortError') throw error;

    /* Quá hạn chờ: không thử lại (mỗi lần 90 giây thì càng đứng lâu), báo ngay. */
    if (timed.signal.aborted) {
      const slow = new Error('Máy chủ phản hồi quá lâu. Vui lòng thử lại.');
      slow.code = 'TIMEOUT';
      throw slow;
    }

    if (attempt < MAX_RETRY) return retryLater();

    const wrapped = new Error('Không kết nối được máy chủ dữ liệu. Vui lòng thử lại.');
    wrapped.code = 'NETWORK';
    throw wrapped;
  } finally {
    timed.done();
  }

  // Đọc dạng text trước: proxy của Vite khi API chưa lên trả 500 kèm text thường
  // (không phải JSON) — đó là lỗi tạm thời, còn 500 có JSON mới là lỗi thật của API.
  const raw = await response.text().catch(() => '');
  let payload = null;
  try {
    payload = raw ? JSON.parse(raw) : null;
  } catch {
    payload = null;
  }

  const transient = TRANSIENT_STATUS.has(response.status)
    || (response.status >= 500 && !payload);

  if (transient && attempt < MAX_RETRY) return retryLater();

  if (!response.ok) {
    const error = new Error(payload?.error?.message ?? `Lỗi ${response.status}`);
    error.code = payload?.error?.code;
    error.status = response.status;
    throw error;
  }
  return payload;
};

const toQuery = (params) => {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    search.set(key, Array.isArray(value) ? value.join(',') : String(value));
  });
  const text = search.toString();
  return text ? `?${text}` : '';
};

/* Bản đọc sơ đồ kho dùng chung trong thời gian ngắn. Mỗi lần bấm một ô kệ mà phải
   tải lại cả kho thì khung chi tiết nháy và giật; giữ lại 8 giây là đủ mượt mà
   dữ liệu vẫn mới. Mọi thao tác ghi (xếp / bỏ / dời / kéo % đầy) đều xoá bản này. */
const WH_TTL = 8000;
const whCache = new Map();
const whBusy = new Map();

const readWarehouse = (wh = 'F3', signal) => {
  const key = String(wh || 'F3').toUpperCase();
  const hit = whCache.get(key);
  if (hit && Date.now() - hit.at < WH_TTL) return Promise.resolve(hit.data);
  /* Có signal (bộ tự làm mới) thì đi thẳng, tránh một lượt hủy làm hỏng lượt khác. */
  if (signal) {
    return request(`/api/warehouse/${encodeURIComponent(wh)}`, { signal })
      .then((data) => { whCache.set(key, { at: Date.now(), data }); return data; });
  }
  if (whBusy.has(key)) return whBusy.get(key);
  const job = request(`/api/warehouse/${encodeURIComponent(wh)}`)
    .then((data) => { whCache.set(key, { at: Date.now(), data }); return data; })
    .finally(() => { whBusy.delete(key); });
  whBusy.set(key, job);
  return job;
};

/* Ba loại "đếm số việc chờ" (phiếu phát liệu, việc trừ tồn, lô chưa rõ kho) được hỏi ở
   nhiều nơi cùng lúc: thanh trên, hộp thông báo, và cả bảng tồn kho. Trước đây mỗi nơi
   tự gọi nên mở/đóng bảng hay chuyển tab là bắn 6–9 lượt giống hệt nhau xuống máy chủ.
   Nay dùng chung một kết quả trong 12 giây; lượt đang chạy thì các nơi khác chờ chung. */
const COUNT_TTL = 12000;
const countCache = new Map();
const countBusy = new Map();

const readCount = (path, signal) => {
  const hit = countCache.get(path);
  if (hit && Date.now() - hit.at < COUNT_TTL) return Promise.resolve(hit.data);
  if (countBusy.has(path)) return countBusy.get(path);
  const job = request(path, { signal })
    .then((data) => { countCache.set(path, { at: Date.now(), data }); return data; })
    .finally(() => { countBusy.delete(path); });
  countBusy.set(path, job);
  return job;
};

/** Vừa xử lý xong việc gì thì bỏ bản đếm cũ, lần đọc kế tiếp lấy số mới ngay. */
export const clearCountCache = () => { countCache.clear(); };

export const api = {
  login: (username, password) =>
    request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  logout: () => request('/api/auth/logout', { method: 'POST' }),

  me: () => request('/api/auth/me'),

  /* Tài khoản khách: chỉ hỏi bật/tắt, mật khẩu do server giữ. */
  guestInfo: () => request('/api/auth/guest'),
  guestLogin: () => request('/api/auth/guest-login', { method: 'POST' }),

  /* Ngôn ngữ chính lưu theo tài khoản, không theo máy. */
  myLang: (signal) => request('/api/me/lang', { signal }),
  saveMyLang: (lang) => request('/api/me/lang', { method: 'PUT', body: JSON.stringify({ lang }) }),

  goodsTypes: (q, signal) =>
    request(`/api/goods-types${toQuery({ q, limit: 24 })}`, { signal }),

  myGroups: (signal) => request('/api/me/groups', { signal }),

  saveMyGroups: (groups) =>
    request('/api/me/groups', { method: 'PUT', body: JSON.stringify({ groups }) }),

  /* Kệ PO: danh sách PO người dùng tự chọn để theo dõi riêng. */
  myShelf: (signal) => request('/api/me/shelf', { signal }),

  /* Thông báo trong tài khoản (yêu cầu nhập kho chính thức do người khác gửi). */
  myNotices: (signal) => request('/api/me/notices', { signal }),
  readNotices: (ids) =>
    request('/api/me/notices/read', { method: 'POST', body: JSON.stringify({ ids }) }),

  /**
   * Một câu hỏi cho mọi số báo đỏ (phiếu mới sang Kho chưa xem + yêu cầu nhập kho
   * chưa đọc + phiếu phát liệu chờ duyệt). "Đã xem" lưu theo tài khoản trên server.
   */
  noticeSummary: (signal) => readCount('/api/notices/summary', signal),
  noticeRead: (kind, keys) =>
    request('/api/notices/read', { method: 'POST', body: JSON.stringify({ kind, keys }) }),

  /* Tài khoản đang hoạt động để chọn người nhận yêu cầu nhập kho (văn thư). */
  recipients: (signal) => request('/api/me/recipients', { signal }),

  /** Gửi yêu cầu nhập kho chính thức cho văn thư. */
  requestInbound: (payload) =>
    request('/api/requests/inbound', { method: 'POST', body: JSON.stringify(payload) }),

  /* Phiếu phát liệu do PMC tạo bên ERP: danh sách, chi tiết, duyệt. */
  issues: ({ q = '', status = '', page = 1, pageSize = 20 } = {}, signal) => {
    const params = new URLSearchParams({ q, status, page: String(page), pageSize: String(pageSize) });
    return request(`/api/issues?${params.toString()}`, { signal });
  },
  /* Chỉ đếm phiếu theo trạng thái (nhẹ, dùng cho số trên tab). */
  issuesSummary: () => readCount('/api/issues/summary'),
  issueDetail: (sheetNo, signal) =>
    request(`/api/issues/${encodeURIComponent(sheetNo)}`, { signal }),
  issueSeen: (sheetNo) =>
    request(`/api/issues/${encodeURIComponent(sheetNo)}/seen`, { method: 'POST' })
      .then((res) => { clearCountCache(); return res; }),
  approveIssue: (sheetNo, note = '') =>
    request(`/api/issues/${encodeURIComponent(sheetNo)}/approve`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    }).then((res) => { clearCountCache(); return res; }),

  saveShelf: (payload) =>
    request('/api/me/shelf', { method: 'PUT', body: JSON.stringify(payload) }),

  /* Dãy kệ tôi quản lý: dùng để gợi ý ô trống đúng khu vực mình phụ trách. */
  myRacks: (wh = 'F3', signal) => request(`/api/me/racks?wh=${encodeURIComponent(wh)}`, { signal }),

  saveMyRacks: (racks, wh = 'F3') =>
    request('/api/me/racks', { method: 'PUT', body: JSON.stringify({ racks, wh }) }),

  /* Một kho: sơ đồ kệ + hàng đang nằm trên từng ô kệ.
     Dùng chung một bản đọc trong 8 giây: bấm qua lại giữa các ô cùng lô không phải
     tải lại cả sơ đồ kho mỗi lần (trước đây mỗi lần bấm là một lượt tải lớn gây giật). */
  warehouse: (wh = 'F3', signal) => readWarehouse(wh, signal),
  warehouseF3: (signal) => readWarehouse('F3', signal),

  /* Danh sách ô kệ của cả ba kho để in nhãn QR (chỉ quản trị lấy được). */
  qrLabels: (signal) => request('/api/qr/labels', { signal }),

  /* Một ô kệ, tra từ mã quét được: kho / dãy / tầng / ô + đang có bao nhiêu PO. */
  locInfo: (loc, signal) => request(`/api/shelf/loc?loc=${encodeURIComponent(loc)}`, { signal }),

  /* Mọi ô kệ đang chứa một dòng PO (một PO có thể chia nhiều ô). */
  slotsOf: (key) => request(`/api/warehouse/f3/slots?key=${encodeURIComponent(key)}`),
  /* Số lô (made_lot) của một dòng PO — lấy từ phiếu báo nhận hàng bên ERP. */
  lotsOf: ({ po_no: poNo, mat_no: matNo }, signal) =>
    request(`/api/po/lots${toQuery({ po_no: poNo, mat_no: matNo })}`, { signal }),
  /* Lịch sử lên kệ (từng đợt: ngày, ô, số lượng) của một dòng PO. */
  placementLog: (key, signal) => request(`/api/po/placement-log${toQuery({ key })}`, { signal }),
  /* Lịch sử lên kệ của chính tài khoản đang đăng nhập. */
  myPlacementLog: (signal) => request('/api/me/placement-log', { signal }),

  /* Dashboard quản lý kho: 6 thẻ số liệu + 3 biểu đồ. */
  dashboard: (signal) => request('/api/dashboard', { signal }),

  /* Xoá số đã nhớ trên máy chủ và nạp lại từ ERP/BI ngay (nút "Tải lại").
     Dùng POST: đây là việc nặng, không được để GET kích hoạt từ nơi khác. */
  dashboardRefresh: () => request('/api/dashboard/refresh', { method: 'POST' }),

  /* 4 con số KPI + bảng chi tiết khi bấm vào thẻ (dữ liệu mua hàng thật trong ERP). */
  kpiSummary: (signal) => request('/api/dashboard/kpi', { signal }),
  kpiDetail: ({
    kind = 'stock', q = '', page = 1, pageSize = 50, group = '', bucket = '', mat = '', year = '',
  } = {}, signal) => {
    const params = new URLSearchParams({
      kind, page: String(page), pageSize: String(pageSize),
    });
    if (q) params.set('q', q);
    /* Chỉ thẻ giao sớm có các bộ lọc này (mã M, nhóm hàng, mức sớm). */
    if (group) params.set('group', group);
    if (bucket) params.set('bucket', bucket);
    if (mat) params.set('mat', mat);
    if (year) params.set('year', String(year));
    return request(`/api/dashboard/kpi/detail?${params.toString()}`, { signal });
  },
  /* Thẻ lô hàng lỗi: kế hoạch xử lý + cảnh báo tuổi tồn + danh sách chi tiết (kho 154). */
  failPanel: (signal) => request('/api/dashboard/kpi/fail', { signal }),
  /* Hộp "Luồng nhập kho": phiếu chờ kiểm (IQC) + phiếu đã kiểm chờ nhập ở kho 102. */
  inboundBoard: (signal) => request('/api/inbound-board', { signal }),
  /* Tải Excel bảng chi tiết lô lỗi đúng bộ lọc đang xem (giải pháp / nhóm tuổi / từ khoá). */
  failExportUrl: (params) => `/api/dashboard/kpi/fail/export${toQuery({
    plan: params?.plan || undefined,
    age: params?.age || undefined,
    q: params?.q || undefined,
    from: params?.from || undefined,
    to: params?.to || undefined,
    lang: params?.lang || undefined,
  })}`,
  kpiExportUrl: (params) => `/api/dashboard/kpi/export${toQuery({
    kind: params?.kind || 'stock',
    q: params?.q || undefined,
    group: params?.group || undefined,
    bucket: params?.bucket || undefined,
    mat: params?.mat || undefined,
    year: params?.year || undefined,
    lang: params?.lang || undefined,
  })}`,
  dashboardDetail: (type, { q = '', page = 1, pageSize = 50, month = '', matType = '', matGroup = '', wh = '' } = {}, signal) => {
    const params = new URLSearchParams({ type, page: String(page), pageSize: String(pageSize) });
    if (q) params.set('q', q);
    if (month) params.set('month', month);
    if (matType) params.set('matType', matType);
    if (matGroup) params.set('matGroup', matGroup);
    /* Lọc theo kho (101 / 122 / 154): xem riêng một kho, bỏ trống là xem tất cả. */
    if (wh) params.set('wh', wh);
    return request(`/api/dashboard/detail?${params.toString()}`, { signal });
  },

  /**
   * Bảng "Cập nhật vị trí tồn kho": tồn theo lô của 13 kho, kèm số phiếu (PO ưu tiên),
   * lý do nhập và ngày nhập kho. Máy chủ giữ kết quả 10 phút nên gọi lại rất nhanh.
   */
  stockPositions: ({ q = '', page = 1, pageSize = 50, tab = '', frames = '', whs = '' } = {}, signal) => {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (q) params.set('q', q);
    /* Máy chủ lọc theo tab (đã/chưa gán kệ) và khu kệ (F3/F10/F7) trước khi cắt trang. */
    if (tab) params.set('tab', tab);
    if (frames) params.set('frames', frames);
    /* Lọc theo mã kho ERP (101/122/154/306…) — nhiều kho thì ngăn bằng dấu phẩy. */
    if (whs) params.set('whs', whs);
    return request(`/api/stock/positions?${params.toString()}`, { signal });
  },

  /** Vị trí kệ thật: `entry_key → [mã ô…]` của cả F3/F7/F10 (để biết lô nào đã lên kệ). */
  stockPlacements: (signal) => request('/api/stock/placements', { signal }),

  /** Việc chờ chọn ô kệ để trừ tồn (lô nằm nhiều ô, tồn giảm) — hộp thông báo của màn cập nhật tồn. */
  stockDeductTasks: () => readCount('/api/stock/deduct-tasks'),

  /** Chốt việc: trừ đúng các ô đã chọn. `picks` = [{ loc, qty }]. */
  resolveDeductTask: ({ id, picks }) => request(`/api/stock/deduct-tasks/${id}/resolve`, {
    method: 'POST',
    body: JSON.stringify({ picks }),
  }).then((res) => { clearCountCache(); return res; }),

  /** Lô đã lên kệ mà chưa ghi kho (nhập chính thức tách 101/122) — chờ thủ kho khai ô × kho. */
  stockStTasks: () => readCount('/api/stock/st-tasks'),

  /** Chốt việc: ghi kho cho từng ô. `picks` = [{ loc, st, qty }]. */
  resolveStTask: ({ mat, lot, picks }) => request('/api/stock/st-tasks/resolve', {
    method: 'POST',
    body: JSON.stringify({ mat, lot, picks }),
  }).then((res) => { clearCountCache(); return res; }),

  /** Số đơn tạm nhập T8 của một lô (chỉ NPL mới có) — dùng cho hộp chi tiết. */
  stockTempReceipt: ({ mat = '', lot = '' } = {}, signal) => {
    const params = new URLSearchParams();
    if (mat) params.set('mat', mat);
    if (lot) params.set('lot', lot);
    return request(`/api/stock/temp-receipt?${params.toString()}`, { signal });
  },

  /** Lệnh sản xuất (MO) của một lô TP/BTP — dùng cho hộp chi tiết. */
  stockMo: ({ mat = '', lot = '' } = {}, signal) => {
    const params = new URLSearchParams();
    if (mat) params.set('mat', mat);
    if (lot) params.set('lot', lot);
    return request(`/api/stock/mo?${params.toString()}`, { signal });
  },

  /** Đồng bộ tồn kho vào bảng vị trí kệ: có rồi thì cập nhật, chưa có thì thêm, hết tồn thì xoá. */
  stockSync: () => request('/api/stock/sync', { method: 'POST', body: '{}' }),

  /** Mọi ô kệ đang giữ cùng một lô (mã + số lô), cả F3/F7/F10 — dải chip "cùng lô". */
  lotSlots: ({ mat, lot }) =>
    request(`/api/warehouse/lot-slots?mat=${encodeURIComponent(mat || '')}&lot=${encodeURIComponent(lot || '')}`),

  /** Xếp PO lên ô kệ. `on` = ngày lên kệ thực tế (yyyy-mm-dd), bỏ trống thì máy chủ lấy hôm nay. */
  placeOnShelf: (wh, loc, entries, on) =>
    request(`/api/warehouse/${encodeURIComponent(wh || 'F3')}/place`, {
      method: 'PUT',
      body: JSON.stringify({ loc, entries, on, wh }),
    }).then((res) => { whCache.clear(); return res; }),

  removeFromShelfSlot: (wh, loc, keys) =>
    request(`/api/warehouse/${encodeURIComponent(wh || 'F3')}/remove`, {
      method: 'PUT',
      body: JSON.stringify({ loc, keys, wh }),
    }).then((res) => { whCache.clear(); return res; }),

  /** Bỏ ĐÚNG một lô khỏi ô kệ (khoá thật: mã + lô + kho thực, không dùng entry_key). */
  stockUnplace: ({ mat = '', lot = '', st = '', loc = '' } = {}) =>
    request('/api/stock/unplace', {
      method: 'POST',
      body: JSON.stringify({ mat, lot, st, loc }),
    }).then((res) => { whCache.clear(); return res; }),

  /** Dời một PO sang ô kệ khác trong cùng kho (giữ nguyên số lượng / lô / ghi chú).
   *  `qty` = số lượng chuyển; bỏ trống thì chuyển cả dòng đang nằm trong ô. */
  moveOnShelf: (wh, from, to, key, qty) =>
    request(`/api/warehouse/${encodeURIComponent(wh || 'F3')}/move`, {
      method: 'PUT',
      body: JSON.stringify({ from, to, key, qty, wh }),
    }).then((res) => { whCache.clear(); return res; }),

  /** Mức độ đầy (%) của một ô kệ. */
  setSlotFill: (wh, loc, pct) =>
    request(`/api/warehouse/${encodeURIComponent(wh || 'F3')}/fill`, {
      method: 'PUT',
      body: JSON.stringify({ loc, pct, wh }),
    }).then((res) => { whCache.clear(); return res; }),

  changePassword: (currentPassword, newPassword) =>
    request('/api/me/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  /* Quản lý tài khoản (chỉ admin). */
  adminUsers: (signal) => request('/api/admin/users', { signal }),

  adminCreateUser: (payload) =>
    request('/api/admin/users', { method: 'POST', body: JSON.stringify(payload) }),

  adminUpdateUser: (id, payload) =>
    request(`/api/admin/users/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),

  adminResetPassword: (id, password) =>
    request(`/api/admin/users/${id}/password`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  adminUserConfig: (id, signal) => request(`/api/admin/users/${id}/config`, { signal }),

  /** Gợi ý nhân viên (emp_no/emp_name) để tạo tài khoản. */
  adminEmployees: (q, signal) =>
    request(`/api/admin/employees${toQuery({ q, limit: 12 })}`, { signal }),

  /** Công tắc nguồn dữ liệu PO: 'db' (ERP thật) hoặc 'demo' (dữ liệu mẫu). */
  adminDataMode: (signal) => request('/api/admin/data-mode', { signal }),

  adminSetDataMode: (mode) =>
    request('/api/admin/data-mode', { method: 'PUT', body: JSON.stringify({ mode }) }),

  poList: (params, signal) =>
    request(`/api/po-list${toQuery({
      ...params,
      shelf: params?.shelf ? 1 : undefined,
      short: params?.short ? 1 : undefined,
    })}`, { signal }),

  /* Link tải Excel: mở bằng thẻ <a download> để trình duyệt tự tải, không qua fetch. */
  poExportUrl: (params) => `/api/po-export${toQuery({
    ...params,
    shelf: params?.shelf ? 1 : undefined,
    short: params?.short ? 1 : undefined,
  })}`,

  poDetail: (params, signal) => request(`/api/po-detail${toQuery(params)}`, { signal }),
};
