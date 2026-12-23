/**
 * Thêm 2 dãy C5, C6 (mỗi dãy 4 tầng × 16 ô = 64 ô) cho kho F3 theo yêu cầu,
 * để tổng khu C = 240 + 128 = 368 ô như bảng phân loại trong file Excel.
 * Chạy xong thì chạy tiếp gen-f3-order.mjs để xếp lại thứ tự làn.
 */
import fs from 'node:fs';

const FILE = 'C:/Users/germt/OneDrive/Desktop/germton-service/smart-wh/api/data/warehouse-f3.json';
const LAYERS = 4;
const SLOTS = 16;
const RIGHT_COL = 33;
const LEVEL_LABEL_COL = 32;
const MAT = [{ vi: 'Vải FR', en: 'FR fabric', zh: 'FR布料' }];

const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const zoneC = data.zones.find((zone) => zone.code === 'C');
const maxIndex = data.map.racks.reduce((max, rack) => Math.max(max, rack.index ?? 0), 0);

let added = 0;
['C5', 'C6'].forEach((code, order) => {
  if (data.map.racks.some((rack) => rack.code === code)) {
    console.log(`${code} đã có, bỏ qua`);
    return;
  }
  // Tạm đặt hàng: sau C4 (đổi lại ngay ở bước xếp thứ tự)
  const baseRow = 84 + order * 6;
  const levels = [];
  const levelLabels = [];
  for (let layer = 1; layer <= LAYERS; layer += 1) {
    levels.push({ layer, r: baseRow + layer - 1 });
    levelLabels.push({
      layer, r: baseRow + layer - 1, c: LEVEL_LABEL_COL, n: layer,
    });
  }
  data.map.racks.push({
    code,
    zone: 'C',
    index: maxIndex + 1 + order,
    dir: 'rtl',
    label: { r: baseRow, c: RIGHT_COL },
    levels,
    levelLabels,
    materials: MAT,
    slots: SLOTS,
  });
  for (let layer = 1; layer <= LAYERS; layer += 1) {
    for (let slot = 1; slot <= SLOTS; slot += 1) {
      data.map.cells.push({
        loc: `GIF3-${code}-${layer}-${slot}`,
        rack: code,
        layer,
        slot,
        r: baseRow + layer - 1,
        // dãy C đánh số từ phải sang như C1–C4
        c: LEVEL_LABEL_COL - slot,
      });
    }
  }
  zoneC.racks.push({ code, zone: 'C', slots: SLOTS, materials: MAT });
  added += 1;
});

if (added) {
  zoneC.slots = data.map.cells.filter((cell) => cell.rack.startsWith('C')).length;
  data.slots = data.map.cells.length;
  data.map.rows = data.map.cells.reduce((max, cell) => Math.max(max, cell.r), 0) + 4;
  fs.writeFileSync(FILE, JSON.stringify(data));
}
console.log('thêm dãy:', added, '| tổng ô:', data.slots, '| khu C:', zoneC.slots, 'ô |', zoneC.racks.map((r) => r.code).join(','));
