import { Router } from 'express';

import { clearSessionCache, requireAdmin, requireAuth, requirePasswordChanged, requireWrite } from './auth.mjs';
import { inspectOf, inspectStates } from './inspection.mjs';
import {
  approveIssue, issueDetail, issueSummary, listIssues, markIssueSeen, syncIssueNotices,
} from './issue.mjs';
import { listNotices, markNoticesRead, sendInboundRequest } from './notices.mjs';
import { attachPlacedQty, getPoDetail, getPoList, searchGoodsTypes } from './po-service.mjs';
import { buildFailWorkbook } from './fail-export.mjs';
import { buildKpiWorkbook } from './kpi-export.mjs';
import { buildPoWorkbook } from './po-export.mjs';
import {
  MIN_PASSWORD_LENGTH,
  checkStoredPassword,
  getUserGroups,
  getUserLang,
  getUserRacks,
  hasCustomPassword,
  listStoredRacks,
  sanitizeRacks,
  setPassword,
  setUserGroups,
  setUserLang,
  setUserRacks,
} from './user-store.mjs';
import * as accounts from './users.mjs';
import { config, useBiDatabase, useDatabase } from './config.mjs';
import { sqlData } from './data-mode.mjs';
import { getLocInfo, getQrSheet, getWarehouse, lotSlots, moveEntry, normalizeWarehouse, placeEntries, placementsByKey, placementsOfUser, removeEntries, removeLotFromSlots, removeOwnPlacements, setSlotFill, WAREHOUSES } from './warehouse.mjs';
import { readPlacementLog, placementLogReady, logOfUser } from './placement-log.mjs';
import { mosOf, tempReceiptsOf } from './lot-extra.mjs';
import { getDashboard, getDemoKpi, getDetail } from './dashboard.mjs';
import { warmReceipts, refreshReceipts } from './dashboard-receipts.mjs';
import { warmStock, refreshStock } from './dashboard-stock.mjs';
import { getStockPositions, warmPositions } from './stock-pos.mjs';
import { listDeductTasks, resolveDeductTask } from './deduct.mjs';
import { listStTasks, resolveStTask } from './lot-st.mjs';
import { runStockSync, stockSyncStatus } from './stock-sync.mjs';
import { getFailPanel, getKpiDetail, getKpiSummary } from './kpi.mjs';
import { loadInboundBoard, inboundUnread } from './scm-notice.mjs';
import { markRead as markNoticeRead } from './notice-reads.mjs';
import { lotsOfPo } from './po-lots.mjs';
import { readCache, writeCache } from './cache-disk.mjs';

/**
 * Nhóm mã / dãy kệ: đã nối SQL Server và đã tạo bảng swh.* thì đọc từ DB,
 * chưa sẵn sàng (demo hoặc chưa chạy script) thì dùng file JSON như trước.
 */
const sqlAccounts = async () => sqlData() && (await accounts.usersReady());

const groupsOf = async (user) => ((await sqlAccounts())
  ? accounts.getGroups(user.id)
  : getUserGroups(user.username));

const saveGroupsOf = async (user, list) => ((await sqlAccounts())
  ? accounts.setGroups(user.id, list)
  : setUserGroups(user.username, list));

const racksOf = async (user) => ((await sqlAccounts())
  ? accounts.getRacks(user.id)
  : getUserRacks(user.username));

const saveRacksOf = async (user, list) => ((await sqlAccounts())
  ? accounts.setRacks(user.id, list)
  : setUserRacks(user.username, list));

/**
 * Dãy kệ luôn lưu kèm tên kho ("F3:A1", "F10:C1") để trong database nhìn là biết
 * dãy đó thuộc kho nào. Dữ liệu cũ ghi trần ("A1") vẫn đọc được: hiểu là kho F3.
 */
const DEFAULT_WH = 'F3';
const rackWhOf = (code) => {
  const text = String(code ?? '');
  const cut = text.indexOf(':');
  return cut > 0 ? text.slice(0, cut).toUpperCase() : DEFAULT_WH;
};
const rackCodeOf = (code) => {
  const text = String(code ?? '');
  const cut = text.indexOf(':');
  return cut > 0 ? text.slice(cut + 1) : text;
};
const rackFull = (wh, code) => `${wh}:${code}`;

/**
 * Dãy kệ đã có người khác phụ trách → trả về Map code → tên người giữ.
 * Mỗi dãy kệ chỉ thuộc một tài khoản, người khác không chọn được nữa.
 */
const racksTakenByOthers = async (user, rawWh = DEFAULT_WH) => {
  const wh = normalizeWarehouse(rawWh);
  const byCode = new Map();
  const add = (code, name) => {
    if (rackWhOf(code) !== wh) return;
    byCode.set(rackCodeOf(code), name);
  };
  if (await sqlAccounts()) {
    const rows = await accounts.listRackOwners();
    rows.forEach((row) => {
      if (row.userId !== user.id) add(row.code, row.name || row.username);
    });
    return byCode;
  }
  listStoredRacks().forEach((row) => {
    if (String(row.username).toLowerCase() === String(user.username).toLowerCase()) return;
    row.racks.forEach((code) => add(code, row.username));
  });
  return byCode;
};

export const apiRouter = Router();

apiRouter.use(requireAuth);
/* Tài khoản còn mật khẩu tạm thì chỉ được đổi mật khẩu (đúng một đường dẫn này),
   mọi đường khác trả 428 để giao diện bật hộp thoại đổi mật khẩu. */
apiRouter.use((req, res, next) => {
  if (req.path === '/me/password') {
    next();
    return;
  }
  requirePasswordChanged(req, res, next);
});

apiRouter.get('/goods-types', async (req, res) => {
  const items = await searchGoodsTypes({
    q: req.query.q ?? '',
    limit: req.query.limit ?? 20,
  });
  res.json({ items });
});

