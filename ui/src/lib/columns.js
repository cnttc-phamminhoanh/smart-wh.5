/**
 * Cột bảng PO — nhãn hiển thị lấy theo ngôn ngữ đang chọn (xem lib/i18n.jsx).
 * tier: core     — luôn hiển thị (màn hình nhỏ vẫn đủ)
 *       medium   — hiện từ màn hình >= 1440px
 *       wide     — hiện từ màn hình >= 1536px
 *       extended — hiện từ màn hình >= 1860px
 *
 * Ba cột riêng của SQL còn lại (SL lỗi FOC, % lỗi hàng nhập, % lỗi FOC) không đưa lên
 * bảng để khỏi dài — chúng nằm trong popup chi tiết PO và trong file Excel xuất ra.
 */
export const PO_COLUMNS = [
  { key: 'po_no', labelKey: 'col.po', hintKey: 'hint.po', tier: 'core', className: 'col-po', sortable: true },
  { key: 'mat_no', labelKey: 'col.item', hintKey: 'hint.item', tier: 'core', className: 'col-item', sortable: true },
  { key: 'mat_type', labelKey: 'col.itemType', hintKey: 'hint.itemType', tier: 'core', className: 'col-type' },
  { key: 'status_po', labelKey: 'col.status', hintKey: 'hint.status', tier: 'core', className: 'col-status', sortable: true },
  { key: 'po_qty', labelKey: 'col.qty', hintKey: 'hint.qty', tier: 'core', className: 'col-qty', align: 'right', sortable: true },
  { key: 'temp_rcv_qty', labelKey: 'col.tempRcvQty', hintKey: 'hint.tempRcvQty', tier: 'medium', className: 'col-num-s col-temp-qty', align: 'right', sortable: true },
  { key: 'temp_foc_qty', labelKey: 'col.focQty', hintKey: 'hint.focQty', tier: 'medium', className: 'col-num-xs', align: 'right' },
  { key: 'temp_rcv_usd', labelKey: 'col.tempRcvUsdShort', hintKey: 'hint.tempRcvUsd', tier: 'wide', className: 'col-usd', align: 'right', sortable: true },
  { key: 'temp_rcv_date', labelKey: 'col.tempRcvDate', hintKey: 'hint.tempRcvDate', tier: 'medium', className: 'col-date', align: 'right', sortable: true },
  { key: 'su_reply_date', labelKey: 'col.supplierDate', hintKey: 'hint.supplierDate', tier: 'medium', className: 'col-date', align: 'right', sortable: true },
  { key: 'late_date', labelKey: 'col.gap', hintKey: 'hint.gap', tier: 'medium', className: 'col-gap', align: 'right', sortable: true },
  { key: 'pmc_date', labelKey: 'col.pmcDate', hintKey: 'hint.pmcDate', tier: 'medium', className: 'col-date', align: 'right', sortable: true },
  { key: 'po_date', labelKey: 'col.poDate', hintKey: 'hint.poDate', tier: 'extended', className: 'col-date', align: 'right', sortable: true },
  { key: 'gap_pmc_date', labelKey: 'col.pmcGap', hintKey: 'hint.pmcGap', tier: 'extended', className: 'col-gap', align: 'right', sortable: true },
  { key: 'total_fail_qty', labelKey: 'col.failQty', hintKey: 'hint.failQty', tier: 'extended', className: 'col-num-s', align: 'right', sortable: true },
  { key: 'r_total_fail_qty', labelKey: 'col.failPct', hintKey: 'hint.failPct', tier: 'extended', className: 'col-pct', align: 'right', sortable: true },
];
