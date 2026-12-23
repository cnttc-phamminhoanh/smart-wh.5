import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

/**
 * Ô chọn kiểu mới: nút + bảng chọn tự vẽ (không dùng popup mặc định của trình duyệt).
 * Bảng chọn được gắn vào <body> nên không bị cắt khi nằm trong bảng có cuộn.
 */
export default function Select({
  value,
  options,
  onChange,
  disabled = false,
  ariaLabel,
  variant = 'row',
}) {
  const buttonRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState(null);
  const current = options.find((option) => option.value === value);

  const show = () => {
    const box = buttonRef.current?.getBoundingClientRect();
    if (!box) return;
    setRect(box);
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (buttonRef.current?.contains(event.target)) return;
      if (event.target.closest?.('.sel-menu')) return;
      setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    // Cuộn trong danh sách thì để danh sách cuộn; cuộn chỗ khác thì bám theo nút.
    const onScroll = (event) => {
      if (event.target instanceof Element && event.target.closest?.('.sel-menu')) return;
      const box = buttonRef.current?.getBoundingClientRect();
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

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`sel-btn is-${variant}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => (open ? setOpen(false) : show())}
      >
        <span className="sel-value">{current?.label ?? ''}</span>
        <ChevronDown size={variant === 'field' ? 13 : 11} className="sel-caret" data-open={open} />
      </button>

      {open && rect && createPortal(
        <div
          className={`sel-menu is-${variant}`}
          role="listbox"
          aria-label={ariaLabel}
          style={{
            // Gần đáy màn hình thì bung lên trên cho khỏi bị cắt.
            ...(window.innerHeight - rect.bottom < 220
              ? { bottom: Math.round(window.innerHeight - rect.top + 6) }
              : { top: Math.round(rect.bottom + 6) }),
            left: Math.round(rect.left),
            minWidth: Math.round(rect.width),
          }}
        >
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              className="sel-item"
              data-on={option.value === value}
              onClick={() => {
                setOpen(false);
                if (option.value !== value) onChange(option.value);
              }}
            >
              <span>{option.label}</span>
              {option.value === value && <Check size={12} />}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
