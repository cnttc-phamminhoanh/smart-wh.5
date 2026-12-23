import ExcelJS from 'exceljs';
import fs from 'node:fs';

/**
 * Sinh sơ đồ kho F10 từ file Excel "货架编码及分类摆放.xlsx".
 *
 * Thứ tự kệ lấy đúng theo sheet "F10货架编码": mỗi hàng trong sheet là một HÀNG KỆ ĐÔI
 * (mặt trái / mặt phải), ví dụ B14 ghép với C11, B13 với C10... Khối A đứng riêng trước,
 * cuối cùng là khối E và F nằm ở khu phụ bên phải. Nhờ vậy sơ đồ trên web xếp kệ giống
 * vị trí thật trong file, không phải xếp theo abc.
 */
const file = 'C:/Users/germt/OneDrive/Desktop/germton-service/smart-wh/货架编码及分类摆放.xlsx';
const out = 'C:/Users/germt/OneDrive/Desktop/germton-service/smart-wh/api/data/warehouse-f10.json';
const wb = new ExcelJS.stream.xlsx.WorkbookReader(file, {
  sharedStrings: 'cache', hyperlinks: 'ignore', styles: 'ignore', worksheets: 'emit',
});

const re = /^GIF10-([A-F]\d{1,2})-(\d{1,2})-(\d{1,3})$/;
const locs = new Map();

for await (const ws of wb) {
  if (ws.name !== 'F10货架编码') continue;
  for await (const row of ws) {
    row.eachCell({ includeEmpty: false }, (cell) => {
      const v = cell.value;
      let text = '';
      if (typeof v === 'string') text = v.trim();
      else if (v && typeof v === 'object') {
        if (v.richText) text = v.richText.map((t) => t.text).join('').trim();
        else if (typeof v.text === 'string') text = v.text.trim();
        else if (typeof v.result === 'string') text = v.result.trim();
      }
      const m = re.exec(text);
      if (m) locs.set(text, { rack: m[1], layer: Number(m[2]), slot: Number(m[3]) });
    });
  }
  break;
}

/* Mã kệ → tầng → các ô */
const byRack = new Map();
for (const info of locs.values()) {
  if (!byRack.has(info.rack)) byRack.set(info.rack, new Map());
  const layers = byRack.get(info.rack);
  if (!layers.has(info.layer)) layers.set(info.layer, new Set());
  layers.get(info.layer).add(info.slot);
}

const ZONES = {
  A: {
    name: 'Khu thành phẩm', nameEn: 'Finished goods zone', nameZh: '成品仓', mat: { vi: 'Thành phẩm', en: 'Finished goods', zh: '成品' },
  },
  /* Khu B theo bảng "F10-物料摆放分类" trong file là 衣架 (móc treo), không phải khu xếp container. */
  B: {
    name: 'Khu móc treo', nameEn: 'Hanger zone', nameZh: '衣架', mat: { vi: 'Móc treo', en: 'Hangers', zh: '衣架' },
  },
  C: {
    name: 'Khu thùng carton', nameEn: 'Carton zone', nameZh: '纸箱仓', mat: { vi: 'Thùng carton', en: 'Carton box', zh: '纸箱' },
  },
  D: {
    name: 'Bao bì phụ liệu', nameEn: 'Packing material zone', nameZh: '包材辅料', mat: { vi: 'Bao bì phụ liệu', en: 'Packing material', zh: '包材辅料' },
  },
  E: {
    name: 'Khu bán thành phẩm', nameEn: 'Semi-finished zone', nameZh: '半成品', mat: { vi: 'Bán thành phẩm', en: 'Semi-finished', zh: '半成品' },
  },
  F: {
    name: 'Khu vải', nameEn: 'Fabric zone', nameZh: '布料区', mat: { vi: 'Vải', en: 'Fabric', zh: '布料' },
  },
};

