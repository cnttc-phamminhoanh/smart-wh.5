import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ban, Boxes, CheckCircle2, Plus, RotateCcw, RotateCw, ShieldCheck, Tags, UserRound, X } from 'lucide-react';

import { api } from '../api.js';
import { formatDateTime } from '../lib/format.js';
import { useI18n } from '../lib/i18n.jsx';
import useAutoRefresh from '../lib/useAutoRefresh.js';
import EmployeePicker from './EmployeePicker.jsx';
import Select from './Select.jsx';
import { jobRank, jobTone, orgLabel, orgLabels } from '../lib/org-terms.js';

/* Nhớ cấu hình đã tải của từng tài khoản trong phiên làm việc: mở lại hộp chi tiết là
   hiện ngay nội dung cũ, không trắng hộp rồi nhảy số liệu (trước đây mỗi lần mở đều tải lại). */
const CFG_CACHE = new Map();

const EMPTY_FORM = {
  employee: null,
  password: '',
  role: 'user',
  teamNo: '',
  dept: '',
  jobTitle: '',
  workshop: '',
  materialType: '',
};

/* Năm ô thông tin nhân sự, dùng chung cho form tạo và hộp sửa.
   `wide` = ô cần chỗ rộng hơn (tên bộ phận, vị trí thường dài).
   Bộ phận mẹ không hiện ở đây: cả 32 người đều là "Kho", hiện ra chỉ rối mắt —
   cột vẫn còn trong bảng, API vẫn đọc được, chỉ là không bày lên màn hình. */
const PROFILE_FIELDS = [
  { key: 'teamNo', label: 'users.team', max: 10 },
  { key: 'workshop', label: 'users.workshop', max: 40 },
  { key: 'dept', label: 'users.dept', max: 200, wide: true, org: true },
  { key: 'jobTitle', label: 'users.jobTitle', max: 200, wide: true, org: true },
  { key: 'materialType', label: 'users.materialType', max: 120, wide: true, org: true },
];

/** Sắp theo cấp bậc chức danh: quản trị → chủ quản kho → phó chủ quản → văn thư →
    thủ kho → tổ trưởng → còn lại. Cùng cấp thì theo xưởng, tổ, rồi mã nhân viên. */
const sortRows = (list) => [...list].sort((a, b) => {
  const rank = jobRank(a.jobTitle, a.role === 'admin') - jobRank(b.jobTitle, b.role === 'admin');
  if (rank) return rank;
  const wh = String(a.workshop ?? '').localeCompare(String(b.workshop ?? ''), undefined, { numeric: true });
  if (wh) return wh;
  const team = (Number(a.teamNo) || 99) - (Number(b.teamNo) || 99);
  if (team) return team;
  return String(a.username).localeCompare(String(b.username));
});

/** Mã dãy kệ có dạng "F3:D1" (kho:dãy). Gom theo kho, mỗi kho một hàng, chip chỉ hiện
    phần dãy — trước đây 29 chip đều lặp chữ "F3:" nên rất rối mắt. */
const racksByWh = (codes) => {
  const map = new Map();
  (codes ?? []).forEach((code) => {
    const text = String(code).trim().toUpperCase();
    if (!text) return;
    const at = text.indexOf(':');
    const wh = at > 0 ? text.slice(0, at) : '';
    const rack = at > 0 ? text.slice(at + 1) : text;
    if (!rack) return;
    if (!map.has(wh)) map.set(wh, []);
    map.get(wh).push(rack);
  });
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
    .map(([wh, list]) => ({
      wh,
      list: [...new Set(list)].sort((x, y) => x.localeCompare(y, undefined, { numeric: true })),
    }));
};

