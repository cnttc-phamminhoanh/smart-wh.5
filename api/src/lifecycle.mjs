/**
 * "Hộp đen" của máy chủ API.
 *
 * Vì sao cần file này:
 * - Trước đây khi máy chủ chết, log chỉ còn đúng một dòng `Failed running 'src/server.mjs'`
 *   mà không nói vì sao: không có chỗ nào bắt lỗi toàn cục, cũng không ghi lại lúc tiến
 *   trình thoát. Người vận hành chỉ thấy "web đứng" mà không biết nguyên nhân.
 * - Nay mọi lỗi không được bắt ở đâu cả đều được ghi kèm mã lỗi, ngăn xếp và lượng RAM
 *   đang dùng; một dòng `[exit]` là dòng cuối cùng trước khi tiến trình tắt, nên lần sau
 *   chỉ cần xem cuối log là biết chuyện gì xảy ra.
 *
 * Ngoài ra còn hai đồng hồ đo giúp phân biệt hai kiểu "đứng" rất khác nhau:
 * - `[lag]`  : vòng lặp chính bị chặn (máy chủ còn sống nhưng không trả lời ai) — do một
 *              phép tính JS nặng, không phải do database.
 * - `[slow]` : một yêu cầu cụ thể chạy quá lâu (thường là câu SQL nặng).
 */
/** Ghi RAM hiện tại thành chuỗi ngắn gọn để đưa vào log. */
const memText = () => {
  const m = process.memoryUsage();
  const mb = (n) => `${Math.round(n / 1024 / 1024)}MB`;
  return `rss=${mb(m.rss)} heap=${mb(m.heapUsed)}/${mb(m.heapTotal)} ext=${mb(m.external)}`;
};

const stamp = () => new Date().toISOString();

/* Ngưỡng cảnh báo RAM: pm2 cấu hình khởi động lại khi vượt 512MB, nên cảnh báo từ 400MB
   để còn kịp nhìn thấy nó đang leo thang trước khi bị khởi động lại giữa chừng. */
const MEM_WARN_MB = Number(process.env.MEM_WARN_MB) > 0 ? Number(process.env.MEM_WARN_MB) : 400;
const MEM_LOG_MS = 5 * 60 * 1000;

export const installLifecycle = () => {
  /* Lỗi không ai bắt: ghi rõ rồi thoát với mã 1. Thoát hẳn là cố ý — tiến trình đã ở
     trạng thái không tin được nữa, để pm2 (hoặc công cụ giám sát) dựng lại sạch sẽ. */
  process.on('uncaughtException', (error) => {
    console.error(`[fatal] ${stamp()} lỗi không được bắt (uncaughtException):`, error?.stack || error);
    console.error(`[fatal] ${memText()}`);
    /* Chờ một nhịp để log kịp ra đĩa/terminal rồi mới thoát. */
    setTimeout(() => process.exit(1), 200);
  });

  /* Lời hứa bị từ chối mà không ai bắt: chỉ ghi log, KHÔNG thoát.
     Từ Node 15 trở đi việc này mặc định làm chết cả tiến trình; một lời hứa lạc ở chế độ
     nền không đáng để cả website ngừng phục vụ. */
  process.on('unhandledRejection', (reason) => {
    const detail = reason instanceof Error ? (reason.stack || reason.message) : String(reason);
    console.error(`[fatal] ${stamp()} lời hứa bị từ chối không ai bắt (unhandledRejection):`, detail);
    console.error(`[fatal] ${memText()}`);
  });

  /* Dòng cuối cùng của log: tiến trình thoát lúc nào, sau bao lâu, còn bao nhiêu RAM. */
  process.on('exit', (code) => {
    const up = Math.round(process.uptime());
    console.info(`[exit] ${stamp()} mã thoát=${code} đã chạy=${up}s ${memText()}`);
  });

  /* Cảnh báo của Node (ví dụ heap gần đầy) — mặc định bị in ra rất khó thấy. */
  process.on('warning', (warning) => {
    console.warn(`[warn] ${warning?.name}: ${warning?.message}`);
  });

  /* Đồng hồ RAM: 5 phút ghi một dòng, vượt ngưỡng thì cảnh báo ngay. */
  const memTimer = setInterval(() => {
    const rssMb = process.memoryUsage().rss / 1024 / 1024;
    if (rssMb >= MEM_WARN_MB) console.warn(`[mem] ${stamp()} RAM cao: ${memText()}`);
    else console.info(`[mem] ${stamp()} ${memText()}`);
  }, MEM_LOG_MS);
  memTimer.unref?.();

  /* Đồng hồ phát hiện vòng lặp chính bị chặn: mỗi 1 giây phải thức dậy đúng hẹn.
     Trễ quá 2 giây nghĩa là có phép tính JS đang chặn cả máy chủ (mọi yêu cầu xếp hàng). */
  let lastTick = Date.now();
  const lagTimer = setInterval(() => {
    const now = Date.now();
    const lag = now - lastTick - 1000;
    lastTick = now;
    if (lag >= 2000) console.warn(`[lag] ${stamp()} vòng lặp chính bị chặn ${lag}ms ${memText()}`);
  }, 1000);
  lagTimer.unref?.();

  console.info(`[api] hộp đen đã bật: cảnh báo RAM từ ${MEM_WARN_MB}MB, cảnh báo chặn vòng lặp từ 2000ms`);
};

/** Ngưỡng coi là "chậm" — dưới ngưỡng này không ghi để log không bị nhiễu. */
const SLOW_MS = Number(process.env.SLOW_REQ_MS) > 0 ? Number(process.env.SLOW_REQ_MS) : 3000;

/**
 * Ghi lại những yêu cầu chạy quá lâu. Khi người dùng báo "web đứng", câu hỏi đầu tiên luôn
 * là "đứng ở đâu": dòng log này trả lời đúng câu đó (đường dẫn nào, mất bao nhiêu giây).
 */
export const slowRequestLogger = (req, res, next) => {
  const started = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - started;
    if (ms >= SLOW_MS) {
      console.warn(`[slow] ${req.method} ${req.originalUrl} ${ms}ms → ${res.statusCode}`);
    }
  });
  next();
};
