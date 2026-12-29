import { useCallback, useEffect, useState } from 'react';

import { api } from './api.js';
import ChangePasswordModal from './components/ChangePasswordModal.jsx';
import LoginPage from './components/LoginPage.jsx';
import PoListPage from './PoListPage.jsx';
import { useI18n } from './lib/i18n.jsx';
import { GuestProvider } from './lib/guest.jsx';
import { parseLoc } from './lib/qr.js';

/**
 * Ô kệ nhận từ camera điện thoại (tem in ra là đường dẫn `…/?o=GIF3-A1-1-1`).
 * Đọc một lần lúc mở app, rồi bỏ tham số khỏi địa chỉ để tải lại trang không lặp lại.
 */
const readScannedLoc = () => {
  try {
    const url = new URL(window.location.href);
    const loc = parseLoc(url.searchParams.get('o') ?? '');
    if (loc) {
      url.searchParams.delete('o');
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
    return loc;
  } catch {
    return '';
  }
};

function BootScreen() {
  const { t } = useI18n();
  return (
    <div className="boot">
      <div className="boot-card">
        <div className="login-mascot">
          <img src="/mascot.png" alt="" />
        </div>
        <div className="boot-dots" aria-hidden="true"><i /><i /><i /></div>
        <div className="boot-label">{t('boot.connecting')}</div>
      </div>
    </div>
  );
}

export default function App() {
  const { setPrimaryLang } = useI18n();
  /* Áp ngôn ngữ chính của tài khoản. Tài khoản chưa đặt ngôn ngữ chính thì GIỮ NGUYÊN
     ngôn ngữ đang dùng (ngôn ngữ người dùng vừa chọn ở màn đăng nhập) — trước đây chỗ này
     ép về tiếng Trung, nên tài khoản mới đăng nhập bằng tiếng Việt vẫn hiện hộp đổi mật
     khẩu bằng tiếng Trung. */
  const applyUserLang = useCallback((value) => {
    if (value === 'vi' || value === 'en' || value === 'zh') setPrimaryLang(value);
  }, [setPrimaryLang]);
  const [status, setStatus] = useState('loading');
  const [session, setSession] = useState(null);
  /* Ô kệ quét được bằng camera điện thoại trước khi đăng nhập: giữ lại để dùng ngay sau khi vào app. */
  const [scanLoc] = useState(readScannedLoc);

  useEffect(() => {
    let active = true;
    api.me()
      .then((result) => {
        if (!active) return;
        setSession(result);
        applyUserLang(result?.lang ?? result?.user?.lang);
        setStatus('ready');
      })
      .catch(() => {
        if (active) setStatus('guest');
      });
    return () => { active = false; };
  }, [applyUserLang]);

  /* Giữ nguyên hàm này giữa các lần vẽ lại: danh sách PO coi nó là một điều kiện tải dữ liệu,
     mỗi lần đổi ngôn ngữ mà hàm được tạo mới thì bảng PO lại tải lại từ đầu. */
  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setSession(null);
      setStatus('guest');
    }
  }, []);

  /* Sau khi đổi mật khẩu: đọc lại phiên để cờ mustChange tắt, rồi mới vào ứng dụng. */
  const reloadSession = useCallback(() => {
    api.me()
      .then((result) => {
        setSession(result);
        applyUserLang(result?.lang ?? result?.user?.lang);
        setStatus('ready');
      })
      .catch(() => setStatus('guest'));
  }, [applyUserLang]);

  if (status === 'loading') return <BootScreen />;

  if (!session?.user) {
    return (
      <LoginPage
        onLogin={(result) => {
          setSession(result);
          applyUserLang(result?.lang ?? result?.user?.lang);
          setStatus('ready');
        }}
      />
    );
  }

  /* Tài khoản còn mật khẩu tạm (quản trị vừa tạo / vừa đặt lại) thì bắt buộc đổi
     trước khi dùng; máy chủ cũng chặn bằng 428 nên không thể lách qua giao diện. */
  if (session.user.mustChange) {
    return (
      <ChangePasswordModal
        forced
        onClose={() => {}}
        onDone={reloadSession}
        onLogout={logout}
      />
    );
  }

  return (
    <GuestProvider guest={session.user.role === 'guest'}>
      <PoListPage
        user={session.user}
        mode={session.mode ?? 'demo'}
        onModeChange={(mode) => setSession((current) => (current ? { ...current, mode } : current))}
        onLogout={logout}
        initialScanLoc={scanLoc}
      />
    </GuestProvider>
  );
}
