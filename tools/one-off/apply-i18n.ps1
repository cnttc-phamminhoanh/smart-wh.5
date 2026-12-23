$path = 'C:\Users\germt\OneDrive\Desktop\germton-service\smart-wh\ui\src\lib\i18n.jsx'
$c = Get-Content -LiteralPath $path -Raw
$c = $c.Replace("'db.detail.empty': 'Không có dòng nào khớp.',", "'db.detail.empty': 'Không có dòng nào khớp.',`n    'db.detail.clearMonth': 'Bấm để bỏ lọc tháng',")
$c = $c.Replace("'db.detail.empty': 'No matching rows.',", "'db.detail.empty': 'No matching rows.',`n    'db.detail.clearMonth': 'Click to clear the month filter',")
$c = $c.Replace("'db.detail.empty': '没有匹配的行。',", "'db.detail.empty': '没有匹配的行。',`n    'db.detail.clearMonth': '点击取消月份筛选',")
Set-Content -LiteralPath $path -Value $c -Encoding utf8 -NoNewline
'ok'
