import { Router } from 'express';

import { clearSessionCache, requireAdmin, requireAuth, requirePasswordChanged } from './auth.mjs';
import { useDatabase } from './config.mjs';
import { currentDataMode, dbConfigured, setDataMode } from './data-mode.mjs';
import { isPermissionError, searchEmployees } from './employees.mjs';
import { clearListCache } from './po-service.mjs';
import { listUsers, createUser, updateUser, resetPassword, findById, usersReady, getGroups, getRacks } from './users.mjs';

/** Quản lý tài khoản — chỉ dành cho vai trò admin. */
export const adminRouter = Router();

adminRouter.use(requireAuth);
adminRouter.use(requireAdmin);
/* Quản trị còn dùng mật khẩu tạm thì chưa được vào khu quản trị. */
adminRouter.use(requirePasswordChanged);

/** Nguồn dữ liệu PO hiện tại: 'db' = ERP thật, 'demo' = dữ liệu mẫu. */
adminRouter.get('/data-mode', (_req, res) => {
  res.json({ mode: currentDataMode(), dbConfigured: dbConfigured() });
});

/** Đổi nguồn dữ liệu PO ngay trong lúc chạy (không cần khởi động lại). */
adminRouter.put('/data-mode', (req, res, next) => {
  try {
    const mode = setDataMode(String(req.body?.mode ?? '').trim());
    clearListCache();
    res.json({ mode, dbConfigured: dbConfigured() });
  } catch (error) {
    if (error.code === 'BAD_MODE' || error.code === 'DB_NOT_CONFIGURED') {
      res.status(400).json({ error: { code: error.code, message: error.message } });
      return;
    }
    next(error);
  }
});

/** Bảng swh.users đã sẵn sàng chưa. */
const dbReady = async () => useDatabase && (await usersReady());

const unsupported = (res) => {
  res.status(400).json({
    error: {
      code: 'DEMO_MODE',
      message: 'Chưa có bảng tài khoản trong SQL Server — hãy chạy api/sql/setup/11-users-tables.sql trước',
    },
  });
};

adminRouter.get('/users', async (req, res, next) => {
  if (!(await dbReady())) {
    res.json({
      users: [{
        id: null,
        username: req.user.username,
        displayName: null,
        role: req.user.role,
        status: 'active',
        mustChange: false,
        lastLoginAt: null,
        groupCount: 0,
        rackCount: 0,
      }],
      mode: 'demo',
    });
    return;
  }
  try {
    /* Không trả token_version ra giao diện: đây là chi tiết nội bộ dùng để huỷ phiên,
       người dùng không cần biết và cũng không nên lộ. */
    const users = (await listUsers()).map((user) => ({ ...user, tokenVersion: undefined }));
    res.json({ users, mode: 'sql' });
  } catch (error) {
    next(error);
  }
});

adminRouter.post('/users', async (req, res, next) => {
  if (!(await dbReady())) return unsupported(res);
  try {
    const user = await createUser({
      username: req.body?.username,
      password: req.body?.password,
      role: req.body?.role === 'admin' ? 'admin' : 'user',
      actor: req.user.username,
      profile: {
        teamNo: req.body?.teamNo,
        deptParent: req.body?.deptParent,
        dept: req.body?.dept,
        jobTitle: req.body?.jobTitle,
        workshop: req.body?.workshop,
        materialType: req.body?.materialType,
      },
    });
    res.status(201).json({ user });
  } catch (error) {
    if (error.status) {
      res.status(error.status).json({ error: { code: error.code, message: error.message } });
      return;
    }
    if (isPermissionError(error)) {
      res.status(500).json({
        error: {
          code: 'EMP_NO_PERMISSION',
          message: 'Tài khoản ứng dụng chưa được đọc bảng nhân sự dbo.bas_emp. Hãy chạy api/sql/setup/12-grant-bas-emp.sql',
        },
      });
      return;
    }
    next(error);
  }
});

