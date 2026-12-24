import QRCode from 'qrcode';

/**
 * Nhãn QR dán lên ô kệ.
 *
 * Mã trong tem là `SWH:<mã ô>`, ví dụ `SWH:GIF3-A1-2-5`. Thêm tiền tố để lúc quét
 * (điện thoại hay máy quét) phân biệt được tem của hệ thống với mã vạch hàng hóa khác.
 *
 * Toàn bộ kích thước tính bằng mm để tờ in trên giấy A4 luôn đúng tỉ lệ thật.
 */
export const QR_PREFIX = 'SWH:';

/** Dạng mã ô kệ, giống máy chủ để tự kiểm tra trước khi hỏi máy chủ. */
const LOC_RE = /^(?:GIF(?:3|10)-[A-G]\d{1,2}-\d{1,2}-\d{1,3}|F7-\d{1,2}-\d{1,3})$/;

/**
 * Nội dung nhét vào mã QR của một ô kệ.
 *
 * In ra dạng ĐƯỜNG DẪN (`…/?o=GIF3-A1-1-1`) chứ không phải chữ trơn, vì camera mặc định
 * của điện thoại chỉ bật gợi ý mở khi mã là đường dẫn. Địa chỉ trang do người in chọn
 * (`base`) — không lấy cứng từ trình duyệt, để in từ máy dev vẫn ra mã đúng tên miền thật.
 */
export const qrPayload = (loc, base = '') => (
  base ? `${base.replace(/\/+$/, '')}/?o=${encodeURIComponent(loc)}` : `${QR_PREFIX}${loc}`
);

/**
 * Đọc mã ô kệ từ chuỗi quét được: chấp nhận đường dẫn `…/?o=GIF3-A1-1-1`,
 * chữ có tiền tố `SWH:`, hoặc đúng mã ô. Không khớp thì trả chuỗi rỗng.
 */
export const parseLoc = (raw) => {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  const fromQuery = /[?&]o=([A-Za-z0-9-]+)/.exec(text);
  const tail = text.replace(/^SWH:/i, '').split(/[?#]/)[0].split('/').filter(Boolean).pop() ?? '';
  const candidate = (fromQuery?.[1] ?? tail).toUpperCase();
  return LOC_RE.test(candidate) ? candidate : '';
};

/**
 * Màu mực của mã QR: đen gần tuyệt đối.
 *
 * Máy ảnh điện thoại chuẩn hóa trắng theo ánh sáng phòng nên mực màu dễ bị "bạc" và không
 * nhận ra mã. Dùng đen thì mã đọc được ở mọi điều kiện sáng.
 */
const QR_INK = '#101010';

/* Mỗi nội dung chỉ cần sinh một lần: bản xem trước và bản in dùng chung kết quả.
   In cả kho vài nghìn tem mà không có bộ nhớ này thì mỗi tem bị tính lại 2 lần. */
const svgCache = new Map();

/**
 * Sinh mã QR dạng SVG (chuỗi).
 *
 * Các ô dữ liệu gộp thành từng vệt ngang nên chuỗi rất nhẹ và in ra sắc cạnh vì là vector.
 * Ba ô định vị ở góc vẽ vuông đúng chuẩn (không bo tròn).
 *
 * - `mm`: cạnh của mã QR.
 * - `quiet`: vùng trắng chung quanh, tính theo số ô. Để 2 ô là mức đủ để máy đọc mà mã
 *   vẫn to; tem đã có lề trắng riêng nên không cần 4 ô như chuẩn tối thiểu.
 * - `level`: mức sửa lỗi. M (~15%) là mức cân bằng: mã gọn, in nhanh, vẫn đọc tốt khi tem
 *   bị xước nhẹ. Q (~25%) cho mã to hơn ~30% nên chỉ dùng khi tem ở nơi rất bẩn.
 */
export const qrSvg = (text, { mm = 18, quiet = 2, color = QR_INK, level = 'M' } = {}) => {
  const key = `${level}|${quiet}|${mm}|${color}|${text}`;
  const hit = svgCache.get(key);
  if (hit) return hit;

  const qr = QRCode.create(text, { errorCorrectionLevel: level });
  const size = qr.modules.size;
  const data = qr.modules.data;

  /* Mọi ô đen (kể cả ô định vị) gộp thành vệt ngang, vẽ đúng từng ô — không bo góc, không nắn. */
  const parts = [];
  for (let y = 0; y < size; y += 1) {
    let x = 0;
    while (x < size) {
      if (!data[y * size + x]) {
        x += 1;
        continue;
      }
      let run = 1;
      while (x + run < size && data[y * size + x + run]) run += 1;
      parts.push(`M${x} ${y}h${run}v1h-${run}z`);
      x += run;
    }
  }

  const box = size + quiet * 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${box} ${box}" width="${mm}mm" height="${mm}mm" shape-rendering="crispEdges">`
    + `<rect width="${box}" height="${box}" fill="#ffffff"/>`
    + `<g transform="translate(${quiet} ${quiet})">`
    + (parts.length ? `<path d="${parts.join('')}" fill="${color}"/>` : '')
    + '</g></svg>';

  if (svgCache.size > 12000) svgCache.clear();
  svgCache.set(key, svg);
  return svg;
};

/* Khổ giấy A4 và lề in: chừa 8mm mỗi cạnh để máy in phổ thông không cắt mất mép tem. */
export const A4 = { w: 210, h: 297, margin: 8 };
const USABLE = { w: A4.w - A4.margin * 2, h: A4.h - A4.margin * 2 };

/** Số cột/hàng gợi ý cho từng kiểu dùng, để bấm một lần là xong. */
export const GRID_PRESETS = [
  { id: 'a4-12', cols: 3, rows: 4 },
  { id: 'a4-24', cols: 4, rows: 6 },
  { id: 'a4-35', cols: 5, rows: 7 },
  { id: 'a4-48', cols: 6, rows: 8 },
];

export const clampCount = (value, min, max, fallback) => {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
};

/* Khoảng cách cho phép nửa mm: nếu làm tròn về số nguyên thì bấm mũi tên 0,5mm
   giá trị quay lại số cũ và ô nhập như bị "đơ". */
export const clampStep = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n * 2) / 2));
};

