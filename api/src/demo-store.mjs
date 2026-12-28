import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');

const readJson = (name) =>
  JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));

let poRows = null;
let goodsTypes = null;
let countsByCode = null;
let stockTasks = null;
let stockPositions = null;
let issues = null;

const loadPoRows = () => {
  if (!poRows) poRows = readJson('po-list.demo.json');
  return poRows;
};

const loadGoodsTypes = () => {
  if (!goodsTypes) goodsTypes = readJson('goods-types.demo.json');
  return goodsTypes;
};

/** Việc chờ của hộp thông báo tồn kho: chọn ô kệ để trừ / chọn kho cho ô. */
const loadStockTasks = () => {
  if (!stockTasks) stockTasks = readJson('stock-tasks.demo.json');
  return stockTasks;
};

/** Các lô hiển thị trên bảng "Cập nhật vị trí tồn kho" ở chế độ mẫu. */
const loadStockPositions = () => {
  if (!stockPositions) stockPositions = readJson('stock-positions.demo.json');
  return stockPositions;
};

/** Phiếu phát liệu ở chế độ mẫu: danh sách + chi tiết từng phiếu. */
const loadIssues = () => {
  if (!issues) issues = readJson('issues.demo.json');
  return issues;
};

/**
 * Đếm sẵn số PO cho từng nhóm mã (một lần duy nhất) để gợi ý tìm kiếm trả về ngay.
 * Mỗi mã NPL chỉ cần cộng cho các tiền tố có trong danh mục bas_goods_type.
 */
const buildCounts = () => {
  const codes = new Set(loadGoodsTypes().map((item) => item.code.toUpperCase()));
  const counts = new Map();
  for (const row of loadPoRows()) {
    const matType = String(row.mat_type ?? '').toUpperCase();
    const max = Math.min(matType.length, 14);
    for (let length = 1; length <= max; length += 1) {
      const prefix = matType.slice(0, length);
      if (!codes.has(prefix)) continue;
      counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
    }
  }
  countsByCode = counts;
  return counts;
};

export const demoStore = {
  allRows: loadPoRows,
  allGoodsTypes: loadGoodsTypes,
  countByPrefix: (code) => {
    if (!countsByCode) buildCounts();
    return countsByCode.get(String(code ?? '').toUpperCase()) ?? 0;
  },
  allStockTasks: loadStockTasks,
  allStockPositions: () => loadStockPositions()?.rows ?? [],
  allIssues: loadIssues,
  isReady: () => fs.existsSync(path.join(DATA_DIR, 'po-list.demo.json')),
};
