/**
 * Khoá nhận diện một dòng PO trên kệ: số PO + ID + mã NPL.
 * Phải giống hệt định dạng bên API (po_no|po_id|mat_no).
 */
export const shelfKeyOf = (row) =>
  `${String(row?.po_no ?? '').trim()}|${String(row?.po_id ?? '').trim()}|${String(row?.mat_no ?? '').trim()}`;

export const shelfKeySet = (items = []) => new Set(items.map((item) => (typeof item === 'string' ? item : item?.key)).filter(Boolean));
