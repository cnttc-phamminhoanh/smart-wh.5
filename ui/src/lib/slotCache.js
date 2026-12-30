import { api } from '../api.js';

/**
 * Nhớ dữ liệu sơ đồ của từng kho (danh sách PO theo ô + mức đầy) trong bộ nhớ trang.
 *
 * Vì sao cần: bấm một ô trong dải "ô cùng lô" trước đây làm cả khung chi tiết bị dựng lại
 * (mất nội dung → hiện khung chờ → nội dung thật cao/thấp khác nhau) nên mắt thấy giật.
 * Có bộ nhớ này thì mở ô nào đã biết là có dữ liệu ngay khung hình đầu.
 */
const TTL = 30 * 1000;
const store = new Map(); // wh -> { at, data }
const inflight = new Map(); // wh -> Promise

export function cachedWh(wh) {
  const hit = store.get(wh);
  return hit && Date.now() - hit.at < TTL ? hit.data : null;
}

/** Lấy dữ liệu một kho; có bản còn mới thì trả ngay, không thì gọi máy chủ (gộp lời gọi trùng). */
export function loadWh(wh, { force = false } = {}) {
  const hit = cachedWh(wh);
  if (hit && !force) return Promise.resolve(hit);
  if (inflight.has(wh)) return inflight.get(wh);
  const job = api.warehouse(wh)
    .then((data) => {
      store.set(wh, { at: Date.now(), data });
      inflight.delete(wh);
      return data;
    })
    .catch((err) => {
      inflight.delete(wh);
      throw err;
    });
  inflight.set(wh, job);
  return job;
}

/** Nạp trước kho của các ô sắp bấm, để cú bấm sau không phải chờ. */
export function primeWh(wh) {
  if (!wh || cachedWh(wh)) return;
  loadWh(wh).catch(() => {});
}

/** Xoá bộ nhớ sau khi dữ liệu vừa thay đổi (bỏ PO, chuyển PO, đổi mức đầy). */
export function invalidateWh(wh) {
  if (wh) store.delete(wh);
  else store.clear();
}
