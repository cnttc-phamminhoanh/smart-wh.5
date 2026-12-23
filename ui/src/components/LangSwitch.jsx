import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Languages } from 'lucide-react';

import { LANGS, useI18n } from '../lib/i18n.jsx';

export default function LangSwitch({ className = '' }) {
  const { lang, primaryLang, setLang, t } = useI18n();
  /* Điện thoại: ba nút VI/EN/中 chen nhau nên đổi thành MỘT nút gọn; bấm mới mở menu. */
  const [open, setOpen] = useState(false);
  const wrap = useRef(null);
  const current = LANGS.find((item) => item.code === lang) ?? LANGS[0];

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event) => {
      if (!wrap.current?.contains(event.target)) setOpen(false);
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

  return (
    <div
      className={`lang-switch${className ? ` ${className}` : ''}`}
      data-open={open ? 'true' : undefined}
      ref={wrap}
    >
      {/* Máy tính: đủ chỗ nên giữ nguyên ba nút như trước. */}
      <div className="lang-row" role="group" aria-label={t('lang.label')}>
        {LANGS.map((item) => (
          <button
            key={item.code}
            type="button"
            data-active={item.code === lang}
            aria-pressed={item.code === lang}
            title={item.label}
            onClick={() => setLang(item.code)}
          >
            {item.short}
          </button>
        ))}
        {/* Đã đặt ngôn ngữ chính mà đang xem ngôn ngữ khác: thêm nút quay về mặc định. */}
        {primaryLang && primaryLang !== lang && (
          <button
            type="button"
            className="lang-back"
            title={t('lang.backPrimary')}
            aria-label={t('lang.backPrimary')}
            onClick={() => setLang(primaryLang)}
          >
            ↺
          </button>
        )}
      </div>

      {/* Điện thoại: một nút duy nhất, chữ không bị bóp. */}
      <button
        type="button"
        className="lang-compact"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('lang.label')}
      >
        <Languages size={13} />
        <span>{current.short}</span>
        <ChevronDown size={12} className="lang-compact-caret" />
      </button>

      {open && (
        <div className="lang-menu" role="menu" aria-label={t('lang.label')}>
          {LANGS.map((item) => (
            <button
              key={item.code}
              type="button"
              role="menuitemradio"
              aria-checked={item.code === lang}
              data-active={item.code === lang}
              onClick={() => {
                setLang(item.code);
                setOpen(false);
              }}
            >
              <span className="lang-menu-short">{item.short}</span>
              <span className="lang-menu-label">{item.label}</span>
              {item.code === lang && <Check size={13} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