/** Quản lý tài khoản: chỉ vai trò admin nhìn thấy trang này. */export default function UsersPage({ user, active = true }) {
  const { t, lang } = useI18n();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState(null); // dòng đang được cập nhật
  const [creating, setCreating] = useState(null); // null | form
  const [resetting, setResetting] = useState(null); // null | user
  const [formError, setFormError] = useState(''); // lỗi hiện ngay trong hộp thoại
  const [viewing, setViewing] = useState(null); // null | user đang xem cấu hình
  const [viewData, setViewData] = useState(null); // { groups, racks, profile }
  /* Tài khoản đang mở: dùng để bỏ kết quả tải về muộn của tài khoản đã đóng. */
  const viewingRef = useRef(null);
  const [editProfile, setEditProfile] = useState(null); // null | bản đang sửa thông tin nhân sự
  const [savingProfile, setSavingProfile] = useState(false);
  // Chỗ trống trên thanh tiêu đề (trước nút chuyển ngôn ngữ) cho nút "Tải lại".
  const [actionSlot, setActionSlot] = useState(null);
  useEffect(() => {
    setActionSlot(document.getElementById('swh-header-slot'));
  }, []);

  const load = useCallback((signal, silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    api.adminUsers(signal)
      .then((result) => setRows(sortRows(result.users ?? [])))
      .catch((err) => {
        if (err.name !== 'AbortError') setError(err.message);
      })
      .finally(() => {
        if (!silent) setLoading(false);
      });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  /* Tài khoản mới được tạo ở máy khác thì tự hiện, không phải bấm "Tải lại". */
  useAutoRefresh(() => load(undefined, true), { intervalMs: 30000, enabled: active });

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 3200);
    return () => clearTimeout(timer);
  }, [notice]);

  // Lỗi ngoài bảng (tải danh sách hỏng, đổi vai trò lỗi…) tự tắt, không nằm mãi.
  useEffect(() => {
    if (!error) return undefined;
    const timer = setTimeout(() => setError(''), 6000);
    return () => clearTimeout(timer);
  }, [error]);

  // Đóng hộp thoại bằng Esc thì xoá luôn lỗi đang hiện trong đó.
  useEffect(() => {
    if (!creating && !resetting && !viewing) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') {
        setCreating(null);
        setResetting(null);
        setViewing(null);
        setFormError('');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [creating, resetting, viewing]);

  const openConfig = (row) => {
    setViewing(row);
    /* Có bản đã xem trước đó thì hiện luôn, khỏi trắng hộp; sau đó vẫn cập nhật ngầm. */
    setViewData(CFG_CACHE.get(row.id) ?? null);
    setEditProfile(null);
    setFormError('');
    viewingRef.current = row.id;
    api.adminUserConfig(row.id)
      .then((data) => {
        if (viewingRef.current !== row.id) return;
        CFG_CACHE.set(row.id, data);
        setViewData(data);
      })
      .catch((err) => { if (viewingRef.current === row.id) setFormError(err.message); });
  };

  const closeConfig = () => {
    viewingRef.current = null;
    setViewing(null);
    setEditProfile(null);
    setFormError('');
  };

  /* Sửa thông tin nhân sự ngay trong hộp xem cấu hình — không phải mở hộp khác. */
  const startEditProfile = () => {
    const p = viewData?.profile ?? {};
    setEditProfile(Object.fromEntries(PROFILE_FIELDS.map(({ key }) => [key, p[key] ?? ''])));
    setFormError('');
  };

  const saveProfile = async () => {
    if (!viewing || !editProfile) return;
    setSavingProfile(true);
    setFormError('');
    try {
      const result = await api.adminUpdateUser(viewing.id, editProfile);
      const next = result?.user ?? {};
      setRows((prev) => prev.map((item) => (item.id === viewing.id ? { ...item, ...next } : item)));
      setViewing((prev) => ({ ...prev, ...next }));
      setViewData((prev) => ({ ...prev, profile: { ...editProfile } }));
      /* Bản nhớ cũ không còn đúng sau khi sửa: xoá để lần mở sau lấy lại từ máy chủ. */
      CFG_CACHE.delete(viewing.id);
      setEditProfile(null);
      setNotice(t('users.profileSaved', { name: viewing.username }));
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSavingProfile(false);
    }
  };

  const refresh = () => load();
  const isSelf = (row) => row.id !== null && row.id === user?.id;

  const create = async (event) => {
    event.preventDefault();
    if (!creating?.employee) return;
    setBusy(true);
    setFormError('');
    try {
      const result = await api.adminCreateUser({
        username: creating.employee.empNo,
        password: creating.password,
        role: creating.role,
        ...Object.fromEntries(PROFILE_FIELDS.map(({ key }) => [key, creating[key] ?? ''])),
      });
      setCreating(null);
      setNotice(t('users.created', { name: creating.employee.empNo }));
      // Chèn thẳng dòng mới vào bảng, không tải lại toàn bộ danh sách (tránh nháy bảng).
      if (result?.user) setRows((prev) => sortRows([...prev, result.user]));
    } catch (err) {
      setFormError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const resetPassword = async (event) => {
    event.preventDefault();
    setBusy(true);
    setFormError('');
    try {
      await api.adminResetPassword(resetting.id, resetting.password);
      setNotice(t('users.resetDone', { name: resetting.username }));
      setResetting(null);
    } catch (err) {
      setFormError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const patch = async (row, payload, message) => {
    setBusyId(row.id);
    setError('');
    try {
      const result = await api.adminUpdateUser(row.id, payload);
      if (message) setNotice(message(row));
      setRows((prev) => prev.map((item) => (item.id === row.id ? { ...item, ...result.user } : item)));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  };

  const toggleStatus = (row) => patch(
    row,
    { status: row.status === 'active' ? 'blocked' : 'active' },
    (target) => t(target.status === 'active' ? 'users.blocked' : 'users.unblocked', { name: target.username }),
  );

  const changeRole = (row, role) => {
    if (role === row.role) return;
    patch(row, { role }, (target) => t('users.roleChanged', { name: target.username }));
  };

  return (
    <section className="users-card">
      {active && actionSlot && createPortal(
        <div className="db-head-actions">
          <button
            type="button"
            className="wh-zbtn is-text"
            onClick={refresh}
            disabled={loading}
            data-spin={loading}
          >
            <RotateCw size={13} />
            {t('users.reload')}
          </button>
        </div>,
        actionSlot,
      )}

      <header className="users-head">
        <div>
          <h3>{t('users.title')}</h3>
        </div>
        <div className="users-tools">
          <button
            type="button"
            className="btn btn-primary users-add"
            onClick={() => { setError(''); setFormError(''); setCreating({ ...EMPTY_FORM }); }}
          >
            <Plus size={13} />
            {t('users.add')}
          </button>
        </div>
      </header>

      {(notice || error) && (
        <div className="users-toasts">
          {notice && <div className="users-notice">{notice}</div>}
          {error && <div className="users-error">{error}</div>}
        </div>
      )}

      <div className="users-table-wrap">
        <table className="users-table">
          {/* Bề rộng cột đặt trong CSS (không đặt cứng ở đây) để iPad / điện thoại đổi lại được. */}
          <colgroup>
            <col className="u-col-user" />
            <col className="u-col-name" />
            <col className="u-col-role" />
            <col className="u-col-status" />
            <col className="u-col-cfg" />
            <col className="u-col-last" />
            <col className="u-col-act" />
          </colgroup>
          <thead>
            <tr>
              <th>{t('users.colUser')}</th>
              <th>{t('users.colName')}</th>
              <th>{t('users.colRole')}</th>
              <th>{t('users.colStatus')}</th>
              <th>{t('users.colConfig')}</th>
              <th>{t('users.colLast')}</th>
              <th className="is-mid">{t('users.colActions')}</th>
            </tr>
          </thead>
          <tbody>
            {loading && rows.length === 0 && (
              <tr><td colSpan={7} className="users-empty">{t('users.loading')}</td></tr>
            )}
            {!loading && rows.length === 0 && (
              <tr><td colSpan={7} className="users-empty">{t('users.empty')}</td></tr>
            )}
            {rows.map((row) => (
              <tr
                key={row.id ?? row.username}
                data-self={isSelf(row)}
                data-tone={jobTone(row.jobTitle, row.role === 'admin')}
                /* Bấm vào bất kỳ đâu trong dòng cũng mở được thông tin — trước đây
                   phải nhắm đúng ô "Cấu hình" nên rất bất tiện. */
                onClick={() => { if (row.id !== null) openConfig(row); }}
                title={t('users.cfgTitle', { name: row.username })}
              >
                <td>
                  <span className="users-name">
                    {row.role === 'admin' ? <ShieldCheck size={13} /> : <UserRound size={13} />}
                    <b>{row.username}</b>
                    {isSelf(row) && <em>{t('users.self')}</em>}
                  </span>
                </td>
                <td className="users-dim">
                  <span className="users-person">
                    <b>{row.displayName || '—'}</b>
                    {/* Nhãn chức danh + xưởng + tổ: đọc được ngay trên bảng, không phải mở hộp. */}
                    <span className="users-tags">
                      {row.jobTitle && (
                        <span className="users-job" data-tone={jobTone(row.jobTitle)}>
                          {orgLabel(row.jobTitle, lang)}
                        </span>
                      )}
                      {row.workshop && (
                        <span className="users-tag" title={t('users.workshop')}>
                          {t('users.workshop')} <b>{row.workshop}</b>
                        </span>
                      )}
                      {row.teamNo && (
                        <span className="users-tag is-team" title={t('users.team')}>
                          {t('users.team')} <b>{row.teamNo}</b>
                        </span>
                      )}
                    </span>
                    {(row.dept || row.materialType) && (
                      <span className="users-person-sub" title={orgLabels([row.dept, row.materialType], lang)}>
                        {orgLabels([row.dept, row.materialType], lang)}
                      </span>
                    )}
                  </span>
                </td>
                <td onClick={(event) => event.stopPropagation()}>
                  <Select
                    value={row.role}
                    variant="row"
                    ariaLabel={t('users.colRole')}
                    disabled={busyId === row.id || isSelf(row) || row.id === null}
                    onChange={(role) => changeRole(row, role)}
                    options={[
                      { value: 'admin', label: t('users.roleAdmin') },
                      { value: 'user', label: t('users.roleUser') },
                    ]}
                  />
                </td>
                <td>
                  <span className="users-status" data-on={row.status === 'active'}>
                    {row.status === 'active' ? t('users.statusActive') : t('users.statusBlocked')}
                  </span>
                </td>
                <td className="users-dim" onClick={(event) => event.stopPropagation()}>
                  {row.role === 'admin' ? (
                    <button
                      type="button"
                      className="users-config-all"
                      onClick={() => openConfig(row)}
                      disabled={row.id === null}
                      title={t('users.cfgTitle', { name: row.username })}
                    >
                      <ShieldCheck size={11} />{t('users.cfgAll')}
                    </button>
                  ) : row.groupCount || row.rackCount ? (
                    <button
                      type="button"
                      className="users-config-btn"
                      onClick={() => openConfig(row)}
                      disabled={row.id === null}
                      title={t('users.cfgTitle', { name: row.username })}
                      aria-label={t('users.config', { g: row.groupCount ?? 0, r: row.rackCount ?? 0 })}
                    >
                      <span className="ucfg-stat">
                        <Tags size={11} aria-hidden="true" />
                        <b>{row.groupCount ?? 0}</b>
                        <i>{t('users.cfgGroupsShort')}</i>
                      </span>
                      <span className="ucfg-stat is-rack">
                        <Boxes size={11} aria-hidden="true" />
                        <b>{row.rackCount ?? 0}</b>
                        <i>{t('users.cfgRacksShort')}</i>
                      </span>
                    </button>
                  ) : (
                    /* Chưa gán nhóm/dãy nào vẫn phải mở được hộp để xem và sửa thông tin nhân sự. */
                    <button
                      type="button"
                      className="users-config-none"
                      onClick={() => openConfig(row)}
                      disabled={row.id === null}
                      title={t('users.cfgTitle', { name: row.username })}
                    >
                      {t('users.cfgNone')}
                    </button>
                  )}
                </td>
                <td className="users-dim" data-label={t('users.colLast')}>{row.lastLoginAt ? formatDateTime(row.lastLoginAt) : t('users.never')}</td>
                <td className="is-mid" onClick={(event) => event.stopPropagation()}>
                  <span className="users-actions">
                    <button
                      type="button"
                      className="btn-icon"
                      title={t('users.reset')}
                      onClick={() => { setError(''); setFormError(''); setResetting({ ...row, password: '' }); }}
                      disabled={busyId === row.id || row.id === null}
                    >
                      <RotateCcw size={14} strokeWidth={2.1} />
                    </button>
                    <button
                      type="button"
                      className="btn-icon"
                      data-danger={row.status === 'active'}
                      title={row.status === 'active' ? t('users.block') : t('users.unblock')}
                      onClick={() => toggleStatus(row)}
                      disabled={busyId === row.id || isSelf(row) || row.id === null}
                    >
                      {row.status === 'active'
                        ? <Ban size={12.5} strokeWidth={2.1} />
                        : <CheckCircle2 size={13} strokeWidth={2.1} />}
                    </button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {creating && (
        <div className="po-modal-root" role="presentation">
          <div className="po-modal-backdrop" onClick={() => { setCreating(null); setFormError(''); }} />
          <form className="group-modal user-modal" onSubmit={create} role="dialog" aria-modal="true">
            <div className="group-head">
              <div>
                <h2>{t('users.createTitle')}</h2>
              </div>
              <button type="button" className="btn-icon" onClick={() => { setCreating(null); setFormError(''); }} aria-label={t('groups.close')}>
                <X size={16} />
              </button>
            </div>

            <div className="password-body">
              <label className="field">
                <span>{t('users.employee')}</span>
                <div className="field-input is-plain">
                  <EmployeePicker
                    value={creating.employee}
                    disabled={busy}
                    onChange={(employee) => {
                      setFormError('');
                      setCreating((form) => ({ ...form, employee }));
                    }}
                  />
                </div>
              </label>

              {creating.employee && (
                <div className="field">
                  <span>{t('users.displayName')}</span>
                  <div className="field-input is-plain">
                    <div className="emp-readonly">{creating.employee.empName || '—'}</div>
                  </div>
                </div>
              )}

              <label className="field">
                <span>{t('users.password')}</span>
                <div className="field-input">
                  <input
                    type="text"
                    value={creating.password}
                    autoComplete="new-password"
                    onChange={(event) => setCreating((form) => ({ ...form, password: event.target.value }))}
                  />
                </div>
              </label>

              <label className="field">
                <span>{t('users.role')}</span>
                <div className="field-input is-plain">
                  <Select
                    value={creating.role}
                    variant="field"
                    ariaLabel={t('users.role')}
                    onChange={(role) => setCreating((form) => ({ ...form, role }))}
                    options={[
                      { value: 'user', label: t('users.roleUser') },
                      { value: 'admin', label: t('users.roleAdmin') },
                    ]}
                  />
                </div>
              </label>

              <div className="upf-block">
                <div className="upf-head">
                  <b>{t('users.profile')}</b>
                  <span>{t('users.profileHint')}</span>
                </div>
                <div className="upf-grid">
                  {PROFILE_FIELDS.map(({ key, label, max, wide }) => (
                    <label className="field" key={key} data-wide={wide ? 'true' : undefined}>
                      <span>{t(label)}</span>
                      <div className="field-input">
                        <input
                          type="text"
                          value={creating[key] ?? ''}
                          maxLength={max}
                          autoComplete="off"
                          onChange={(event) => setCreating((form) => ({ ...form, [key]: event.target.value }))}
                        />
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              <p className="field-hint">{t('users.createHint')}</p>
              {formError && <div className="group-error">{formError}</div>}
            </div>

            <div className="group-foot">
              <span />
              <div className="group-foot-right">
                <button type="button" className="btn btn-ghost" onClick={() => { setCreating(null); setFormError(''); }}>{t('groups.cancel')}</button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || !creating.employee || creating.password.length < 6}
                >
                  {busy ? t('users.saving') : t('users.save')}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {resetting && (
        <div className="po-modal-root" role="presentation">
          <div className="po-modal-backdrop" onClick={() => { setResetting(null); setFormError(''); }} />
          <form className="group-modal user-modal" onSubmit={resetPassword} role="dialog" aria-modal="true">
            <div className="group-head">
              <div>
                <h2>{t('users.resetTitle')}</h2>
                <p>{t('users.resetSub', { name: resetting.username })}</p>
              </div>
              <button type="button" className="btn-icon" onClick={() => { setResetting(null); setFormError(''); }} aria-label={t('groups.close')}>
                <X size={16} />
              </button>
            </div>

            <div className="password-body">
              <label className="field">
                <span>{t('users.newPassword')}</span>
                <div className="field-input">
                  <input
                    type="text"
                    autoFocus
                    autoComplete="new-password"
                    value={resetting.password}
                    onChange={(event) => {
                      setFormError('');
                      setResetting((form) => ({ ...form, password: event.target.value }));
                    }}
                  />
                </div>
              </label>
              <p className="field-hint">{t('users.resetHint')}</p>
              {formError && <div className="group-error">{formError}</div>}
            </div>

            <div className="group-foot">
              <span />
              <div className="group-foot-right">
                <button type="button" className="btn btn-ghost" onClick={() => { setResetting(null); setFormError(''); }}>{t('groups.cancel')}</button>
                <button type="submit" className="btn btn-primary" disabled={busy || resetting.password.length < 6}>
                  {busy ? t('users.saving') : t('users.resetSave')}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
      {viewing && (
        <div className="po-modal-root" role="presentation">
          <div className="po-modal-backdrop" onClick={closeConfig} />
          <div className="cfg-modal" role="dialog" aria-modal="true">
            <header className="cfg-head">
              <span className="cfg-avatar" data-admin={viewing.role === 'admin'}>
                {viewing.role === 'admin' ? <ShieldCheck size={15} /> : <UserRound size={15} />}
              </span>
              <div className="cfg-head-text">
                <h2>{viewing.username}</h2>
                {viewing.displayName && viewing.displayName !== viewing.username && <p>{viewing.displayName}</p>}
              </div>
              <span className="cfg-role" data-admin={viewing.role === 'admin'}>
                {viewing.role === 'admin' ? t('users.roleAdmin') : t('users.roleUser')}
              </span>
              <button type="button" className="btn-icon cfg-x" onClick={closeConfig} aria-label={t('groups.close')}>
                <X size={15} />
              </button>
            </header>

            <div className="cfg-body">
              {!viewData && !formError && <div className="cfg-loading">{t('users.cfgLoading')}</div>}
              {formError && <div className="cfg-alert">{formError}</div>}

              {viewData && (
                <>
                  <section className="cfg-panel is-profile">
                    <header>
                      <span className="cfg-panel-icon is-profile"><UserRound size={13} /></span>
                      <b>{t('users.profile')}</b>
                      {!editProfile && (
                        <button type="button" className="cfg-mini-btn" onClick={startEditProfile}>
                          {t('users.profileEdit')}
                        </button>
                      )}
                    </header>

                    {editProfile ? (
                      <>
                        <div className="upf-grid">
                          {PROFILE_FIELDS.map(({ key, label, max, wide }) => (
                            <label className="field" key={key} data-wide={wide ? 'true' : undefined}>
                              <span>{t(label)}</span>
                              <div className="field-input">
                                <input
                                  type="text"
                                  value={editProfile[key] ?? ''}
                                  maxLength={max}
                                  autoComplete="off"
                                  onChange={(event) => setEditProfile((prev) => ({ ...prev, [key]: event.target.value }))}
                                />
                              </div>
                            </label>
                          ))}
                        </div>
                        <div className="upf-foot">
                          <button type="button" className="btn btn-ghost" onClick={() => { setEditProfile(null); setFormError(''); }}>
                            {t('groups.cancel')}
                          </button>
                          <button type="button" className="btn btn-primary" onClick={saveProfile} disabled={savingProfile}>
                            {t('users.profileSave')}
                          </button>
                        </div>
                      </>
                    ) : (
                      PROFILE_FIELDS.some(({ key }) => viewData.profile?.[key])
                        ? (
                          <dl className="upf-list">
                            {PROFILE_FIELDS.filter(({ key }) => viewData.profile?.[key]).map(({ key, label, org }) => (
                              <div className="upf-row" key={key}>
                                <dt>{t(label)}</dt>
                                <dd>{org ? orgLabel(viewData.profile[key], lang) : viewData.profile[key]}</dd>
                              </div>
                            ))}
                          </dl>
                        )
                        : <div className="cfg-none">{t('users.profileNone')}</div>
                    )}
                  </section>

                  {viewing.role === 'admin' ? (
                    <div className="cfg-allnote">
                      <ShieldCheck size={13} />
                      <span>{t('users.cfgAllHint')}</span>
                    </div>
                  ) : (
                    <>
                  <section className="cfg-panel">
                    <header>
                      <span className="cfg-panel-icon is-group"><Tags size={13} /></span>
                      <b>{t('users.cfgGroups')}</b>
                      <em>{viewData.groups.length}</em>
                    </header>
                    {viewData.groups.length
                      ? <div className="cfg-chips">{viewData.groups.map((code) => <span key={code} className="cfg-chip">{code}</span>)}</div>
                      : <div className="cfg-none">{t('users.cfgNone')}</div>}
                  </section>

                  <section className="cfg-panel is-rack">
                    <header>
                      <span className="cfg-panel-icon is-rack"><Boxes size={13} /></span>
                      <b>{t('users.cfgRacks')}</b>
                      <em>{viewData.racks.length}</em>
                    </header>
                    {viewData.racks.length
                      ? (
                        <div className="cfg-areas">
                          {racksByWh(viewData.racks).map(({ wh, list }) => (
                            <div className="cfg-area" key={wh || 'na'}>
                              <span className="cfg-area-tag" title={wh ? t('users.cfgWh', { a: wh }) : ''}>{wh || '—'}</span>
                              <div className="cfg-chips">
                                {list.map((code) => <span key={code} className="cfg-chip is-rack">{code}</span>)}
                              </div>
                              <em className="cfg-area-n">{list.length}</em>
                            </div>
                          ))}
                        </div>
                      )
                      : <div className="cfg-none">{t('users.cfgNone')}</div>}
                  </section>
                    </>
                  )}
                </>
              )}
            </div>

            <footer className="cfg-foot">
              <button type="button" className="btn btn-ghost cfg-close" onClick={closeConfig}>
                {t('users.cfgClose')}
              </button>
            </footer>
          </div>
        </div>
      )}
    </section>
  );
}
