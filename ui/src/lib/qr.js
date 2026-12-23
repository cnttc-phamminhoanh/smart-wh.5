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
 * In ra dạng ĐƯỜNG DẪN (`…/?o=GIF3-A1-1-1`) chứ không phải chữ trơn, vì:
 * - camera mặc định của điện thoại chỉ bật gợi ý mở khi mã là đường dẫn; mã chữ trơn thì
 *   nhiều máy "thấy mà không làm gì", người dùng tưởng mã hỏng;
 * - quét bằng camera là mở thẳng app đúng ô đó;
 * - app vẫn tự đọc được cả hai kiểu (xem `parseLoc`).
 * Không có địa chỉ trang (chạy ngoài trình duyệt) thì lùi về dạng `SWH:<mã ô>`.
 */
export const qrPayload = (loc, base = globalThis.location?.origin ?? '') => (
  base ? `${base}/?o=${encodeURIComponent(loc)}` : `${QR_PREFIX}${loc}`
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
 * Máy ảnh điện thoại (nhất là app camera mặc định của iOS/Android) chuẩn hóa trắng theo
 * ánh sáng phòng nên mực màu dễ bị "bạc" và không nhận ra mã. Dùng đen thì mã đọc được ở
 * mọi điều kiện sáng; màu nhận diện kho giữ ở vạch màu phía trên tem.
 */
const QR_INK = '#101010';

/**
 * Sinh mã QR dạng SVG (chuỗi).
 *
 * Các ô dữ liệu gộp thành từng vệt ngang nên file rất nhẹ và in ra sắc cạnh vì là vector.
 * Ba ô định vị ở góc vẽ vuông đúng chuẩn (không bo tròn): máy ảnh dò ô định vị theo tỉ lệ
 * 1:1:3:1:1, bo góc là nguyên nhân phổ biến khiến điện thoại không đọc được.
 *
 * - `mm`: cạnh của mã QR.
 * - `quiet`: vùng trắng chung quanh, tính theo số ô. Chuẩn yêu cầu 4 ô — để 1 ô thì nhiều
 *   máy ảnh không tìm thấy mã khi tem nằm sát chữ hoặc sát mép kệ.
 * - `level`: mức sửa lỗi. Q chịu được ~25% diện tích bị bẩn/xước, đủ cho tem dán ngoài kệ.
 */
export const qrSvg = (text, { mm = 18, quiet = 4, color = QR_INK, level = 'Q' } = {}) => {
  const qr = QRCode.create(text, { errorCorrectionLevel: level });
  const size = qr.modules.size;
  const data = qr.modules.data;

  /* Mọi ô đen (kể cả ô định vị) gộp thành vệt ngang, vẽ đúng từng ô — không bo góc, không nắn. */
  let path = '';
  for (let y = 0; y < size; y += 1) {
    let x = 0;
    while (x < size) {
      if (!data[y * size + x]) {
        x += 1;
        continue;
      }
      let run = 1;
      while (x + run < size && data[y * size + x + run]) run += 1;
      path += `M${x} ${y}h${run}v1h-${run}z`;
      x += run;
    }
  }

  const box = size + quiet * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${box} ${box}" width="${mm}mm" height="${mm}mm" shape-rendering="crispEdges">`
    + `<rect width="${box}" height="${box}" fill="#ffffff"/>`
    + `<g transform="translate(${quiet} ${quiet})">`
    + (path ? `<path d="${path}" fill="${color}"/>` : '')
    + '</g></svg>';
};

/* Khổ giấy A4 và lề in: chừa 8mm mỗi cạnh để máy in phổ thông không cắt mất mép tem. */
export const A4 = { w: 210, h: 297, margin: 8 };
const USABLE = { w: A4.w - A4.margin * 2, h: A4.h - A4.margin * 2 };

/** Số cột / số hàng vừa khít khổ in, tính từ kích thước tem. */
const fitGrid = (w, h, gap) => ({
  cols: Math.max(1, Math.floor((USABLE.w + gap) / (w + gap))),
  rows: Math.max(1, Math.floor((USABLE.h + gap) / (h + gap))),
});

const makePreset = (id, w, h, gap, qr) => {
  const { cols, rows } = fitGrid(w, h, gap);
  return { id, w, h, gap, qr, cols, rows, perPage: cols * rows };
};

/**
 * Bốn cỡ tem cho quản trị chọn:
 * - nho / vua / to: in nhiều tem một tờ cho nhanh.
 * - sau: đúng 6 tem một tờ A4 (2 cột × 3 hàng, tem 95 × 91mm) — tem to, dễ quét và dễ đọc.
 */
export const LABEL_PRESETS = [
  makePreset('nho', 38, 22, 2, 13),
  makePreset('vua', 45, 27, 3, 16.5),
  makePreset('to', 60, 35, 3, 23),
  makePreset('sau', 95, 91, 3, 70),
];

export const presetById = (id) => LABEL_PRESETS.find((item) => item.id === id) ?? LABEL_PRESETS[3];

/** Màu nhấn theo kho — trùng tông với sơ đồ kho để nhìn tem là biết kho nào. */
export const WH_TONES = { F3: '#7c5cff', F7: '#12a37c', F10: '#f2683c' };

/**
 * CSS của tờ tem. Dùng chung cho cả bản xem trước trong app và bản in ở cửa sổ mới,
 * nhờ vậy cái nhìn thấy đúng là cái in ra.
 *
 * Tem chỉ gồm mã QR và một dòng mã ô (ví dụ `GIF10-A1-1-1`) cho gọn, dễ quét, dễ đọc.
 * Vạch màu mảnh ở cạnh trên cho biết tem thuộc kho nào.
 */
export const LABEL_CSS = `
.qrp-paper{width:210mm;height:297mm;padding:8mm;box-sizing:border-box;background:#fff;color:#141020}
.qrp-grid{width:194mm;height:281mm;display:grid;grid-template-columns:repeat(var(--cols),var(--w));grid-auto-rows:var(--h);gap:var(--gap);align-content:start;justify-content:start}
.qrp-lb-wrap{display:block;min-width:0;height:100%}
.qrp-lb{position:relative;box-sizing:border-box;width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1.2mm;padding:2.4mm 1.4mm 1.2mm;border:.25mm solid #e7dff5;border-radius:1.8mm;background:#fff;overflow:hidden;break-inside:avoid}
.qrp-lb:before{content:"";position:absolute;left:0;right:0;top:0;height:1.3mm;background:var(--tone,#7c5cff)}
.qrp-lb-qr{flex:none;width:var(--qr);height:var(--qr);display:block}
.qrp-lb-qr svg{display:block;width:100%;height:100%}
.qrp-lb-code{font-family:"Consolas","SF Mono",monospace;font-size:5.8pt;font-weight:700;letter-spacing:.02em;color:#2b1c46;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.qrp-lb[data-size=to]{padding:3.2mm 2mm 1.8mm;gap:1.6mm;border-radius:2.2mm}
.qrp-lb[data-size=to]:before{height:1.8mm}
.qrp-lb[data-size=to] .qrp-lb-code{font-size:9pt}
.qrp-lb[data-size=sau]{gap:2.6mm;padding:4.6mm 3mm 3.2mm;border:.3mm solid #e3d9f6;border-radius:2.8mm}
.qrp-lb[data-size=sau]:before{height:2.6mm}
.qrp-lb[data-size=sau] .qrp-lb-code{font-size:18pt;letter-spacing:.02em;color:#241436}
`;

/** Một tem: mã QR ở trên, một dòng mã ô ở dưới. */
export const labelHtml = ({ loc, tone, size = 'vua', qr = 18 }) => (
  `<div class="qrp-lb" data-size="${size}" style="--tone:${tone};--qr:${qr}mm">`
  + `<div class="qrp-lb-qr">${qrSvg(qrPayload(loc), { mm: qr })}</div>`
  + `<span class="qrp-lb-code">${loc}</span>`
  + '</div>'
);

/** Một tờ A4: lưới tem đúng số cột / hàng của cỡ tem đang chọn. */
export const pageHtml = (labels, preset, last = false) => {
  const vars = `--cols:${preset.cols};--w:${preset.w}mm;--h:${preset.h}mm;--gap:${preset.gap}mm;--qr:${preset.qr}mm`;
  const body = labels
    .map((label) => labelHtml({ ...label, size: preset.id, qr: preset.qr }))
    .join('');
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
