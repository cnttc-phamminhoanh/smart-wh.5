import fs from 'node:fs';

/**
 * Sinh sơ đồ kho F7.
 *
 * F7 là kho một tầng: 11 dãy kệ đứng cạnh nhau (F7-1 … F7-11), mỗi dãy 20 ô,
 * KHÔNG có tầng. Mã ô in trên kệ giống bản vẽ tay của kho: `F7-1-1` … `F7-11-20`
 * (kho - dãy - ô), nên mã lưu trong hệ thống dùng đúng chuỗi đó để người xếp hàng
 * đọc trên màn hình khớp với nhãn dán ngoài kệ.
 *
 * Sơ đồ trên web xếp 11 dãy thành một làn dọc (mỗi dãy một thẻ), đúng thứ tự
 * trái → phải của bản vẽ.
 */
const RACKS = 11;
const SLOTS = 20;
/* Mỗi hàng chỉ bày 10 ô, 20 ô của một dãy thành 2 hàng cho dễ nhìn. */
const PER_ROW = 10;
const out = 'C:/Users/germt/OneDrive/Desktop/germton-service/smart-wh/api/data/warehouse-f7.json';

const MATERIAL = { vi: 'Hàng hóa', en: 'Goods', zh: '货物' };
const ZONE = {
  code: 'A',
  name: 'Khu để hàng',
  nameEn: 'Storage zone',
  nameZh: '存放区',
  index: 0,
};

const cells = [];
const racks = [];

for (let rack = 1; rack <= RACKS; rack += 1) {
  const code = `F7-${rack}`;
  racks.push({
    code,
    zone: ZONE.code,
    index: rack - 1,
    /* Đánh số ô từ trái sang phải, giống chiều ghi trên bản vẽ. */
    dir: 'ltr',
    label: { r: rack, c: 1 },
    levels: [{ layer: 1, r: rack }],
    levelLabels: [{ layer: 1, r: rack, c: 1, n: 1 }],
    materials: [MATERIAL],
    slots: SLOTS,
    perRow: PER_ROW,
  });
  for (let slot = 1; slot <= SLOTS; slot += 1) {
    cells.push({
      loc: `${code}-${slot}`, rack: code, layer: 1, slot, r: rack, c: slot + 1,
    });
  }
}

const layout = {
  warehouse: 'F7',
  name: 'Kho F7',
  codePrefix: 'F7',
  zones: [{
    code: ZONE.code,
    name: ZONE.name,
    nameEn: ZONE.nameEn,
    nameZh: ZONE.nameZh,
    index: ZONE.index,
    racks: racks.map((rack) => ({
      code: rack.code,
      zone: rack.zone,
      layers: 1,
      slots: SLOTS,
      perRow: PER_ROW,
      materials: rack.materials,
    })),
  }],
  slots: cells.length,
  map: {
    rows: RACKS, cols: SLOTS + 2, racks, cells, areas: [],
  },
};

fs.writeFileSync(out, JSON.stringify(layout), 'utf8');
console.log('ô:', cells.length, 'dãy:', racks.length, 'size KB:', Math.round(fs.statSync(out).size / 1024));
console.log('mã ô đầu/cuối:', cells[0].loc, cells[cells.length - 1].loc);
