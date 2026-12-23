/**
 * Chữ cái hiển thị trong vòng avatar, lấy từ TÊN chứ không lấy từ mã nhân viên.
 * "Nguyễn Thị Xuân Trúc" → "NT", "Trúc" → "T", mã toàn số → "?".
 */
export default function initialsOf(name) {
  const words = String(name ?? '')
    .normalize('NFC')
    .split(/[\s._-]+/)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ''))
    /* Bỏ từ chỉ có số/ký tự lạ: mã nhân viên "00005" không được biến thành chữ cái */
    .filter((word) => /\p{L}/u.test(word));

  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 1).toUpperCase();
  return (words[0].slice(0, 1) + words[words.length - 1].slice(0, 1)).toUpperCase();
}