/** Nhóm mã NPL mà tài khoản đang đăng nhập đã cấu hình. */
apiRouter.get('/me/groups', async (req, res, next) => {
  try {
    res.json({
      groups: await groupsOf(req.user),
      customPassword: (await sqlAccounts()) ? true : hasCustomPassword(req.user.username),
    });
  } catch (error) {
    next(error);
  }
});

/** Lưu cấu hình nhóm mã cho tài khoản đang đăng nhập. */
apiRouter.put('/me/groups', requireWrite, async (req, res, next) => {
  try {
    const groups = await saveGroupsOf(req.user, req.body?.groups ?? []);
    res.json({ groups });
  } catch (error) {
    next(error);
  }
});

/** Đổi mật khẩu của tài khoản đang đăng nhập. */
apiRouter.post('/me/password', requireWrite, async (req, res, next) => {
  const username = req.user.username;
  const current = String(req.body?.currentPassword ?? '');
  const password = String(req.body?.newPassword ?? '');

  if (password.length < MIN_PASSWORD_LENGTH) {
    res.status(400).json({
      error: { code: 'PASSWORD_TOO_SHORT', message: `Mật khẩu mới cần ít nhất ${MIN_PASSWORD_LENGTH} ký tự` },
    });
    return;
  }

  try {
    if (await sqlAccounts()) {
      await accounts.changePassword(req.user.id, current, password);
      /* Xoá bộ nhớ đệm phiên: nếu không, /me còn trả mustChange = true trong 15 giây
         nữa, giao diện tưởng chưa đổi được và mở lại hộp thoại đặt mật khẩu. */
      clearSessionCache();
      res.json({ ok: true, custom: true });
      return;
    }

    const stored = checkStoredPassword(username, current);
    const currentOk = stored === null
      ? current === config.auth.password
      : stored;
    if (!currentOk) {
      res.status(400).json({
        error: { code: 'WRONG_PASSWORD', message: 'Mật khẩu hiện tại không đúng' },
      });
      return;
    }

    setPassword(username, password);
    res.json({ ok: true, custom: true });
  } catch (error) {
    if (error.status === 400) {
      res.status(400).json({ error: { code: error.code, message: error.message } });
      return;
    }
    next(error);
  }
});

/**
 * Kệ PO của một tài khoản: lấy hàng thật đang nằm trên kệ (wh_placements, cột placed_by)
 * làm gốc, ghép thêm danh sách đã lưu trong file để không mất những lần lên kệ rất cũ.
 */
/**
 * Kệ PO của một tài khoản — lấy thẳng từ bảng swh.wh_placements (placed_by = tài khoản đó).
 * Trước đây danh sách này nằm trong file api/data/user-settings.json nên dễ lệch:
 * xoá hàng trên sơ đồ thì bảng thật hết dòng mà file vẫn còn. Nay bảng thật là nguồn duy nhất.
 */
const shelfOfUser = async (user) => {
  const map = new Map();
  for (const wh of WAREHOUSES) {
    (await placementsOfUser(user.username, wh)).forEach((entry, key) => {
      map.set(key, entry);
    });
  }
  return [...map.values()].sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
};

/** Vị trí kệ của mọi kho (F3 + F10) gộp lại: một PO có thể nằm ở ô của kho này hoặc kho kia. */
const placementsAllByKey = async () => {
  const out = new Map();
  for (const wh of WAREHOUSES) {
    (await placementsByKey(wh)).forEach((list, key) => {
      const current = out.get(key) || [];
      out.set(key, [...current, ...list]);
    });
  }
  return out;
};

/**
 * Lịch sử lên kệ của CHÍNH tài khoản đang đăng nhập — mọi lần xếp / chuyển ô / bỏ kệ.
 * Đọc bảng lịch sử riêng `swh.wh_placement_log` (append-only), không quét bảng ô kệ nên nhanh
 * và không bị job đồng bộ tồn kho ảnh hưởng. Bảng chưa tạo thì trả `ready: false` và danh sách rỗng.
 */
apiRouter.get('/me/placement-log', async (req, res, next) => {
  try {
    const items = await logOfUser(req.user?.username, req.query?.limit);
    res.json({ items, ready: await placementLogReady() });
  } catch (error) {
    next(error);
  }
});

/** Kệ PO của tài khoản đang đăng nhập: khoá + thời điểm + vị trí kệ trong kho (nếu đã lên kệ). */
apiRouter.get('/me/shelf', async (req, res) => {
  const shelf = await shelfOfUser(req.user);
  const locs = await placementsAllByKey();
  res.json({
    items: shelf.map(({ key, at }) => {
      const list = locs.get(key) || [];
      return {
        key,
        at,
        loc: list[0]?.loc ?? null,
        on: list[0]?.on || '',
        slots: list,
      };
    }),
    count: shelf.length,
  });
});

/** Toàn bộ ô kệ đang chứa một dòng PO (một PO có thể nằm nhiều ô). */
apiRouter.get('/warehouse/f3/slots', async (req, res, next) => {
  try {
    const key = String(req.query?.key || '').trim();
    if (!key) {
      res.status(400).json({ error: { code: 'BAD_KEY', message: 'Thiếu khoá PO.' } });
      return;
    }
    const map = await placementsByKey(req.query?.wh);
    res.json({ key, slots: map.get(key) || [] });
  } catch (error) {
    next(error);
  }
});

/**
 * Số lô (made_lot) của một dòng PO — lấy từ phiếu báo nhận hàng bên ERP.
 * Dùng cho khối "Lô hàng" trong chi tiết PO.
 */
apiRouter.get('/po/lots', async (req, res, next) => {
  try {
    const poNo = String(req.query?.po_no || '').trim();
    const matNo = String(req.query?.mat_no || '').trim();
    if (!poNo || !matNo) {
      res.status(400).json({ error: { code: 'BAD_KEY', message: 'Thiếu số PO hoặc mã NPL.' } });
      return;
    }
    const result = await lotsOfPo({ poNo, matNo });
    res.json({ po_no: poNo, mat_no: matNo, ...result });
  } catch (error) {
    next(error);
  }
});

