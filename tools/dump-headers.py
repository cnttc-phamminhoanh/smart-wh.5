import openpyxl
wb = openpyxl.load_workbook(r'C:\Users\germt\AppData\Local\Temp\wh-copy.xlsx', read_only=True, data_only=True)
for name in wb.sheetnames:
    ws = wb[name]
    head = next(ws.iter_rows(min_row=1, max_row=1, values_only=True), ())
    print(name, '=>', ' | '.join(str(h) for h in head if h is not None)[:400])