/** Gợi ý nhân viên từ bảng nhân sự ERP — dùng khi tạo tài khoản. */
adminRouter.get('/employees', async (req, res, next) => {
  if (!(await dbReady())) return unsupported(res);
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 12, 1), 50);
    res.json({ employees: await searchEmployees(req.query.q, limit) });
  } catch (error) {
    if (isPermissionError(error)) {
      res.status(500).json({
        error: {
          code: 'EMP_NO_PERMISSION',
          message: 'Tài khoản ứng dụng chưa được đọc bảng nhân sự dbo.bas_emp. Hãy chạy api/sql/setup/12-grant-bas-emp.sql',
        },
      });
      return;
    }
    next(error);
  }
});

adminRouter.patch('/users/:id', async (req, res, next) => {
  if (!(await dbReady())) return unsupported(res);
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: { code: 'BAD_ID', message: 'Mã tài khoản không hợp lệ' } });
    return;
  }
  if (id === req.user.id && (req.body?.status === 'blocked' || req.body?.role === 'user')) {
    res.status(400).json({
      error: { code: 'SELF_LOCK', message: 'Không thể tự chặn hoặc tự hạ quyền chính mình' },
    });
    return;
  }

  try {
    const user = await updateUser(id, {
      role: req.body?.role,
      status: req.body?.status,
      displayName: req.body?.displayName,
      /* Thông tin nhân sự: tổ, bộ phận mẹ, bộ phận, vị trí, xưởng, loại hàng quản lý. */
      teamNo: req.body?.teamNo,
      deptParent: req.body?.deptParent,
      dept: req.body?.dept,
      jobTitle: req.body?.jobTitle,
      workshop: req.body?.workshop,
      materialType: req.body?.materialType,
    }, req.user.username);
    clearSessionCache();
    res.json({ user });
  } catch (error) {
    if (error.status) {
      res.status(error.status).json({ error: { code: error.code, message: error.message } });
      return;
    }
    next(error);
  }
});

/** Xem cấu hình (nhóm mã NPL + dãy kệ) của một tài khoản. */
adminRouter.get('/users/:id/config', async (req, res, next) => {
  if (!(await dbReady())) return unsupported(res);
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: { code: 'BAD_ID', message: 'Mã tài khoản không hợp lệ' } });
    return;
  }
  try {
    const target = await findById(id);
    if (!target) {
      res.status(404).json({ error: { code: 'USER_NOT_FOUND', message: 'Không tìm thấy tài khoản' } });
      return;
    }
    const [groups, racks] = await Promise.all([getGroups(id), getRacks(id)]);
    res.json({
      username: target.username,
      displayName: target.displayName,
      groups,
      racks,
      profile: {
        teamNo: target.teamNo,
        deptParent: target.deptParent,
        dept: target.dept,
        jobTitle: target.jobTitle,
        workshop: target.workshop,
        materialType: target.materialType,
      },
    });
  } catch (error) {
    next(error);
  }
});

adminRouter.post('/users/:id/password', async (req, res, next) => {
  if (!(await dbReady())) return unsupported(res);
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: { code: 'BAD_ID', message: 'Mã tài khoản không hợp lệ' } });
    return;
  }
  if (id === req.user.id) {
    res.status(400).json({
      error: { code: 'USE_SELF_CHANGE', message: 'Đổi mật khẩu của chính mình thì dùng mục Đổi mật khẩu' },
    });
    return;
  }

  try {
    const target = await findById(id);
    if (!target) {
      res.status(404).json({ error: { code: 'USER_NOT_FOUND', message: 'Không tìm thấy tài khoản' } });
      return;
    }
    await resetPassword(id, req.body?.password, req.user.username);
    clearSessionCache();
    res.json({ ok: true, username: target.username });
  } catch (error) {
    if (error.status) {
      res.status(error.status).json({ error: { code: error.code, message: error.message } });
      return;
    }
    next(error);
  }
});

