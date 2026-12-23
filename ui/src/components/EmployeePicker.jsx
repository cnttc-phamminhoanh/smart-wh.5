import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search, UserRound } from 'lucide-react';

import { api } from '../api.js';
import { useI18n } from '../lib/i18n.jsx';

/**
 * Chọn nhân viên từ bảng nhân sự ERP (dbo.bas_emp).
 * Mã nhân viên (emp_no) trở thành tên đăng nhập, tên (emp_name) thành tên hiển thị.
 */
export default function EmployeePicker({ value, onChange, disabled = false }) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [rect, setRect] = useState(null);
  const inputRef = useRef(null);
  const boxRef = useRef(null);
  const wantOpen = useRef(false);

  const openMenu = () => {
    const box = boxRef.current?.getBoundingClientRect();
    if (!box) return;
    setRect(box);
    setOpen(true);
  };

  // Sau khi bấm "Đổi", ô nhập vừa được dựng lại -> mở bảng chọn ngay.
  useEffect(() => {
    if (!value && wantOpen.current) {
      wantOpen.current = false;
      openMenu();
    }
  }, [value]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (boxRef.current?.contains(event.target)) return;
      if (event.target.closest?.('.emp-menu')) return;
      setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    // Cuộn trong danh sách thì để danh sách cuộn; cuộn chỗ khác thì bám theo ô nhập.
    const onScroll = (event) => {
      if (event.target instanceof Element && event.target.closest?.('.emp-menu')) return;
      const box = boxRef.current?.getBoundingClientRect();
      if (!box || box.bottom < 0 || box.top > window.innerHeight) {
        setOpen(false);
        return;
      }
      setRect(box);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    const timer = setTimeout(() => {
      api.adminEmployees(text.trim(), controller.signal)
        .then((result) => setList(result.employees ?? []))
        .catch((err) => {
          if (err.name !== 'AbortError') setError(err.message);
        })
        .finally(() => setLoading(false));
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text, open]);

  if (value) {
    return (
      <div className="emp-picked">
        <span className="emp-avatar"><UserRound size={14} /></span>
        <span className="emp-picked-text">
          <b>{value.empName || t('users.empNoName')}</b>
          <em>{value.empNo}</em>
        </span>
        <button
          type="button"
          className="emp-change"
          disabled={disabled}
          onClick={() => {
            wantOpen.current = true;
            onChange(null);
            setText('');
          }}
        >
          {t('users.empChange')}
        </button>
      </div>
    );
  }

  return (
    <>
      <div className="emp-input" ref={boxRef}>
        <Search size={13} className="emp-input-icon" />
        <input
          ref={inputRef}
          value={text}
          autoFocus
          autoComplete="off"
          disabled={disabled}
          placeholder={t('users.empPlaceholder')}
          onChange={(event) => {
            setText(event.target.value);
            if (!open) openMenu();
          }}
          onFocus={() => { if (!open) openMenu(); }}
        />
      </div>

      {open && rect && createPortal(
        <div
          className="emp-menu"
          style={{
            ...(window.innerHeight - rect.bottom < 240
              ? { bottom: Math.round(window.innerHeight - rect.top + 6) }
              : { top: Math.round(rect.bottom + 6) }),
            left: Math.round(rect.left),
            width: Math.round(rect.width),
          }}
        >
          {loading && <div className="emp-note">{t('users.empSearching')}</div>}
          {!loading && error && <div className="emp-note is-bad">{error}</div>}
          {!loading && !error && !list.length && <div className="emp-note">{t('users.empEmpty')}</div>}
          {!loading && !error && list.map((employee) => (
            <button
              key={employee.empNo}
              type="button"
              className="emp-item"
              onClick={() => {
                onChange(employee);
                setOpen(false);
                setText('');
              }}
            >
              <span className="emp-code">{employee.empNo}</span>
              <span className="emp-name">{employee.empName}</span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
