"""Sinh sơ đồ kệ kho F3 (api/data/warehouse-f3.json) từ file Excel 货架编码及分类摆放.xlsx.

Cách dùng:
    python tools/build-warehouse-f3.py "đường-dẫn/货架编码及分类摆放.xlsx"

Đọc sheet "F3货架编码" — đây là sơ đồ người dùng vẽ theo thực tế: mỗi dãy kệ là một khối
4 dòng (tầng 1 → 4), cột C/AI ghi mã dãy, cột D/AH ghi "第n层", các ô bên cạnh là ô kệ
(GIF3-<dãy>-<tầng>-<ô>). Script giữ nguyên toạ độ dòng/cột để giao diện vẽ lại đúng vị trí,
đúng chiều đánh số (dãy A đánh từ trái sang, dãy C/D12–D14 đánh từ phải sang).

Kết quả: api/data/warehouse-f3.json gồm
  - zones / racks : dùng cho hộp thoại "Lên kệ" (chọn khu → dãy → tầng → ô)
  - map           : dùng cho trang sơ đồ (toạ độ từng ô, nhãn dãy, nhãn tầng, khu IQC)
Chạy lại lệnh trên khi file Excel thay đổi.
"""
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_SRC = ROOT / '货架编码及分类摆放.xlsx'
OUT = ROOT / 'api' / 'data' / 'warehouse-f3.json'

PATTERN = re.compile(r'^GIF3-([A-Z]+)(\d+)-(\d+)-(\d+)$')
RACK_CODE = re.compile(r'^[A-G]\d{1,2}$')
LEVEL_PATTERN = re.compile(r'^第\s*(\d)\s*层$')

# Nhóm hàng theo dãy kệ, lấy từ bảng "F3-物料摆放分类" (sheet 货架总清单)
RACK_MATERIALS = {
    'A': ['Vải thường'],
    'B': ['Vải bo'],
    'C': ['Vải FR'],
    'D1': ['RFID sticker', 'Hộp đồ chơi', 'Giác hút trong', 'Ống lắc', 'Lục lạc', 'Còi', 'Dây dệt đồ chơi', 'Khoen tam giác', 'Yếm dãi'],
    'D2': ['Cúc', 'Khóa kéo', 'Đầu khóa kéo'],
    'D3': ['Cúc', 'Khóa kéo', 'Đầu khóa kéo'],
    'D4': ['Chun', 'Dây trong', 'Dây dệt', 'Khoen dây dệt', 'Gai dính'],
    'D5': ['Chỉ vớ'],
    'D6': ['Nhãn chính (main label)', 'Nhãn ép', 'Nhãn treo', 'Tem dán'],
    'D7': ['Nhãn chính (main label)', 'Nhãn ép', 'Nhãn treo', 'Tem dán'],
    'D8': ['Chỉ may'],
    'D9': ['Chỉ may'],
    'D10': ['Chỉ may'],
    'D11': ['Chỉ may'],
}

# Tên nhóm hàng 3 thứ tiếng (vi / en / zh) — dùng cho nhãn khu và nhãn dãy kệ
MATERIAL_LABELS = {
    'Vải thường': ('Regular fabric', '普通布料'),
    'Vải bo': ('Rib fabric', '罗纹布料'),
    'Vải FR': ('FR fabric', 'FR布料'),
    'RFID sticker': ('RFID sticker', 'RFID贴纸'),
    'Hộp đồ chơi': ('Toy box', '玩具盒'),
    'Giác hút trong': ('Inner suction cup', '内吸盘'),
    'Ống lắc': ('Shaker tube', '摇铃管'),
    'Lục lạc': ('Rattle', '摇铃'),
    'Còi': ('Whistle', '哨子'),
    'Dây dệt đồ chơi': ('Toy woven cord', '玩具织带'),
    'Khoen tam giác': ('Triangle ring', '三角环'),
    'Yếm dãi': ('Bib', '围兜'),
    'Cúc': ('Button', '纽扣'),
    'Khóa kéo': ('Zipper', '拉链'),
    'Đầu khóa kéo': ('Zipper slider', '拉链头'),
    'Chun': ('Elastic band', '橡筋'),
    'Dây trong': ('Inner cord', '内绳'),
    'Dây dệt': ('Woven tape', '织带'),
    'Khoen dây dệt': ('Tape ring', '织带扣'),
    'Gai dính': ('Hook & loop', '魔术贴'),
    'Chỉ vớ': ('Sock yarn', '袜子线'),
    'Nhãn chính (main label)': ('Main label', '主唛'),
    'Nhãn ép': ('Heat-transfer label', '烫唛'),
    'Nhãn treo': ('Hang tag', '吊牌'),
    'Tem dán': ('Sticker', '贴纸'),
    'Chỉ may': ('Sewing thread', '车缝线'),
}

