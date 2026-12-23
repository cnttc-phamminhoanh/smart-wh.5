import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';

import { localeOf, useI18n } from '../lib/i18n.jsx';

/* Lịch chọn ngày tự vẽ, theo đúng bảng màu của app (lịch mặc định của trình duyệt
   không đổi được giao diện nên nhìn lệch hẳn theme). Thứ tự tuần bắt đầu từ thứ Hai. */

const WEEK = {
  vi: ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'],
  en: ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'],
  zh: ['一', '二', '三', '四', '五', '六', '日'],
};

const pad = (n) => String(n).padStart(2, '0');
const toIso = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const fromIso = (text) => {
  const [y, m, d] = String(text || '').split('-').map(Number);
  if (!y || !m || !d) return new Date();
  return new Date(y, m - 1, d);
};
const todayIso = () => toIso(new Date());
const showDate = (iso) => {
  const date = fromIso(iso);
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
};

const POP_W = 248;
const POP_H = 292;

export default function DatePicker({ value, onChange, label, hint, offHint, locked, lockedText, reservedText }) {
  const { lang, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const [cursor, setCursor] = useState(() => {
    const base = fromIso(value);
    return new Date(base.getFullYear(), base.getMonth(), 1);
  });
  const btnRef = useRef(null);
  const popRef = useRef(null);

  const today = todayIso();
  const isFuture = Boolean(value) && value > today;
  const locale = localeOf(lang);

  const days = useMemo(() => {
    const year = cursor.getFullYear();
    const month = cursor.getMonth();
    const first = new Date(year, month, 1);
    // 0 = Chủ nhật; đổi sang cột bắt đầu từ thứ Hai
    const lead = (first.getDay() + 6) % 7;
    const start = new Date(year, month, 1 - lead);
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
      return { iso: toIso(date), day: date.getDate(), month: date.getMonth() };
    });
  }, [cursor]);

  const monthTitle = useMemo(() => {
    const month = cursor.getMonth() + 1;
    const year = cursor.getFullYear();
    if (lang === 'zh') return `${year}年${month}月`;
    if (lang === 'vi') return `Tháng ${month} · ${year}`;
    return `${cursor.toLocaleDateString(locale, { month: 'long' })} ${year}`;
  }, [cursor, locale, lang]);

  useEffect(() => {
    if (!open) return undefined;
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      const left = Math.min(Math.max(8, rect.right - POP_W), window.innerWidth - POP_W - 8);
      const below = rect.bottom + 8;
      const top = below + POP_H > window.innerHeight - 8 ? Math.max(8, rect.top - POP_H - 8) : below;
      setPos({ top, left });
    }
    const onDown = (event) => {
      if (popRef.current?.contains(event.target) || btnRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const openPicker = () => {
    if (locked) return;
    const base = fromIso(value);
    setCursor(new Date(base.getFullYear(), base.getMonth(), 1));
    setOpen((prev) => !prev);
  };

  const pick = (iso) => {
    onChange(iso);
    setOpen(false);
  };

  return (
    <>
      <button
        type="button"
        ref={btnRef}
        className="pk-date"
        data-off={locked || undefined}
        data-open={open || undefined}
        onClick={openPicker}
        title={locked ? offHint : hint}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <CalendarDays size={13} />
        <span>{label}</span>
        <b>{value ? showDate(value) : '—'}</b>
        {locked && <b className="pk-date-tag" data-tone="off">{lockedText}</b>}
        {!locked && isFuture && <b className="pk-date-tag">{reservedText}</b>}
      </button>

      {open && createPortal(
        <div className="pk-cal" ref={popRef} style={{ top: pos.top, left: pos.left }} role="dialog" aria-label={label}>
          <div className="pk-cal-head">
            <button type="button" className="pk-cal-nav" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))} aria-label="previous">
              <ChevronLeft size={13} />
            </button>
            <span className="pk-cal-title">{monthTitle}</span>
            <button type="button" className="pk-cal-nav" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))} aria-label="next">
              <ChevronRight size={13} />
            </button>
          </div>

          <div className="pk-cal-grid">
            {(WEEK[lang] ?? WEEK.en).map((dow) => (
              <span className="pk-cal-dow" key={dow}>{dow}</span>
            ))}
            {days.map((item) => (
              <button
                type="button"
                key={item.iso}
                className="pk-cal-day"
                data-out={item.month !== cursor.getMonth() || undefined}
                data-today={item.iso === today || undefined}
                data-sel={item.iso === value || undefined}
                onClick={() => pick(item.iso)}
              >
                {item.day}
              </button>
            ))}
          </div>

          <div className="pk-cal-foot">
            <span className="pk-cal-legend" />
            <button type="button" className="pk-cal-today" onClick={() => pick(today)}>{t('date.today')}</button>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
