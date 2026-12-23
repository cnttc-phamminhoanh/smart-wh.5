import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, CalendarClock } from 'lucide-react';

import { useI18n } from '../lib/i18n.jsx';

/** Các mốc lọc theo ngày NCC trả lời, đúng thứ tự hiển thị. `all` = không lọc. */
export const NCC_OPTIONS = ['all', 'today', 'tomorrow', 'late1w', 'soon1w', 'late2w', 'soon2w'];

/** Chip lọc theo ngày NCC trả lời (su_reply_date) so với hôm nay. */
export default function NccFilter({ value = 'all', onChange }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const wrap = useRef(null);
  const selected = NCC_OPTIONS.includes(value) ? value : 'all';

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

  const pick = (key) => {
    setOpen(false);
    if (key !== selected) onChange?.(key);
  };

  return (
    <span className="ncc-filter" ref={wrap}>
      <button
        type="button"
        className="scope-chip ncc-chip"
        data-on={selected !== 'all'}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={t('ncc.tip')}
        onClick={() => setOpen((current) => !current)}
      >
        <CalendarClock size={12} />
        <span className="ncc-label">{t('ncc.label')}</span>
        <span className="ncc-value">{t(`ncc.${selected}`)}</span>
        <ChevronDown size={12} className="ncc-caret" data-open={open} />
      </button>

      {open && (
        <div className="ncc-menu" role="listbox" aria-label={t('ncc.label')}>
          {NCC_OPTIONS.map((key) => (
            <button
              key={key}
              type="button"
              role="option"
              aria-selected={selected === key}
              className="ncc-item"
              data-active={selected === key}
              onClick={() => pick(key)}
            >
              <span>{t(`ncc.${key}`)}</span>
              {selected === key && <Check size={13} />}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
