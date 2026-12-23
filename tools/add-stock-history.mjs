/**
 * Bổ sung lot tồn kho cho 2 năm cũ (2024, 2023) trong api/data/warehouse-dashboard.json.
 *
 * Vì sao: trên dashboard có 4 năm (2026 → 2023). Hai năm 2023/2024 trước đây chỉ có con số
 * tổng (ước lượng) nên bấm vào thì bảng "Chi tiết tồn kho" trống. Script này nhân bản một phần
 * lot đang có, lùi ngày nhập kho về đúng năm cũ và cộng thêm số ngày tồn, để bảng có dòng thật.
 *
 * Chạy: node tools/add-stock-history.mjs     (chạy lại nhiều lần vẫn không nhân đôi)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const file = resolve(here, '../api/data/warehouse-dashboard.json');
const data = JSON.parse(readFileSync(file, 'utf8'));
const rows = data.stockDetail?.rows ?? [];

const base = rows.filter((row) => !row.synthetic);
if (!base.length) throw new Error('stockDetail.rows rỗng');

/** Mỗi năm cũ lấy 1/n số lot, giữ nguyên thứ tự để kết quả ổn định. */
const PLAN = [
  { year: 2024, every: 9 },
  { year: 2023, every: 21 },
];

const shift = (row, year, tag) => {
  const source = new Date(row.poWhDate);
  const month = String(source.getUTCMonth() + 1).padStart(2, '0');
  const day = String(source.getUTCDate()).padStart(2, '0');
  const yearsBack = 2026 - year;
  return {
    ...row,
    matLot: `${row.matLot}-${tag}`,
    poWhDate: `${year}-${month}-${day}`,
    days: (row.days ?? 0) + yearsBack * 365,
    synthetic: `history-${year}`,
  };
};

const added = [];
PLAN.forEach(({ year, every }) => {
  base.forEach((row, index) => {
    if (index % every !== 0) return;
    added.push(shift(row, year, String(year).slice(2)));
  });
});

data.stockDetail.rows = [...rows.filter((row) => row.synthetic), ...base, ...added];
writeFileSync(file, JSON.stringify(data), 'utf8');
console.log(`thêm ${added.length} lot lịch sử, tổng ${data.stockDetail.rows.length} dòng`);
