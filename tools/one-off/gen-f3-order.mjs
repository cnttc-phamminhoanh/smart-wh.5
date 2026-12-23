/**
 * Xếp lại thứ tự dãy kệ kho F3 cho giống bản vẽ trong file Excel:
 * mỗi giá đôi (hai mặt quay ra hai lối đi) đứng ngang hàng nhau,
 * và khu kệ sắt G vẫn nằm cuối làn trái.
 * Chỉ đổi toạ độ dãy (r, c) và dời toạ độ ô theo — mã dãy, mã ô, số ô giữ nguyên.
 */
import fs from 'node:fs';

const FILE = 'C:/Users/germt/OneDrive/Desktop/germton-service/smart-wh/api/data/warehouse-f3.json';

/** Mỗi dòng = một giá đôi: [mặt làn trái, mặt làn phải]. null = bên đó không có mặt kệ. */
const PAIRS = [
  ['A1', 'A2'],
  ['A3', 'A4'],
  ['A5', 'A6'],
  ['A7', 'A8'],
  ['B1', 'C1'],
  ['B2', 'C2'],
  ['B3', 'C3'],
  ['B4', 'C4'],
  /* C5, C6 không có mặt kệ đối diện (khu B chỉ có B1–B4) nên bên làn trái để trống
     hai hàng — UI tự chèn khoảng trống cho hai bên vẫn thẳng hàng. */
  [null, 'C5'],
  [null, 'C6'],
  ['D18', 'D14'],
  ['D17', 'D13'],
  ['D16', 'D12'],
  ['D15', 'D11'],
  [null, 'D10'],
  [null, 'D9'],
  [null, 'D8'],
  [null, 'D7'],
  [null, 'D6'],
  [null, 'D5'],
  [null, 'D4'],
  [null, 'D3'],
  [null, 'D2'],
  [null, 'D1'],
];

const ROW_GAP = 10;
const FIRST_ROW = 10;
const LEFT_COL = 1;
const RIGHT_COL = 33;

const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const racks = data.map.racks;
const byCode = new Map(racks.map((rack) => [rack.code, rack]));

const placed = new Set();
PAIRS.forEach(([leftCode, rightCode], index) => {
  const r = FIRST_ROW + index * ROW_GAP;
  if (leftCode) {
    const rack = byCode.get(leftCode);
    if (!rack) throw new Error(`không thấy dãy ${leftCode}`);
    rack.label = { r, c: LEFT_COL };
    placed.add(leftCode);
  }
  if (rightCode) {
    const rack = byCode.get(rightCode);
    if (!rack) throw new Error(`không thấy dãy ${rightCode}`);
    rack.label = { r, c: RIGHT_COL };
    placed.add(rightCode);
  }
});

const notPlaced = racks.filter((rack) => !placed.has(rack.code));
console.log('dãy ngoài bảng giá đôi:', notPlaced.map((rack) => rack.code).join(', ') || '(không có)');

const cellsByRack = new Map();
data.map.cells.forEach((cell) => {
  const list = cellsByRack.get(cell.rack);
  if (list) list.push(cell);
  else cellsByRack.set(cell.rack, [cell]);
});

const before = new Map(racks.map((rack) => [rack.code, rack.label.r]));
racks.forEach((rack) => {
  const delta = rack.label.r - before.get(rack.code);
  if (!delta) return;
  (cellsByRack.get(rack.code) ?? []).forEach((cell) => { cell.r += delta; });
  (rack.levels ?? []).forEach((level) => { level.r += delta; });
  (rack.levelLabels ?? []).forEach((label) => { label.r += delta; });
});

const maxRow = data.map.cells.reduce((max, cell) => Math.max(max, cell.r), 0);
data.map.rows = maxRow + 4;

fs.writeFileSync(FILE, JSON.stringify(data));
console.log('đã ghi. rows =', data.map.rows, '| cells =', data.map.cells.length, '| racks =', racks.length);

const lane = (rack) => (rack.label.c <= 16 ? 'LEFT' : 'RIGHT');
for (const side of ['LEFT', 'RIGHT']) {
  const list = racks.filter((rack) => lane(rack) === side).sort((a, b) => a.label.r - b.label.r);
  console.log(`\n${side} (${list.length}):`);
  console.log(list.map((rack) => `${rack.code}@r${rack.label.r}`).join('  '));
}
