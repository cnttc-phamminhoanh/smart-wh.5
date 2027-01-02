import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Info, TriangleAlert, X } from 'lucide-react';

/**
 * Thông báo nhanh (toast): trượt ra ở góc phải dưới rồi tự tắt.
 *
 * Dùng cho phản hồi của các thao tác kho (lên kệ, bỏ khỏi kệ, chuyển ô, cập nhật vị
 * trí tồn...) thay cho dòng chữ cũ nằm trong bảng — không chiếm chỗ, không đẩy bảng
 * xuống, làm nhanh nhiều lần thì xếp chồng tối đa 3 cái.
 *
 * Cách dùng ở bất kỳ đâu, không cần truyền state qua nhiều lớp:
 *   import { toast } from '../components/Toast.jsx';
 *   toast(t('...'));            // thành công
 *   toast(text, { kind: 'warn' }); // cảnh báo
 *   toast(text, { action: { label, onClick } }); // có nút "Hoàn tác"
 *
 * <ToastHost /> được gắn một lần ở tầng trên cùng của ứng dụng.
 */
let pushExternal = null;
let seq = 0;

export const toast = (text, options = {}) => {
  if (!text) return;
  pushExternal?.({ id: ++seq, text, ...options });
};

const MAX_VISIBLE = 3;
const ICONS = {
  ok: CheckCircle2,
  warn: TriangleAlert,
  info: Info,
};

export function ToastHost() {
  const [items, setItems] = useState([]);
  const timers = useRef(new Map());

  const dismiss = useCallback((id) => {
    const timer = timers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
    /* Đánh dấu đang trượt ra, hết hiệu ứng mới gỡ khỏi danh sách. */
    setItems((current) => current.map((row) => (row.id === id ? { ...row, leaving: true } : row)));
    setTimeout(() => setItems((current) => current.filter((row) => row.id !== id)), 220);
  }, []);

  const push = useCallback((item) => {
    setItems((current) => [...current.filter((row) => !row.leaving), item].slice(-MAX_VISIBLE));
    const timer = setTimeout(() => dismiss(item.id), item.duration ?? 4200);
    timers.current.set(item.id, timer);
  }, [dismiss]);

  useEffect(() => {
    const pending = timers.current;
    pushExternal = push;
    return () => {
      pushExternal = null;
      pending.forEach((timer) => clearTimeout(timer));
      pending.clear();
    };
  }, [push]);

  if (!items.length) return null;

  return (
    <div className="toast-host" role="status" aria-live="polite">
      {items.map((item) => {
        const kind = item.kind === 'warn' || item.kind === 'info' ? item.kind : 'ok';
        const Icon = ICONS[kind];
        return (
          <div key={item.id} className="toast-item" data-kind={kind} data-leaving={!!item.leaving}>
            <Icon size={16} className="toast-icon" />
            <span className="toast-text">{item.text}</span>
            {item.action && (
              <button
                type="button"
                className="toast-action"
                onClick={() => {
                  dismiss(item.id);
                  item.action.onClick?.();
                }}
              >
                {item.action.label}
              </button>
            )}
            <button
              type="button"
              className="toast-close"
              onClick={() => dismiss(item.id)}
              aria-label="Đóng"
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export default ToastHost;