/**
 * Kích thước tem suy ra từ số cột / số hàng người dùng chọn.
 * Khoảng cách ngang và dọc chỉnh riêng: cột cách nhau bao nhiêu mm là chuyện của bề ngang,
 * hàng cách nhau bao nhiêu là chuyện của chiều cao, gộp một số thì không vừa ý được cả hai.
 */
export const buildGrid = ({ cols = 4, rows = 6, gapX = 1, gapY = 1 } = {}) => {
  const c = clampCount(cols, 1, 10, 4);
  const r = clampCount(rows, 1, 14, 6);
  const gx = clampStep(gapX, 0, 10, 1);
  const gy = clampStep(gapY, 0, 10, 1);
  const w = (USABLE.w - gx * (c - 1)) / c;
  const h = (USABLE.h - gy * (r - 1)) / r;
  /* Mã QR chiếm phần lớn tem; chừa chỗ cho dòng mã ô ở dưới và lề trong. */
  const qr = Math.max(8, Math.min(w - 3, h - 7));
  return {
    cols: c,
    rows: r,
    gapX: gx,
    gapY: gy,
    w: Math.round(w * 10) / 10,
    h: Math.round(h * 10) / 10,
    qr: Math.round(qr * 10) / 10,
    perPage: c * r,
  };
};

/** Màu nhấn theo kho — trùng tông với sơ đồ kho để nhìn tem là biết kho nào. */
export const WH_TONES = { F3: '#7c5cff', F7: '#12a37c', F10: '#f2683c' };

/**
 * CSS của tờ tem. Dùng chung cho bản xem trước trong app và bản in ở cửa sổ mới,
 * nhờ vậy cái nhìn thấy đúng là cái in ra.
 *
 * Tem gồm mã QR và một dòng mã ô (ví dụ `GIF10-A1-1-1`). Vạch màu mảnh ở cạnh trên cho
 * biết tem thuộc kho nào. Mọi kích thước lấy từ biến CSS do người chọn cột/hàng quyết định.
 */