ZONES = {
    'A': {'name': 'Khu vải thường', 'nameEn': 'Regular fabric zone', 'nameZh': '普通布料区'},
    'B': {'name': 'Khu vải bo', 'nameEn': 'Rib fabric zone', 'nameZh': '罗纹布料区'},
    'C': {'name': 'Khu vải FR', 'nameEn': 'FR fabric zone', 'nameZh': 'FR布料区'},
    'D': {'name': 'Khu phụ liệu may', 'nameEn': 'Sewing accessories zone', 'nameZh': '车缝辅料区'},
    'G': {'name': 'Kệ sắt dự phòng', 'nameEn': 'Spare rack zone', 'nameZh': '临时备用铁架重叠区'},
}


def material_entry(name):
    en, zh = MATERIAL_LABELS.get(name, (name, name))
    return {'vi': name, 'en': en, 'zh': zh}


def read_sheet(src):
    wb = openpyxl.load_workbook(src, data_only=True)
    ws = wb['F3货架编码']

    cells = {}                                 # loc -> thông tin ô
    rack_labels = {}                           # mã dãy -> ô nhãn
    level_labels = {}                          # (dòng, cột) -> số tầng
    areas = []                                 # khu chức năng (IQC…)

    for row in ws.iter_rows():
        for cell in row:
            value = cell.value
            if not isinstance(value, str):
                continue
            text = value.strip()
            match = PATTERN.match(text)
            if match:
                zone, rack_no, layer, slot = match.groups()
                rack = f'{zone}{int(rack_no)}'
                loc = f'GIF3-{rack}-{int(layer)}-{int(slot)}'
                # file có vài ô trùng (cùng mã vẽ 2 chỗ) — giữ chỗ xuất hiện đầu tiên
                cells.setdefault(loc, {'rack': rack, 'layer': int(layer), 'slot': int(slot),
                                       'r': cell.row, 'c': cell.column})
                continue
            level = LEVEL_PATTERN.match(text)
            if level:
                level_labels[(cell.row, cell.column)] = int(level.group(1))
                continue
            if RACK_CODE.match(text) and cell.column in (3, 35):
                rack_labels.setdefault(text, {'r': cell.row, 'c': cell.column})

    for merged in ws.merged_cells.ranges:
        top_left = ws.cell(row=merged.min_row, column=merged.min_col).value
        if isinstance(top_left, str) and top_left.strip() and not PATTERN.match(top_left.strip()):
            if 'IQC' in top_left.upper():
                areas.append({
                    'r1': merged.min_row, 'c1': merged.min_col,
                    'r2': merged.max_row, 'c2': merged.max_col,
                    'vi': 'Khu kiểm hàng IQC', 'en': 'IQC checking area', 'zh': 'IQC检验区',
                })

    wb.close()
    return cells, rack_labels, level_labels, areas