/**
 * Bố cục thật theo file: mỗi phần tử là một hàng kệ đôi [mặt trái, mặt phải].
 * - Khối A đứng trước (mỗi kệ một hàng, đúng thứ tự A1 → A15).
 * - Sau đó là các hàng đôi: C11/B14, C10/B13 … C1/B4, rồi D3/B3, D2/B2, D1/B1.
 * - Cuối cùng là khu phụ bên phải: E1 → E9 rồi F1.
 */
const ROWS = [];
for (let i = 1; i <= 15; i += 1) ROWS.push([`A${i}`, null]);
for (let i = 11; i >= 1; i -= 1) ROWS.push([`C${i}`, `B${i + 3}`]);
ROWS.push(['D3', 'B3'], ['D2', 'B2'], ['D1', 'B1']);
for (let i = 1; i <= 9; i += 1) ROWS.push([null, `E${i}`]);
ROWS.push([null, 'F1']);

const LEFT_COL = 1;
const RIGHT_COL = 17;
const maxSlots = Math.max(...[...byRack.values()].flatMap((layers) => [...layers.values()].flatMap((s) => [...s])));
const cols = maxSlots + 2;

const cellsOut = [];
const rackBlocks = [];
let r = 1;

const addRack = (code, col, index) => {
  if (!code || !byRack.has(code)) return;
  const layersMap = byRack.get(code);
  const zone = code.replace(/\d+$/, '');
  const layers = [...layersMap.keys()].sort((a, b) => a - b);
  const label = { r, c: col };
  r += 1;
  const levels = [];
  layers.forEach((layer) => {
    levels.push({ layer, r });
    [...layersMap.get(layer)].sort((a, b) => a - b).forEach((slot) => {
      cellsOut.push({
        loc: `GIF10-${code}-${layer}-${slot}`, rack: code, layer, slot, r, c: slot + col,
      });
    });
    r += 1;
  });
  const slotCount = Math.max(...layers.map((layer) => layersMap.get(layer).size));
  rackBlocks.push({
    code,
    zone,
    index,
    /* F10 đánh số ô từ trái sang phải ở cả hai mặt kệ, không soi gương như kho F3. */
    dir: 'ltr',
    label,
    levels,
    levelLabels: levels.map(({ layer, r: row }) => ({ layer, r: row, c: col, n: layer })),
    materials: [ZONES[zone].mat],
    slots: slotCount,
  });
};

let index = 0;
ROWS.forEach(([left, right]) => {
  const start = r;
  addRack(left, LEFT_COL, index);
  const afterLeft = r;
  r = start; // hai mặt của cùng một hàng kệ bắt đầu ở cùng dòng
  addRack(right, RIGHT_COL, index);
  r = Math.max(afterLeft, r) + 1;
  index += 1;
});

const zonesOut = Object.entries(ZONES)
  .filter(([code]) => [...byRack.keys()].some((rack) => rack.startsWith(code)))
  .map(([code, zone], zi) => ({
    code,
    name: zone.name,
    nameEn: zone.nameEn,
    nameZh: zone.nameZh,
    index: zi,
    racks: rackBlocks
      .filter((rack) => rack.zone === code)
      .map((rack) => ({ code: rack.code, zone: rack.zone, layers: rack.layers, slots: rack.slots, materials: rack.materials })),
  }));

const layout = {
  warehouse: 'F10',
  name: 'Kho F10',
  codePrefix: 'GIF10',
  zones: zonesOut,
  slots: cellsOut.length,
  map: {
    rows: r, cols, racks: rackBlocks, cells: cellsOut, areas: [],
  },
};

fs.writeFileSync(out, JSON.stringify(layout), 'utf8');
const order = rackBlocks
  .slice()
  .sort((a, b) => (a.label.c - b.label.c) || (a.label.r - b.label.r))
  .map((rack) => `${rack.code}@${rack.label.r}`);
console.log('cells:', cellsOut.length, 'racks:', rackBlocks.length, 'rows:', r, 'cols:', cols);
console.log('zones:', zonesOut.map((z) => `${z.code}:${z.racks.length}`).join(' '));
console.log('thứ tự:', order.join(' '));
console.log('size KB:', Math.round(fs.statSync(out).size / 1024));
