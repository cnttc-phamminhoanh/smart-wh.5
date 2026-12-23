"""Chuyen file WH PO List.xlsx + bas_goods_type.csv thanh du lieu demo (JSON).

Chay: python tools/build-demo-data.py
Ket qua: api/data/po-list.demo.json, api/data/goods-types.demo.json
"""

import csv
import json
import os
from datetime import datetime

import openpyxl

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
XLSX = os.environ.get("WH_PO_XLSX") or os.path.join(ROOT, "WH PO List.xlsx")
GT_CSV = os.path.join(ROOT, "bas_goods_type.csv")

COLUMNS = [
    "po_no", "po_id", "mat_no", "mat_name", "mat_type", "mat_type_desc",
    "status_po", "po_qty", "temp_rcv_qty", "temp_foc_qty", "temp_rcv_date",
    "su_reply_date", "late_date", "pmc_date", "po_date", "gap_pmc_date",
    "total_fail_qty", "r_total_fail_qty",
]

DATE_COLUMNS = {"temp_rcv_date", "su_reply_date", "pmc_date", "po_date"}
NUM_COLUMNS = {
    "po_id", "po_qty", "temp_rcv_qty", "temp_foc_qty", "late_date",
    "gap_pmc_date", "total_fail_qty",
}


def to_iso(value):
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.replace(microsecond=0).isoformat()
    text = str(value).strip()
    if text in ("", "-", "NULL", "None"):
        return None
    for fmt in ("%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            return datetime.strptime(text, fmt).isoformat()
        except ValueError:
            continue
    return text


def to_number(value):
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return value
    text = str(value).strip()
    if text in ("", "-", "NULL", "None"):
        return None
    try:
        number = float(text)
    except ValueError:
        return None
    return int(number) if number.is_integer() else number


def to_text(value):
    if value is None:
        return ""
    return str(value).strip()


def build_po_rows():
    wb = openpyxl.load_workbook(XLSX, read_only=True, data_only=True)
    ws = wb.worksheets[0]
    raw = list(ws.iter_rows(values_only=True))
    header = raw[0]
    db_cols = raw[1]
    assert [to_text(c) for c in db_cols] == COLUMNS, f"Header lech: {db_cols}"

    rows = []
    for raw_row in raw[2:]:
        if raw_row[0] is None:
            continue
        item = {}
        for name, value in zip(COLUMNS, raw_row):
            if name in DATE_COLUMNS:
                item[name] = to_iso(value)
            elif name in NUM_COLUMNS:
                item[name] = to_number(value)
            elif name == "r_total_fail_qty":
                item[name] = round(float(value or 0), 2)
            else:
                item[name] = to_text(value)
        item["status_po"] = item["status_po"].replace("  ", " ").strip()
        rows.append(item)

    print(f"PO rows: {len(rows)}")
    return rows, [to_text(h) for h in header]


def build_goods_types(mat_types):
    """Danh muc nhom ma NPL: lay cac ma trong bas_goods_type co con nam trong PO list."""
    with open(GT_CSV, encoding="utf-8-sig", newline="") as handle:
        records = list(csv.reader(handle))

    catalog = {}
    for rec in records:
        if len(rec) < 26:
            continue
        code = rec[1].strip()
        if not code:
            continue
        catalog[code] = {
            "code": code,
            "name": rec[2].strip(),
            "parent": rec[9].strip() or None,
            "level": to_number(rec[25]) or 1,
        }

    # Chi giu cac ma la to tien (hoac chinh no) cua ma NPL dang co trong PO list.
    needed = set()
    for mat_type in mat_types:
        current = mat_type
        guard = 0
        while current and guard < 12:
            needed.add(current)
            node = catalog.get(current)
            current = node["parent"] if node else None
            guard += 1

    items = [catalog[code] for code in needed if code in catalog]
    items.sort(key=lambda item: (item["code"]))
    print(f"Goods types: {len(items)}")
    return items


def main():
    rows, _ = build_po_rows()
    mat_types = sorted({row["mat_type"] for row in rows if row["mat_type"]})
    goods = build_goods_types(mat_types)

    out_dir = os.path.join(ROOT, "api", "data")
    os.makedirs(out_dir, exist_ok=True)

    with open(os.path.join(out_dir, "po-list.demo.json"), "w", encoding="utf-8") as handle:
        json.dump(rows, handle, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(out_dir, "goods-types.demo.json"), "w", encoding="utf-8") as handle:
        json.dump(goods, handle, ensure_ascii=False, separators=(",", ":"))

    for name in ("po-list.demo.json", "goods-types.demo.json"):
        path = os.path.join(out_dir, name)
        print(name, round(os.path.getsize(path) / 1024, 1), "KB")


if __name__ == "__main__":
    main()
