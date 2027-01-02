import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ClipboardList,
  FlaskConical,
  History,
  KeyRound,
  Languages,
  LayoutDashboard,
  LogOut,
  QrCode,
  ScanLine,
  SlidersHorizontal,
  Table2,
  Users,
  Warehouse,
} from 'lucide-react';

import LangSwitch from './LangSwitch.jsx';
import NoticeBell from './NoticeBell.jsx';
import { LANGS, useI18n } from '../lib/i18n.jsx';
import initialsOf from '../lib/initials.js';

export default function AppHeader({
  user,
  mode,
  section = 'list',
  groupCount = 0,
  rackCount = 0,
  issueCount = 0,
  inboundNotif,
  stockNotif,
  onOpenWarehouse,
  onOpenList,
  onOpenIssues,
  onOpenInbound,
  onOpenStockNotif,
  onRequestsChange,
  onOpenDashboard,
  onOpenQr,
  onOpenUsers,
  onOpenGroups,
  onOpenHistory,
  onChangePassword,
  onScan,
  onPickLang,
  onToggleDataMode,
  dataModeBusy = false,
  dataModeError = '',
  onLogout,
}) {
  const { t, primaryLang } = useI18n();
  const [open, setOpen] = useState(false);
  /* Mục "Ngôn ngữ chính" bung ra 3 lựa chọn khi bấm. */
  const [langOpen, setLangOpen] = useState(false);
  const wrapRef = useRef(null);
  /* Hiện tên nhân viên (lấy từ emp_name), thiếu thì mới dùng mã đăng nhập */
  const label = user?.displayName?.trim() || user?.username || '?';
  /* Nhãn ngắn VI/EN/中 của ngôn ngữ đang để làm ngôn ngữ chính. */
  const shortLang = (code) => LANGS.find((item) => item.code === code)?.short ?? '—';
  /* Avatar lấy chữ cái của tên, không lấy số đầu của mã nhân viên */
  const initial = initialsOf(label);
  const isDemo = mode === 'demo';
  const inWarehouse = section === 'warehouse';
  const inDashboard = section === 'dashboard';
  const badge = inWarehouse
    ? t('header.badgeWh')
    : inDashboard
      ? t('db.badge')
      : section === 'issue'
        ? t('issue.badge')
        : section === 'qr'
          ? t('qr.badge')
          : section === 'users'
        ? t('users.badge')
        : t('header.badge');

  /* Thanh chuyển trang: hiện ở mọi trang để khỏi phải mở menu tài khoản.
     Quản lý tài khoản và in nhãn QR là việc của quản trị nên nằm trong menu tài khoản. */
  const tabs = [
    { id: 'list', label: t('user.poList'), Icon: Table2, go: onOpenList },
    { id: 'warehouse', label: t('user.warehouse'), Icon: Warehouse, go: onOpenWarehouse },
    { id: 'dashboard', label: t('db.tab'), Icon: LayoutDashboard, go: onOpenDashboard },
    {
      id: 'issue',
      label: t('issue.tab'),
      Icon: ClipboardList,
      go: onOpenIssues,
      count: issueCount ?? 0,
    },
  ];

  // Bấm ra ngoài hoặc Esc thì đóng menu tài khoản.
  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event) => {
      if (!wrapRef.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const choose = (action) => () => {
    setOpen(false);
    action?.();
  };

  return (
    <header className="app-header">
      <div className="brand">
        <div className="brand-mark" aria-hidden="true">
          <img src="/mascot.png" alt="" />
        </div>
        <div className="brand-text">
          <h1 className="brand-title">
            Warehouse Management
            <span data-section={section}>{badge}</span>
          </h1>
          <p className="brand-sub">{t('header.sub')}</p>
        </div>
      </div>

      <nav className="app-tabs" role="tablist" aria-label={t('tabs.title')}>
        {tabs.map(({ id, label, Icon, go, count }) => {
          const on = section === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={on}
              className="app-tab"
              data-on={on}
              onClick={on ? undefined : go}
            >
              <Icon size={13} />
              <span>{label}</span>
              {count > 0 && <b className="app-tab-count">{count > 999 ? '999+' : count}</b>}
            </button>
          );
        })}
      </nav>

      <div className="header-right">
        {/* Chỉ hiện nhãn "Dữ liệu mẫu" khi chạy demo; chạy dữ liệu thật thì không
            để lộ thông tin hệ thống phía sau cho người dùng lạ. */}
        {isDemo && (
          <span className="mode-badge" data-mode="demo" title={t('header.demoTitle')}>
            <FlaskConical size={12} />
            <span className="dot" />
            {t('header.demo')}
          </span>
        )}

        <span className="header-slot" id="swh-header-slot" />

        {/* Quét mã ô kệ: chỉ dành cho tab Danh sách PO (nơi xếp hàng lên kệ), nằm ngay
            cạnh nút đổi ngôn ngữ. Tài khoản chỉ xem thì không có. */}
        {section === 'list' && onScan && user?.role !== 'guest' && (
          <button
            type="button"
            className="view-toggle qscan-open"
            onClick={onScan}
            title={t('scan.buttonTip')}
          >
            <ScanLine size={15} />
            <span className="qscan-lbl-full">{t('scan.buttonFull')}</span>
            <span className="qscan-lbl-short">{t('scan.button')}</span>
          </button>
        )}

        <LangSwitch />

        {/* Hộp thông báo của tài khoản: phiếu mới chuyển sang Kho + phiếu phát liệu chờ duyệt
            + yêu cầu nhập kho + 2 việc tồn kho (chọn ô kệ để trừ tồn / khai kho cho lô đã lên kệ) */}
        <NoticeBell
          enabled={user?.role !== 'guest'}
          issueCount={issueCount}
          inbound={inboundNotif}
          stock={stockNotif}
          onOpenIssues={onOpenIssues}
          onOpenInbound={onOpenInbound}
          onOpenStock={onOpenStockNotif}
          onRequestsChange={onRequestsChange}
        />

        <div className="user-menu-wrap" ref={wrapRef}>
          <button
            type="button"
            className="user-chip"
            data-open={open}
            onClick={() => setOpen((value) => { if (value) setLangOpen(false); return !value; })}
            title={t('user.menuTitle')}
            aria-haspopup="menu"
            aria-expanded={open}
          >
            <span className="avatar" data-two={initial.length > 1}>{initial}</span>
            <span className="user-chip-label">{label}</span>
            <ChevronDown size={13} className="user-caret" />
          </button>

          {open && (
            <div className="user-menu" role="menu">
              <div className="user-menu-head">
                <span className="avatar" data-two={initial.length > 1}>{initial}</span>
                <div>
                  <strong>{label}</strong>
                  <small>
                    {user?.displayName && user?.username && user.displayName !== user.username
                      ? user.username
                      : isDemo
                        ? t('header.demo')
                        : t('header.sub')}
                  </small>
                </div>
              </div>

              {/* Ngôn ngữ chính: một hàng giống các mục khác, bấm mới bung 3 lựa chọn. */}
              {user?.role !== 'guest' && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="user-menu-item"
                    data-on={langOpen ? 'true' : undefined}
                    aria-expanded={langOpen}
                    title={t('lang.primaryHint')}
                    onClick={() => setLangOpen((value) => !value)}
                  >
                    <Languages size={15} />
                    <span className="user-menu-label">{t('lang.primary')}</span>
                    <span className="user-menu-value">{shortLang(primaryLang)}</span>
                    <ChevronDown size={13} className="user-caret" data-open={langOpen} />
                  </button>
                  {langOpen && (
                    <div className="user-menu-sub" role="group" aria-label={t('lang.primary')}>
                      {LANGS.map((item) => (
                        <button
                          key={item.code}
                          type="button"
                          role="menuitemradio"
                          aria-checked={item.code === primaryLang}
                          className="user-menu-item is-sub"
                          onClick={() => {
                            setLangOpen(false);
                            setOpen(false);
                            onPickLang?.(item.code);
                          }}
                        >
                          <Check
                            size={13}
                            className="user-menu-tick"
                            data-on={item.code === primaryLang ? 'true' : undefined}
                          />
                          <span className="user-menu-label">{item.label}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
              {/* Chuyển trang đã có thanh tab ở giữa header, nên menu tài khoản chỉ còn
                  các mục thiết lập: quản lý tài khoản (admin), cấu hình nhóm, đổi mật khẩu, đăng xuất. */}

              {user?.role === 'admin' && (
                <button type="button" role="menuitem" className="user-menu-item" onClick={choose(onOpenUsers)}>
                  <Users size={15} />
                  <span className="user-menu-label">{t('users.menu')}</span>
                </button>
              )}

              {/* In nhãn QR dán lên ô kệ: chỉ quản trị dùng nên để trong menu tài khoản. */}
              {user?.role === 'admin' && (
                <button type="button" role="menuitem" className="user-menu-item" onClick={choose(onOpenQr)}>
                  <QrCode size={15} />
                  <span className="user-menu-label">{t('qr.menu')}</span>
                </button>
              )}

              {/* Công tắc nguồn dữ liệu PO: ERP thật ⇄ dữ liệu mẫu (chỉ admin) */}
              {user?.role === 'admin' && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={isDemo}
                  className="user-menu-item is-switch"
                  onClick={onToggleDataMode}
                  disabled={dataModeBusy}
                  title={t('data.demoHint')}
                >
                  <FlaskConical size={15} />
                  <span className="user-menu-label">{t('data.demo')}</span>
                  <span className="switch" data-on={isDemo} aria-hidden="true">
                    <span className="switch-dot" />
                  </span>
                </button>
              )}
              {user?.role === 'admin' && dataModeError && (
                <p className="user-menu-error">{dataModeError}</p>
              )}

              {/* Cấu hình nhóm mã và dãy kệ nay nằm chung một hộp thoại, một mục menu là đủ.
                  Giữ đúng một hàng icon + chữ như mục Đổi mật khẩu cho đồng bộ; số lượng
                  nhóm/dãy hiện trong hộp thoại và ở tooltip. */}
              {/* Tài khoản khách chỉ xem: không hiện các mục thiết lập / đổi mật khẩu. */}
              {user?.role !== 'guest' && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="user-menu-item"
                    onClick={choose(onOpenGroups)}
                    title={t('settings.summary', { g: groupCount, r: rackCount })}
                  >
                    <SlidersHorizontal size={15} />
                    <span className="user-menu-label">{t('settings.title')}</span>
                  </button>

                  {/* Lịch sử lên kệ: mỗi tài khoản tự xem việc mình đã xếp / dời / bỏ kệ.
                      Để thành mục riêng trong menu tài khoản vì người dùng tìm ở đây, không
                      phải mở hộp cài đặt rồi mới thấy tab thứ 3. */}
                  <button
                    type="button"
                    role="menuitem"
                    className="user-menu-item"
                    onClick={choose(onOpenHistory)}
                  >
                    <History size={15} />
                    <span className="user-menu-label">{t('settings.tabHistory')}</span>
                  </button>

                  <button type="button" role="menuitem" className="user-menu-item" onClick={choose(onChangePassword)}>
                    <KeyRound size={15} />
                    <span className="user-menu-label">{t('user.password')}</span>
                  </button>
                </>
              )}

              <div className="user-menu-sep" />

              <button type="button" role="menuitem" className="user-menu-item is-danger" onClick={choose(onLogout)}>
                <LogOut size={15} />
                <span className="user-menu-label">{t('header.logout')}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
