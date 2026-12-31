import { createContext, useContext, useEffect } from 'react';

/**
 * Chế độ "tài khoản khách" (chỉ xem).
 *
 * Khách không được tải file, không bôi đen / sao chép chữ, không in, không chuột phải.
 * Đây là các chốt ở giao diện: chặn thao tác thường ngày, KHÔNG phải hàng rào tuyệt đối —
 * người rành máy vẫn mở được công cụ lập trình của trình duyệt. Muốn chắc thì chỉ mở
 * tài khoản khách trong mạng nội bộ (máy chủ đã chặn riêng việc này).
 */
const GuestContext = createContext(false);

export const useGuest = () => useContext(GuestContext);

/** Các phím tắt cần chặn: sao chép, cắt, lưu trang, in, chọn hết, xem mã nguồn. */
const BLOCK_KEYS = new Set(['c', 'x', 's', 'p', 'a', 'u']);

function useGuestShield(on) {
  useEffect(() => {
    const root = document.documentElement;
    if (!on) {
      delete root.dataset.guest;
      delete root.dataset.away;
      return undefined;
    }
    root.dataset.guest = '1';

    const stop = (event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    /* Ô gõ chữ (tìm kiếm, lọc) vẫn phải bôi đen / sửa được, chỉ chặn phần dữ liệu. */
    const inField = (event) => Boolean(
      event.target instanceof Element
      && event.target.closest('input, textarea, [contenteditable="true"]'),
    );
    const stopUnlessField = (event) => { if (!inField(event)) stop(event); };
    const onKey = (event) => {
      const key = String(event.key || '').toLowerCase();
      /* Trong ô gõ chữ vẫn cho copy/cắt/chọn hết/dán để sửa từ khoá tìm kiếm. */
      if (inField(event) && ['c', 'x', 'a', 'v'].includes(key)) return;
      if ((event.ctrlKey || event.metaKey) && BLOCK_KEYS.has(key)) stop(event);
      /* F12 / Ctrl+Shift+I: chặn cho có, người dùng vẫn mở được bằng menu trình duyệt. */
      if (key === 'f12' || ((event.ctrlKey || event.metaKey) && event.shiftKey && ['i', 'j', 'c'].includes(key))) stop(event);
    };
    /* Rời cửa sổ (mở công cụ chụp ảnh, đổi sang app khác) thì làm mờ nội dung.
       Chỉ là cách hạn chế chụp lén, không chặn được phím chụp màn hình của hệ điều hành.

       Trước đây chỉ bỏ mờ khi cửa sổ được focus LẠI và trang đang hiện — nếu người dùng
       quay về bằng cách bấm chuột (không phát sinh focus) hoặc lúc trang vừa bị ẩn,
       cờ "đi vắng" kẹt lại và cả giao diện mờ vĩnh viễn. Giờ bỏ mờ ngay khi có bất kỳ
       thao tác nào của người dùng (chạm, gõ phím, cửa sổ hiện lại). */
    const away = () => { root.dataset.away = '1'; };
    const back = () => { delete root.dataset.away; };
    const onVisibility = () => (document.hidden ? away() : back());

    document.addEventListener('copy', stopUnlessField, true);
    document.addEventListener('cut', stopUnlessField, true);
    document.addEventListener('contextmenu', stop, true);
    document.addEventListener('dragstart', stopUnlessField, true);
    document.addEventListener('selectstart', stopUnlessField, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', away);
    window.addEventListener('focus', back);
    document.addEventListener('pointerdown', back, true);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('copy', stopUnlessField, true);
      document.removeEventListener('cut', stopUnlessField, true);
      document.removeEventListener('contextmenu', stop, true);
      document.removeEventListener('dragstart', stopUnlessField, true);
      document.removeEventListener('selectstart', stopUnlessField, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', away);
      window.removeEventListener('focus', back);
      document.removeEventListener('pointerdown', back, true);
      document.removeEventListener('visibilitychange', onVisibility);
      delete root.dataset.guest;
      delete root.dataset.away;
    };
  }, [on]);
}

export function GuestProvider({ guest = false, children }) {
  useGuestShield(guest);
  return <GuestContext.Provider value={guest}>{children}</GuestContext.Provider>;
}
