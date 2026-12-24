import { useEffect, useRef, useState } from 'react';
import { Check, Eye, EyeOff, X } from 'lucide-react';

import { api } from '../api.js';
import { useI18n } from '../lib/i18n.jsx';

const MIN_LENGTH = 10;

/**
 * Đổi mật khẩu của tài khoản đang đăng nhập.
 * `forced` = tài khoản còn mật khẩu tạm: không cho đóng, chỉ được đổi hoặc đăng xuất.
 */
export default function ChangePasswordModal({ onClose, onDone, forced = false, onLogout }) {
  const { t } = useI18n();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const inputRef = useRef(null);

  useEffect(() => {
    inputRef.current?.focus();
    if (forced) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, forced]);

  const submit = async (event) => {
    event.preventDefault();
    setError('');
    if (next.length < MIN_LENGTH) {
      setError(t('password.tooShort', { n: MIN_LENGTH }));
      return;
    }
    if (next !== confirm) {
      setError(t('password.mismatch'));
      return;
    }
    setSaving(true);
    try {
      await api.changePassword(current, next);
      setDone(true);
      onDone?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="po-modal-root" role="presentation">
      <div className="po-modal-backdrop" onClick={forced ? undefined : onClose} />
      <form className="group-modal password-modal" role="dialog" aria-modal="true" aria-label={t('password.title')} onSubmit={submit}>
        <div className="group-head">
          <div>
            <h2>{forced ? t('password.forcedTitle') : t('password.title')}</h2>
            <p>{forced ? t('password.forcedSub') : t('password.sub')}</p>
          </div>
          {forced ? null : (
            <button type="button" className="btn-icon" onClick={onClose} aria-label={t('groups.close')} title={t('groups.close')}>
              <X size={16} />
            </button>
          )}
        </div>

        {done ? (
          <div className="password-done">
            <span className="password-done-icon"><Check size={18} /></span>
            <p>{t('password.done')}</p>
          </div>
        ) : (
          <div className="password-body">
            <label className="field">
              <span>{t('password.current')}</span>
              <div className="field-input">
                <input
                  ref={inputRef}
                  type={show ? 'text' : 'password'}
                  value={current}
                  autoComplete="current-password"
                  onChange={(event) => setCurrent(event.target.value)}
                />
                <button
                  type="button"
                  className="field-eye"
                  onClick={() => setShow((value) => !value)}
                  aria-label={show ? t('password.hide') : t('password.show')}
                  title={show ? t('password.hide') : t('password.show')}
                >
                  {show ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </label>

            <label className="field">
              <span>{t('password.new')}</span>
              <div className="field-input">
                <input
                  type={show ? 'text' : 'password'}
                  value={next}
                  autoComplete="new-password"
                  onChange={(event) => setNext(event.target.value)}
                />
              </div>
            </label>

            <label className="field">
              <span>{t('password.confirm')}</span>
              <div className="field-input">
                <input
                  type={show ? 'text' : 'password'}
                  value={confirm}
                  autoComplete="new-password"
                  onChange={(event) => setConfirm(event.target.value)}
                />
              </div>
            </label>

            <p className="field-hint">{t('password.hint', { n: MIN_LENGTH })}</p>
            {error && <div className="group-error">{error}</div>}
          </div>
        )}

        <div className="group-foot">
          <span />
          <div className="group-foot-right">
            {done ? (
              <button type="button" className="btn btn-primary" onClick={onClose}>{t('password.close')}</button>
            ) : (
              <>
                {forced ? (
                  <button type="button" className="btn btn-ghost" onClick={onLogout} disabled={saving}>
                    {t('header.logout')}
                  </button>
                ) : (
                  <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
                    {t('groups.cancel')}
                  </button>
                )}
                <button type="submit" className="btn btn-primary" disabled={saving || !current || !next}>
                  {saving ? t('password.saving') : t('password.save')}
                </button>
              </>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
