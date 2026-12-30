/*
 * Mã lỗi máy chủ trả về (`error.code`) → khoá i18n.
 * Không bao giờ nhét message tiếng Việt thô từ API ra giao diện: ngôn ngữ đang chọn
 * (VI/EN/ZH) phải hiển thị đúng bản dịch của mã lỗi đó.
 */
const ERR_KEY = {
  NETWORK: 'stock.err.network',
  TIMEOUT: 'stock.err.timeout',
  DB_OFF: 'stock.err.dbOff',
  DB_BUSY: 'stock.err.dbBusy',
  SLOT_FULL: 'stock.up.err.slotFull',
  BAD_PCT: 'stock.up.err.pct',
  BAD_LOCATION: 'stock.up.err.locUnknown',
  BAD_DATE: 'stock.up.err.badDate',
  ONE_SLOT_ONLY: 'stock.up.err.oneSlot',
  EMPTY: 'stock.up.err.empty',
  NOT_FOUND: 'stock.err.notFound',
};

/** Trả khoá i18n tương ứng mã lỗi; không khớp thì dùng khoá dự phòng. */
export const errKey = (error, fallbackKey) => ERR_KEY[error?.code] ?? fallbackKey;
