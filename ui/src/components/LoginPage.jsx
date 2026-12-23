import { useEffect, useState } from 'react';
import { User, Lock, LogIn, AlertTriangle, UserCheck } from 'lucide-react';

import { api } from '../api.js';
import LangSwitch from './LangSwitch.jsx';
import { useI18n } from '../lib/i18n.jsx';

export default function LoginPage({ onLogin }) {
  const { t } = useI18n();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  /* Tài khoản khách: server chỉ cho biết có bật hay không. */
  const [guest, setGuest] = useState(null);
  /* Máy có chuột/bàn phím mới tự đặt con trỏ vào ô đầu tiên; trên điện thoại
     tự focus sẽ bật bàn phím ảo ngay khi mở trang, làm trang bị đẩy lệch. */
  const [autoFocus] = useState(() => (typeof window === 'undefined'
    ? false
    : window.matchMedia?.('(pointer: fine)')?.matches ?? false));

  useEffect(() => {
    let alive = true;
    api.guestInfo()
      .then((info) => { if (alive) setGuest(info); })
      .catch(() => { if (alive) setGuest(null); });
    return () => { alive = false; };
  }, []);

  const submit = async (event) => {
    event.preventDefault();
    if (submitting) return;
    setError('');
    setSubmitting(true);
    try {
      const result = await api.login(username.trim(), password);
      onLogin(result);
    } catch (err) {
      setError(err.code === 'INVALID_CREDENTIALS' ? t('login.invalid') : err.message);
    } finally {
      setSubmitting(false);
    }
  };

  /** Một nút cho cấp quản lý: server tự cấp phiên khách, không lộ mật khẩu. */
  const guestLogin = async () => {
    if (submitting || !guest?.enabled) return;
    setError('');
    setSubmitting(true);
    try {
      const result = await api.guestLogin();
      onLogin(result);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-shell">
      <div className="login-lang">
        <LangSwitch />
      </div>
      <div className="login-card">
        <div className="login-brand">
          <div className="login-mascot">
            <img src="/mascot.png" alt={t('login.mascotAlt')} />
          </div>
          <h1 className="login-title">Warehouse Management</h1>
          <p className="login-sub">{t('login.sub')}</p>
        </div>

        <div className="login-form">
          {guest?.enabled && (
            <div className="login-guest" role="note">
              <div className="login-guest-head">
                <UserCheck size={14} />
                <b>{t('login.guestTitle')}</b>
                <button type="button" className="btn btn-ghost login-guest-btn" onClick={guestLogin} disabled={submitting}>
                  {t('login.guestButton')}
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="login-error" role="alert">
              <AlertTriangle size={15} />
              {error}
            </div>
          )}

          <form onSubmit={submit} noValidate>
            <label className="field">
              <span className="field-label">{t('login.username')}</span>
              <span className="input-wrap">
                <User aria-hidden="true" />
                <input
                  className="input"
                  type="text"
                  name="username"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder={t('login.usernamePh')}
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  required
                  autoFocus={autoFocus}
                />
              </span>
            </label>

            <label className="field">
              <span className="field-label">{t('login.password')}</span>
              <span className="input-wrap">
                <Lock aria-hidden="true" />
                <input
                  className="input"
                  type="password"
                  name="password"
                  autoComplete="current-password"
                  placeholder={t('login.passwordPh')}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
              </span>
            </label>

            <button type="submit" className="btn btn-primary login-btn" disabled={submitting}>
              <LogIn size={16} />
              {submitting ? t('login.submitting') : t('login.submit')}
            </button>
          </form>
        </div>

        <div className="login-foot">Germton Group · IT</div>
      </div>
    </div>
  );
}
