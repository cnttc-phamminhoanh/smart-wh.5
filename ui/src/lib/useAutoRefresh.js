import { useEffect, useRef } from 'react';

/**
 * Tự làm mới dữ liệu mà người dùng không phải bấm "Tải lại":
 * - quay lại tab trình duyệt / bấm vào cửa sổ ứng dụng → làm mới ngay;
 * - đang mở tab thì làm mới định kỳ.
 * Bỏ qua khi tab đang ẩn để không tốn truy vấn vô ích.
 */
export default function useAutoRefresh(refresh, { intervalMs = 30000, enabled = true, minGapMs = 3000 } = {}) {
  const handler = useRef(refresh);
  handler.current = refresh;

  useEffect(() => {
    if (!enabled) return undefined;

    let last = Date.now();
    const run = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - last < minGapMs) return;
      last = Date.now();
      handler.current?.();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') run();
    };

    const timer = setInterval(run, intervalMs);
    window.addEventListener('focus', run);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', run);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, intervalMs, minGapMs]);
}