def build(src):
    cells, rack_labels, level_labels, areas = read_sheet(src)

    # 9 dãy kệ sắt dự phòng (G) không có trong sơ đồ: xếp thành khối riêng dưới cùng
    max_row = max(cell['r'] for cell in cells.values())
    g_row = max_row + 4
    for index in range(9):
        code = f'G{index + 1}'
        block_col = 3 if index < 5 else 12
        block_row = g_row + (index % 5) * 3
        for layer in (1, 2):
            loc = f'GIF3-{code}-{layer}-1'
            cells.setdefault(loc, {'rack': code, 'layer': layer, 'slot': 1,
                                   'r': block_row + layer - 1, 'c': block_col + 2})

    by_rack = defaultdict(list)
    for loc, cell in cells.items():
        by_rack[cell['rack']].append((cell, loc))

    racks = []
    for code, items in by_rack.items():
        layers = sorted({cell['layer'] for cell, _ in items})
        slots = sorted({cell['slot'] for cell, _ in items})
        first_layer = min(layers)
        first_row = sorted([cell for cell, _ in items if cell['layer'] == first_layer],
                           key=lambda x: x['slot'])
        right_to_left = len(first_row) > 1 and first_row[0]['c'] > first_row[-1]['c']
        dir_name = 'rtl' if right_to_left else 'ltr'

        # Neo dãy về một khối gọn: giữ đúng chỗ trên sơ đồ nhưng không giữ các ô bị vẽ rời
        # (file có dãy vẽ thêm vài ô ở khối khác cho vừa trang).
        base_row = min(cell['r'] for cell, _ in items)
        base_col = max(cell['c'] for cell, _ in items) if right_to_left \
            else min(cell['c'] for cell, _ in items)
        min_slot = min(slots)

        if base_col <= 13:                       # dãy nằm làn trái → nhãn bên trái
            label_col = base_col - 2
            level_col = base_col - 1
        elif right_to_left:                      # làn phải, đánh số từ phải sang → nhãn bên phải
            label_col = base_col + 2
            level_col = base_col + 1
        else:                                    # làn phải, đánh số từ trái sang
            label_col = base_col + len(slots) + 1
            level_col = label_col - 1

        rack = {
            'code': code,
            'zone': code[0],
            'dir': dir_name,
            'label': {'r': base_row, 'c': label_col},
            'levels': [],
            'levelLabels': [],
            'cells': [],
            'slots': len(slots),
            'materials': [material_entry(name) for name in
                          RACK_MATERIALS.get(code, RACK_MATERIALS.get(code[0], []))],
        }
        for layer in layers:
            row = base_row + (layer - first_layer)
            rack['levels'].append({'layer': layer, 'r': row})
            rack['levelLabels'].append({'layer': layer, 'r': row, 'c': level_col, 'n': layer})
        for slot in slots:
            col = base_col - (slot - min_slot) if right_to_left else base_col + (slot - min_slot)
            for layer in layers:
                row = base_row + (layer - first_layer)
                rack['cells'].append({'loc': f'GIF3-{code}-{layer}-{slot}',
                                      'r': row, 'c': col, 'layer': layer, 'slot': slot})
        racks.append(rack)

    racks.sort(key=lambda r: (r['code'][0], int(re.sub(r'\D', '', r['code']))))

    zones = []
    for code, meta in ZONES.items():
        items = [r for r in racks if r['zone'] == code]
        if not items:
            continue
        zones.append({
            'code': code,
            **meta,
            'index': len(zones),
            'racks': [{'code': r['code'], 'zone': r['zone'],
                       'layers': len(r['levels']), 'slots': r['slots'],
                       'materials': r['materials']} for r in items],
            'slots': sum(len(r['levels']) * r['slots'] for r in items),
        })

    map_racks = [{'code': r['code'], 'zone': r['zone'], 'index': i, 'dir': r['dir'],
                  'label': r['label'], 'levels': r['levels'],
                  'levelLabels': r['levelLabels'], 'materials': r['materials'],
                  'slots': r['slots']} for i, r in enumerate(racks)]
    map_cells = [{'loc': c['loc'], 'rack': r['code'], 'layer': c['layer'],
                  'slot': c['slot'], 'r': c['r'], 'c': c['c']}
                 for r in racks for c in r['cells']]

    # Dời cả bản vẽ về sát góc trên-trái: bỏ các dòng/cột trống phía trước
    # (sheet gốc có 3 dòng tiêu đề + vài cột lề), để mở trang ra là thấy kệ ngay.
    min_r = min(c['r'] for c in map_cells)
    min_c = min(min(c['c'] for c in map_cells),
                min(r['label']['c'] for r in map_racks),
                min(l['c'] for r in map_racks for l in r['levelLabels']))
    if min_r > 1 or min_c > 1:
        dr, dc = min_r - 1, min_c - 1
        for c in map_cells:
            c['r'] -= dr
            c['c'] -= dc
        for r in map_racks:
            r['label']['r'] -= dr
            r['label']['c'] -= dc
            for l in r['levelLabels']:
                l['r'] -= dr
                l['c'] -= dc
        for a in areas:
            a['r1'] -= dr
            a['r2'] -= dr
            a['c1'] -= dc
            a['c2'] -= dc

    return {
        'warehouse': 'F3',
        'name': 'Kho F3',
        'codePrefix': 'GIF3',
        'zones': zones,
        'slots': sum(z['slots'] for z in zones),
        'map': {
            'rows': max(c['r'] for c in map_cells),
            'cols': max(c['c'] for c in map_cells),
            'racks': map_racks,
            'cells': map_cells,
            'areas': areas,
        },
    }


def main():
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_SRC
    if not src.exists():
        raise SystemExit(f'Không thấy file: {src}')
    payload = build(src)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding='utf-8')
    print('đã ghi', OUT, '| dãy:', len(payload['map']['racks']), '| ô:', payload['slots'])
    print('lưới:', payload['map']['cols'], 'cột ×', payload['map']['rows'], 'dòng',
          '| khu chức năng:', len(payload['map']['areas']))
    for z in payload['zones']:
        print(' ', z['code'], z['name'], len(z['racks']), 'dãy', z['slots'], 'ô')


if __name__ == '__main__':
    main()