export const LABEL_CSS = `
.qrp-paper{width:210mm;height:297mm;padding:8mm;box-sizing:border-box;background:#fff;color:#141020}
.qrp-grid{width:194mm;height:281mm;display:grid;grid-template-columns:repeat(var(--cols),var(--w));grid-auto-rows:var(--h);column-gap:var(--gapx);row-gap:var(--gapy);align-content:start;justify-content:start}
.qrp-lb-wrap{display:block;min-width:0;height:100%}
.qrp-lb{position:relative;box-sizing:border-box;width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:var(--lb-gap);padding:var(--lb-pad);border:var(--lb-line) solid #eee9f6;border-radius:var(--lb-radius);background:#fff;overflow:hidden;break-inside:avoid}
.qrp-lb-qr{flex:none;width:var(--qr);height:var(--qr);display:block}
.qrp-lb-qr svg{display:block;width:100%;height:100%}
.qrp-lb-code{font-family:"Consolas","SF Mono",monospace;font-size:var(--lb-code);font-weight:700;letter-spacing:.01em;color:#2b1c46;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;line-height:1.05}
.qrp-print-page{page-break-after:always;break-after:page}
.qrp-print-page.is-last{page-break-after:auto;break-after:auto}
`;

/**
 * Một tem: mã QR ở trên, một dòng mã ô ở dưới.
 * Các kích thước phụ (chữ, vạch màu, bo góc) suy ra từ chiều cao tem để tem nhỏ vẫn gọn,
 * tem lớn vẫn cân.
 */
export const labelHtml = ({ loc, grid, base }) => {
  const { h, w } = grid;
  /* Chữ mã ô nhỏ lại (20% chiều cao tem) để dồn chỗ cho mã QR. */
  const code = Math.max(4.2, Math.min(12, h * 0.2));
  /* Lề trong rất mảnh: tem không còn vạch màu nên mã QR được phép rộng gần hết tem. */
  const padY = Math.max(0.5, Math.min(2.2, h * 0.03));
  const padX = Math.max(0.5, Math.min(1.6, w * 0.02));
  const line = h > 40 ? 0.2 : 0.15;
  const radius = Math.max(1, Math.min(2.4, h * 0.04));
  const gap = Math.max(0.5, Math.min(2, h * 0.025));
  /* Chừa đủ chỗ cho dòng mã ô ở dưới. Tính theo mm từ cỡ chữ thật, nếu không mã QR
     chiếm hết chiều cao tem và dòng mã bị cắt mất (tem nhìn như không có nhãn). */
  const codeMm = code * 0.3528 * 1.2 + 0.2;
  const qr = Math.max(6, Math.min(w - padX * 2, h - padY * 2 - gap - codeMm));
  const vars = `--qr:${qr.toFixed(1)}mm;--lb-code:${code.toFixed(1)}pt;`
    + `--lb-pad:${padY.toFixed(1)}mm ${padX.toFixed(1)}mm;`
    + `--lb-line:${line}mm;--lb-radius:${radius.toFixed(1)}mm;`
    + `--lb-gap:${gap.toFixed(1)}mm`;
  return `<div class="qrp-lb" style="${vars}">`
    + `<div class="qrp-lb-qr">${qrSvg(qrPayload(loc, base), { mm: qr, quiet: 1 })}</div>`
    + `<span class="qrp-lb-code">${loc}</span>`
    + '</div>';
};

/** Một tờ A4: lưới tem đúng số cột / hàng đang chọn. */
export const pageHtml = (labels, grid, base, last = false) => {
  const vars = `--cols:${grid.cols};--w:${grid.w}mm;--h:${grid.h}mm;`
    + `--gapx:${grid.gapX}mm;--gapy:${grid.gapY}mm;--qr:${grid.qr}mm`;
  const body = labels.map((label) => labelHtml({ ...label, grid, base })).join('');
  return `<div class="qrp-paper qrp-print-page${last ? ' is-last' : ''}">`
    + `<div class="qrp-grid" style="${vars}">${body}</div></div>`;
};

/**
 * Cả tài liệu in: mỗi tờ A4 là một khối, ngắt trang sau mỗi khối.
 * In ở 100% (Actual size), không chọn "Fit to page", nếu không tem sẽ bị co lại.
 */
export const buildPrintDocument = ({ pages, title }) => `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><title>${title}</title>
<style>
@page{size:A4;margin:0}
html,body{margin:0;padding:0;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.qrp-print-page{page-break-after:always;break-after:page}
.qrp-print-page.is-last{page-break-after:auto;break-after:auto}
${LABEL_CSS}
</style></head><body>${pages.join('')}</body></html>`;