/**
 * Lịch sử lên kệ / dời ô / bỏ khỏi kệ của một dòng PO (mỗi lần thao tác một dòng).
 * Bảng chưa tạo thì trả danh sách rỗng kèm `pending: true` để giao diện biết mà không báo lỗi.
 */
apiRouter.get('/po/placement-log', async (req, res, next) => {
  try {
    const key = String(req.query?.key || '').trim();
    if (!key) {
      res.status(400).json({ error: { code: 'BAD_KEY', message: 'Thiếu khoá PO.' } });
      return;
    }
    const items = await readPlacementLog(key, req.query?.limit);
    /* `ready = false`: bảng lịch sử chưa được tạo — giao diện ẩn khối này thay vì
       báo sai là "chưa có lần lên kệ nào". */
    res.json({ key, items, ready: await placementLogReady() });
  } catch (error) {
    next(error);
  }
});

/** Bỏ PO khỏi kệ của tôi. Kệ lấy từ bảng thật nên ở đây xoá đúng các dòng mình đã xếp. */
apiRouter.put('/me/shelf', requireWrite, async (req, res, next) => {
  try {
    const removeKeys = (Array.isArray(req.body?.remove) ? req.body.remove : [])
      .map((key) => String(key ?? '').trim())
      .filter(Boolean);
    if (removeKeys.length) await removeOwnPlacements(req.user.username, removeKeys);
    const shelf = await shelfOfUser(req.user);
    res.json({
      items: shelf.map(({ key, at }) => ({ key, at })),
      count: shelf.length,
      added: 0,
      removed: removeKeys.length,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Thông báo trong tài khoản: yêu cầu nhập kho chính thức do người khác gửi.
 * Lưu ở bảng swh.user_events (không tạo bảng mới), xem api/src/notices.mjs.
 */
apiRouter.get('/me/notices', async (req, res, next) => {
  try {
    res.json(await listNotices(req.user.username, req.query?.limit));
  } catch (error) {
    next(error);
  }
});

/** Bấm mở một thông báo → đánh dấu đã đọc. */
apiRouter.post('/me/notices/read', async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    res.json(await markNoticesRead(req.user.username, ids));
  } catch (error) {
    next(error);
  }
});

/**
 * Một câu hỏi cho mọi số báo đỏ trên chuông (mỗi 30 giây / khi mở lại tab).
 * Toàn bộ "đã xem" lưu theo TÀI KHOẢN trên server → mọi máy, mọi trình duyệt
 * của cùng tài khoản hiện cùng một số.
 */
apiRouter.get('/notices/summary', async (req, res, next) => {
  try {
    const [inbound, requests, issues] = await Promise.all([
      inboundUnread(req.user?.id ?? null),
      listNotices(req.user.username, 1),
      issueSummary(),
    ]);
    res.json({
      inbound: { total: inbound.total, unread: inbound.unread.length, keys: inbound.unread.slice(0, 50) },
      requests: { unread: requests.unread },
      issues: { pending: issues.pending, new: issues.new },
      at: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
});

/** Đánh dấu đã xem một loại thông báo (body: {kind, keys}). */
apiRouter.post('/notices/read', async (req, res, next) => {
  try {
    const kind = String(req.body?.kind ?? '');
    const keys = Array.isArray(req.body?.keys) ? req.body.keys : [];
    const marked = await markNoticeRead(req.user?.id ?? null, kind, keys);
    res.json({ marked });
  } catch (error) {
    next(error);
  }
});

/** Danh sách tài khoản đang hoạt động để chọn người nhận (văn thư). */
apiRouter.get('/me/recipients', async (req, res, next) => {
  try {
    if (!(await sqlAccounts())) {
      res.json({ items: [] });
      return;
    }
    const users = await accounts.listUsers();
    const items = users
      .filter((row) => row.status === 'active' && row.username !== req.user.username)
      .map((row) => ({
        username: row.username,
        displayName: row.displayName ?? null,
        role: row.role,
      }));
    res.json({ items });
  } catch (error) {
    next(error);
  }
});

/**
 * Phiếu phát liệu (PMC tạo bên ERP): danh sách + chi tiết + duyệt.
 * Nguồn: dbo.scm_out1 / dbo.scm_out2 (chỉ đọc), trạng thái duyệt ở swh.issue_notice.
 */
apiRouter.get('/issues', async (req, res, next) => {
  try {
    await syncIssueNotices();
    const [data, summary] = await Promise.all([
      listIssues({
        q: req.query?.q,
        status: req.query?.status,
        page: req.query?.page,
        pageSize: req.query?.pageSize,
      }),
      issueSummary(),
    ]);
    res.json({ ...data, summary });
  } catch (error) {
    next(error);
  }
});

/* Số lượng phiếu theo trạng thái: dùng cho badge trên tab, không quét lại ERP. */
apiRouter.get('/issues/summary', async (req, res, next) => {
  try {
    res.json(await issueSummary());
  } catch (error) {
    next(error);
  }
});

apiRouter.get('/issues/:sheetNo', async (req, res, next) => {
  try {
    const detail = await issueDetail(req.params.sheetNo);
    if (!detail) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Không tìm thấy phiếu phát liệu.' } });
      return;
    }
    res.json(detail);
  } catch (error) {
    next(error);
  }
});

apiRouter.post('/issues/:sheetNo/seen', async (req, res, next) => {
  try {
    res.json({ ok: true, changed: await markIssueSeen(req.params.sheetNo) });
  } catch (error) {
    next(error);
  }
});

apiRouter.post('/issues/:sheetNo/approve', requireWrite, async (req, res, next) => {
  try {
    const result = await approveIssue({
      sheetNo: req.params.sheetNo,
      username: req.user.username,
      note: req.body?.note,
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    if (error.status === 400 || error.status === 404 || error.status === 409) {
      res.status(error.status).json({ error: { code: 'ISSUE_APPROVE', message: error.message } });
      return;
    }
    next(error);
  }
});

/**
 * Gửi "Yêu cầu nhập kho chính thức" cho văn thư.
 * Chỉ những dòng PO đã hoàn thành kiểm (đơn tạm nhập T8) mới được gửi.
 */
apiRouter.post('/requests/inbound', requireWrite, async (req, res, next) => {
  try {
    const rows = (Array.isArray(req.body?.items) ? req.body.items : [])
      .map((item) => ({
        po_no: String(item?.po_no ?? '').trim(),
        po_id: String(item?.po_id ?? '').trim(),
        mat_no: String(item?.mat_no ?? '').trim(),
        mat_name: String(item?.mat_name ?? '').trim(),
        qty: item?.qty === null || item?.qty === undefined ? null : Number(item.qty),
        unit: String(item?.unit ?? '').trim(),
        loc: String(item?.loc ?? '').trim(),
      }))
      .filter((item) => item.po_no && item.mat_no);
    if (!rows.length) {
      res.status(400).json({ error: { code: 'NO_ITEM', message: 'Chưa chọn dòng PO nào.' } });
      return;
    }

    const states = await inspectStates(rows);
    if (!states) {
      res.status(503).json({
        error: { code: 'INSPECT_UNAVAILABLE', message: 'Chưa đọc được trạng thái kiểm từ ERP, thử lại sau.' },
      });
      return;
    }
    const notDone = rows.filter((row) => inspectOf(states, row).state !== 'done');
    if (notDone.length) {
      res.status(409).json({
        error: {
          code: 'NOT_INSPECTED',
          message: 'Còn dòng PO chưa hoàn thành kiểm, chưa gửi được yêu cầu nhập kho chính thức.',
          rows: notDone.map((row) => `${row.po_no} · ${row.mat_no}`),
        },
      });
      return;
    }

    const result = await sendInboundRequest({
      from: req.user.username,
      to: (Array.isArray(req.body?.to) ? req.body.to : []).map((name) => String(name ?? '').trim()),
      items: rows,
      note: String(req.body?.note ?? '').trim(),
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    if (error.status === 400) {
      res.status(400).json({ error: { code: error.code ?? 'BAD_REQUEST', message: error.message } });
      return;
    }
    next(error);
  }
});

/** Dãy kệ tài khoản tự khai báo là mình quản lý (dùng để gợi ý ô trống). */
apiRouter.get('/me/racks', async (req, res, next) => {
  try {
    const wh = normalizeWarehouse(req.query?.wh);
    const all = await racksOf(req.user);
    const racks = all.filter((code) => rackWhOf(code) === wh).map(rackCodeOf);
    const takenMap = await racksTakenByOthers(req.user, wh);
    res.json({
      warehouse: wh,
      racks,
      taken: [...takenMap].map(([code, by]) => ({ code, by })),
    });
  } catch (error) {
    next(error);
  }
});

/** Lưu danh sách dãy kệ mình quản lý. Dãy kệ đã có người khác giữ thì từ chối. */
apiRouter.put('/me/racks', requireWrite, async (req, res, next) => {
  try {
    const wh = normalizeWarehouse(req.body?.wh ?? req.query?.wh);
    const wanted = sanitizeRacks(req.body?.racks ?? []);
    const taken = await racksTakenByOthers(req.user, wh);
    const clash = wanted.filter((code) => taken.has(code));

    if (clash.length) {
      const detail = clash.map((code) => `${code} (${taken.get(code)})`).join(', ');
      throw accounts.httpError(
        409,
        'RACK_TAKEN',
        `Dãy kệ đã có người khác phụ trách: ${detail}. Nhờ người đó bỏ chọn trước khi bạn chọn.`,
      );
    }

    // Giữ nguyên dãy của kho khác, chỉ thay phần của kho đang sửa.
    const existing = await racksOf(req.user);
    const kept = existing.filter((code) => rackWhOf(code) !== wh);
    const racks = await saveRacksOf(req.user, [...kept, ...wanted.map((code) => rackFull(wh, code))]);
    res.json({
      warehouse: wh,
      racks: racks.filter((code) => rackWhOf(code) === wh).map(rackCodeOf),
    });
  } catch (error) {
    if (error?.number === 2601 || error?.number === 2627) {
      next(accounts.httpError(409, 'RACK_TAKEN', 'Dãy kệ vừa được người khác chọn. Vui lòng tải lại và thử lại.'));
      return;
    }
    next(error);
  }
});

/**
 * Ngôn ngữ chính: lưu trong cột swh.users.lang — đi theo tài khoản, không phụ thuộc
 * trình duyệt (xoá dữ liệu trình duyệt hay đổi máy vẫn giữ nguyên).
 * Chưa có bảng/cột thì dùng file JSON như trước; giá trị cũ trong file được chuyển
 * sang bảng ngay lần đọc đầu tiên để người dùng không phải chọn lại.
 */
const langOf = async (user) => {
  if (!user?.id) return getUserLang(user?.username) || '';
  if (await sqlAccounts()) {
    try {
      const stored = await accounts.getLang(user.id);
      if (stored) return stored;
      const legacy = getUserLang(user.username);
      if (legacy) await accounts.setLang(user.id, legacy);
      return legacy || '';
    } catch {
      /* cột chưa có (chưa chạy 21-user-lang.sql) */
    }
  }
  return getUserLang(user.username) || '';
};

const saveLangOf = async (user, code) => {
  if (user?.id && (await sqlAccounts())) {
    try {
      return await accounts.setLang(user.id, code);
    } catch {
      /* cột chưa có — ghi tạm vào file JSON */
    }
  }
  return setUserLang(user.username, code);
};

/** Ngôn ngữ chính của tài khoản: '' = chưa đặt (giao diện mặc định tiếng Trung). */
apiRouter.get('/me/lang', async (req, res, next) => {
  try {
    res.json({ lang: await langOf(req.user) });
  } catch (error) {
    next(error);
  }
});

/** Đặt ngôn ngữ chính — lần đăng nhập sau (và máy khác) dùng đúng ngôn ngữ này. */
apiRouter.put('/me/lang', requireWrite, async (req, res, next) => {
  const code = String(req.body?.lang ?? '').toLowerCase();
  if (!['vi', 'en', 'zh'].includes(code)) {
    res.status(400).json({ error: { code: 'BAD_LANG', message: 'Ngôn ngữ không hợp lệ' } });
    return;
  }
  try {
    res.json({ lang: await saveLangOf(req.user, code) });
  } catch (error) {
    next(error);
  }
});

/** Mọi ô kệ đang giữ cùng một lô (mã + số lô), cả F3/F7/F10 — cho dải chip "cùng lô". */
apiRouter.get('/warehouse/lot-slots', async (req, res, next) => {
  try {
    res.json(await lotSlots({ matNo: req.query.mat, lot: req.query.lot }));
  } catch (err) {
    next(err);
  }
});

/** Một kho: sơ đồ kệ + hàng đang nằm trên từng ô. `/warehouse/f3` hoặc `/warehouse/f10`. */
apiRouter.get('/warehouse/:wh', async (req, res, next) => {
  try {
    const wh = normalizeWarehouse(req.params.wh);
    const data = await getWarehouse(wh);
    res.json({ ...data, canEdit: true });
  } catch (err) {
    next(err);
  }
});

/**
 * Nhãn QR của mọi ô kệ — dữ liệu cho trang "Mã QR ô kệ" của quản trị (in tem dán lên kệ).
 * Chỉ quản trị được lấy: đây là danh sách vị trí kho, không cần cho tài khoản khách.
 */
apiRouter.get('/qr/labels', requireAdmin, (req, res, next) => {
  try {
    res.json({ warehouses: WAREHOUSES.map((code) => getQrSheet(code)) });
  } catch (error) {
    next(error);
  }
});

/**
 * Tra một ô kệ từ mã quét được ở nút "Quét mã" (danh sách PO).
 * Mã có thể là `SWH:GIF3-A1-1-1`, đúng mã ô, hoặc một đường dẫn có chứa mã ô —
 * giao diện tự cắt lấy phần mã, máy chủ chỉ cần nhận đúng mã.
 */
apiRouter.get('/shelf/loc', async (req, res, next) => {
  try {
    const info = await getLocInfo(req.query.loc);
    res.json(info);
  } catch (error) {
    if (error?.code === 'BAD_CODE' || error?.code === 'BAD_LOCATION') {
      res.status(400).json({ error: { code: error.code, message: error.message } });
      return;
    }
    next(error);
  }
});

/* Nút "Tải lại" trên dashboard: xoá số đã nhớ rồi nạp lại từ ERP/BI ngay, thay vì đợi
   hết hạn 10 phút. Không có bước này thì sau khi sửa SQL, người dùng bấm Tải lại vẫn thấy
   số cũ và tưởng là chưa ăn.

   Đây là việc nặng (quét lại ERP + BI, khoảng 10 giây) nên phải:
   - dùng POST chứ không phải GET (GET bị trình duyệt / site lạ kích hoạt, bị crawl);
   - chặn tài khoản khách (requireWrite);
   - mỗi lần cách nhau ít nhất 1 phút, tránh bấm liên tục làm nghẽn máy chủ SQL. */
const REFRESH_MIN_GAP_MS = 60 * 1000;
let lastRefreshAt = 0;

apiRouter.post('/dashboard/refresh', requireWrite, async (req, res, next) => {
  const now = Date.now();
  if (now - lastRefreshAt < REFRESH_MIN_GAP_MS) {
    res.status(429).json({
      error: { code: 'REFRESH_TOO_SOON', message: 'Vừa tải lại xong, vui lòng đợi 1 phút' },
    });
    return;
  }
  lastRefreshAt = now;
  try {
    if (!sqlData()) {
      res.json({ ok: true, demo: true });
      return;
    }
    const settle = (promise) => promise.then(() => true).catch(() => false);
    const [receipts, stock] = await Promise.all([
      settle(refreshReceipts()),
      settle(refreshStock()),
    ]);
    refreshKpi();
    res.json({ ok: receipts && stock, receipts, stock });
  } catch (err) {
    next(err);
  }
});

/** Dashboard quản lý kho: 6 thẻ số liệu + 3 biểu đồ.
    "PO nhận theo tháng" và "Chi tiết nhập hàng" lấy thẳng từ ERP, phần còn lại từ file Excel. */
apiRouter.get('/dashboard', async (req, res, next) => {
  try {
    res.json(await getDashboard());
  } catch (err) {
    next(err);
  }
});

/** Một trang của bảng chi tiết nhập hàng / tồn kho (có tìm kiếm). */
apiRouter.get('/dashboard/detail', async (req, res, next) => {
  const type = req.query.type === 'stock' ? 'stock' : 'receipts';
  try {
    res.json(await getDetail(type, {
      q: req.query.q ?? '',
      page: req.query.page,
      pageSize: req.query.pageSize,
      month: req.query.month ?? '',
      matType: req.query.matType ?? '',
      matGroup: req.query.matGroup ?? '',
      wh: req.query.wh ?? '',
    }));
  } catch (err) {
    next(err);
  }
});

/** Bốn con số KPI của dashboard, tính từ dữ liệu mua hàng thật trong ERP. */
/* Câu tính KPI phải quét toàn bộ lịch sử mua hàng (~1,4 giây/lần).
   Giữ kết quả trong bộ nhớ và tính lại ngầm: khách mở dashboard luôn nhận số có sẵn ngay,
   số liệu cũ nhất chỉ 30 giây. */
let kpiCache = { at: 0, data: null, running: false };
/* Máy chủ chạy lại: lấy 4 con số đã tính lần trước ra dùng ngay, khỏi chờ câu KPI nặng. */
{
  const saved = readCache('kpi');
  if (saved?.payload) kpiCache = { at: saved.at, data: saved.payload, running: false };
}
const refreshKpi = () => {
  if (kpiCache.running) return;
  kpiCache = { ...kpiCache, running: true };
  getKpiSummary()
    .then((data) => {
      kpiCache = { at: Date.now(), data, running: false };
      writeCache('kpi', data);
    })
    .catch(() => {
      kpiCache = { ...kpiCache, running: false };
    });
};

apiRouter.get('/dashboard/kpi', async (req, res, next) => {
  /* Chế độ dữ liệu mẫu: dùng 4 con số có sẵn trong file Excel, không đụng ERP. */
  if (!sqlData()) {
    res.json(getDemoKpi());
    return;
  }
  try {
    if (!kpiCache.data) {
      kpiCache = { at: Date.now(), data: await getKpiSummary(), running: false };
    } else if (Date.now() - kpiCache.at > 30000) {
      refreshKpi();
    }
    res.json(kpiCache.data);
  } catch (err) {
    /* Lỗi một lượt không xoá số đang có: vẫn hiện số cũ, lượt sau tính lại. */
    kpiCache = { ...kpiCache, running: false };
    if (!kpiCache.data) kpiCache = { at: 0, data: null, running: false };
    next(err);
  }
});

/* Hâm nóng sẵn 4 con số KPI ngay sau khi máy chủ chạy: lần mở dashboard đầu tiên
   cũng không phải chờ câu truy vấn nặng. Lỗi thì bỏ qua, lần mở sau sẽ tính lại. */
setTimeout(() => { if (sqlData()) refreshKpi(); }, 4000);

/* Nạp trước bảng "Chi tiết nhập hàng" (6 tháng, ~18 nghìn dòng) để lần mở dashboard
   đầu tiên có số ngay, không phải chờ ERP. */
setTimeout(() => { if (sqlData()) warmReceipts(); }, 6000);

/* Nạp trước "Chi tiết tồn kho" + "Giá trị tồn kho theo năm" từ máy chủ BI — chạy sau
   cùng cho khỏi tranh đường truy vấn nặng của hai việc trên lúc máy chủ vừa bật. */
setTimeout(() => { if (useBiDatabase) warmStock(); }, 8000);

/* Nạp trước bảng "Cập nhật vị trí tồn kho" (5 kho như SP prod_update_stock_wh_app + số phiếu
   PO/phiếu nhập, ~6,5 nghìn lô, cần ~15 giây vì phải hỏi ERP chứng từ của từng mã hàng). */
setTimeout(() => { if (useBiDatabase) warmPositions(); }, 9000);

/**
 * "Luồng nhập kho" — phiếu đang chờ kiểm (IQC) và đã kiểm chờ nhập (Kho) ở kho 102.
 * Không nhớ đệm lâu: nhìn là thấy tình hình hiện tại, mỗi lần mở hộp gọi lại ERP
 * (2 câu truy vấn nhẹ, có TOP nên không quét cả bảng).
 */
apiRouter.get('/inbound-board', async (req, res, next) => {
  try {
    /* Truyền tài khoản để server trả thêm phiếu mới mà CHÍNH tài khoản này chưa xem. */
    res.json(await loadInboundBoard({ userId: req.user?.id ?? null }));
  } catch (err) {
    next(err);
  }
});

/**
 * Số đơn tạm nhập T8 của một lô NPL — dùng cho hộp chi tiết lô hàng.
 * `GET /api/stock/temp-receipt?mat=…&lot=…`
 */
apiRouter.get('/stock/temp-receipt', requireAuth, async (req, res, next) => {
  try {
    if (!useDatabase || !sqlData()) {
      res.json({ nos: [] });
      return;
    }
    res.json({ nos: await tempReceiptsOf(req.query.mat, req.query.lot) });
  } catch (err) {
    next(err);
  }
});

/**
 * Lệnh sản xuất (MO) của một lô TP/BTP — số lệnh + id, đọc từ phiếu nhập kho thành phẩm.
 * `GET /api/stock/mo?mat=…&lot=…`
 */
apiRouter.get('/stock/mo', requireAuth, async (req, res, next) => {
  try {
    if (!useDatabase || !sqlData()) {
      res.json({ mos: [] });
      return;
    }
    res.json({ mos: await mosOf(req.query.mat, req.query.lot) });
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/stock/placements', async (req, res, next) => {
  try {
    const out = {};
    for (const code of WAREHOUSES) {
      const map = await placementsByKey(code);
      map.forEach((list, key) => {
        const cells = list
          .filter((item) => item.loc)
          .map((item) => ({ loc: item.loc, qty: Number(item.qty) || 0 }));
        if (!cells.length) return;
        out[key] = (out[key] ?? []).concat(cells);
      });
    }
    res.json({ placements: out });
  } catch (err) {
    next(err);
  }
});

/**
 * Đồng bộ vị trí kệ theo tồn kho — chạy đúng logic SP prod_update_stock_wh_app
 * cho 5 kho 101/102/122/154/306: lô mới thì ghi vào, lô đã có thì cập nhật
 * số lượng + tiền (chia lại theo tỷ lệ các ô), lô hết tồn thì xoá.
 * Máy chủ cũng tự chạy vòng này mỗi STOCK_SYNC_MINUTES phút; đây là chỗ bấm tay.
 */
apiRouter.get('/stock/sync', requireAuth, (_req, res) => {
  res.json(stockSyncStatus());
});

apiRouter.post('/stock/sync', requireWrite, async (req, res, next) => {
  try {
    res.json(await runStockSync('bấm tay', { force: true }));
  } catch (err) {
    next(err);
  }
});

/** Việc chờ chọn ô kệ để trừ tồn (lô nằm nhiều ô, tồn giảm) — hộp thông báo của màn cập nhật tồn. */
apiRouter.get('/stock/deduct-tasks', async (req, res, next) => {
  try {
    res.json(await listDeductTasks());
  } catch (error) {
    next(error);
  }
});

/** Chốt việc: trừ đúng các ô đã chọn rồi đóng thông báo. */
apiRouter.post('/stock/deduct-tasks/:id/resolve', requireWrite, async (req, res, next) => {
  try {
    res.json(await resolveDeductTask({
      id: req.params.id,
      picks: req.body?.picks ?? [],
      by: req.user.username,
    }));
  } catch (error) {
    next(error);
  }
});

/** Lô đã lên kệ mà chưa ghi kho (nhập chính thức tách 101/122 sau khi hàng đã lên kệ). */
apiRouter.get('/stock/st-tasks', async (req, res, next) => {
  try {
    res.json(await listStTasks());
  } catch (error) {
    next(error);
  }
});

/** Chốt việc: ghi kho cho từng ô theo số thủ kho khai (ô có thể chứa nhiều kho). */
apiRouter.post('/stock/st-tasks/resolve', requireWrite, async (req, res, next) => {
  try {
    res.json(await resolveStTask({
      mat: req.body?.mat ?? '',
      lot: req.body?.lot ?? '',
      picks: req.body?.picks ?? [],
      by: req.user.username,
    }));
  } catch (error) {
    next(error);
  }
});

/** Bảng "Cập nhật vị trí tồn kho": tồn theo lô + số phiếu (PO ưu tiên) + lý do nhập + ngày nhập kho. */
apiRouter.get('/stock/positions', async (req, res, next) => {
  if (!useBiDatabase) {
    res.json({ source: 'demo', total: 0, page: 1, pages: 1, pageSize: 50, totals: { lots: 0, qty: 0, usd: 0 }, rows: [] });
    return;
  }
  try {
    /* Nhóm mã hàng đã đăng ký của tài khoản: chỉ lấy lô trong các nhóm đó. */
    const groups = await groupsOf(req.user);
    const result = await getStockPositions({
      q: req.query.q ?? '',
      page: req.query.page,
      pageSize: req.query.pageSize,
      tab: req.query.tab ?? '',
      frames: req.query.frames ?? '',
      whs: req.query.whs ?? '',
      groups,
    });
    res.json({ ...result, groups });
  } catch (err) {
    next(err);
  }
});

/** Bảng chi tiết mở ra khi bấm một thẻ KPI (tồn kho / giao sớm / tồn > 1 tháng / sắp về). */
apiRouter.get('/dashboard/kpi/detail', async (req, res, next) => {
  /* Chế độ dữ liệu mẫu: không có bảng chi tiết (bảng này tính từ ERP thật). */
  if (!sqlData()) {
    res.json({ demo: true, kind: req.query.kind ?? 'stock', total: 0, pages: 1, page: 1, totalAmount: 0, rows: [] });
    return;
  }
  try {
    res.json(await getKpiDetail({
      kind: req.query.kind ?? 'stock',
      q: req.query.q ?? '',
      page: req.query.page,
      pageSize: req.query.pageSize,
      group: req.query.group ?? '',
      bucket: req.query.bucket ?? '',
      mat: req.query.mat ?? '',
      year: req.query.year ?? '',
    }));
  } catch (err) {
    next(err);
  }
});

/*
 * Xuất Excel bảng chi tiết "tổng giá trị tồn kho" / "giá trị lô hàng giao sớm"
 * đúng bộ lọc đang xem (mã M, mức, năm, ô tìm kiếm).
 */
/* Xuất Excel là tải cả bảng dữ liệu ra ngoài nên chặn tài khoản khách (requireWrite):
   khách chỉ được xem trên màn hình, không được kéo file về máy. */
apiRouter.get('/dashboard/kpi/export', requireWrite, async (req, res, next) => {
  if (!sqlData()) {
    res.status(503).json({ error: { code: 'DB_OFF', message: 'Chưa cấu hình dữ liệu ERP.' } });
    return;
  }
  try {
    const { buffer, fileName } = await buildKpiWorkbook({
      kind: req.query.kind ?? 'stock',
      q: req.query.q ?? '',
      group: req.query.group ?? '',
      bucket: req.query.bucket ?? '',
      mat: req.query.mat ?? '',
      year: req.query.year ?? '',
      lang: req.query.lang ?? 'vi',
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Content-Length', buffer.length);
    res.end(buffer);
  } catch (err) {
    next(err);
  }
});

/** Bảng + biểu đồ của thẻ "Số lô hàng lỗi chưa xử lý" (kho 154). */
apiRouter.get('/dashboard/kpi/fail', async (req, res, next) => {
  if (!sqlData()) {
    res.json({ demo: true, total: 0, amount: 0, noSolution: 0, plan: [], age: [], rows: [] });
    return;
  }
  try {
    res.json(await getFailPanel());
  } catch (err) {
    next(err);
  }
});

/*
 * Xuất Excel bảng chi tiết lô lỗi đúng bộ lọc đang xem (nhóm giải pháp / nhóm tuổi / từ khoá).
 * Bộ lọc do giao diện gửi lên nên file tải về khớp đúng những dòng đang thấy.
 */
apiRouter.get('/dashboard/kpi/fail/export', requireWrite, async (req, res, next) => {
  if (!sqlData()) {
    res.status(503).json({ error: { code: 'DB_OFF', message: 'Chưa cấu hình dữ liệu ERP.' } });
    return;
  }
  try {
    const { buffer, fileName } = await buildFailWorkbook({
      plan: req.query.plan ?? '',
      age: req.query.age ?? '',
      q: req.query.q ?? '',
      from: req.query.from ?? '',
      to: req.query.to ?? '',
      lang: req.query.lang ?? 'vi',
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Content-Length', buffer.length);
    res.end(buffer);
  } catch (err) {
    next(err);
  }
});

/** Xếp một nhóm PO lên một ô kệ của kho đang chọn (một lần cho cả nhóm). */apiRouter.put('/warehouse/:wh/place', requireWrite, async (req, res) => {
  const wh = normalizeWarehouse(req.params.wh ?? req.body?.wh);
  try {
    const result = await placeEntries(wh, req.body?.loc, req.body?.entries, req.user.username, req.body?.on);
    // Kệ PO của tài khoản nay suy ra từ chính bảng wh_placements (placed_by = mình),
    // nên không phải ghi thêm file JSON như trước nữa.
    const warehouse = await getWarehouse(wh);
    res.json({ ...result, warehouse: warehouse.stats, wh });
  } catch (error) {
    if (error?.code === 'ONE_SLOT_ONLY') {
      res.status(409).json({ error: { code: error.code, message: error.message } });
      return;
    }
    if (error?.code === 'BAD_LOCATION' || error?.code === 'EMPTY' || error?.code === 'BAD_DATE' || error?.code === 'SLOT_FULL') {
      res.status(400).json({ error: { code: error.code, message: error.message } });
      return;
    }
    throw error;
  }
});

/** Bỏ hàng khỏi ô kệ. */
apiRouter.put('/warehouse/:wh/remove', requireWrite, async (req, res, next) => {
  try {
    const wh = normalizeWarehouse(req.params.wh ?? req.body?.wh);
    const result = await removeEntries(wh, req.body?.loc, req.body?.keys, req.user?.username);
    const warehouse = await getWarehouse(wh);
    res.json({ ...result, warehouse: warehouse.stats, wh });
  } catch (err) {
    next(err);
  }
});

/**
 * Bỏ MỘT lô khỏi ô kệ theo khoá thật (mã hàng + số lô + kho thực + ô kệ).
 * Upload file và hoàn tác dùng đường này: `removeEntries` xoá theo entry_key
 * (không có số lô) nên một phiếu 2 lô là xoá oan lô còn lại.
 */
apiRouter.post('/stock/unplace', requireWrite, async (req, res) => {
  const removed = await removeLotFromSlots({
    matNo: req.body?.mat,
    lot: req.body?.lot,
    stNo: req.body?.st,
    loc: req.body?.loc,
    username: req.user?.username,
  });
  res.json({ removed });
});

/** Dời một PO sang ô kệ khác (chỉ đổi ô, giữ nguyên số lượng / lô / ghi chú). */
apiRouter.put('/warehouse/:wh/move', requireWrite, async (req, res) => {
  const wh = normalizeWarehouse(req.params.wh ?? req.body?.wh);
  try {
    const result = await moveEntry(wh, req.body?.from, req.body?.to, req.body?.key, req.body?.qty, req.user?.username);
    const warehouse = await getWarehouse(wh);
    res.json({ ...result, warehouse: warehouse.stats, wh });
  } catch (error) {
    if (error?.code === 'BAD_LOCATION' || error?.code === 'BAD_TARGET'
      || error?.code === 'EMPTY' || error?.code === 'SLOT_FULL') {
      res.status(400).json({ error: { code: error.code, message: error.message } });
      return;
    }
    if (error?.code === 'NOT_FOUND') {
      res.status(404).json({ error: { code: error.code, message: error.message } });
      return;
    }
    throw error;
  }
});

/** Mức độ đầy (%) của một ô kệ — người quản lý tự ước lượng. */
apiRouter.put('/warehouse/:wh/fill', requireWrite, async (req, res) => {
  try {
    const wh = normalizeWarehouse(req.params.wh ?? req.body?.wh);
    const result = await setSlotFill(wh, req.body?.loc, req.body?.pct, req.user.username);
    res.json({ ...result, wh });
  } catch (error) {
    if (error?.code === 'BAD_LOCATION' || error?.code === 'BAD_PCT') {
      res.status(400).json({ error: { code: error.code, message: error.message } });
      return;
    }
    throw error;
  }
});

/** Danh sách PO. */
apiRouter.get('/po-list', async (req, res, next) => {
  const onShelf = req.query.shelf === '1';
  try {
    const result = await getPoList({
      userGroups: await groupsOf(req.user),
      q: req.query.q ?? '',
      type: req.query.type ?? '',
      ncc: req.query.ncc ?? '',
      page: req.query.page,
      pageSize: req.query.pageSize,
      sortBy: req.query.sortBy,
      sortDir: req.query.sortDir,
      shelf: onShelf,
      userShelf: onShelf ? await shelfOfUser(req.user) : [],
      // Danh sách thường: bỏ các PO đã lên kệ VÀ đã về đủ; PO còn nợ hàng vẫn hiện
      // kèm nhãn ô kệ để biết hàng đã nằm trên kệ rồi.
      placedKeys: onShelf ? null : await placementsAllByKey(),
      // Nút "PO chưa về đủ": chỉ giữ dòng có số tạm nhập < số lượng đặt.
      // "Đã lên kệ" và "chưa về đủ" là hai chế độ xem riêng, gửi kèm cả hai thì bỏ điều kiện thứ hai
      // (nếu ghép lại danh sách gần như luôn rỗng).
      shortage: !onShelf && req.query.short === '1',
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

/* Xuất Excel đúng bộ lọc đang xem (q / type / nhóm mã của tài khoản / kệ PO).
   Tài khoản khách không được tải file (requireWrite). */
apiRouter.get('/po-export', requireWrite, async (req, res, next) => {
  const onShelf = req.query.shelf === '1';
  try {
    const { buffer, fileName } = await buildPoWorkbook({
      userGroups: await groupsOf(req.user),
      q: req.query.q ?? '',
      type: req.query.type ?? '',
      ncc: req.query.ncc ?? '',
      lang: req.query.lang ?? 'vi',
      shelf: onShelf,
      userShelf: onShelf ? await shelfOfUser(req.user) : [],
      shortage: req.query.short === '1',
      placedKeys: onShelf ? null : await placementsAllByKey(),
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Content-Length', buffer.length);
    res.end(buffer);
  } catch (error) {
    next(error);
  }
});

apiRouter.get('/po-detail', async (req, res) => {
  const row = await getPoDetail({
    poNo: String(req.query.poNo ?? '').trim(),
    matNo: String(req.query.matNo ?? '').trim(),
    poId: req.query.poId,
  });
  if (!row) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Không tìm thấy PO' } });
    return;
  }
  res.json({ row: attachPlacedQty(row, await placementsAllByKey()) });
});
